"use client";

import { useEffect, useState } from "react";
import { BILLING_PLANS, PREPAID_PACKS, prepaidPackPriceLabel, type PrepaidPackId } from "@/lib/billing/plans";
import { dashboardFetch } from "@/lib/dashboard/client";
import { dashboardErrorMessage } from "@/lib/dashboard/errors";
import { buttonClass } from "@/components/ui/Button";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/support";
import { track } from "@/lib/analytics";

type BillingInfo = {
  plan: string;
  email: string | null;
  stripeConfigured: boolean;
  billingHealth: "ok" | "past_due" | "canceled" | null;
  canChangePlan: boolean;
  plans: Record<
    string,
    { name: string; monthlyLimit: number; monthlyUsd: number; priceLabel: string }
  >;
  prepaid: {
    enabled: boolean;
    remaining: number;
    nextExpiry: string | null;
  };
};

type PaidPlanId = "pro" | "scale";

export default function DashboardBillingPage() {
  const [info, setInfo] = useState<BillingInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [checkoutParams] = useState(() => {
    if (typeof window === "undefined") return { checkout: null as string | null, kind: null as string | null };
    const q = new URLSearchParams(window.location.search);
    return { checkout: q.get("checkout"), kind: q.get("kind") };
  });
  const checkoutStatus = checkoutParams.checkout;
  const checkoutKind = checkoutParams.kind;
  const [subscriptionPending, setSubscriptionPending] = useState(false);
  const [prepaidPending, setPrepaidPending] = useState(false);
  const [prepaidBaseline, setPrepaidBaseline] = useState<number | null>(null);
  const [planChanged, setPlanChanged] = useState(false);
  // 2026-09-29 (特商法 12 条の 6): 申込みの最終確認。Upgrade はこの確認を開くだけで、
  // Stripe へ進む（または既存の契約を変える）のは確認の中のボタンだけ。
  const [confirming, setConfirming] = useState<PaidPlanId | null>(null);

  useEffect(() => {
    track("billing_view");
    dashboardFetch<BillingInfo>("/api/billing/checkout")
      .then(setInfo)
      .catch((err) => setError(err instanceof Error ? err.message : "load_failed"));
  }, []);

  useEffect(() => {
    if (checkoutStatus !== "success") return;
    const subscriptionReturn = checkoutKind !== "prepaid";
    if (!subscriptionReturn) return;
    let cancelled = false;
    let tries = 0;
    const maxTries = 24;
    const tick = () => {
      if (cancelled || tries >= maxTries) {
        if (!cancelled && tries >= maxTries) setSubscriptionPending(true);
        return;
      }
      tries++;
      dashboardFetch<BillingInfo>("/api/billing/checkout")
        .then((data) => {
          if (cancelled) return;
          setInfo(data);
          if (data.plan !== "free") {
            setSubscriptionPending(false);
            return;
          }
          window.setTimeout(tick, 5_000);
        })
        .catch(() => {
          if (!cancelled) window.setTimeout(tick, 5_000);
        });
    };
    window.setTimeout(tick, 2_000);
    return () => {
      cancelled = true;
    };
  }, [checkoutStatus, checkoutKind]);

  useEffect(() => {
    if (checkoutStatus !== "success" || checkoutKind !== "prepaid") return;
    if (!info?.prepaid.enabled) return;
    setPrepaidBaseline((b) => (b === null ? info.prepaid.remaining : b));
  }, [checkoutStatus, checkoutKind, info?.prepaid.enabled, info?.prepaid.remaining]);

  useEffect(() => {
    if (checkoutStatus !== "success" || checkoutKind !== "prepaid") return;
    if (!info?.prepaid.enabled || prepaidBaseline === null) return;
    const baseline = prepaidBaseline;
    let cancelled = false;
    let tries = 0;
    const maxTries = 24;
    const tick = () => {
      if (cancelled || tries >= maxTries) {
        if (!cancelled && tries >= maxTries) setPrepaidPending(true);
        return;
      }
      tries++;
      dashboardFetch<BillingInfo>("/api/billing/checkout")
        .then((data) => {
          if (cancelled) return;
          setInfo(data);
          if (data.prepaid.remaining > baseline) {
            setPrepaidPending(false);
            return;
          }
          window.setTimeout(tick, 5_000);
        })
        .catch(() => {
          if (!cancelled) window.setTimeout(tick, 5_000);
        });
    };
    window.setTimeout(tick, 2_000);
    return () => {
      cancelled = true;
    };
  }, [checkoutStatus, checkoutKind, info?.prepaid.enabled, prepaidBaseline]);

  async function upgrade(plan: PaidPlanId) {
    setLoading(plan);
    setError(null);
    setPlanChanged(false);
    try {
      const data = await dashboardFetch<{ url?: string; updated?: boolean }>(
        "/api/billing/checkout",
        {
          method: "POST",
          body: JSON.stringify({ plan }),
        },
      );

      if (data.url) {
        // No existing subscription — Stripe Checkout will collect payment.
        globalThis.location.assign(data.url);
        return;
      }

      // Existing subscription was changed in place (no redirect needed).
      setPlanChanged(true);
      setConfirming(null);
      setLoading(null);
      dashboardFetch<BillingInfo>("/api/billing/checkout").then(setInfo).catch(() => {});
    } catch (err) {
      const code = err instanceof Error ? err.message : "checkout_failed";
      setError(code);
      setLoading(null);
    }
  }

  async function buyPack(pack: PrepaidPackId) {
    setLoading(pack);
    setError(null);
    try {
      const data = await dashboardFetch<{ url: string }>("/api/billing/prepaid", {
        method: "POST",
        body: JSON.stringify({ pack }),
      });
      globalThis.location.assign(data.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "checkout_failed");
      setLoading(null);
    }
  }

  async function openPortal() {
    setLoading("portal");
    setError(null);
    try {
      const data = await dashboardFetch<{ url: string }>(
        "/api/billing/checkout?action=portal",
      );
      globalThis.location.assign(data.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "portal_failed");
      setLoading(null);
    }
  }

  if (!info) {
    if (error) {
      return (
        <p role="alert" aria-live="assertive" className="text-[0.8125rem] text-red-700">
          {dashboardErrorMessage(error)}
        </p>
      );
    }
    return <p className="text-[0.8125rem] text-zinc-700">Loading billing...</p>;
  }

  return (
    <div className="space-y-8">
      <div>
        <h2 className="dash-title">Billing</h2>
        <p className="dash-lede">
          Quota is shared across every key on this account. Free is {BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US")} lookups a month.
          Upgrading agrees to the{" "}
          <a className="underline" href="/legal/terms#paid-subscriptions">
            Terms of Service
          </a>
          , including paid subscriptions (section 16). No refunds for unused lookups. Cancel from
          Manage subscription; the account returns to Free at period end. Billing questions:{" "}
          <a className="underline" href={SUPPORT_MAILTO}>
            {SUPPORT_EMAIL}
          </a>
          .
        </p>
      </div>

      {checkoutStatus === "success" &&
        checkoutKind === "prepaid" &&
        info.prepaid.enabled &&
        prepaidBaseline !== null &&
        info.prepaid.remaining > prepaidBaseline && (
          <p className="dash-alert dash-alert-ok">
            Payment received. Your prepaid lookups appear below in a moment.
          </p>
        )}

      {checkoutStatus === "success" &&
        checkoutKind === "prepaid" &&
        info.prepaid.enabled &&
        prepaidBaseline !== null &&
        info.prepaid.remaining <= prepaidBaseline &&
        !prepaidPending && (
          <p className="dash-alert dash-alert-ok">
            Payment received. Your prepaid lookups appear below in a moment.
          </p>
        )}

      {checkoutStatus === "success" &&
        checkoutKind === "prepaid" &&
        info.prepaid.enabled &&
        prepaidBaseline !== null &&
        info.prepaid.remaining <= prepaidBaseline && (
          <p className="dash-alert dash-alert-muted">
            {prepaidPending
              ? `The payment is still being recorded. Reload this page in a few minutes. You will not need to pay again. Billing questions: ${SUPPORT_EMAIL}.`
              : "Waiting for Stripe to confirm the purchase. Prepaid balance updates here when credits land."}
          </p>
        )}

      {checkoutStatus === "success" && checkoutKind !== "prepaid" && info.plan !== "free" && (
        <p className="dash-alert dash-alert-ok">Your plan is active.</p>
      )}

      {checkoutStatus === "success" && checkoutKind !== "prepaid" && info.plan === "free" && !subscriptionPending && (
        <p className="dash-alert dash-alert-ok">
          Payment received. Your plan updates here in a moment.
        </p>
      )}

      {checkoutStatus === "success" && checkoutKind !== "prepaid" && info.plan === "free" && (
        <p className="dash-alert dash-alert-muted">
          {subscriptionPending
            ? `The payment is still being recorded. Reload this page in a few minutes. You will not need to pay again. Billing questions: ${SUPPORT_EMAIL}.`
            : "Waiting for Stripe to confirm the subscription. Upgrade buttons stay hidden until the plan updates."}
        </p>
      )}

      {checkoutStatus === "cancelled" && (
        <p className="dash-alert dash-alert-muted">
          Checkout cancelled. No charge was made. You are still on {info.plan}.
        </p>
      )}

      {(!info.canChangePlan || info.billingHealth === "past_due") && (
        <p className="dash-alert dash-alert-error">
          {info.billingHealth === "past_due"
            ? "Payment failed. Your current plan stays until Stripe finishes retrying. Update the card via Manage subscription."
            : "This subscription cannot be changed here. Update the card or complete payment via Manage subscription."}
        </p>
      )}

      {planChanged && (
        <p className="dash-alert dash-alert-ok">
          Plan updated. Stripe may prorate the difference on the next invoice.
        </p>
      )}

      {error && (
        <p role="alert" aria-live="assertive" className="dash-alert dash-alert-error">
          {dashboardErrorMessage(error)}
        </p>
      )}

      <div className="dash-card">
        <p className="dash-caption">Current plan</p>
        <p className="mt-2 font-[family-name:var(--font-display)] text-[1.75rem] font-semibold capitalize tracking-tight">
          {info.plan}
        </p>
        {info.email && <p className="mt-1 text-[0.8125rem] text-zinc-600">{info.email}</p>}
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        {(["free", "pro", "scale"] as const).map((planId) => {
          const plan = info.plans[planId];
          const isCurrent = info.plan === planId;
          return (
            <div
              key={planId}
              className={`dash-card ${isCurrent ? "border-zinc-900 bg-zinc-50" : ""}`}
            >
              <p className="font-semibold text-zinc-900">{plan.name}</p>
              <p className="mt-2 font-[family-name:var(--font-display)] text-[1.75rem] font-semibold tracking-tight">
                {plan.priceLabel}
              </p>
              <p className="mt-2 text-[0.8125rem] text-zinc-600">
                {plan.monthlyLimit.toLocaleString()} lookups / month
              </p>
              {planId !== "free" &&
                info.stripeConfigured &&
                !isCurrent &&
                info.canChangePlan &&
                !(checkoutStatus === "success" && checkoutKind !== "prepaid" && info.plan === "free") && (
                <button
                  type="button"
                  disabled={loading !== null}
                  aria-expanded={confirming === planId}
                  aria-controls="order-confirmation"
                  onClick={() => {
                    setError(null);
                    setConfirming(planId);
                  }}
                  className={buttonClass({ className: "mt-4 w-full" })}
                >
                  {`Upgrade to ${plan.name}`}
                </button>
              )}
              {isCurrent && (
                <p className="mt-4 text-xs font-medium uppercase tracking-wide text-zinc-600">
                  Current
                </p>
              )}
            </div>
          );
        })}
      </div>

      {confirming && info.stripeConfigured && info.canChangePlan && (
        <OrderConfirmation
          plan={info.plans[confirming]}
          planId={confirming}
          changeInPlace={info.plan !== "free"}
          busy={loading !== null}
          loadingThis={loading === confirming}
          onConfirm={() => upgrade(confirming)}
          onBack={() => setConfirming(null)}
        />
      )}

      {(info.stripeConfigured && (info.plan !== "free" || !info.canChangePlan)) && (
        <div className="space-y-2">
          <button
            type="button"
            onClick={openPortal}
            disabled={loading !== null}
            className={buttonClass({ variant: "secondary", className: "px-4 py-2" })}
          >
            {loading === "portal" ? "Opening..." : "Manage subscription"}
          </button>
          <p className="text-[0.8125rem] text-zinc-600">
            Change card, download invoices, or cancel from the Stripe portal. Cancel returns the
            account to Free at period end.
          </p>
        </div>
      )}

      {!info.stripeConfigured && (
        <p className="text-[0.8125rem] text-zinc-600">
          Paid upgrades are not enabled on this deploy. The Free quota still applies.
        </p>
      )}

      {info.prepaid.enabled && (
        <section className="dash-card space-y-4" aria-labelledby="prepaid-lookups-title">
          <div>
            <h3 id="prepaid-lookups-title" className="font-semibold text-zinc-900">
              Add lookups
            </h3>
            <p className="mt-1 text-[0.8125rem] text-zinc-600">
              After the monthly quota is used, prepaid packs keep keyed API calls running. Credits
              expire {PREPAID_PACKS.pack5.validityDays} days after purchase and do not convert back
              to cash.{" "}
              {info.prepaid.remaining > 0 && (
                <>
                  Current prepaid balance: {info.prepaid.remaining.toLocaleString("en-US")} lookups
                  {info.prepaid.nextExpiry
                    ? ` (next expiry ${new Date(info.prepaid.nextExpiry).toLocaleDateString("en-US", { timeZone: "UTC" })} UTC)`
                    : ""}
                  .
                </>
              )}
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            {(["pack5", "pack20"] as const).map((packId) => {
              const pack = PREPAID_PACKS[packId];
              return (
                <button
                  key={packId}
                  type="button"
                  disabled={loading !== null}
                  onClick={() => buyPack(packId)}
                  className={buttonClass({ variant: "secondary", className: "px-4 py-2 text-left" })}
                >
                  {prepaidPackPriceLabel(packId)} — {pack.credits.toLocaleString("en-US")} lookups
                </button>
              );
            })}
          </div>
          <p className="text-[0.8125rem] text-zinc-600">
            One-time card payment via Stripe Checkout. Unused prepaid lookups expire and are not
            refunded except where the law requires.
          </p>
        </section>
      )}
    </div>
  );
}

/**
 * 最終確認画面（特定商取引法 12 条の 6）。申込みを確定するボタンの直前に、
 * プラン・価格・課金周期・自動更新・支払時期・提供時期・解約方法を並べる。
 * 値は src/lib/billing/*（Checkout は mode: "subscription"・税の自動計算なし、
 * プラン変更は proration_behavior: "create_prorations"）の実装に合わせてある。
 */
function OrderConfirmation({
  plan,
  planId,
  changeInPlace,
  busy,
  loadingThis,
  onConfirm,
  onBack,
}: {
  plan: { name: string; monthlyLimit: number; monthlyUsd: number };
  planId: PaidPlanId;
  changeInPlace: boolean;
  busy: boolean;
  loadingThis: boolean;
  onConfirm: () => void;
  onBack: () => void;
}) {
  const price = `US$${plan.monthlyUsd} per month`;
  return (
    <section
      id="order-confirmation"
      aria-labelledby="order-confirmation-title"
      className="dash-card space-y-4"
      data-plan={planId}
    >
      <h3 id="order-confirmation-title" className="font-semibold text-zinc-900">
        Confirm your order: {plan.name}
      </h3>
      <dl className="grid gap-x-6 gap-y-3 text-[0.8125rem] sm:grid-cols-[max-content_1fr]">
        <dt className="text-zinc-600">Plan</dt>
        <dd className="text-zinc-900">
          {plan.name} — {plan.monthlyLimit.toLocaleString("en-US")} lookups a month, shared across
          the keys on this account
        </dd>
        <dt className="text-zinc-600">Price</dt>
        <dd className="text-zinc-900">
          {price}. Prices are in US dollars; no tax is added at checkout.
        </dd>
        <dt className="text-zinc-600">Billing cycle</dt>
        <dd className="text-zinc-900">
          Monthly. The subscription renews automatically every month until you cancel.
        </dd>
        <dt className="text-zinc-600">When you pay</dt>
        <dd className="text-zinc-900">
          {changeInPlace
            ? `Your current subscription is changed in place. Stripe prorates the difference for the rest of this period on your next invoice (a charge for an upgrade, a credit for a downgrade); after that, ${price} is charged in advance at the start of each period.`
            : `The first month is charged when you complete payment on the next page (Stripe Checkout). After that, ${price} is charged in advance at the start of each monthly period.`}
        </dd>
        <dt className="text-zinc-600">When it starts</dt>
        <dd className="text-zinc-900">
          The {plan.name} quota applies as soon as Stripe tells us the payment succeeded.
        </dd>
        <dt className="text-zinc-600">How to cancel</dt>
        <dd className="text-zinc-900">
          Any time from this page with &quot;Manage subscription&quot; (Stripe customer portal). The
          paid quota continues until the end of the current period, then the account returns to
          Free. No refunds for unused lookups or unused time.
        </dd>
      </dl>
      <p className="text-[0.8125rem] text-zinc-600">
        By continuing you agree to the{" "}
        <a className="underline" href="/legal/terms#paid-subscriptions">
          Terms of Service
        </a>{" "}
        (section 16). Seller and legal disclosure:{" "}
        <a className="underline" href="/legal/notice#commercial-transactions">
          Legal notice
        </a>
        .
      </p>
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className={buttonClass({ className: "px-4 py-2" })}
        >
          {loadingThis
            ? changeInPlace
              ? "Changing plan..."
              : "Redirecting..."
            : changeInPlace
              ? `Change plan to ${plan.name} (${price})`
              : `Continue to payment (${price})`}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onBack}
          className={buttonClass({ variant: "secondary", className: "px-4 py-2" })}
        >
          Back
        </button>
      </div>
    </section>
  );
}
