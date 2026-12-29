"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { dashboardCallSurface } from "@/lib/dashboard/call-surface";
import { dashboardFetch } from "@/lib/dashboard/client";
import { dashboardErrorMessage } from "@/lib/dashboard/errors";
import { SITE_URL } from "@/lib/site-url";
import {
  SIGNUP_FIRST_CALL_PAYEE,
  keyedFirstCallDecisionCurl,
} from "@/lib/docs/signup-first-call";

type Overview = {
  apiKey: { id: string; name: string | null; plan: string } | null;
  plan: string;
  usage: { period: string; count: number; limit: number; remaining: number };
  quotaNotice?: {
    level: string;
    message: string;
    pro: { pay_url: string; price_usdc: string; period_days: number; monthly_limit: number };
  } | null;
  usageHistory: { period: string; count: number }[];
  keyedCalls?: number;
  totalQueries: number;
  settlementAttestations: number;
};

export default function DashboardOverviewPage() {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    dashboardFetch<Overview>("/api/dashboard/overview")
      .then((overview) => {
        if (!cancelled) setData(overview);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "request_failed");
      });

    return () => {
      cancelled = true;
    };
  }, []);

  if (error) {
    return (
      <p role="alert" aria-live="assertive" className="dash-alert dash-alert-error">
        {dashboardErrorMessage(error)}
      </p>
    );
  }

  if (!data) {
    return (
      <div className="space-y-3">
        <div className="dash-skel w-40" />
        <div className="dash-skel w-64" />
        <div className="dash-card h-28" />
      </div>
    );
  }

  const usagePct = Math.min(100, Math.round((data.usage.count / data.usage.limit) * 100));
  // The first-call panel stays up until a keyed call is recorded. Quota draws are owner_usage.
  // keyedCalls is api_usage, which also counts the free daily decisions (2026-12-28). trust_events is
  // the retired score ledger and does not move when a decision succeeds.
  const recordedQuota = data.usageHistory.reduce((sum, row) => sum + row.count, 0);
  const surface = dashboardCallSurface({
    monthlyQuotaUsed: data.usage.count,
    recordedQuota,
    keyedCalls: data.keyedCalls,
  });

  return (
    <div className="space-y-8">
      <div>
        <h2 className="dash-title">Overview</h2>
        <p className="dash-lede">This month&apos;s quota, and what to do next.</p>
      </div>

      {surface === "first-call" && <FirstCallGuide hasKey={Boolean(data.apiKey)} />}

      {surface === "live-usage" && <div className="dash-card">
        <div className="flex items-end justify-between gap-4">
          <div>
            <p className="dash-caption">Monthly quota</p>
            <p className="mt-2 font-[family-name:var(--font-display)] text-[1.75rem] font-semibold tracking-tight text-zinc-900">
              {data.usage.count.toLocaleString()}
              <span className="text-[1.0625rem] font-normal text-zinc-500">
                {" "}
                / {data.usage.limit.toLocaleString()}
              </span>
            </p>
          </div>
          <p className="text-[0.8125rem] tabular-nums text-zinc-600">{usagePct}%</p>
        </div>
        <div className="mt-4 h-1.5 overflow-hidden rounded-[2px] bg-zinc-100">
          <div className="h-full bg-brand-deep" style={{ width: `${usagePct}%` }} />
        </div>
        <p className="mt-3 text-xs text-zinc-600">Period: {data.usage.period}</p>
        {data.quotaNotice && (
          <div data-quota-notice={data.quotaNotice.level} className="mt-3 text-[0.8125rem] text-zinc-700">
            <p>{data.quotaNotice.message}</p>
            <p className="mt-1 break-all font-mono text-xs text-zinc-600">POST {data.quotaNotice.pro.pay_url}</p>
          </div>
        )}
        {!data.quotaNotice && data.usage.remaining <= Math.max(50, Math.floor(data.usage.limit * 0.1)) && (
          <p className="mt-3 text-[0.8125rem] text-zinc-700">
            Quota is running low.{" "}
            <Link href="/dashboard/billing" className="font-medium text-zinc-900 underline">
              Upgrade on Billing
            </Link>
            .
          </p>
        )}
      </div>}

      {surface === "live-usage" && data.usageHistory.length > 1 && (
        <UsageHistoryChart history={data.usageHistory} />
      )}

      <dl className="dash-card grid gap-6 sm:grid-cols-3">
        <div>
          <dt className="dash-caption">Plan</dt>
          <dd className="mt-2 text-[1.0625rem] font-semibold capitalize text-zinc-900">{data.plan}</dd>
          <p className="mt-1 text-[0.8125rem] text-zinc-600">{data.apiKey?.name ?? "Unnamed key"}</p>
        </div>
        <div>
          <dt className="dash-caption">Score lookups</dt>
          <dd className="mt-2 text-[1.0625rem] font-semibold tabular-nums text-zinc-900">
            {data.totalQueries.toLocaleString()}
          </dd>
          <p className="mt-1 text-[0.8125rem] text-zinc-600">
            Stored for this key. A keyed decision is not in this count.
          </p>
        </div>
        <div>
          <dt className="dash-caption">x402 settlements</dt>
          <dd className="mt-2 text-[1.0625rem] font-semibold tabular-nums text-zinc-900">
            {data.settlementAttestations.toLocaleString()}
          </dd>
          <p className="mt-1 text-[0.8125rem] text-zinc-600">Attestations from this key</p>
        </div>
      </dl>

      <nav className="dash-card" aria-label="Next">
        <p className="dash-caption">Next</p>
        <ul className="mt-4 divide-y divide-zinc-100">
          <li className="py-2.5 first:pt-0 last:pb-0">
            <a className="text-[0.8125rem] text-zinc-900 underline" href="/dashboard/lookup">
              Lookup
            </a>
            <span className="text-[0.8125rem] text-zinc-600"> — score a wallet from this session</span>
          </li>
          <li className="py-2.5 first:pt-0 last:pb-0">
            <a className="text-[0.8125rem] text-zinc-900 underline" href="/dashboard/billing">
              Billing
            </a>
            <span className="text-[0.8125rem] text-zinc-600"> — raise the monthly quota</span>
          </li>
          <li className="py-2.5 first:pt-0 last:pb-0">
            <a className="text-[0.8125rem] text-zinc-900 underline" href="/dashboard/integrations">
              Integrations
            </a>
            <span className="text-[0.8125rem] text-zinc-600"> — REST, MCP, x402 middleware</span>
          </li>
          <li className="py-2.5 first:pt-0 last:pb-0">
            <a className="text-[0.8125rem] text-zinc-900 underline" href="/docs/api">
              API reference
            </a>
          </li>
        </ul>
      </nav>
    </div>
  );
}

// Monthly quota trend (B6, 2026-08-15). Real billing-period totals from
// owner_usage — one bar per calendar month the account has an existing row
// for, never a synthesized flat line for months before the account existed.
// Only rendered when there are 2+ points (see caller): a single point has no
// trend to show and would just repeat the number already above it.
function UsageHistoryChart({ history }: { history: { period: string; count: number }[] }) {
  const max = Math.max(...history.map((h) => h.count), 1);
  return (
    <div className="dash-card">
      <p className="dash-caption">Monthly usage, last {history.length} months</p>
      <div className="mt-4 flex h-32 items-end gap-2">
        {history.map((h) => (
          <div key={h.period} className="flex min-w-0 flex-1 flex-col items-center gap-1.5">
            <span className="text-xs tabular-nums text-zinc-500">{h.count.toLocaleString()}</span>
            <div
              className="w-full rounded-t-[2px] bg-brand-deep"
              style={{ height: `${Math.max(4, Math.round((h.count / max) * 100))}%` }}
              title={`${h.period}: ${h.count.toLocaleString()} lookups`}
            />
            <span className="text-[0.75rem] text-zinc-500">{h.period.slice(5)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// First-run onboarding: the next action for a new key is one keyed decision.
// The raw key is shown exactly once at signup and is not stored, so the curl
// uses an env-var placeholder and points at /dashboard/keys to mint one.
function FirstCallGuide({ hasKey }: { hasKey: boolean }) {
  const origin =
    typeof window !== "undefined" ? window.location.origin : SITE_URL;
  const curl = keyedFirstCallDecisionCurl("$API_KEY", origin);
  return (
    <div className="dash-card bg-zinc-900 p-6 text-zinc-100">
      <p className="font-[family-name:var(--font-display)] text-[0.8125rem] font-semibold">
        Make your first keyed call
      </p>
      <p className="mt-1 text-[0.8125rem] text-zinc-300">
        No keyed call is recorded yet. A decision draws one unit of the monthly quota. On the Free plan, the
        free decision calls of the account for the UTC day are used first and draw no unit. This panel is replaced by the monthly quota after the first keyed call.
      </p>
      <pre className="mt-4 overflow-x-auto rounded-[2px] bg-black/50 p-4 text-xs text-zinc-100">
        <code>{curl}</code>
      </pre>
      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-[0.8125rem]">
        {!hasKey && (
          <Link href="/dashboard/keys" className="text-white underline">
            Create an API key
          </Link>
        )}
        <Link
          href={`/payee/${SIGNUP_FIRST_CALL_PAYEE}`}
          className="text-white underline"
        >
          Or open this payee page
        </Link>
        <Link href="/docs/api" className="text-white underline">
          API reference
        </Link>
        <Link href="/dashboard/billing" className="text-white underline">
          Billing
        </Link>
      </div>
    </div>
  );
}
