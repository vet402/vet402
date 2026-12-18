/**
 * One public name per published number (U4, 2026-11-29).
 * Screens read display names from here and link to /observatory/glossary#<id>.
 */
import type { ObservatoryStats } from "@/lib/observatory/reader";
import type { DecisionTotals } from "@/lib/observatory/decisions";

export type MetricUnit = "purchases" | "endpoints" | "decisions" | "records";

export type MetricSource = {
  api: string;
  field: string;
};

export type MetricEntry = {
  id: string;
  name: string;
  definition: string;
  howCounted: string;
  source: MetricSource;
  unit: MetricUnit;
};

/** Fixed UTC instant of the first settled row in the public export (home "Days running"). */
export const FIRST_SETTLED_AT = "2026-08-14T09:54:33Z";

export const METRICS_GLOSSARY: readonly MetricEntry[] = [
  {
    id: "l1-attempts",
    name: "Paid attempts",
    definition: "Paid requests whose payment was signed and sent, whatever the seller answered.",
    howCounted: "One row per x402_l1_purchase attempt in the public ledger that reached a signed payment.",
    source: { api: "/api/v1/observatory/state", field: "l1.attempts" },
    unit: "purchases",
  },
  {
    id: "l1-settled",
    name: "Settled purchases",
    definition: "Purchases whose transfer vet402 re-read on-chain.",
    howCounted: "Rows with status settled after chain verification (recipient, amount, token, and network).",
    source: { api: "/api/v1/observatory/state", field: "l1.settled" },
    unit: "purchases",
  },
  {
    id: "l1-delivered",
    name: "Delivered purchases",
    definition:
      "Settled purchases whose paid request answered HTTP 2xx other than 202 Accepted with a non-empty body, or answered 202 Accepted and vet402 later fetched the result URL in its body and found the job complete with a result beyond status words (since rules 2026-12-08.2, the result part since 2026-12-09.1).",
    howCounted: "Settled rows that pass the delivery rule in delivery.ts.",
    source: { api: "/api/v1/observatory/state", field: "l1.delivered" },
    unit: "purchases",
  },
  {
    id: "l1-settledNotDelivered",
    name: "Settled, not delivered",
    definition:
      "Settled rows that are not delivered, not inconclusive, and whose answer vet402 saw (a 3xx, a 5xx or an empty 2xx body). 202 Accepted and rows with no HTTP answer are in l1.settledResultUnseen instead (since rules 2026-12-08.1).",
    howCounted: "settled minus delivered minus inconclusiveSettled minus settledResultUnseen, published as l1.settledNotDelivered.",
    source: { api: "/api/v1/observatory/state", field: "l1.settledNotDelivered" },
    unit: "purchases",
  },
  {
    id: "l1-settledResultUnseen",
    name: "Settled, result not seen",
    definition:
      "Settled rows where vet402 did not see the result: a 202 Accepted not yet fetched and found complete with a result beyond status words, or no HTTP answer before vet402 stopped waiting. Not counted against the seller (except a 202 whose result URL vet402 found finally failed, which stays in this count and counts against the seller since rules 2026-12-09.1) and left out of delivered-rate denominators (since rules 2026-12-08.1).",
    howCounted: "settled rows matching settledResultUnseenPredicate in delivery.ts, published as l1.settledResultUnseen.",
    source: { api: "/api/v1/observatory/state", field: "l1.settledResultUnseen" },
    unit: "purchases",
  },
  {
    id: "l1-settledWithoutDeliveryHeld",
    name: "Settled, not delivered (incl. 4xx held)",
    definition:
      "Settled purchases that did not count as delivered and whose result vet402 saw, including rows held as inconclusive after a 4xx on the paid request. A 202 Accepted not fetched and found complete with a result beyond status words, and a paid request with no HTTP answer, are in Settled, result not seen instead (since rules 2026-12-08.1).",
    howCounted:
      "settled minus delivered minus settledResultUnseen on each chain row in l1.byChain, and the same difference at top level when shown as one figure.",
    source: { api: "/api/v1/observatory/state", field: "l1 (derived)" },
    unit: "purchases",
  },
  {
    id: "l1-inconclusiveSettled",
    name: "Settled, inconclusive (4xx)",
    definition: "Settled rows whose paid request returned 4xx, held as inconclusive because vet402's request shape may explain the code.",
    howCounted: "inconclusive rows with status settled (held_reason settled_4xx).",
    source: { api: "/api/v1/observatory/state", field: "l1.inconclusiveSettled" },
    unit: "purchases",
  },
  {
    id: "l1-endpointsAttempted",
    name: "Endpoints purchased from",
    definition: "Distinct endpoints with at least one paid attempt.",
    howCounted: "Distinct endpoint_id on signed L1 attempts, including delisted endpoints.",
    source: { api: "/api/v1/observatory/state", field: "l1.endpointsAttempted" },
    unit: "endpoints",
  },
  {
    id: "l1-endpointsSettled",
    name: "Endpoints with a settled purchase",
    definition: "Endpoints with at least one settled purchase row, active or delisted.",
    howCounted: "Distinct endpoints with one or more settled rows. It equals endpointsSettledSellerReceipt plus endpointsSettledIndexOnly.",
    source: { api: "/api/v1/observatory/state", field: "l1.endpointsSettled" },
    unit: "endpoints",
  },
  {
    id: "l1-endpointsSettledSellerReceipt",
    name: "Endpoints settled by seller receipt",
    definition: "Endpoints with at least one settled row whose transaction was named in the seller's own settlement receipt.",
    howCounted: "Distinct endpoints with settlement_source seller_claim on at least one settled row.",
    source: { api: "/api/v1/observatory/state", field: "l1.endpointsSettledSellerReceipt" },
    unit: "endpoints",
  },
  {
    id: "l1-endpointsSettledIndexOnly",
    name: "Endpoints settled by index only",
    definition:
      "Endpoints with at least one settled row where the seller returned no receipt, and every settled row's transaction was found by vet402's settlements index or named in a Circle Gateway batch.",
    howCounted:
      "Distinct endpoints in endpointsSettled with no seller_claim settled row (settlement_source vet402_index or circle_gateway).",
    source: { api: "/api/v1/observatory/state", field: "l1.endpointsSettledIndexOnly" },
    unit: "endpoints",
  },
  {
    id: "l1-endpointsDelivered",
    name: "Endpoints with a delivery",
    definition: "Endpoints with at least one delivered purchase row.",
    howCounted: "Distinct endpoints with at least one delivered row.",
    source: { api: "/api/v1/observatory/state", field: "l1.endpointsDelivered" },
    unit: "endpoints",
  },
  {
    id: "totalEndpoints",
    name: "Endpoints on record",
    definition: "All endpoints vet402 keeps in the public catalog, including delisted rows.",
    howCounted: "Rows in x402_endpoints included in the public register.",
    source: { api: "/api/v1/observatory/state", field: "totalEndpoints" },
    unit: "records",
  },
  {
    id: "activeEndpoints",
    name: "Active records",
    definition: "Endpoints whose catalog record is not delisted.",
    howCounted: "Endpoints with status active in the public register.",
    source: { api: "/api/v1/observatory/state", field: "activeEndpoints" },
    unit: "records",
  },
  {
    id: "delistedEndpoints",
    name: "Delisted records",
    definition: "Endpoints vet402 marked delisted in the catalog.",
    howCounted: "Endpoints with status delisted.",
    source: { api: "/api/v1/observatory/state", field: "delistedEndpoints" },
    unit: "records",
  },
  {
    id: "publishedPass",
    name: "L0 pass",
    definition: "Endpoints whose latest published L0 verdict is pass.",
    howCounted: "Latest probe verdict pass, including delisted endpoints in the total.",
    source: { api: "/api/v1/observatory/state", field: "publishedPass" },
    unit: "records",
  },
  {
    id: "publishedPassActive",
    name: "L0 pass on active listings",
    definition: "Active catalog endpoints whose latest published L0 verdict is pass.",
    howCounted: "Latest probe verdict pass with status active.",
    source: { api: "/api/v1/observatory/state", field: "publishedPassActive" },
    unit: "records",
  },
  {
    id: "catalog-onTemporaryHost",
    name: "Temporary tunnel hosts",
    definition: "Endpoints whose host uses a pooled tunnel suffix (trycloudflare.com, ngrok, and the other suffixes in catalogUsability documentation on the state API).",
    howCounted: "Host from resource_key matches POOLED_SUFFIXES in registered-domain.ts.",
    source: { api: "/api/v1/observatory/state", field: "catalogUsability.onTemporaryHost" },
    unit: "records",
  },
  {
    id: "publishedFail",
    name: "L0 fail",
    definition: "Endpoints whose published word is fail.",
    howCounted: "Latest published verdict fail on an active listing.",
    source: { api: "/api/v1/observatory/state", field: "publishedFail" },
    unit: "records",
  },
  {
    id: "publishedUnverified",
    name: "L0 unverified",
    definition: "Endpoints not yet published as pass or fail (no method, gate not met, or not reached).",
    howCounted: "Remaining catalog rows after pass, fail, and withdrawn buckets.",
    source: { api: "/api/v1/observatory/state", field: "publishedUnverified" },
    unit: "records",
  },
  {
    id: "withdrawnFail",
    name: "L0 withdrawn",
    definition: "Delisted endpoints whose newest probes would publish as fail.",
    howCounted: "Delisted rows with fail-grade latest probes, kept out of publishedFail.",
    source: { api: "/api/v1/observatory/state", field: "withdrawnFail" },
    unit: "records",
  },
  {
    id: "latestSnapshot-fetchedCount",
    name: "Seen in the latest Bazaar read",
    definition: "Listings vet402 saw in the latest CDP x402 Bazaar read, once per endpoint key.",
    howCounted: "fetchedCount on the latest Bazaar catalog snapshot row.",
    source: { api: "/api/v1/observatory/state", field: "latestSnapshot.fetchedCount" },
    unit: "records",
  },
  {
    id: "coverage7d-measuredLast7d",
    name: "Checked in the last 7 days",
    definition: "Active catalog endpoints with an L0 measurement in the last 7 days (same rule as coverage7d on the state API).",
    howCounted: "Active endpoints with last L0 probe within 7 days, excluding operator and lane-only rows per state definition.",
    source: { api: "/api/v1/observatory/state", field: "coverage7d.measuredLast7d" },
    unit: "records",
  },
  {
    id: "decisions-totals-refused",
    name: "Refused",
    definition: "Decisions where vet402 refused to sign before paying (price, payee, cap, or unpayable wall).",
    howCounted: "Status counts mapped to refused_* decisions in the last 30 days window.",
    source: { api: "/api/v1/observatory/decisions", field: "totals.refused" },
    unit: "decisions",
  },
  {
    id: "decisions-totals-paidSettled",
    name: "Paid and settled",
    definition: "Decisions where vet402 paid and the transfer was confirmed on-chain.",
    howCounted: "Status settled mapped to paid_settled in the decisions window.",
    source: { api: "/api/v1/observatory/decisions", field: "totals.paidSettled" },
    unit: "decisions",
  },
  {
    id: "decisions-totals-paidNoSettlement",
    name: "Paid, no settlement",
    definition: "Decisions where vet402 signed but no transfer was confirmed on-chain.",
    howCounted: "Status settle_failed and similar mapped to paid_no_settlement in the window.",
    source: { api: "/api/v1/observatory/decisions", field: "totals.paidNoSettlement" },
    unit: "decisions",
  },
  {
    id: "days-running",
    name: "Days running",
    definition: "Calendar days from the first settled purchase in the public export to the latest state read time.",
    howCounted: "Floor of (state readAt minus FIRST_SETTLED_AT) in UTC days.",
    source: { api: "/api/v1/observatory/state", field: "readAt (derived)" },
    unit: "records",
  },
  {
    id: "indexable-seller-records",
    name: "Indexed seller records",
    definition: "Seller hosts that pass the public index gate (delivery in the last 30 days or a signed payee claim).",
    howCounted: "Hosts from getIndexableSellerHostsCached on the home page.",
    source: { api: "(home page read)", field: "indexableSellerHosts.length" },
    unit: "records",
  },
  {
    id: "l1-settledNonceBound",
    name: "Settled with nonce bound",
    definition: "Settled purchases where vet402 bound the payment to a signature nonce or memo.",
    howCounted: "Settled rows meeting settled-tier nonce-bound rules.",
    source: { api: "/api/v1/observatory/state", field: "l1.settledNonceBound" },
    unit: "purchases",
  },
  {
    id: "l1-settledAmountPayeeOnly",
    name: "Settled, payee and amount only",
    definition: "Settled purchases verified by payee and amount match without a nonce bind.",
    howCounted: "Settled rows in the amount-payee-only tier. With settledNonceBound it sums to settled.",
    source: { api: "/api/v1/observatory/state", field: "l1.settledAmountPayeeOnly" },
    unit: "purchases",
  },
  {
    id: "l1-settledLateLinked",
    name: "Settled, index-linked transaction",
    definition: "Settled rows whose transaction was attached by vet402's settlements index, not named in the seller receipt.",
    howCounted: "Settled rows with settlement_source vet402_index.",
    source: { api: "/api/v1/observatory/state", field: "l1.settledLateLinked" },
    unit: "purchases",
  },
  {
    id: "l1-settledCircleGateway",
    name: "Settled via Circle Gateway",
    definition: "Settled rows whose transfer went through a Circle Gateway batch.",
    howCounted: "Settled rows with settlement_source circle_gateway.",
    source: { api: "/api/v1/observatory/state", field: "l1.settledCircleGateway" },
    unit: "purchases",
  },
] as const;

export function metricById(id: string): MetricEntry | undefined {
  return METRICS_GLOSSARY.find((m) => m.id === id);
}

export function metricByField(field: string): MetricEntry | undefined {
  return METRICS_GLOSSARY.find((m) => m.source.field === field);
}

export function metricNameByField(field: string): string {
  return metricByField(field)?.name ?? field;
}

export function metricNameById(id: string): string {
  return metricById(id)?.name ?? id;
}

export function glossaryHref(id: string): `/observatory/glossary#${string}` {
  return `/observatory/glossary#${id}`;
}

export function fieldPathToMetricId(field: string): string {
  return field.replace(/\./g, "-").replace(/ \(derived\)/, "").replace(/\s+/g, "-");
}

/** Snapshot passed to the glossary page and to relation copy. */
export type MetricValueSnapshot = {
  stats: ObservatoryStats | null;
  coverage: { measuredLast7d: number; activeEndpoints: number; pct: number | null } | null;
  decisions: DecisionTotals | null;
  daysRunning: number | null;
  indexableSellers: number | null;
  readAt: string | null;
};

function pathGet(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const part of path.split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function readMetricValue(entry: MetricEntry, snapshot: MetricValueSnapshot): number | null {
  const { field } = entry.source;
  if (entry.id === "days-running") return snapshot.daysRunning;
  if (entry.id === "indexable-seller-records") return snapshot.indexableSellers;
  if (field.startsWith("totals.")) {
    if (!snapshot.decisions) return null;
    const v = pathGet(snapshot.decisions, field.slice("totals.".length));
    return typeof v === "number" ? v : null;
  }
  if (field.startsWith("coverage7d.")) {
    if (!snapshot.coverage) return null;
    const v = pathGet(snapshot.coverage, field.slice("coverage7d.".length));
    return typeof v === "number" ? v : null;
  }
  if (field.startsWith("latestSnapshot.")) {
    if (!snapshot.stats?.latestSnapshot) return null;
    const v = pathGet(snapshot.stats.latestSnapshot, field.slice("latestSnapshot.".length));
    return typeof v === "number" ? v : null;
  }
  if (entry.id === "l1-settledWithoutDeliveryHeld") {
    if (!snapshot.stats) return null;
    return Math.max(0, snapshot.stats.l1.settled - snapshot.stats.l1.delivered - (snapshot.stats.l1.settledResultUnseen ?? 0));
  }
  if (field.startsWith("l1.")) {
    if (!snapshot.stats) return null;
    const v = pathGet(snapshot.stats.l1, field.slice("l1.".length));
    return typeof v === "number" ? v : null;
  }
  if (!snapshot.stats) return null;
  const v = pathGet(snapshot.stats, field);
  return typeof v === "number" ? v : null;
}

export function daysRunningFromReadAt(readAt: string | null | undefined): number | null {
  if (!readAt) return null;
  const end = Date.parse(readAt);
  const start = Date.parse(FIRST_SETTLED_AT);
  if (!Number.isFinite(end) || !Number.isFinite(start) || end < start) return null;
  return Math.floor((end - start) / 86_400_000);
}

/**
 * One-line relation between settled purchases and endpoint buckets (numbers from state).
 */
export function formatEndpointSettledRelations(l1: ObservatoryStats["l1"]): string {
  const fmt = (n: number) => n.toLocaleString("en-US");
  return `${fmt(l1.settled)} settled purchases went to ${fmt(l1.endpointsSettled)} endpoints. ${fmt(l1.endpointsSettledSellerReceipt)} of those endpoints are named by the seller's own settlement receipt and ${fmt(l1.endpointsSettledIndexOnly)} where the seller returned no receipt and every settled transaction was found by vet402's settlements index or named in a Circle Gateway batch.`;
}