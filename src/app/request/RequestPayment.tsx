"use client";

import { useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/Button";
import { NO_WALLET, requestToSign, sendRequest, walletProblem, type RequestForm, type SignedRequest } from "@/lib/invoices/browser";
import { INVOICE_CHAINS } from "@/lib/invoices/chains";
import { ethEnsureChain, ethPersonalSign, ethPickOtherAccount, ethRequestAccounts, ethWatch, type BrowserWallet } from "@/lib/wallet/eip1193";
import { useBrowserWallets } from "@/lib/wallet/use-browser-wallets";

const FIELD = "mt-1 min-h-11 w-full border border-hair bg-paper px-3 py-2 text-base";
const WIDE = "mt-4 w-full";
/** サーバーが受ける 10 分より短く。過ぎた署名は捨てて、署名し直してもらう。 */
const RESEND_MS = 9 * 60_000;

export default function RequestPayment() {
  const [form, setForm] = useState<Omit<RequestForm, "payTo">>({ network: "eip155:8453", amount: "", days: 7, note: "" });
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
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  /** 答えが無かった、署名済みの本文。同じ欄のまま押されたら、署名し直さずにこれを送る。 */
  const unanswered = useRef<{ fields: string; at: number; body: SignedRequest } | null>(null);

  const follow = (next: string | null) => {
    accountNow.current = next;
    setAccount(next);
  };
  useEffect(() => (provider ? ethWatch(provider, { onAccount: follow }) : undefined), [provider]);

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

  const create = () =>
    run(async () => {
      const payTo = account!;
      setAsking(payTo);
      const wanted: RequestForm = { ...form, amount: form.amount.trim(), payTo };
      const fields = JSON.stringify(wanted);
      let held = unanswered.current;
      if (!held || held.fields !== fields || Date.now() - held.at > RESEND_MS) {
        const ask = requestToSign(wanted, Date.now());
        if (!ask) return "Enter an amount above 0 and at most 100000, with at most 6 decimals, for example 12.50.";
        const chain = INVOICE_CHAINS[wanted.network]!;
        if (!(await ethEnsureChain(provider!, chain.chainId)).ok) {
          return `This request is on ${chain.label}. Approve the network switch in the wallet, then try again.`;
        }
        const at = Date.parse(ask.body.issued);
        const signature = await ethPersonalSign(provider!, payTo, ask.message);
        // 署名の途中で口座が替わると、画面の宛先と署名の宛先が違う。送らずに選び直してもらう。
        if (accountNow.current !== payTo) return "The account changed in the wallet. Nothing was created. Check the connected account, then try again.";
        held = { fields, at, body: { ...ask.body, signature } };
        unanswered.current = held;
      }
      const answer = await sendRequest(held.body);
      if (answer.kind === "unknown") return "No answer yet. Press the button again. You do not need to sign again.";
      unanswered.current = null;
      if (answer.kind === "refused") return answer.message;
      setUrl(answer.url);
      return null;
    }, "The signature");

  if (url) {
    return (
      <div className="mt-6" role="status">
        <p className="font-semibold">Your payment page is ready. Send this address to the payer.</p>
        <p className="mt-2 break-all border border-hair p-3">{url}</p>
        <button
          type="button"
          className={buttonClass({ className: WIDE })}
          onClick={() =>
            void navigator.clipboard.writeText(url).then(
              () => setCopied(true),
              () => setNotice("The browser did not copy it. Select the address above."),
            )
          }
        >
          {copied ? "Copied" : "Copy address"}
        </button>
        <a href={url} className={buttonClass({ variant: "secondary", className: WIDE })}>
          Open the page
        </a>
        {notice ? (
          <p className="mt-4" role="alert">
            {notice}
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <form
      className="mt-6 space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && account) void create();
      }}
    >
      <label className="block">
        Amount in USDC
        <input
          className={FIELD}
          inputMode="decimal"
          autoComplete="off"
          placeholder="12.50"
          value={form.amount}
          disabled={busy}
          onChange={(e) => setForm({ ...form, amount: e.target.value })}
        />
      </label>
      <label className="block">
        What it is for (optional, shown to the payer as your words)
        <textarea
          className={`${FIELD} min-h-24`}
          maxLength={2000}
          value={form.note}
          disabled={busy}
          onChange={(e) => setForm({ ...form, note: e.target.value })}
        />
      </label>
      <label className="block">
        Open for
        <select className={FIELD} value={form.days} disabled={busy} onChange={(e) => setForm({ ...form, days: Number(e.target.value) })}>
          {[1, 7, 30].map((d) => (
            <option key={d} value={d}>
              {d === 1 ? "1 day" : `${d} days`}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        Network
        <select className={FIELD} value={form.network} disabled={busy} onChange={(e) => setForm({ ...form, network: e.target.value })}>
          {Object.entries(INVOICE_CHAINS).map(([id, c]) => (
            <option key={id} value={id}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      {account ? (
        <div>
          <p className="break-all text-sm">Paid to: {asking ?? account}</p>
          <button type="submit" className={buttonClass({ className: WIDE })} disabled={busy}>
            Sign and create the page
          </button>
          <button type="button" className={buttonClass({ variant: "secondary", className: WIDE })} disabled={busy} onClick={() => void another()}>
            Use another account
          </button>
        </div>
      ) : wallets.length > 1 ? (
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
      {notice ? <p role="alert">{notice}</p> : null}
    </form>
  );
}
