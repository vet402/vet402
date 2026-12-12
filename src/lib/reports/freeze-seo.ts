// ============================================================
// MONTH_READING、freezeMonthPath、frozenMonthDatasetJsonLd、frozenMonthSitemapRows を export する。
// 入口: MONTH_READING、freezeMonthPath、frozenMonthDatasetJsonLd、frozenMonthSitemapRows。
// ============================================================
import type { MetadataRoute } from "next";
import type { MonthlyFreezeSummary } from "@/lib/observatory/monthly-freeze";
import { datasetJsonLd } from "@/lib/seo";
import { SITE_URL } from "@/lib/site-url";

// 2026-11-29 SEO: monthly ledger freezes were noindex everywhere. A frozen month is a fixed, hashed file,
// so its page is indexable with a Dataset node. A month that is not frozen (or not readable) stays noindex.

/**
 * 2026-11-29 SEO: written pieces that read one month. The month page links to them, so the frozen rows,
 * the report and the post point at each other once the month is frozen (12/1 for 2026-11).
 */
export const MONTH_READING: Readonly<Record<string, readonly { href: string; label: string }[]>> = {
  "2026-11": [
    { href: "/x402/report/2026-11", label: "State of x402: November 2026" },
    {
      href: "/blog/do-x402-sellers-deliver-after-payment-2026-11",
      label: "Do x402 sellers deliver after they are paid? (November 2026)",
    },
  ],
};

export function freezeMonthPath(month: string): string {
  return `/reports/${month}`;
}

/** Dataset JSON-LD for one frozen month. Every value comes from the stored summary. */
export function frozenMonthDatasetJsonLd(summary: MonthlyFreezeSummary) {
  const month = summary.month;
  // frozenAt in summary_json is added by a DB trigger. If it is ever missing, leave the dates out instead of failing the page.
  const frozenDay = typeof summary.frozenAt === "string" && summary.frozenAt.length >= 10 ? summary.frozenAt.slice(0, 10) : undefined;
  return datasetJsonLd({
    name: `vet402 purchase ledger, ${month} (frozen)`,
    citeName: `monthly ledger freeze ${month}`,
    description: `Frozen purchase rows vet402 recorded in the UTC month ${month}: ${summary.rowCount} rows, SHA-256 ${summary.contentSha256} over the same columns as the public export.`,
    path: freezeMonthPath(month),
    citeUrl: `${SITE_URL}/api/v1/reports/${month}.csv`,
    temporalCoverage: `${summary.periodStart}/${summary.periodEndExclusive}`,
    dateModified: frozenDay,
    retrievedAt: frozenDay,
    measurementTechnique:
      "vet402 buys from public x402 catalogs with its own wallets, records what came back over HTTP, then re-reads the settlement on chain. On the 1st of the next month the rows of the closed UTC month are frozen and hashed.",
    variableMeasured: ["paid call attempts", "settlement transaction", "HTTP status", "delivery outcome", "chain"],
    keywords: ["x402", "agent payments", "purchase ledger", "monthly snapshot", "SHA-256"],
    distribution: [
      { name: "Frozen CSV body", encodingFormat: "text/csv", contentUrl: `${SITE_URL}/api/v1/reports/${month}.csv` },
      { name: "Freeze summary (JSON)", encodingFormat: "application/json", contentUrl: `${SITE_URL}/api/v1/reports/${month}.json` },
    ],
  });
}

/** Sitemap rows for frozen months, plus /reports when at least one month is frozen. */
export function frozenMonthSitemapRows(
  frozen: readonly { month: string; frozenAt: string }[],
): MetadataRoute.Sitemap {
  if (frozen.length === 0) return [];
  const latest = frozen.reduce((max, r) => (r.frozenAt > max ? r.frozenAt : max), frozen[0]!.frozenAt);
  return [
    { url: `${SITE_URL}/reports`, lastModified: latest.slice(0, 10), changeFrequency: "monthly", priority: 0.6 },
    ...frozen.map((r) => ({
      url: `${SITE_URL}${freezeMonthPath(r.month)}`,
      lastModified: r.frozenAt.slice(0, 10),
      changeFrequency: "yearly" as const,
      priority: 0.6,
    })),
  ];
}
