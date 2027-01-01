"use client";

import { useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/Button";
import { exactUsdc } from "@/lib/invoices/amount";
import { matchingQuote, NO_WALLET, readPayAnswer, serverNowSec, signPayment, walletProblem, type PayTerms } from "@/lib/invoices/browser";
import { INVOICE_CHAINS } from "@/lib/invoices/chains";
import { ethEnsureChain, ethPickOtherAccount, ethRequestAccounts, ethWatch, type BrowserWallet } from "@/lib/wallet/eip1193";
import { useBrowserWallets } from "@/lib/wallet/use-browser-wallets";

const RETRY_MS = 5_000;
const RETRIES = 36;
const WIDE = "mt-4 w-full";

/** 署名は送る前にこのブラウザに残す。読み直しても、同じ署名の結果を読める（もう一度払わない）。 */
const storageKey = (id: string) => `vet402:invoice:${id}`;
function stored(id: string, value?: string | null): string | null {
  try {
    if (value === null) localStorage.removeItem(storageKey(id));
    else if (value !== undefined) localStorage.setItem(storageKey(id), value);
    return localStorage.getItem(storageKey(id));
  } catch {
    return null;
  }
}

export default function InvoicePayWallet({ id, open, terms }: { id: string; open: boolean; terms: PayTerms }) {
  const chain = INVOICE_CHAINS[terms.network]!;
  const { wallets, wallet, pick, find } = useBrowserWallets();
  const provider = wallet?.provider ?? null;
  const [account, setAccount] = useState<string | null>(null);
  const accountNow = useRef<string | null>(null);
  /** 財布に頼んでいる間に見せる口座。途中で替わっても、署名の中身と同じ物を見せ続ける。 */
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** 続けて 2 回押されても、財布には 1 回だけ頼む（busy は次の描画まで変わらない）。 */
  const running = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [signed, setSigned] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [paidTx, setPaidTx] = useState<string | null>(null);

  const follow = (next: string | null) => {
    accountNow.current = next;
    setAccount(next);
  };
  useEffect(() => (provider ? ethWatch(provider, { onAccount: follow }) : undefined), [provider]);

  // 前に送った署名が残っていれば、払うボタンでなくその結果から始める。
  useEffect(() => {
    const t = setTimeout(() => setSigned(stored(id)), 0);
    return () => clearTimeout(t);
  }, [id]);

  // 署名がある間は、同じ署名を送って結果を読む。最初はすぐ、次からは 5 秒おき。
  useEffect(() => {
    if (!signed || tries >= RETRIES) return;
    const gone = new AbortController();
    const t = setTimeout(
      async () => {
        const answer = await fetch(`/inv/${id}`, { headers: { "PAYMENT-SIGNATURE": signed }, cache: "no-store", signal: gone.signal })
          .then(readPayAnswer)
          .catch(() => ({ kind: "unknown" }) as const);
        if (gone.signal.aborted) return;
        if (answer.kind === "unknown") return setTries((n) => n + 1);
        stored(id, null);
        setSigned(null);
        if (answer.kind === "paid") setPaidTx(answer.tx);
        else setNotice(answer.message);
      },
      tries === 0 ? 0 : RETRY_MS,
    );
    return () => {
      clearTimeout(t);
      gone.abort();
    };
  }, [id, signed, tries]);

  const run = async (work: () => Promise<string | null>, what: string) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setNotice(null);
    try {
      setNotice(await work());
    } catch (error) {
      setNotice(walletProblem(error, what));
    } finally {
      running.current = false;
      setAsking(null);
      setBusy(false);
    }
  };

  const connect = (chosen?: BrowserWallet) =>
    run(async () => {
      const found = find();
      const target = chosen ?? wallet ?? (found.length === 1 ? found[0]! : null);
      if (!target) return found.length === 0 ? NO_WALLET : null;
      pick(target);
      follow(await ethRequestAccounts(target.provider));
      return null;
    }, "The connection");

  const another = () =>
    run(async () => {
      const result = await ethPickOtherAccount(provider!);
      if (result.kind === "picked") follow(result.account);
      return null;
    }, "The account choice");

  const pay = () =>
    run(async () => {
      const from = account!;
      setAsking(from);
      if (!(await ethEnsureChain(provider!, chain.chainId)).ok) {
        return `This payment is on ${chain.label}. Approve the network switch in the wallet, then try again.`;
      }
      const res = await fetch(`/inv/${id}`, { cache: "no-store" });
      const quote = matchingQuote(res.headers.get("PAYMENT-REQUIRED"), terms);
      if (!quote) return "This request does not take a payment right now. Reload this page to see its status.";
      if (accountNow.current !== from) return "The account changed in the wallet. Check the connected account, then try again.";
      const header = await signPayment(provider!, from, quote, serverNowSec(res));
      if (accountNow.current !== from) return "The account changed in the wallet. Nothing was sent. Check the connected account, then try again.";
      // 残せなかった署名は送らない。読み直した時に結果を読めず、もう一度払わせてしまう。
      if (stored(id, header) !== header) {
        return "This browser cannot keep the payment on this device. Nothing was sent. Allow site data for vet402.com, then try again.";
      }
      setTries(0);
      setSigned(header);
      return null;
    }, "The signature");

  if (paidTx) {
    return (
      <div className="mt-6 border border-hair p-3" role="status">
        <p className="font-semibold">Paid</p>
        <p className="mt-1 break-all text-sm">{paidTx}</p>
        <a className="link mt-2 inline-flex min-h-11 items-center" href={`${chain.txUrl}${paidTx}`}>
          Open the transaction
        </a>
      </div>
    );
  }
  if (signed) {
    return (
      <div className="mt-6" role="status">
        <p>
          {tries === 0
            ? "Sending your payment. This can take up to a minute."
            : "vet402 is confirming this payment on chain. Do not pay again."}
        </p>
        {tries >= RETRIES ? (
          <button type="button" className={buttonClass({ className: WIDE })} onClick={() => setTries(RETRIES - 1)}>
            Check the result again
          </button>
        ) : null}
      </div>
    );
  }
  if (!open) {
    return (
      <p className="mt-6" role="status">
        A payment for this request is being confirmed.
      </p>
    );
  }
  return (
    <div className="mt-6">
      {account ? (
        <>
          <p className="break-all text-sm">Paying from: {asking ?? account}</p>
          <button type="button" className={buttonClass({ className: WIDE })} disabled={busy} onClick={() => void pay()}>
            Pay {exactUsdc(terms.amountAtomic)} USDC
          </button>
          <button type="button" className={buttonClass({ variant: "secondary", className: WIDE })} disabled={busy} onClick={() => void another()}>
            Use another account
          </button>
        </>
      ) : (
        <>
          <p className="mb-4 text-sm">
            Use a regular wallet, such as MetaMask. Smart contract wallets, such as a Base Account, cannot pay this request yet.
          </p>
          {wallets.length > 1 ? (
            wallets.map((w) => (
              <button key={w.id} type="button" className={buttonClass({ className: `${WIDE} break-all` })} disabled={busy} onClick={() => void connect(w)}>
                Connect {w.name}
              </button>
            ))
          ) : (
            <button type="button" className={buttonClass({ className: WIDE })} disabled={busy} onClick={() => void connect()}>
              Connect wallet
            </button>
          )}
        </>
      )}
      {notice ? (
        <p className="mt-4" role="alert">
          {notice}
        </p>
      ) : null}
    </div>
  );
}
