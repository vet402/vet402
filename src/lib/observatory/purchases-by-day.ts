// ============================================================
// GET /api/v1/observatory/purchases-by-day — vet402 の署名済み購入を UTC 日 × 鎖で数える。
//
// attempts / settled / delivered は getObservatoryStats の L1 集計と同じ SQL 断片
// （l1-public-aggregate.ts・delivery.ts）を使う。母集団は publicPurchaseVisible と
// notDeliveryLedgerPurchaseSql のみ（state の L1 と同じ。metrics-rollup の operator 除外は使わない）。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { utcDayStartOf } from "@/lib/db/utc-day";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import {
  l1PublicAggregateStatusInClause,
  notDeliveryLedgerPurchaseSql,
} from "@/lib/observatory/l1-public-aggregate";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { canonicalNetworkId, chainIdentity, chainLabel, toCaip2 } from "@/lib/observatory/chains";
import { shiftDay, utcDayString } from "@/lib/observatory/metrics-rollup";
import { rowsOf } from "@/lib/settlements/upsert";

export type PurchasesByDayDaily = {
  date: string;
  attempts: number;
  settled: number;
  delivered: number;
};

export type PurchasesByDayNetwork = {
  network: string;
  label: string;
  daily: PurchasesByDayDaily[];
  totals: { attempts: number; settled: number; delivered: number };
  daysWithSettled: number;
};

export type PurchasesByDay = {
  retrievedAt: string;
  days: number;
  definition: Record<string, string>;
  networks: PurchasesByDayNetwork[];
};

type DayCounts = { attempts: number; settled: number; delivered: number };

type SqlRow = {
  day: string;
  network: string | null;
  attempts: number;
  settled: number;
  delivered: number;
};

export function purchasesByDayDefinition(): Record<string, string> {
  return {
    date: "UTC calendar day when the purchase attempt was recorded (attempted_at).",
    attempts:
      "Paid purchase attempts in the same status set as l1.attempts on GET /api/v1/observatory/state (l1-public-aggregate.ts).",
    settled: "Attempts whose status is settled after on-chain verification, same rule as l1.settled on state.",
    delivered:
      "Attempts that count as delivered under delivery.ts deliveredPredicate, same rule as l1.delivered on state.",
    totals: "Sum of the daily rows above for this network over the requested window.",
    daysWithSettled: "Count of UTC days in the window where settled is greater than zero for this network.",
  };
}

export function parsePurchasesByDayDays(
  raw: string | null,
): { ok: true; days: number } | { ok: false; error: "invalid_days" } {
  if (raw === null) return { ok: true, days: 30 };
  if (!/^[0-9]{1,9}$/.test(raw)) return { ok: false, error: "invalid_days" };
  const n = Number(raw);
  if (n < 1 || n > 90) return { ok: false, error: "invalid_days" };
  return { ok: true, days: n };
}

/** Trailing `count` UTC days ending on `end` (inclusive both ends). */
export function trailingUtcDays(count: number, end: Date = new Date()): string[] {
  if (!Number.isInteger(count) || count < 1) throw new RangeError("count must be a positive integer");
  const endDay = utcDayString(end);
  const startDay = shiftDay(endDay, -(count - 1));
  const out: string[] = [];
  for (let d = startDay; ; d = shiftDay(d, 1)) {
    out.push(d);
    if (d === endDay) break;
  }
  return out;
}

function emptyCounts(): DayCounts {
  return { attempts: 0, settled: 0, delivered: 0 };
}

function foldChainKey(network: string | null): string {
  // 別名（celo・base・arc）と CAIP-2 を同じ鎖に畳む。読めない値はそのまま toCaip2 に渡す
  const canonical = canonicalNetworkId((network ?? "").trim());
  return chainLabel(toCaip2(canonical || network));
}

function networksMatchFilter(chainKey: string, filterNetwork: string): boolean {
  const want = foldChainKey(filterNetwork);
  return chainKey === want;
}

/**
 * Zero-fill `dayList` per network and compute totals. Pure (no DB).
 */
export function assemblePurchasesByDay(
  rows: readonly SqlRow[],
  dayList: readonly string[],
  filterNetwork: string | null,
  retrievedAt: string,
  windowDays: number,
): PurchasesByDay {
  const folded = new Map<string, Map<string, DayCounts>>();

  for (const row of rows) {
    const chainKey = foldChainKey(row.network);
    if (filterNetwork !== null && !networksMatchFilter(chainKey, filterNetwork)) continue;
    const byDay = folded.get(chainKey) ?? new Map<string, DayCounts>();
    const prev = byDay.get(row.day) ?? emptyCounts();
    byDay.set(row.day, {
      attempts: prev.attempts + Number(row.attempts ?? 0),
      settled: prev.settled + Number(row.settled ?? 0),
      delivered: prev.delivered + Number(row.delivered ?? 0),
    });
    folded.set(chainKey, byDay);
  }

  const networkKeys =
    filterNetwork !== null
      ? [foldChainKey(filterNetwork)]
      : [...folded.keys()].sort((a, b) => a.localeCompare(b));

  const networks: PurchasesByDayNetwork[] = networkKeys.map((chainKey) => {
    const id = chainIdentity(chainKey);
    const byDay = folded.get(chainKey) ?? new Map<string, DayCounts>();
    const daily: PurchasesByDayDaily[] = dayList.map((date) => {
      const c = byDay.get(date) ?? emptyCounts();
      return { date, ...c };
    });
    const totals = daily.reduce(
      (acc, d) => ({
        attempts: acc.attempts + d.attempts,
        settled: acc.settled + d.settled,
        delivered: acc.delivered + d.delivered,
      }),
      emptyCounts(),
    );
    const daysWithSettled = daily.filter((d) => d.settled > 0).length;
    return {
      network: id.network,
      label: id.label,
      daily,
      totals,
      daysWithSettled,
    };
  });

  return {
    retrievedAt,
    days: windowDays,
    definition: purchasesByDayDefinition(),
    networks,
  };
}

export async function readPurchasesByDay(
  windowDays: number,
  filterNetwork: string | null,
): Promise<PurchasesByDay | null> {
  const db = getDb();
  if (!db) return null;

  const dayList = trailingUtcDays(windowDays);
  const startDay = dayList[0]!;
  const endDay = dayList[dayList.length - 1]!;
  const dayStart = utcDayStartOf(startDay);
  const dayEndExclusive = utcDayStartOf(shiftDay(endDay, 1));

  const statusIn = l1PublicAggregateStatusInClause();
  const rows = rowsOf<SqlRow>(
    await db.execute(sql`
      SELECT to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD') AS day,
             pu.network,
             count(*)::int AS attempts,
             count(*) FILTER (WHERE pu.status = 'settled')::int AS settled,
             count(*) FILTER (WHERE ${sql.raw(deliveredPredicate("pu"))})::int AS delivered
      FROM x402_l1_purchases pu
      WHERE ${sql.raw(publicPurchaseVisible("pu"))}
        AND ${sql.raw(notDeliveryLedgerPurchaseSql("pu"))}
        AND pu.status IN (${sql.raw(statusIn)})
        AND pu.attempted_at >= ${dayStart}
        AND pu.attempted_at < ${dayEndExclusive}
      GROUP BY 1, pu.network
      ORDER BY 1 ASC, pu.network ASC
    `),
  );

  return assemblePurchasesByDay(rows, dayList, filterNetwork, new Date().toISOString(), windowDays);
}