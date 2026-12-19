// ============================================================
// SolanaReportCounts、SolanaReportNotEstablishedDetail、SolanaReportData、SOLANA_REPORT_REPRODUCE_SCRIPT_URL、solanaReportPath、solanaReportProblems、deliveryRatePct、deliveryRateExcludingInconclusive4xxPct、ほか 2 個 を export する。
// 入口: SolanaReportCounts、SolanaReportNotEstablishedDetail、SolanaReportData、SOLANA_REPORT_REPRODUCE_SCRIPT_URL、solanaReportPath、solanaReportProblems、deliveryRatePct、deliveryRateExcludingInconclusive4xxPct、getSolanaReport、solanaReportSitemapRows。
// ============================================================
import type { MetadataRoute } from "next";
import solana202611 from "../../../content/reports/solana-2026-11.json";
import { SITE_URL } from "@/lib/site-url";

// 2026-11-30: Solana monthly delivery report. Every figure on the page comes from one data file
// (content/reports/solana-<YYYY-MM>.json). On the publication day the file is regenerated from the
// frozen month with scripts/reports/reproduce-solana-month.py and its status set to "final".
// While status is "draft" the page is noindex and stays out of the sitemap.

export type SolanaReportCounts = {
  settled: number;
  delivered: number;
  http4xxAfterPayment: number;
  noHttpResponse: number;
  other: number;
  endpointsSettled: number;
  endpointsDelivered: number;
};

/** not_established split from the frozen delivery column (reproduce-solana-month.py). */
export type SolanaReportNotEstablishedDetail = {
  notEstablished: number;
  settled4xx: number;
  noHttpStatus: number;
  settledExcludingInconclusive4xx: number;
};

export type SolanaReportData = {
  v: 1;
  status: "draft" | "final";
  chain: string;
  network: string;
  month: string;
  periodStart: string;
  periodEndExclusive: string;
  published: string | null;
  source: {
    kind: "live_export" | "frozen";
    csvUrl: string;
    retrievedAt: string;
    deliveryCsvUrl: string | null;
    deliveryRetrievedAt: string | null;
    frozenAt: string | null;
    rowCount: number | null;
    contentSha256: string | null;
    solanaRowsSha256: string;
  };
  monthFigures: SolanaReportCounts;
  monthNotEstablished?: SolanaReportNotEstablishedDetail;
  runningTotals: SolanaReportCounts & { asOf: string };
};

export const SOLANA_REPORT_REPRODUCE_SCRIPT_URL =
  "https://github.com/vet402/vet402/blob/main/scripts/reports/reproduce-solana-month.py";

export function solanaReportPath(month: string): string {
  return `/x402/report/solana/${month}`;
}

const SHA256_RE = /^[0-9a-f]{64}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

function notEstablishedProblems(m: SolanaReportCounts, detail: SolanaReportNotEstablishedDetail): string[] {
  const out: string[] = [];
  if (detail.notEstablished !== m.http4xxAfterPayment + m.noHttpResponse + m.other) {
    out.push("monthNotEstablished.notEstablished must equal settled minus delivered");
  }
  if (detail.settled4xx + detail.noHttpStatus !== detail.notEstablished) {
    out.push("monthNotEstablished: settled4xx + noHttpStatus must equal notEstablished");
  }
  if (detail.settled4xx !== m.http4xxAfterPayment) {
    out.push("monthNotEstablished.settled4xx must match monthFigures.http4xxAfterPayment");
  }
  if (detail.noHttpStatus !== m.noHttpResponse) {
    out.push("monthNotEstablished.noHttpStatus must match monthFigures.noHttpResponse");
  }
  if (detail.settledExcludingInconclusive4xx !== m.settled - detail.settled4xx) {
    out.push("monthNotEstablished.settledExcludingInconclusive4xx must equal settled minus settled4xx");
  }
  return out;
}

function countsProblems(label: string, c: SolanaReportCounts): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(c)) {
    if (k === "asOf") continue;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0) out.push(`${label}.${k} must be a non-negative integer`);
  }
  if (c.delivered + c.http4xxAfterPayment + c.noHttpResponse + c.other !== c.settled) {
    out.push(`${label}: delivered + 4xx + no response + other must equal settled`);
  }
  if (c.settled === 0) out.push(`${label}.settled must be above 0 (it is the denominator)`);
  if (c.endpointsDelivered > c.endpointsSettled) out.push(`${label}: endpointsDelivered > endpointsSettled`);
  if (c.endpointsSettled > c.settled) out.push(`${label}: endpointsSettled > settled`);
  return out;
}

/** Problems with a data file. Empty when the page can render it. */
export function solanaReportProblems(d: SolanaReportData): string[] {
  const out: string[] = [];
  if (d.v !== 1) out.push("v must be 1");
  if (d.status !== "draft" && d.status !== "final") out.push("status must be draft or final");
  if (!/^\d{4}-\d{2}$/.test(d.month)) out.push("month must be YYYY-MM");
  if (!d.periodStart.startsWith(`${d.month}-01T00:00:00`)) out.push("periodStart must be the first instant of month");
  if (!d.network.startsWith("solana")) out.push("network must be a Solana network");
  if (!ISO_RE.test(d.source.retrievedAt)) out.push("source.retrievedAt must be an ISO UTC time");
  if (!ISO_RE.test(d.runningTotals.asOf)) out.push("runningTotals.asOf must be an ISO UTC time");
  if (!SHA256_RE.test(d.source.solanaRowsSha256)) out.push("source.solanaRowsSha256 must be 64 hex characters");
  out.push(...countsProblems("monthFigures", d.monthFigures));
  if (d.monthNotEstablished) out.push(...notEstablishedProblems(d.monthFigures, d.monthNotEstablished));
  if (d.status === "final" && !d.monthNotEstablished) {
    out.push("a final report needs monthNotEstablished");
  }
  out.push(...countsProblems("runningTotals", d.runningTotals));
  if (d.monthFigures.settled > d.runningTotals.settled) out.push("month settled cannot exceed running totals");
  if (d.status === "final") {
    if (d.source.kind !== "frozen") out.push("a final report must come from the frozen month");
    if (!d.source.contentSha256 || !SHA256_RE.test(d.source.contentSha256)) out.push("a final report needs contentSha256");
    if (!d.source.frozenAt) out.push("a final report needs frozenAt");
    if (d.source.rowCount === null) out.push("a final report needs rowCount");
    if (!d.published || !/^\d{4}-\d{2}-\d{2}$/.test(d.published)) out.push("a final report needs published (YYYY-MM-DD)");
    if (d.source.csvUrl !== `https://vet402.com/api/v1/reports/${d.month}.csv`) out.push("a final report links the frozen CSV");
  }
  return out;
}

/** Delivered over settled, in percent, one decimal. */
export function deliveryRatePct(c: SolanaReportCounts): number {
  return Math.round((1000 * c.delivered) / c.settled) / 10;
}

/** Delivered over settled minus inconclusive settled 4xx rows, in percent, one decimal. */
export function deliveryRateExcludingInconclusive4xxPct(c: SolanaReportCounts, settled4xx: number): number {
  const denom = c.settled - settled4xx;
  if (denom <= 0) return 0;
  return Math.round((1000 * c.delivered) / denom) / 10;
}

const REPORTS: Readonly<Record<string, SolanaReportData>> = {
  "2026-11": solana202611 as SolanaReportData,
};

export function getSolanaReport(month: string): SolanaReportData | undefined {
  return REPORTS[month];
}

/** Sitemap rows for Solana reports whose data file is final. A draft is left out. */
export function solanaReportSitemapRows(): MetadataRoute.Sitemap {
  return Object.values(REPORTS)
    .filter((d) => d.status === "final" && d.published)
    .map((d) => ({
      url: `${SITE_URL}${solanaReportPath(d.month)}`,
      lastModified: d.published!,
      changeFrequency: "yearly" as const,
      priority: 0.7,
    }));
}
