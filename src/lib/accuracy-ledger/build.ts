// ============================================================
// 公開 URL だけから accuracy-ledger JSON を組み立てる（DB なし）。
// ============================================================
import { freezeCarriesDelivery } from "@/lib/reports/package-month";
import { createHash } from "node:crypto";
import type { MonthlyFreezeSummary } from "@/lib/observatory/monthly-freeze";
import {
  DEFAULT_REPORTS_ORIGIN,
  deliveredPurchaseIdsOfDeliveryCsv,
  splitCsvRecordsRaw,
} from "@/lib/reports/package-month";
import type { CorrectionRow } from "@/lib/observatory/corrections";
import { decodeCorrectionCursor } from "@/lib/observatory/corrections";
import {
  aggregateCorrections,
  aggregateDisputesFromPublicApi,
  type DisputesAggregate,
} from "@/lib/accuracy-ledger/corrections-disputes";
import {
  ACCURACY_LEDGER_MIN_SAMPLE,
  REPLAY_METHOD,
  replayL1BlockForMonth,
  replayL1BlockTotal,
  type LedgerReplayRow,
  type ReplayCounts,
} from "@/lib/accuracy-ledger/replay";

export type SourceRecord = { url: string; fetchedAt: string; sha256: string };

/** Plain meaning of each published count. Kept next to the numbers so a reader of the JSON needs no other page. */
export const ACCURACY_LEDGER_DEFINITIONS = {
  blockEpisodes:
    "Points in a month where the replayed L1 rule reached BLOCK for a listing (paid and undelivered rows since the last delivery reached the BLOCK threshold).",
  confirmedNext:
    "BLOCK points where the next settled purchase of the same listing with a known delivery value was also undelivered.",
  deliveredNext:
    "BLOCK points where the next settled purchase of the same listing with a known delivery value was delivered. This is the count of replayed BLOCK points that the next purchase did not bear out.",
  noNextYet: "BLOCK points with no next settled purchase with a known delivery value in the frozen months that were read.",
  unknownDelivery: "Settled rows with a blank delivery value. They are not counted as paid and undelivered.",
  nextUndeliveredRate:
    "confirmedNext divided by (confirmedNext + deliveredNext), as a percentage with one decimal. Null when that sum is below minSample.",
  corrections:
    "Rows on the public corrections API by month and level, as of generatedAt. The current month is still open.",
  disputes: "Processing days are not published when the public disputes API has no open and close timestamps.",
} as const;

export type AccuracyLedgerDocument = {
  schema: "vet402.accuracy-ledger/1";
  generatedAt: string;
  sources: SourceRecord[];
  method: string;
  definitions: typeof ACCURACY_LEDGER_DEFINITIONS;
  minSample: number;
  months: Record<string, ReplayCounts>;
  total: ReplayCounts;
  corrections: ReturnType<typeof aggregateCorrections>;
  disputes: DisputesAggregate;
};

export type FetchLike = typeof fetch;

function sha256Utf8(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function unquoteCell(raw: string): string {
  return raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1).replace(/""/g, '"') : raw;
}

export function deliveryMapFromCsv(csvWithHeader: string): Map<string, { delivery: string; delivery_reason: string }> {
  const records = splitCsvRecordsRaw(csvWithHeader);
  const header = (records[0] ?? []).map(unquoteCell);
  const idCol = header.indexOf("purchase_id");
  const deliveryCol = header.indexOf("delivery");
  const reasonCol = header.indexOf("delivery_reason");
  if (idCol === -1 || deliveryCol === -1) throw new Error("delivery csv lacks purchase_id or delivery");
  const out = new Map<string, { delivery: string; delivery_reason: string }>();
  for (const cells of records.slice(1)) {
    if (cells.length !== header.length) throw new Error("delivery csv row has the wrong number of cells");
    const id = unquoteCell(cells[idCol]!);
    out.set(id, {
      delivery: unquoteCell(cells[deliveryCol]!),
      delivery_reason: reasonCol === -1 ? "" : unquoteCell(cells[reasonCol]!),
    });
  }
  return out;
}

export function freezeRowsFromCsvBody(
  columns: readonly string[],
  csvBody: string,
  deliveryByPurchaseId: ReadonlyMap<string, { delivery: string; delivery_reason: string }>,
): LedgerReplayRow[] {
  const index = new Map(columns.map((c, i) => [c, i]));
  const col = (name: string): number => {
    const i = index.get(name);
    if (i === undefined) throw new Error(`columns lack ${name}`);
    return i;
  };
  const hasDelivery = freezeCarriesDelivery(columns);
  const records = splitCsvRecordsRaw(csvBody);
  const rows: LedgerReplayRow[] = [];
  for (const cells of records) {
    if (cells.length !== columns.length) {
      throw new Error(`csv row has ${cells.length} cells, expected ${columns.length}`);
    }
    const purchase_id = unquoteCell(cells[col("purchase_id")]!);
    const base: LedgerReplayRow = {
      attempted_at: unquoteCell(cells[col("attempted_at")]!),
      purchase_id,
      resource_key: unquoteCell(cells[col("resource_key")]!),
      status: unquoteCell(cells[col("status")]!),
    };
    if (hasDelivery) {
      base.delivery = unquoteCell(cells[col("delivery")]!);
      if (columns.includes("delivery_reason")) {
        base.delivery_reason = unquoteCell(cells[col("delivery_reason")]!);
      }
    } else {
      const d = deliveryByPurchaseId.get(purchase_id);
      if (d) {
        base.delivery = d.delivery;
        base.delivery_reason = d.delivery_reason;
      }
    }
    rows.push(base);
  }
  return rows;
}

export function tailByResourceKey(rows: readonly LedgerReplayRow[]): Map<string, LedgerReplayRow[]> {
  const m = new Map<string, LedgerReplayRow[]>();
  for (const row of rows) {
    const list = m.get(row.resource_key);
    if (list) list.push(row);
    else m.set(row.resource_key, [row]);
  }
  return m;
}

async function fetchText(
  fetchFn: FetchLike,
  url: string,
  sources: SourceRecord[],
): Promise<{ text: string; headers: Headers }> {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`fetch failed ${url}: HTTP ${res.status}`);
  const text = await res.text();
  sources.push({ url, fetchedAt: new Date().toISOString(), sha256: sha256Utf8(text) });
  return { text, headers: res.headers };
}

export async function fetchAllCorrections(
  origin: string,
  fetchFn: FetchLike,
  sources: SourceRecord[],
): Promise<CorrectionRow[]> {
  const base = origin.replace(/\/$/, "");
  const out: CorrectionRow[] = [];
  let cursor: string | undefined;
  for (;;) {
    const q = new URLSearchParams({ limit: "500" });
    if (cursor) q.set("cursor", cursor);
    const url = `${base}/api/v1/observatory/corrections?${q}`;
    const { text } = await fetchText(fetchFn, url, sources);
    const body = JSON.parse(text) as { corrections?: CorrectionRow[]; page?: { nextCursor?: string | null } };
    if (Array.isArray(body.corrections)) out.push(...body.corrections);
    const next = body.page?.nextCursor;
    if (!next) break;
    if (!decodeCorrectionCursor(next)) break;
    cursor = next;
  }
  return out;
}

export async function fetchDisputesAggregate(
  origin: string,
  fetchFn: FetchLike,
  sources: SourceRecord[],
): Promise<DisputesAggregate> {
  const base = origin.replace(/\/$/, "");
  const url = `${base}/api/v1/observatory/disputes?limit=500`;
  try {
    const res = await fetchFn(url);
    const text = await res.text();
    sources.push({ url, fetchedAt: new Date().toISOString(), sha256: sha256Utf8(text) });
    if (!res.ok) return aggregateDisputesFromPublicApi(null);
    return aggregateDisputesFromPublicApi(JSON.parse(text));
  } catch {
    return aggregateDisputesFromPublicApi(null);
  }
}

export type MonthFreezeLoad = {
  month: string;
  summary: MonthlyFreezeSummary;
  rows: LedgerReplayRow[];
};

export async function buildAccuracyLedger(input: {
  months: string[];
  origin?: string;
  fetchFn?: FetchLike;
  now?: Date;
  deliveryCsvWithHeader?: string;
}): Promise<AccuracyLedgerDocument> {
  const origin = input.origin ?? DEFAULT_REPORTS_ORIGIN;
  const fetchFn = input.fetchFn ?? fetch;
  const sources: SourceRecord[] = [];
  const sortedMonths = [...input.months].sort();

  // 凍結の summary と本文を先に読む。delivery.csv は、配達の列を持たない凍結があるときだけ読む。
  const base = origin.replace(/\/$/, "");
  const raw: { month: string; summary: MonthlyFreezeSummary; csvBody: string }[] = [];
  for (const month of sortedMonths) {
    const { text: summaryText } = await fetchText(fetchFn, `${base}/api/v1/reports/${month}.json`, sources);
    const summary = JSON.parse(summaryText) as MonthlyFreezeSummary;
    const { text: csvBody } = await fetchText(fetchFn, `${base}/api/v1/reports/${month}.csv`, sources);
    raw.push({ month, summary, csvBody });
  }
  const needsDeliveryCsv = raw.some((r) => !freezeCarriesDelivery(r.summary.columns));

  let deliveryByPurchaseId = new Map<string, { delivery: string; delivery_reason: string }>();
  if (needsDeliveryCsv) {
    if (input.deliveryCsvWithHeader !== undefined) {
      deliveryByPurchaseId = deliveryMapFromCsv(input.deliveryCsvWithHeader);
    } else {
      const url = `${base}/api/v1/observatory/delivery.csv?days=366`;
      const res = await fetchFn(url);
      if (res.headers.get("x-vet402-truncated") === "true") throw new Error("delivery.csv truncated (x-vet402-truncated)");
      if (!res.ok) throw new Error(`delivery csv fetch failed: HTTP ${res.status}`);
      const text = await res.text();
      sources.push({ url, fetchedAt: new Date().toISOString(), sha256: sha256Utf8(text) });
      deliveredPurchaseIdsOfDeliveryCsv(text);
      deliveryByPurchaseId = deliveryMapFromCsv(text);
    }
    if (deliveryByPurchaseId.size === 0) throw new Error("a freeze lacks delivery columns and the delivery map is empty");
  }

  const loaded: MonthFreezeLoad[] = raw.map((r) => ({
    month: r.month,
    summary: r.summary,
    rows: freezeRowsFromCsvBody(r.summary.columns, r.csvBody, deliveryByPurchaseId),
  }));

  const monthResults: Record<string, ReplayCounts> = {};
  const slices: { rows: readonly LedgerReplayRow[]; tailByResourceKey: ReadonlyMap<string, readonly LedgerReplayRow[]> }[] =
    [];

  for (let i = 0; i < loaded.length; i++) {
    const cur = loaded[i]!;
    const tailRows: LedgerReplayRow[] = [];
    for (let j = i + 1; j < loaded.length; j++) {
      tailRows.push(...loaded[j]!.rows);
    }
    const tailMap = tailByResourceKey(tailRows);
    monthResults[cur.month] = replayL1BlockForMonth(cur.rows, tailMap);
    slices.push({ rows: cur.rows, tailByResourceKey: tailMap });
  }

  const [correctionsRows, disputes] = await Promise.all([
    fetchAllCorrections(origin, fetchFn, sources),
    fetchDisputesAggregate(origin, fetchFn, sources),
  ]);

  return {
    schema: "vet402.accuracy-ledger/1",
    generatedAt: (input.now ?? new Date()).toISOString(),
    // Fetches for corrections and disputes run in parallel, so sort for a stable file between runs.
    sources: [...sources].sort((a, b) => a.url.localeCompare(b.url)),
    method: REPLAY_METHOD,
    definitions: ACCURACY_LEDGER_DEFINITIONS,
    minSample: ACCURACY_LEDGER_MIN_SAMPLE,
    months: monthResults,
    total: replayL1BlockTotal(slices),
    corrections: aggregateCorrections(correctionsRows),
    disputes,
  };
}

/** JSON に resource_key の値が含まれないことを試験で見る用。 */
export function documentJsonExcludesResourceKeys(doc: AccuracyLedgerDocument, keys: readonly string[]): boolean {
  const text = JSON.stringify(doc);
  return keys.every((k) => !text.includes(k));
}