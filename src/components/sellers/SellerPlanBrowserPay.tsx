"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/Button";
import { sendSiteEvent } from "@/lib/analytics";
import {
  SELLER_PLAN_FUNNEL_EVENTS,
  amountAtomicFromSellerPlan402,
  baseChainGateMessage,
  mayRequestPaymentSignature,
  priceLabelFromAtomic,
  runSellerPlanBrowserPay,
  sellerPlanBrowserForgetStoredSignature,
  sellerPlanBrowserMayConfirmProof,
  sellerPlanBrowserMayIssueProof,
  sellerPlanBrowserPhaseFromHostState,
  sellerPlanBrowserReadProof,
  sellerPlanBrowserRememberProof,
  sellerPlanGrantStatusHeaders,
  sellerPlanGrantStatusUrl,
  sellerPlanProofConfirmUrl,
  sellerPlanProofUrl,
  sellerPlanWellKnownDisplay,
  transitionSellerPlanBrowserPhase,
  type SellerPlan402Body,
  type SellerPlanBrowserPhase,
  type SellerPlanGrantStatusBody,
} from "@/lib/billing/seller-plan-browser";
import { browserEthProvider, ethChainId, ethRequestAccounts } from "@/lib/wallet/eip1193";

const PATH = "/sellers/plan";

type Props = { host: string };

function funnelEvent(step: keyof typeof SELLER_PLAN_FUNNEL_EVENTS, host: string): void {
  sendSiteEvent({ e: SELLER_PLAN_FUNNEL_EVENTS[step], p: PATH, r: host });
}

export default function SellerPlanBrowserPay({ host }: Props) {
  const [account, setAccount] = useState<string | null>(null);
  const [phase, setPhase] = useState<SellerPlanBrowserPhase>("idle");
  const [token, setToken] = useState<string | null>(null);
  const [quotedAtomic, setQuotedAtomic] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const payInFlight = useRef(false);

  useEffect(() => {
    setPhase("idle");
    setToken(null);
    setQuotedAtomic(null);
    setMessage(null);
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
        if (cancelled) return;
        const proofAccepted = res.ok && typeof json.active === "boolean";
        const next = sellerPlanBrowserPhaseFromHostState({
          storedProof,
          proofAccepted,
          active: json.active === true,
        });
        setPhase(next);
        if (next === "paid" && typeof json.period_end === "string" && json.period_end) {
          setMessage(`This seller plan is active until ${json.period_end}.`);
        }
        if (next === "proven") {
          const quoteRes = await fetch(`/api/v1/billing/seller-plan?host=${encodeURIComponent(host)}`, { method: "POST" });
          const quoteBody = (await quoteRes.json().catch(() => ({}))) as SellerPlan402Body & { error?: string };
          if (cancelled) return;
          if (quoteRes.status === 402) {
            const atomic = amountAtomicFromSellerPlan402(quoteBody);
            if (atomic) setQuotedAtomic(atomic);
          }
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [host]);

  const connect = useCallback(async () => {
    const eth = browserEthProvider();
    if (!eth) {
      setMessage("No browser wallet found (EIP-1193).");
      return;
    }
    setBusy(true);
    try {
      setAccount(await ethRequestAccounts(eth));
      setMessage(null);
    } catch {
      setMessage("Wallet connection was rejected.");
    } finally {
      setBusy(false);
    }
  }, []);

  const issueProof = useCallback(async () => {
    if (!sellerPlanBrowserMayIssueProof(phase)) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(sellerPlanProofUrl(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ host }),
      });
      const json = (await res.json().catch(() => ({}))) as { token?: string; error?: string };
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
        sellerPlanBrowserRememberProof(host, json.token, sessionStorage);
      } catch {
        /* ignore */
      }
      setPhase((p) => transitionSellerPlanBrowserPhase(p, "issue_proof"));
      funnelEvent("proofIssued", host);
    } catch {
      setMessage("Could not issue the proof token.");
    } finally {
      setBusy(false);
    }
  }, [host, phase]);

  const loadQuote = useCallback(async (): Promise<(SellerPlan402Body & { x402Version?: number; resource?: unknown }) | null> => {
    const res = await fetch(`/api/v1/billing/seller-plan?host=${encodeURIComponent(host)}`, { method: "POST" });
    const body = (await res.json().catch(() => ({}))) as SellerPlan402Body & { x402Version?: number; resource?: unknown; error?: string };
    if (res.status === 403 && body.error === "host_not_proven") {
      setMessage("host_not_proven");
      return null;
    }
    if (res.status !== 402) {
      setMessage(body.error ?? "quote_failed");
      return null;
    }
    const atomic = amountAtomicFromSellerPlan402(body);
    if (!atomic) {
      setMessage("quote_failed");
      return null;
    }
    setQuotedAtomic(atomic);
    return body;
  }, [host]);

  const confirmProof = useCallback(async () => {
    if (!sellerPlanBrowserMayConfirmProof(phase, Boolean(token))) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch(sellerPlanProofConfirmUrl(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ host }),
      });
      const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setMessage(json.error ?? "host_not_proven");
        return;
      }
      setPhase((p) => transitionSellerPlanBrowserPhase(p, "confirm_proof"));
      funnelEvent("proofConfirmed", host);
      const statusRes = await fetch(sellerPlanGrantStatusUrl(host), {
        method: "GET",
        headers: sellerPlanGrantStatusHeaders(token),
      });
      const status = (await statusRes.json().catch(() => ({}))) as SellerPlanGrantStatusBody;
      if (statusRes.ok && status.active === true && typeof status.period_end === "string" && status.period_end) {
        setPhase((p) => transitionSellerPlanBrowserPhase(p, "pay_settled"));
        setMessage(`This seller plan is active until ${status.period_end}.`);
        return;
      }
      await loadQuote();
    } catch {
      setMessage("Could not confirm the proof.");
    } finally {
      setBusy(false);
    }
  }, [host, loadQuote, phase, token]);

  const pay = useCallback(async () => {
    if (!mayRequestPaymentSignature(phase) || !account || !quotedAtomic || busy || payInFlight.current) return;
    const eth = browserEthProvider();
    if (!eth) {
      setMessage("No browser wallet found (EIP-1193).");
      return;
    }
    payInFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const chainId = await ethChainId(eth);
      const gate = baseChainGateMessage(chainId);
      if (gate) {
        setMessage(gate);
        return;
      }
      const result = await runSellerPlanBrowserPay({
        host,
        account,
        phase,
        displayAtomic: quotedAtomic,
        proofToken: token,
        eth,
      });
      if (result.kind === "active") {
        setPhase((p) => transitionSellerPlanBrowserPhase(p, "pay_settled"));
        setMessage(result.message);
        return;
      }
      if (result.kind === "error") {
        setMessage(result.message);
        return;
      }
      funnelEvent("paid", host);
      setPhase((p) => transitionSellerPlanBrowserPhase(p, "pay_settled"));
      setMessage("Payment received. The seller plan activates when settlement finishes on Base.");
    } catch {
      setMessage("Signing or payment failed.");
    } finally {
      payInFlight.current = false;
      setBusy(false);
    }
  }, [account, busy, host, phase, quotedAtomic, token]);

  const wellKnown = sellerPlanWellKnownDisplay(host);
  const priceLine = quotedAtomic ? priceLabelFromAtomic(quotedAtomic) : null;
  const mayIssue = sellerPlanBrowserMayIssueProof(phase);
  const mayConfirm = sellerPlanBrowserMayConfirmProof(phase, Boolean(token));

  return (
    <div className="mt-4 space-y-4 text-[0.9375rem] text-brand">
      <p className="doc-p">
        On this page vet402 walks through proof and payment for {host}. vet402 never sees the wallet private key.
      </p>
      {!account ? (
        <button type="button" className={buttonClass()} disabled={busy} onClick={() => void connect()}>
          Connect wallet
        </button>
      ) : (
        <p className="text-sm">Connected: {account}</p>
      )}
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
            <p className="text-sm text-brand-deep">This seller plan is recorded for this host. vet402 does not ask for another payment signature while the grant is active.</p>
          ) : mayRequestPaymentSignature(phase) ? (
            <>
              {priceLine ? (
                <p className="mb-2">
                  Price for 30 days on Base: <strong>{priceLine}</strong>
                </p>
              ) : null}
              <button type="button" className={buttonClass()} disabled={busy || !account || !quotedAtomic} onClick={() => void pay()}>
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
