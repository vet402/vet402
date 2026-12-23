"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/Button";
import { APPROVE_CLOSED_CODES, APPROVE_TEXT, approveConnectErrorText, approveServerText, approveSignErrorText, approveSwitchText, approveTimeLeft } from "@/lib/approve/page-text";
import { buildApprovalTypedData } from "@/lib/approve/typed-data";
import {
  browserEthProvider,
  ethAccounts,
  ethChainId,
  ethEnsureChain,
  ethPickOtherAccount,
  ethRequestAccounts,
  ethWatch,
} from "@/lib/wallet/eip1193";
import { BASE_CHAIN_ID } from "@/lib/x402/base-usdc";

type Props = {
  id: string;
  payTo: string;
  amount: string;
  status: string;
  eip3009Nonce: string | null;
  actionToken: string | null;
  expiresAtMs: number;
  /** The server's clock when it rendered this page. The device clock is only used to count from here. */
  serverNowMs: number;
};

type WalletCheck = { ok: true; serverTimeSec: number } | { ok: false; text: string; code?: string };
type WalletState = "checking" | "ready" | "stopped";
type Notice = { text: string; error: boolean };

export default function ApproveWallet({ id, payTo, amount, status, eip3009Nonce, actionToken, expiresAtMs, serverNowMs }: Props) {
  const [account, setAccount] = useState<string | null>(null);
  const [walletState, setWalletState] = useState<WalletState>("checking");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [switchDeclined, setSwitchDeclined] = useState(false);
  const [closed, setClosed] = useState(false);
  const [remainingMs, setRemainingMs] = useState(expiresAtMs - serverNowMs);
  const inFlight = useRef(false);
  const checkSeq = useRef(0);
  const accountRef = useRef<string | null>(null);
  const unwatch = useRef<(() => void) | null>(null);

  const open = status === "pending" && !closed;
  const expired = remainingMs <= 0;

  useEffect(() => {
    if (!open) return;
    const startedAt = Date.now();
    const timer = setInterval(() => setRemainingMs(expiresAtMs - serverNowMs - (Date.now() - startedAt)), 1000);
    return () => clearInterval(timer);
  }, [open, expiresAtMs, serverNowMs]);

  /** Asks vet402 whether this account can pay: no delegation, no contract, enough USDC. Also returns the server's time. */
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
          return { ok: false, text: approveServerText(code), code };
        }
        if (body.funded === false) return { ok: false, text: APPROVE_TEXT.notFunded };
        return { ok: true, serverTimeSec: body.server_time };
      } catch {
        return { ok: false, text: approveServerText("unavailable") };
      }
    },
    [actionToken, id],
  );

  const showCheck = useCallback((checked: WalletCheck) => {
    setWalletState(checked.ok ? "ready" : "stopped");
    setNotice(checked.ok ? null : { text: checked.text, error: true });
    if (!checked.ok && checked.code && APPROVE_CLOSED_CODES.has(checked.code)) setClosed(true);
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

  const watch = useCallback(() => {
    const eth = browserEthProvider();
    if (!eth || unwatch.current) return;
    unwatch.current = ethWatch(eth, {
      onAccount: (next) => {
        if (next !== accountRef.current) void takeAccount(next);
      },
      // The page moves the wallet to Base by itself, so a chain change only means: check again. While a button is working, it checks anyway.
      onChain: () => {
        if (!inFlight.current && accountRef.current) void takeAccount(accountRef.current);
      },
    });
  }, [takeAccount]);

  useEffect(() => {
    if (!open) return;
    watch();
    let cancelled = false;
    const eth = browserEthProvider();
    // A wallet that already shares an account with this site needs no Connect step.
    if (eth) {
      void ethAccounts(eth)
        .then((known) => {
          if (!cancelled && known && !accountRef.current) void takeAccount(known);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
      unwatch.current?.();
      unwatch.current = null;
    };
  }, [open, takeAccount, watch]);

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

  const connect = () =>
    run(async () => {
      const eth = browserEthProvider();
      if (!eth) return setNotice({ text: APPROVE_TEXT.noWallet, error: true });
      watch();
      try {
        const next = await ethRequestAccounts(eth);
        if (!next) return setNotice({ text: APPROVE_TEXT.noAccount, error: true });
        await takeAccount(next);
      } catch (error) {
        setNotice({ text: approveConnectErrorText(error), error: true });
      }
    });

  const pickAnother = () =>
    run(async () => {
      const eth = browserEthProvider();
      if (!eth) return setNotice({ text: APPROVE_TEXT.noWallet, error: true });
      const picked = await ethPickOtherAccount(eth);
      if (picked.kind === "picked") return takeAccount(picked.account);
      // The reason this account was stopped stays on the page. Only a usable account gets the short note.
      if (picked.kind === "refused" && walletState === "stopped") return;
      const text = { refused: APPROVE_TEXT.pickerRefused, pending: APPROVE_TEXT.pending, unsupported: APPROVE_TEXT.noPicker }[picked.kind];
      setNotice({ text, error: picked.kind !== "refused" });
    });

  const checkAgain = () =>
    run(async () => {
      const eth = browserEthProvider();
      const now = eth ? await ethAccounts(eth).catch(() => null) : null;
      await takeAccount(now ?? accountRef.current);
    });

  const approve = () =>
    run(async () => {
      const eth = browserEthProvider();
      const from = account;
      if (!eth || !from || !actionToken || !eip3009Nonce) return;
      setSwitchDeclined(false);
      setNotice({ text: APPROVE_TEXT.inWallet, error: false });

      // MetaMask refuses a signature whose domain.chainId is not the chain it is on, so the page moves it to Base first.
      const moved = await ethEnsureChain(eth, BASE_CHAIN_ID);
      if (!moved.ok) {
        setSwitchDeclined(moved.reason !== "pending");
        return setNotice({ text: approveSwitchText(moved), error: true });
      }

      // Before asking for a signature: stop EIP-7702 delegated and contract wallets (and stop when the code is unreadable).
      const checked = await askWalletCheck(from);
      if (accountRef.current !== from) return; // changed in the wallet meanwhile: the new account is being checked
      if (!checked.ok) return showCheck(checked);
      if ((await ethChainId(eth).catch(() => null)) !== BASE_CHAIN_ID) {
        setSwitchDeclined(true);
        return setNotice({ text: approveSwitchText({ ok: false, reason: "failed", chainId: null }), error: true });
      }

      const typedData = buildApprovalTypedData({ from, payTo, amount, nonce: eip3009Nonce, serverTimeSec: checked.serverTimeSec });
      let signature: unknown;
      try {
        signature = await eth.request({ method: "eth_signTypedData_v4", params: [from, JSON.stringify(typedData)] });
      } catch (error) {
        return setNotice({ text: approveSignErrorText(error), error: true });
      }

      setNotice({ text: APPROVE_TEXT.sending, error: false });
      try {
        const res = await fetch(`/api/approve/${encodeURIComponent(id)}/sign`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ signature, authorization: typedData.message, action_token: actionToken }),
        });
        const body = (await res.json().catch(() => ({}))) as { code?: string; error?: string };
        if (res.ok) {
          setClosed(true);
          return setNotice({ text: APPROVE_TEXT.approved, error: false });
        }
        const code = body.code ?? body.error;
        if (code && APPROVE_CLOSED_CODES.has(code)) setClosed(true);
        setNotice({ text: approveServerText(code), error: true });
      } catch {
        setNotice({ text: APPROVE_TEXT.sendUnknown, error: true });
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
        if (!res.ok) return setNotice({ text: APPROVE_TEXT.rejectFailed, error: true });
        setClosed(true);
        setNotice({ text: APPROVE_TEXT.rejected, error: false });
      } catch {
        setNotice({ text: APPROVE_TEXT.rejectFailed, error: true });
      }
    });

  const noticeBox = notice ? (
    <p className={notice.error ? "doc-p font-semibold" : "doc-note"} role={notice.error ? "alert" : "status"}>
      {notice.text}
    </p>
  ) : null;

  if (!open) return noticeBox;
  if (expired && !busy) {
    return (
      <p className="doc-p font-semibold" role="alert">
        {APPROVE_TEXT.expired}
      </p>
    );
  }

  return (
    <div className="mt-6 flex flex-col gap-3">
      <p className="doc-p">
        This page moves the wallet to Base for you. The wallet shows the payment before you sign. vet402 never sees your private key.
      </p>
      <p className="doc-p text-sm">
        Time left to approve: <span role="timer">{approveTimeLeft(remainingMs)}</span>
      </p>
      {account ? <p className="doc-p break-all text-sm">Connected: {account}</p> : null}
      {account && walletState === "checking" ? (
        <p className="doc-note" role="status">
          {APPROVE_TEXT.checking}
        </p>
      ) : null}
      {noticeBox}
      {!account ? (
        <button type="button" className={buttonClass()} disabled={busy} onClick={() => void connect()}>
          Connect wallet
        </button>
      ) : (
        <>
          <button
            type="button"
            className={buttonClass()}
            disabled={busy || expired || walletState !== "ready" || !actionToken || !eip3009Nonce}
            onClick={() => void approve()}
          >
            {switchDeclined ? "Switch to Base and approve" : "Approve payment"}
          </button>
          <button type="button" className={buttonClass({ variant: "secondary" })} disabled={busy} onClick={() => void pickAnother()}>
            Use another account
          </button>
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
