// ============================================================
// L1 BLOCK 規則の公開台帳上の再生（DB なし・純粋関数）。
// 正典の閾値は rules.ts L1_PAID_UNDELIVERED_BLOCK。公開凍結には売り手の側（確定）が無いので
// settled かつ delivery が delivered でない行を未配達に数える近似（delivery 空の settled は不明）。
// ============================================================
import { L1_PAID_UNDELIVERED_BLOCK } from "@/lib/decision/rules";
import { MIN_SAMPLE } from "@/lib/scoring/accuracy";

/** verdict accuracy と同じ spirit：分母がこれ未満なら率は null（この指標は 20 を採用）。 */
export const ACCURACY_LEDGER_MIN_SAMPLE = Math.max(MIN_SAMPLE, 20);

export const REPLAY_METHOD =
  "Approximate L1 paid-undelivered replay on the public monthly freeze. " +
  "Counts settled rows where delivery is present and not delivered after the last delivery in time order " +
  "(per resource_key, without emitting resource_key). " +
  "Settled rows with blank delivery are counted as unknownDelivery, not paid undelivered. " +
  "So are settled rows whose delivery_reason is no_http_status or http_202 (vet402 did not see the result, rules 2026-12-08.1). The frozen ledger itself is not rewritten. " +
  "This does not distinguish seller-side confirmed rows from not-sorted rows on the public ledger. " +
  "The next row is looked for only in the frozen months that were read. noNextYet means no next settled row in those months. " +
  "The counter starts at zero in each month, so undelivered rows are not carried over from the month before, even when that month was read.";

export type LedgerReplayRow = {
  attempted_at: string;
  purchase_id: string;
  resource_key: string;
  status: string;
  delivery?: string;
  delivery_reason?: string;
};

export type BlockEpisodeOutcome = "confirmedNext" | "deliveredNext" | "noNextYet";

export type ReplayCounts = {
  blockEpisodes: number;
  confirmedNext: number;
  deliveredNext: number;
  noNextYet: number;
  unknownDelivery: number;
  nextUndeliveredRate: number | null;
};

export type ReplayOptions = {
  paidUndeliveredBlock?: number;
  minSample?: number;
  /** 壊し試験用。既定 true＝最後の配達で未配達カウンタをリセットする。 */
  resetOnLastDelivery?: boolean;
};

function compareRows(a: LedgerReplayRow, b: LedgerReplayRow): number {
  const t = a.attempted_at.localeCompare(b.attempted_at);
  if (t !== 0) return t;
  return a.purchase_id.localeCompare(b.purchase_id);
}

type DeliveryKind = "delivered" | "undelivered" | "unknown" | "skip";

/** 2026-12-08.1: vet402 が結果を見届けていない理由（delivery-values.ts の NOT_ESTABLISHED_REASONS のうち 202・HTTP なし）。 */
const RESULT_UNSEEN_REASONS: ReadonlySet<string> = new Set(["no_http_status", "http_202"]);

function deliveryKind(row: LedgerReplayRow): DeliveryKind {
  if (row.status !== "settled") return "skip";
  const d = (row.delivery ?? "").trim();
  if (d === "") return "unknown";
  if (d === "delivered") return "delivered";
  // 凍結した台帳は書き換えない。読む側で、結果を見届けていない行を未配達ではなく不明に数える。
  if (RESULT_UNSEEN_REASONS.has((row.delivery_reason ?? "").trim())) return "unknown";
  return "undelivered";
}

function findNextSettledOutcome(rows: readonly LedgerReplayRow[], fromIndex: number): BlockEpisodeOutcome {
  for (let j = fromIndex + 1; j < rows.length; j++) {
    const row = rows[j]!;
    if (row.status !== "settled") continue;
    const kind = deliveryKind(row);
    if (kind === "unknown") continue;
    if (kind === "delivered") return "deliveredNext";
    return "confirmedNext";
  }
  return "noNextYet";
}

type CountAcc = Omit<ReplayCounts, "nextUndeliveredRate">;

function emptyCounts(): CountAcc {
  return {
    blockEpisodes: 0,
    confirmedNext: 0,
    deliveredNext: 0,
    noNextYet: 0,
    unknownDelivery: 0,
  };
}

function finishCounts(c: CountAcc, minSample: number): ReplayCounts {
  const denom = c.confirmedNext + c.deliveredNext;
  const nextUndeliveredRate =
    denom >= minSample ? Math.round((c.confirmedNext / denom) * 1000) / 10 : null;
  return { ...c, nextUndeliveredRate };
}

function walkResourceKey(
  monthRows: readonly LedgerReplayRow[],
  tailRows: readonly LedgerReplayRow[],
  blockAt: number,
  resetOnLastDelivery: boolean,
): CountAcc {
  const ordered = [...monthRows].sort(compareRows);
  const tail = [...tailRows].sort(compareRows);
  const timeline = [...ordered, ...tail];
  let paidSinceDelivery = 0;
  const out = emptyCounts();

  for (let i = 0; i < ordered.length; i++) {
    const row = ordered[i]!;
    const kind = deliveryKind(row);
    if (kind === "unknown") {
      out.unknownDelivery++;
      continue;
    }
    if (kind === "skip") continue;

    if (kind === "delivered") {
      if (resetOnLastDelivery) paidSinceDelivery = 0;
      continue;
    }

    paidSinceDelivery++;
    if (paidSinceDelivery === blockAt) {
      out.blockEpisodes++;
      const idxInTimeline = timeline.findIndex(
        (r) => r.purchase_id === row.purchase_id && r.attempted_at === row.attempted_at,
      );
      const outcome = findNextSettledOutcome(timeline, idxInTimeline < 0 ? i : idxInTimeline);
      if (outcome === "confirmedNext") out.confirmedNext++;
      else if (outcome === "deliveredNext") out.deliveredNext++;
      else out.noNextYet++;
    }
  }
  return out;
}

function groupByResourceKey(rows: readonly LedgerReplayRow[]): Map<string, LedgerReplayRow[]> {
  const m = new Map<string, LedgerReplayRow[]>();
  for (const row of rows) {
    const key = row.resource_key;
    const list = m.get(key);
    if (list) list.push(row);
    else m.set(key, [row]);
  }
  return m;
}

function addCounts(a: CountAcc, b: CountAcc): CountAcc {
  return {
    blockEpisodes: a.blockEpisodes + b.blockEpisodes,
    confirmedNext: a.confirmedNext + b.confirmedNext,
    deliveredNext: a.deliveredNext + b.deliveredNext,
    noNextYet: a.noNextYet + b.noNextYet,
    unknownDelivery: a.unknownDelivery + b.unknownDelivery,
  };
}

/** 1 か月分: 当月行と、resource_key ごとの翌月以降の続き（境目をまたぐ「次の settled」用）。 */
export function replayL1BlockForMonth(
  monthRows: readonly LedgerReplayRow[],
  tailByResourceKey: ReadonlyMap<string, readonly LedgerReplayRow[]>,
  options: ReplayOptions = {},
): ReplayCounts {
  const blockAt = options.paidUndeliveredBlock ?? L1_PAID_UNDELIVERED_BLOCK;
  const minSample = options.minSample ?? ACCURACY_LEDGER_MIN_SAMPLE;
  const resetOnLastDelivery = options.resetOnLastDelivery !== false;
  const byKey = groupByResourceKey(monthRows);
  let acc = emptyCounts();

  for (const [key, rows] of byKey) {
    const tail = tailByResourceKey.get(key) ?? [];
    acc = addCounts(acc, walkResourceKey(rows, tail, blockAt, resetOnLastDelivery));
  }
  return finishCounts(acc, minSample);
}

/** 複数月をまとめた total（各月を独立に再生して合算）。 */
export function replayL1BlockTotal(
  monthSlices: { rows: readonly LedgerReplayRow[]; tailByResourceKey: ReadonlyMap<string, readonly LedgerReplayRow[]> }[],
  options: ReplayOptions = {},
): ReplayCounts {
  const minSample = options.minSample ?? ACCURACY_LEDGER_MIN_SAMPLE;
  let acc = emptyCounts();
  for (const slice of monthSlices) {
    const m = replayL1BlockForMonth(slice.rows, slice.tailByResourceKey, options);
    acc = addCounts(acc, m);
  }
  return finishCounts(acc, minSample);
}