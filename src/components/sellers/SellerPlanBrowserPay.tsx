"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/Button";
import { sendSiteEvent } from "@/lib/analytics";
import {
  SELLER_PLAN_FUNNEL_EVENTS,
  amountAtomicFromSellerPlan402,
  baseChainGateMessage,
  mayRequestPaymentSignature,
  priceLabelFromAtomic,
  runSellerPlanBrowserPay,
  runSellerPlanBrowserResendPayment,
  SELLER_PLAN_STATUS_UNKNOWN_MESSAGE,
  sellerPlanBrowserForgetStoredSignature,
  sellerPlanBrowserMayConfirmProof,
  sellerPlanBrowserMayIssueProof,
  sellerPlanBrowserPayHoldsSignature,
  sellerPlanBrowserPayResultMessage,
  sellerPlanBrowserPhaseAfterHostAsync,
  sellerPlanBrowserPhaseFromHostState,
  sellerPlanBrowserReadProof,
  sellerPlanBrowserRememberProof,
  sellerPlanGrantAlreadyActiveMessage,
  sellerPlanGrantStatusHeaders,
  sellerPlanGrantStatusKnown,
  sellerPlanProofReissueRequired,
  sellerPlanGrantStatusUrl,
  sellerPlanProofConfirmUrl,
  sellerPlanProofUrl,
  sellerPlanWellKnownDisplay,
  type SellerPlan402Body,
  type SellerPlanBrowserPhase,
  type SellerPlanGrantStatusBody,
  SELLER_PLAN_HOST_NOT_PROVEN_MESSAGE,
  sellerPlanQuoteErrorMessage,
  sellerPlanProofConfirmErrorMessage,
  sellerPlanConnectErrorMessage,
  sellerPlanWalletErrorMessage,
  sellerPlanCodeIsContractWallet,
  SELLER_PLAN_ACCOUNT_CHANGED_MESSAGE,
  SELLER_PLAN_CONTRACT_WALLET_MESSAGE,
} from "@/lib/billing/seller-plan-browser";
import { BASE_CHAIN_ID } from "@/lib/chain/config";
import { ethPickOtherAccount, ethRequestAccounts, ethSwitchChain, ethWatch, type BrowserWallet } from "@/lib/wallet/eip1193";
import { useBrowserWallets } from "@/lib/wallet/use-browser-wallets";

const PATH = "/sellers/plan";

type Props = { host: string };

function funnelEvent(step: keyof typeof SELLER_PLAN_FUNNEL_EVENTS, host: string): void {
  sendSiteEvent({ e: SELLER_PLAN_FUNNEL_EVENTS[step], p: PATH, r: host });
}

export default function SellerPlanBrowserPay({ host }: Props) {
  const [account, setAccountState] = useState<string | null>(null);
  const accountRef = useRef<string | null>(null);
  const setAccount = useCallback((next: string | null) => {
    accountRef.current = next;
    setAccountState(next);
  }, []);
  const { wallets, wallet, pick, find } = useBrowserWallets();
  const provider = wallet?.provider ?? null;
  const [phase, setPhase] = useState<SellerPlanBrowserPhase>("idle");
  const [token, setToken] = useState<string | null>(null);
  const [quotedAtomic, setQuotedAtomic] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  /** Why the wallet did not connect or change. Kept apart, so it never replaces the message of a payment. */
  const [walletNote, setWalletNote] = useState<string | null>(null);
  const [statusUnknown, setStatusUnknown] = useState(false);
  const [proofReissueRequired, setProofReissueRequired] = useState(false);
  const [signatureHeld, setSignatureHeld] = useState(false);
  const [heldPaymentHeader, setHeldPaymentHeader] = useState<string | null>(null);
  const payInFlight = useRef(false);
  const hostRef = useRef(host);
  const [trackedHost, setTrackedHost] = useState(host);
  if (trackedHost !== host) {
    setTrackedHost(host);
    setPhase("idle");
    setToken(null);
    setQuotedAtomic(null);
    setMessage(null);
    setStatusUnknown(false);
    setProofReissueRequired(false);
    setSignatureHeld(false);
    setHeldPaymentHeader(null);
  }

  useLayoutEffect(() => {
    hostRef.current = host;
  }, [host]);

  useEffect(() => {
    try {
      sellerPlanBrowserForgetStoredSignature(host, sessionStorage);
    } catch {
      /* ignore */
    }
    let cancelled = false;
    void (async () => {
      try {
        let storedProof: string | null = null;
        try {
          storedProof = sellerPlanBrowserReadProof(host, sessionStorage);
        } catch {
          storedProof = null;
        }
        if (cancelled) return;
        if (storedProof) setToken(storedProof);
        const res = await fetch(sellerPlanGrantStatusUrl(host), {
          method: "GET",
          headers: sellerPlanGrantStatusHeaders(storedProof),
        });
        const json = (await res.json().catch(() => ({}))) as SellerPlanGrantStatusBody;
        if (cancelled || hostRef.current !== host) return;
        if (sellerPlanProofReissueRequired(res, json)) {
          setProofReissueRequired(true);
          setStatusUnknown(false);
          setMessage(
            "This host was proven before vet402 stored proof tokens. Issue a new token, replace the file at well-known, and confirm again before paying.",
          );
          return;
        }
        if (!sellerPlanGrantStatusKnown(res, json)) {
          if (storedProof) {
            setStatusUnknown(true);
            setMessage(SELLER_PLAN_STATUS_UNKNOWN_MESSAGE);
          }
          const next = sellerPlanBrowserPhaseFromHostState({
            storedProof,
            proofAccepted: false,
            active: false,
          });
          setPhase(next);
          return;
        }
        setStatusUnknown(false);
        const proofAccepted = true;
        const next = sellerPlanBrowserPhaseFromHostState({
          storedProof,
          proofAccepted,
          active: json.active === true,
        });
        setPhase(next);
        if (next === "paid") {
          setMessage(sellerPlanGrantAlreadyActiveMessage());
        }
        if (next === "proven") {
          const quoteRes = await fetch(`/api/v1/billing/seller-plan?host=${encodeURIComponent(host)}`, { method: "POST" });
          const quoteBody = (await quoteRes.json().catch(() => ({}))) as SellerPlan402Body & { error?: string };
          if (cancelled || hostRef.current !== host) return;
          if (quoteRes.status === 402) {
            const atomic = amountAtomicFromSellerPlan402(quoteBody);
            if (atomic) setQuotedAtomic(atomic);
          }
        }
      } catch {
        if (!cancelled && hostRef.current === host) {
          let storedProof: string | null = null;
          try {
            storedProof = sellerPlanBrowserReadProof(host, sessionStorage);
          } catch {
            storedProof = null;
          }
          if (storedProof) {
            setStatusUnknown(true);
            setMessage(SELLER_PLAN_STATUS_UNKNOWN_MESSAGE);
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [host]);

  // Follow an account change made in the wallet, so the page never asks an account the person has left.
  const connected = account !== null;
  useEffect(() => {
    if (!provider || !connected) return;
    return ethWatch(provider, { onAccount: setAccount });
  }, [connected, provider, setAccount]);

  // A held signature keeps its own message. It belongs to a payment that may already have gone through.
  const clearWalletMessage = useCallback(() => {
    if (!signatureHeld && !statusUnknown && !proofReissueRequired && phase !== "paid") setMessage(null);
  }, [phase, proofReissueRequired, signatureHeld, statusUnknown]);

  const pickAnother = useCallback(async () => {
    if (!provider) return;
    setBusy(true);
    try {
      const other = await ethPickOtherAccount(provider);
      if (other.kind === "picked") {
        setAccount(other.account);
        setWalletNote(null);
        clearWalletMessage();
      } else if (other.kind === "pending") {
        setWalletNote("The wallet already has a request open. Open the wallet and finish it.");
      } else if (other.kind === "unsupported") {
        setWalletNote("This wallet has no account picker for sites. Change the account in the wallet and this page follows.");
      }
    } finally {
      setBusy(false);
    }
  }, [clearWalletMessage, provider, setAccount]);

  const connect = useCallback(
    async (chosen?: BrowserWallet) => {
      const found = find();
      const target = chosen ?? wallet ?? (found.length === 1 ? found[0]! : null);
      if (!target) {
        if (found.length === 0) setWalletNote("No browser wallet was found on this page. Open this page in a browser that has a wallet such as MetaMask.");
        return;
      }
      pick(target);
      setBusy(true);
      try {
        setAccount(await ethRequestAccounts(target.provider));
        setWalletNote(null);
        clearWalletMessage();
      } catch (error) {
        setWalletNote(sellerPlanConnectErrorMessage(error));
      } finally {
        setBusy(false);
      }
    },
    [clearWalletMessage, find, pick, setAccount, wallet],
  );

  /** Back to the list of wallets. */
  const pickAnotherWallet = useCallback(() => {
    pick(null);
    setAccount(null);
    setWalletNote(null);
    clearWalletMessage();
  }, [clearWalletMessage, pick, setAccount]);

  const issueProof = useCallback(async () => {
    if (!sellerPlanBrowserMayIssueProof(phase)) return;
    const startedHost = host;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(sellerPlanProofUrl(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ host: startedHost }),
      });
      const json = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
      if (hostRef.current !== startedHost) return;
      if (!res.ok) {
        setMessage(json.error ?? "proof_issue_failed");
        return;
      }
      if (typeof json.token !== "string") {
        setMessage("proof_issue_failed");
        return;
      }
      setToken(json.token);
      try {
        sellerPlanBrowserRememberProof(startedHost, json.token, sessionStorage);
      } catch {
        /* ignore */
      }
      setPhase((p) => sellerPlanBrowserPhaseAfterHostAsync(startedHost, hostRef.current, p, "issue_proof"));
      funnelEvent("proofIssued", startedHost);
    } catch {
      if (hostRef.current === startedHost) setMessage("Could not issue the proof token.");
    } finally {
      setBusy(false);
    }
  }, [host, phase]);

  const loadQuote = useCallback(async (): Promise<(SellerPlan402Body & { x402Version?: number; resource?: unknown }) | null> => {
    const startedHost = host;
    const res = await fetch(`/api/v1/billing/seller-plan?host=${encodeURIComponent(startedHost)}`, { method: "POST" });
    const body = (await res.json().catch(() => ({}))) as SellerPlan402Body & { x402Version?: number; resource?: unknown; error?: string };
    if (hostRef.current !== startedHost) return null;
    if (res.status === 403 && body.error === "host_not_proven") {
      setMessage(SELLER_PLAN_HOST_NOT_PROVEN_MESSAGE);
      return null;
    }
    if (res.status !== 402) {
      setMessage(sellerPlanQuoteErrorMessage(body.error));
      return null;
    }
    const atomic = amountAtomicFromSellerPlan402(body);
    if (!atomic) {
      setMessage(sellerPlanQuoteErrorMessage(undefined));
      return null;
    }
    setQuotedAtomic(atomic);
    return body;
  }, [host]);

  const confirmProof = useCallback(async () => {
    if (!sellerPlanBrowserMayConfirmProof(phase, Boolean(token))) return;
    const startedHost = host;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(sellerPlanProofConfirmUrl(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ host: startedHost }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (hostRef.current !== startedHost) return;
      if (!res.ok) {
        setMessage(sellerPlanProofConfirmErrorMessage(json.error));
        return;
      }
      setPhase((p) => sellerPlanBrowserPhaseAfterHostAsync(startedHost, hostRef.current, p, "confirm_proof"));
      funnelEvent("proofConfirmed", startedHost);
      const statusRes = await fetch(sellerPlanGrantStatusUrl(startedHost), {
        method: "GET",
        headers: sellerPlanGrantStatusHeaders(token),
      });
      const status = (await statusRes.json().catch(() => ({}))) as SellerPlanGrantStatusBody;
      if (hostRef.current !== startedHost) return;
      if (sellerPlanProofReissueRequired(statusRes, status)) {
        setProofReissueRequired(true);
        setStatusUnknown(false);
        setMessage(
          "This host was proven before vet402 stored proof tokens. Issue a new token, replace the file at well-known, and confirm again before paying.",
        );
        return;
      }
      if (!sellerPlanGrantStatusKnown(statusRes, status)) {
        setStatusUnknown(true);
        setMessage(SELLER_PLAN_STATUS_UNKNOWN_MESSAGE);
        return;
      }
      setStatusUnknown(false);
      setProofReissueRequired(false);
      if (status.active === true) {
        setPhase((p) => sellerPlanBrowserPhaseAfterHostAsync(startedHost, hostRef.current, p, "pay_settled"));
        setMessage(sellerPlanGrantAlreadyActiveMessage());
        return;
      }
      await loadQuote();
    } catch {
      if (hostRef.current === startedHost) {
        setStatusUnknown(true);
        setMessage(SELLER_PLAN_STATUS_UNKNOWN_MESSAGE);
      }
    } finally {
      setBusy(false);
    }
  }, [host, loadQuote, phase, token]);

  const checkStatus = useCallback(async () => {
    const startedHost = host;
    setBusy(true);
    try {
      const statusRes = await fetch(sellerPlanGrantStatusUrl(startedHost), {
        method: "GET",
        headers: sellerPlanGrantStatusHeaders(token),
      });
      const status = (await statusRes.json().catch(() => ({}))) as SellerPlanGrantStatusBody;
      if (hostRef.current !== startedHost) return;
      if (sellerPlanProofReissueRequired(statusRes, status)) {
        setProofReissueRequired(true);
        setStatusUnknown(false);
        setMessage(
          "This host was proven before vet402 stored proof tokens. Issue a new token, replace the file at well-known, and confirm again before paying.",
        );
        return;
      }
      if (!sellerPlanGrantStatusKnown(statusRes, status)) {
        setStatusUnknown(true);
        setMessage(SELLER_PLAN_STATUS_UNKNOWN_MESSAGE);
        return;
      }
      setStatusUnknown(false);
      setProofReissueRequired(false);
      if (status.active === true) {
        setSignatureHeld(false);
        setHeldPaymentHeader(null);
        setPhase((p) => sellerPlanBrowserPhaseAfterHostAsync(startedHost, hostRef.current, p, "pay_settled"));
        setMessage(sellerPlanGrantAlreadyActiveMessage());
      }
    } catch {
      if (hostRef.current === startedHost) {
        setStatusUnknown(true);
        setMessage(SELLER_PLAN_STATUS_UNKNOWN_MESSAGE);
      }
    } finally {
      setBusy(false);
    }
  }, [host, token]);

  const pay = useCallback(async () => {
    if (!mayRequestPaymentSignature(phase) || !account || !quotedAtomic || busy || payInFlight.current || statusUnknown || signatureHeld || proofReissueRequired) return;
    const startedHost = host;
    const eth = provider;
    if (!eth) return;
    payInFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      // Ask the wallet to move to Base itself. The user approves the switch in the wallet. Telling the user to find the
      // per-site network setting lost the owner on 2026-12-22.
      const chainId = await ethSwitchChain(eth, BASE_CHAIN_ID);
      const gate = baseChainGateMessage(chainId);
      if (gate) {
        setMessage(gate);
        return;
      }
      // A wallet that cannot read code here is not stopped. The server still checks the signature before it charges.
      const code = await eth.request({ method: "eth_getCode", params: [account, "latest"] }).catch(() => null);
      if (sellerPlanCodeIsContractWallet(code)) {
        setMessage(SELLER_PLAN_CONTRACT_WALLET_MESSAGE);
        return;
      }
      const result = await runSellerPlanBrowserPay({
        host: startedHost,
        account,
        phase,
        displayAtomic: quotedAtomic,
        proofToken: token,
        eth,
        // The switch window and the server reads take time. The person may have changed the account meanwhile.
        stopBeforeSigning: () => (accountRef.current === account ? null : SELLER_PLAN_ACCOUNT_CHANGED_MESSAGE),
      });
      if (hostRef.current !== startedHost) return;
      if (result.kind === "active") {
        setPhase((p) => sellerPlanBrowserPhaseAfterHostAsync(startedHost, hostRef.current, p, "pay_settled"));
        setMessage(result.message);
        return;
      }
      if (sellerPlanBrowserPayHoldsSignature(result)) {
        setSignatureHeld(true);
        setHeldPaymentHeader(result.paymentHeader);
        setMessage(result.message);
        return;
      }
      if (result.kind === "error") {
        if (result.message === SELLER_PLAN_STATUS_UNKNOWN_MESSAGE) setStatusUnknown(true);
        setMessage(result.message);
        return;
      }
      funnelEvent("paid", startedHost);
      setPhase((p) => sellerPlanBrowserPhaseAfterHostAsync(startedHost, hostRef.current, p, "pay_settled"));
      setMessage(sellerPlanBrowserPayResultMessage(result.body));
    } catch (error) {
      if (hostRef.current === startedHost) setMessage(sellerPlanWalletErrorMessage(error));
    } finally {
      payInFlight.current = false;
      setBusy(false);
    }
  }, [account, busy, host, phase, proofReissueRequired, provider, quotedAtomic, signatureHeld, statusUnknown, token]);

  const resendPayment = useCallback(async () => {
    if (!heldPaymentHeader || busy || payInFlight.current) return;
    const startedHost = host;
    payInFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const result = await runSellerPlanBrowserResendPayment({
        host: startedHost,
        paymentHeader: heldPaymentHeader,
      });
      if (hostRef.current !== startedHost) return;
      if (result.kind === "active") {
        setSignatureHeld(false);
        setHeldPaymentHeader(null);
        setPhase((p) => sellerPlanBrowserPhaseAfterHostAsync(startedHost, hostRef.current, p, "pay_settled"));
        setMessage(result.message);
        return;
      }
      if (sellerPlanBrowserPayHoldsSignature(result)) {
        setHeldPaymentHeader(result.paymentHeader);
        setMessage(result.message);
        return;
      }
      if (result.kind === "error") {
        setSignatureHeld(false);
        setHeldPaymentHeader(null);
        setMessage(result.message);
        return;
      }
      funnelEvent("paid", startedHost);
      setSignatureHeld(false);
      setHeldPaymentHeader(null);
      setPhase((p) => sellerPlanBrowserPhaseAfterHostAsync(startedHost, hostRef.current, p, "pay_settled"));
      setMessage(sellerPlanBrowserPayResultMessage(result.body));
    } catch {
      if (hostRef.current === startedHost) setMessage("Payment resend failed.");
    } finally {
      payInFlight.current = false;
      setBusy(false);
    }
  }, [busy, heldPaymentHeader, host]);

  const wellKnown = sellerPlanWellKnownDisplay(host);
  const priceLine = quotedAtomic ? priceLabelFromAtomic(quotedAtomic) : null;
  const mayIssue = sellerPlanBrowserMayIssueProof(phase);
  const mayConfirm = sellerPlanBrowserMayConfirmProof(phase, Boolean(token));

  return (
    <div className="mt-4 space-y-4 text-[0.9375rem] text-brand">
      <p className="doc-p">
        On this page vet402 walks through proof and payment for {host}. vet402 never sees the wallet private key.
      </p>
      {!account && wallets.length > 1 ? (
        <div className="flex flex-col items-start gap-2">
          <p className="doc-p">This browser has more than one wallet. Pick the one to pay with.</p>
          {wallets.map((w) => (
            <button key={w.id} type="button" className={buttonClass({ className: "max-w-full break-all" })} disabled={busy} onClick={() => void connect(w)}>
              Connect {w.name}
            </button>
          ))}
        </div>
      ) : !account ? (
        <button type="button" className={buttonClass()} disabled={busy} onClick={() => void connect()}>
          Connect wallet
        </button>
      ) : (
        <div className="space-y-2">
          <p className="break-all text-sm">Connected: {account}</p>
          <button type="button" className={buttonClass({ variant: "secondary", size: "sm" })} disabled={busy} onClick={() => void pickAnother()}>
            Use another account
          </button>
          {wallets.length > 1 ? (
            <>
              <button type="button" className={`${buttonClass({ variant: "secondary", size: "sm" })} ml-2`} disabled={busy} onClick={pickAnotherWallet}>
                Use another wallet
              </button>
              {wallet ? <p className="break-all text-sm">Wallet: {wallet.name}</p> : null}
            </>
          ) : null}
        </div>
      )}
      {walletNote ? (
        <p className="doc-note" role="alert">
          {walletNote}
        </p>
      ) : null}
      <ol className="list-decimal space-y-3 pl-5">
        <li>
          {mayIssue ? (
            <button type="button" className={buttonClass()} disabled={busy} onClick={() => void issueProof()}>
              Issue proof token
            </button>
          ) : phase === "paid" ? (
            <p className="text-sm text-brand-deep">Proof step complete for this payment.</p>
          ) : phase === "proven" ? (
            <p className="text-sm text-brand-deep">Proof confirmed.</p>
          ) : (
            <p className="text-sm text-brand-deep">Proof token issued. Confirm it in step 2 before paying.</p>
          )}
          {token ? (
            <div className="mt-2 rounded border border-brand-deep bg-brand-parchment/40 p-3">
              <p className="text-sm font-medium text-brand-deep">Copy this token to your host:</p>
              <code className="mt-2 block break-all text-xs">{token}</code>
              <p className="mt-2 text-sm">
                Place it alone at <code>{wellKnown}</code>
              </p>
            </div>
          ) : null}
        </li>
        <li>
          {mayConfirm ? (
            <button type="button" className={buttonClass()} disabled={busy} onClick={() => void confirmProof()}>
              Confirm proof
            </button>
          ) : phase === "paid" ? (
            <p className="text-sm text-brand-deep">Proof confirmed for this payment.</p>
          ) : phase === "proven" ? (
            <p className="text-sm text-brand-deep">Proof confirmed. Continue to payment in step 3.</p>
          ) : (
            <p className="text-sm text-brand-deep">Issue a proof token before confirming.</p>
          )}
        </li>
        <li>
          {phase === "paid" ? (
            <div className="space-y-2 text-sm text-brand-deep">
              <p>This seller plan is recorded for this host. vet402 does not ask for another payment signature while the grant is active.</p>
              <p>
                <Link href={`/sellers/${encodeURIComponent(host)}`} prefetch={false} className="underline">
                  Open this host&apos;s seller page
                </Link>
              </p>
            </div>
          ) : signatureHeld ? (
            <>
              <p className="text-sm text-brand-deep">vet402 does not ask for another payment signature until the seller plan status is confirmed.</p>
              <button type="button" className={buttonClass()} disabled={busy} onClick={() => void checkStatus()}>
                Check status
              </button>
              {heldPaymentHeader ? (
                <button type="button" className={`${buttonClass()} mt-2`} disabled={busy} onClick={() => void resendPayment()}>
                  Resend same payment
                </button>
              ) : null}
            </>
          ) : proofReissueRequired ? (
            <p className="text-sm text-brand-deep">
              Issue a new proof token in step 1, replace the file at <code>{wellKnown}</code>, then confirm in step 2 before vet402 asks for a payment signature.
            </p>
          ) : mayRequestPaymentSignature(phase) ? (
            <>
              {priceLine ? (
                <p className="mb-2">
                  Price for 30 days on Base: <strong>{priceLine}</strong>
                </p>
              ) : null}
              <p className="mb-2 text-sm">
                By paying you agree to the{" "}
                <Link href="/legal/terms" className="doc-link">
                  Terms
                </Link>
                . Price, start date and refunds are on the{" "}
                <Link href="/legal/notice#commercial-transactions" className="doc-link">
                  Legal Notice
                </Link>
                .
              </p>
              <button type="button" className={buttonClass()} disabled={busy || !account || !quotedAtomic || statusUnknown || signatureHeld || proofReissueRequired} onClick={() => void pay()}>
                Sign payment on Base
              </button>
            </>
          ) : (
            <p className="text-sm text-brand-deep">Confirm the proof before vet402 asks for a payment signature.</p>
          )}
        </li>
      </ol>
      {message ? (
        <p className="doc-note" role="status">
          {message}
        </p>
      ) : null}
    </div>
  );
}
