"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/Button";
import { APPROVE_ACCOUNT_STOP_CODES, APPROVE_CLOSED_STATUS, approveText, approveClosedText, approveConnectErrorText, approveServerText, approveSignErrorText, approveSwitchText, approveTimeLeft } from "@/lib/approve/page-text";
import { approvalChainFor } from "@/lib/approve/networks";
import { buildApprovalTypedData } from "@/lib/approve/typed-data";
import {
  ethAccounts,
  ethChainId,
  ethEnsureChain,
  ethPickOtherAccount,
  ethRequestAccounts,
  ethWatch,
  type BrowserWallet,
} from "@/lib/wallet/eip1193";
import { useBrowserWallets } from "@/lib/wallet/use-browser-wallets";

type Props = {
  id: string;
  /** The chain of this request (CAIP-2). The page asks for a signature on this chain and no other. */
  network: string;
  /** The same listing is also on Base. Only then does the page point a stopped person to a Base approval. */
  baseListed?: boolean;
  payTo: string;
  amount: string;
  status: string;
  eip3009Nonce: string | null;
  actionToken: string | null;
  expiresAtMs: number;
  /** The server's clock when it rendered this page. The device clock is only used to count from here. */
  serverNowMs: number;
};

type WalletCheck = { ok: true; serverTimeSec: number; smartAccount: boolean } | { ok: false; text: string; code?: string };
type WalletState = "checking" | "ready" | "stopped";
type Notice = { text: string; error: boolean };

export default function ApproveWallet({ id, network, baseListed = false, payTo, amount, status: statusAtLoad, eip3009Nonce, actionToken, expiresAtMs, serverNowMs }: Props) {
  const chain = approvalChainFor(network);
  const chainLabel = chain?.label ?? network;
  const say = approveText(chainLabel, baseListed);
  const [account, setAccount] = useState<string | null>(null);
  const [walletState, setWalletState] = useState<WalletState>("checking");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [switchDeclined, setSwitchDeclined] = useState(false);
  /** The status of the request. The page shows it from here, so it changes as soon as the answer does. */
  const [status, setStatus] = useState(statusAtLoad);
  /** The server did not answer an approval or a rejection, so the status this page has may be old. */
  const [statusUnclear, setStatusUnclear] = useState(false);
  const [remainingMs, setRemainingMs] = useState(expiresAtMs - serverNowMs);
  const inFlight = useRef(false);
  const checkSeq = useRef(0);
  const accountRef = useRef<string | null>(null);
  const { wallets, wallet, picked, pick, find } = useBrowserWallets();
  const provider = wallet?.provider ?? null;

  // A chain outside the table is never offered for signing.
  const open = status === "pending" && chain !== null;
  const expired = remainingMs <= 0;

  useEffect(() => {
    if (!open) return;
    const startedAt = Date.now();
    const timer = setInterval(() => setRemainingMs(expiresAtMs - serverNowMs - (Date.now() - startedAt)), 1000);
    return () => clearInterval(timer);
  }, [open, expiresAtMs, serverNowMs]);

  /** Asks vet402 whether this account can pay: no contract, no delegation outside vet402's list, enough USDC. Also returns the server's time. */
  const askWalletCheck = useCallback(
    async (address: string): Promise<WalletCheck> => {
      try {
        const res = await fetch(`/api/approve/${encodeURIComponent(id)}/wallet-check`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address, action_token: actionToken }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          code?: string;
          error?: string;
          server_time?: number;
          funded?: boolean | null;
        };
        if (!res.ok || body.ok !== true || typeof body.server_time !== "number") {
          const code = body.code ?? body.error;
          return { ok: false, text: approveServerText(code, chainLabel, baseListed), code };
        }
        if (body.funded === false) return { ok: false, text: approveText(chainLabel, baseListed).notFunded };
        return { ok: true, serverTimeSec: body.server_time, smartAccount: body.code === "eip7702_known_delegate" };
      } catch {
        return { ok: false, text: approveServerText("unavailable", chainLabel) };
      }
    },
    [actionToken, baseListed, chainLabel, id],
  );

  const showCheck = useCallback((checked: WalletCheck) => {
    setWalletState(checked.ok ? "ready" : "stopped");
    setNotice(checked.ok ? null : { text: checked.text, error: true });
    const closed = checked.ok ? undefined : APPROVE_CLOSED_STATUS[checked.code ?? ""];
    if (closed) setStatus(closed);
  }, []);

  /** Takes an account from the wallet (first connect, a change in the wallet, the picker) and checks it at once. */
  const takeAccount = useCallback(
    async (next: string | null) => {
      const seq = ++checkSeq.current;
      accountRef.current = next;
      setAccount(next);
      setSwitchDeclined(false);
      setNotice(null);
      if (!next) return;
      setWalletState("checking");
      const checked = await askWalletCheck(next);
      if (seq === checkSeq.current) showCheck(checked);
    },
    [askWalletCheck, showCheck],
  );

  // Follow the wallet this page works with, and no other one.
  useEffect(() => {
    if (!open || !provider) return;
    return ethWatch(provider, {
      onAccount: (next) => {
        if (next !== accountRef.current) void takeAccount(next);
      },
      // The page moves the wallet to the right chain by itself, so a chain change only means: check again. While a button is working, it checks anyway.
      onChain: () => {
        if (!inFlight.current && accountRef.current) void takeAccount(accountRef.current);
      },
    });
  }, [open, provider, takeAccount]);

  // A wallet that already shares an account with this site needs no Connect step. With several wallets the person picks first.
  useEffect(() => {
    if (!open || picked || !wallet) return;
    let cancelled = false;
    void ethAccounts(wallet.provider)
      .then((known) => {
        if (cancelled || !known || accountRef.current) return;
        pick(wallet);
        void takeAccount(known);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, pick, picked, takeAccount, wallet]);

  /** One wallet or server action at a time. */
  const run = useCallback(async (action: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await action();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);

  const connect = (chosen?: BrowserWallet) =>
    run(async () => {
      const found = find();
      const target = chosen ?? wallet ?? (found.length === 1 ? found[0]! : null);
      if (!target) return setNotice(found.length === 0 ? { text: say.noWallet, error: true } : null);
      pick(target);
      setNotice({ text: say.inWallet, error: false });
      try {
        const next = await ethRequestAccounts(target.provider);
        if (!next) return setNotice({ text: say.noAccount, error: true });
        await takeAccount(next);
      } catch (error) {
        setNotice({ text: approveConnectErrorText(error), error: true });
      }
    });

  /** Back to the list of wallets. Nothing is asked of the wallet that was in use. */
  const pickAnotherWallet = () => {
    if (inFlight.current) return;
    pick(null);
    void takeAccount(null);
  };

  const pickAnother = () =>
    run(async () => {
      if (!provider) return;
      const other = await ethPickOtherAccount(provider);
      if (other.kind === "picked") return takeAccount(other.account);
      // The reason this account was stopped stays on the page. Only a usable account gets the short note.
      if (other.kind === "refused" && walletState === "stopped") return;
      const text = { refused: say.pickerRefused, pending: say.pending, unsupported: say.noPicker }[other.kind];
      setNotice({ text, error: other.kind !== "refused" });
    });

  const checkAgain = () =>
    run(async () => {
      const now = provider ? await ethAccounts(provider).catch(() => null) : null;
      await takeAccount(now ?? accountRef.current);
    });

  const approve = () =>
    run(async () => {
      const eth = provider;
      const from = account;
      if (!chain || !eth || !from || !actionToken || !eip3009Nonce) return;
      setSwitchDeclined(false);
      setNotice({ text: say.inWallet, error: false });

      // MetaMask refuses a signature whose domain.chainId is not the chain it is on, so the page moves it to the chain of this request first.
      const moved = await ethEnsureChain(eth, chain.chainId);
      if (!moved.ok) {
        setSwitchDeclined(moved.reason !== "pending");
        return setNotice({ text: approveSwitchText(moved, chain.label), error: true });
      }

      // Before asking for a signature: stop contract wallets and delegations outside the list (and stop when the code is unreadable).
      const checked = await askWalletCheck(from);
      if (accountRef.current !== from) return; // changed in the wallet meanwhile: the new account is being checked
      if (!checked.ok) return showCheck(checked);
      if ((await ethChainId(eth).catch(() => null)) !== chain.chainId) {
        setSwitchDeclined(true);
        return setNotice({ text: approveSwitchText({ ok: false, reason: "failed", chainId: null }, chain.label), error: true });
      }

      const typedData = buildApprovalTypedData({ from, payTo, amount, nonce: eip3009Nonce, serverTimeSec: checked.serverTimeSec, chain });
      let signature: unknown;
      try {
        signature = await eth.request({ method: "eth_signTypedData_v4", params: [from, JSON.stringify(typedData)] });
      } catch (error) {
        return setNotice({ text: approveSignErrorText(error), error: true });
      }

      setNotice({ text: say.sending, error: false });
      try {
        const res = await fetch(`/api/approve/${encodeURIComponent(id)}/sign`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ signature, authorization: typedData.message, action_token: actionToken }),
        });
        const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
        if (res.ok) {
          setStatusUnclear(false);
          setStatus("approved");
          return setNotice({ text: checked.smartAccount ? `${say.approved} ${say.approvedSmartAccount}` : say.approved, error: false });
        }
        const code = body.code ?? body.error;
        setStatusUnclear(false);
        const closed = APPROVE_CLOSED_STATUS[code ?? ""];
        if (closed) setStatus(closed);
        if (APPROVE_ACCOUNT_STOP_CODES.has(code ?? "")) setWalletState("stopped");
        setNotice({ text: approveServerText(code, chain.label, baseListed), error: true });
      } catch {
        setStatusUnclear(true);
        setNotice({ text: say.sendUnknown, error: true });
      }
    });

  const reject = () =>
    run(async () => {
      try {
        const res = await fetch(`/api/approve/${encodeURIComponent(id)}/reject`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action_token: actionToken }),
        });
        if (!res.ok) {
          setStatusUnclear(true);
          return setNotice({ text: say.rejectFailed, error: true });
        }
        setStatusUnclear(false);
        setStatus("rejected");
        setNotice({ text: say.rejected, error: false });
      } catch {
        setStatusUnclear(true);
        setNotice({ text: say.rejectFailed, error: true });
      }
    });

  const noticeBox = notice ? (
    <p className={notice.error ? "doc-p font-semibold" : "doc-note"} role={notice.error ? "alert" : "status"}>
      {notice.text}
    </p>
  ) : null;

  const shownStatus = open && expired && !busy ? "expired" : statusUnclear ? say.statusUnclear : status;
  const statusLine = (
    <p className="doc-p text-sm">
      <span className="font-medium">Status:</span> {shownStatus}
    </p>
  );

  if (!open || (expired && !busy)) {
    return (
      <div className="mt-6 flex flex-col gap-3">
        {statusLine}
        {!open && noticeBox ? (
          noticeBox
        ) : (
          <p className="doc-p font-semibold" role={open ? "alert" : undefined}>
            {approveClosedText(shownStatus)}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="mt-6 flex flex-col gap-3">
      {statusLine}
      <p className="doc-p">
        {`This page moves the wallet to ${chainLabel} for you. The wallet shows the payment before you sign. vet402 never sees your private key.`}
      </p>
      <p className="doc-p text-sm">
        Time left to approve: <span role="timer">{approveTimeLeft(remainingMs)}</span>
      </p>
      {account ? <p className="doc-p break-all text-sm">Connected: {account}</p> : null}
      {account && wallets.length > 1 && wallet ? <p className="doc-p break-all text-sm">Wallet: {wallet.name}</p> : null}
      {!account && wallets.length > 1 ? <p className="doc-p">{say.pickWallet}</p> : null}
      {account && walletState === "checking" ? (
        <p className="doc-note" role="status">
          {say.checking}
        </p>
      ) : null}
      {noticeBox}
      {!account ? (
        wallets.length > 1 ? (
          wallets.map((w) => (
            <button key={w.id} type="button" className={buttonClass({ className: "max-w-full break-all" })} disabled={busy} onClick={() => void connect(w)}>
              Connect {w.name}
            </button>
          ))
        ) : (
          <button type="button" className={buttonClass()} disabled={busy} onClick={() => void connect()}>
            Connect wallet
          </button>
        )
      ) : (
        <>
          <button
            type="button"
            className={buttonClass()}
            disabled={busy || expired || walletState !== "ready" || !actionToken || !eip3009Nonce}
            onClick={() => void approve()}
          >
            {switchDeclined ? `Switch to ${chainLabel} and approve` : "Approve payment"}
          </button>
          <button type="button" className={buttonClass({ variant: "secondary" })} disabled={busy} onClick={() => void pickAnother()}>
            Use another account
          </button>
          {wallets.length > 1 ? (
            <button type="button" className={buttonClass({ variant: "secondary" })} disabled={busy} onClick={pickAnotherWallet}>
              Use another wallet
            </button>
          ) : null}
          {walletState === "stopped" ? (
            <button type="button" className={buttonClass({ variant: "secondary" })} disabled={busy} onClick={() => void checkAgain()}>
              Check again
            </button>
          ) : null}
        </>
      )}
      <button
        type="button"
        className={buttonClass({ variant: "secondary" })}
        disabled={busy || !actionToken}
        onClick={() => void reject()}
      >
        Reject
      </button>
    </div>
  );
}
