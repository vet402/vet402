// ============================================================
// A-L8: 直近30日の L1 実購入集計（売り手名なし）。State API の l1 と同じ述語、窓だけ30日。
// ============================================================
import { sql } from "drizzle-orm";
import { unstable_cache } from "next/cache";
import { getDb } from "@/lib/db/client";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { chainIdentity, chainLabel, toCaip2 } from "@/lib/observatory/chains";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { l1PublicAggregateStatusInClause, notDeliveryLedgerPurchaseSql, reliabilitySql } from "@/lib/observatory/l1-public-aggregate";
import { isExcludedPayTo, REFUND_NETWORKS_READ } from "@/lib/sellers/refunds";
import { readThrough as readRefundIndexThrough } from "@/lib/sellers/refund-reader";
import { STATISTICS_DEFINITIONS } from "@/lib/x402/statistics-sections";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const RELIABILITY_WINDOW_DAYS = 30;
export const RELIABILITY_REFRESH_SECONDS = 21_600;

export { reliabilitySql };

export type ReliabilityL1Counts = {
  attempts: number;
  settled: number;
  delivered: number;
  settledNotDelivered: number;
  /** 2026-12-08.1: settled のうち 202 Accepted・HTTP の答えなし（settledNotDelivered に入れない）。 */
  settledResultUnseen: number;
  inconclusive: number;
  inconclusiveSettled: number;
};

export type ReliabilityChainRow = ReliabilityL1Counts & {
  chain: string;
  label: string;
  network: string;
};

export type ReliabilityRefunds = {
  /** The refund index has read Base through this time (null when the checkpoint is not set). */
  readThrough: string | null;
  refundTransfers: number;
  refundedUnits: string;
  networksRead: readonly string[];
};

export type ReliabilityDefinitions = {
  attempts: string;
  settled: string;
  delivered: string;
  settledNotDelivered: string;
  settledResultUnseen: string;
  inconclusive: string;
  inconclusiveSettled: string;
  refundTransfers: string;
  refundedUnits: string;
};

export type ReliabilityReportOk = {
  status: "ok";
  windowDays: number;
  windowStart: string;
  windowEnd: string;
  computedAt: string;
  nextRefreshBy: string;
  totals: ReliabilityL1Counts;
  byChain: ReliabilityChainRow[];
  refunds: ReliabilityRefunds | null;
  refundsNote?: string;
  byTier: null;
  byTierNote: string;
  definitions: ReliabilityDefinitions;
};

export type ReliabilityReportUnavailable = {
  status: "unavailable";
  reason: string;
};

export type ReliabilityReport = ReliabilityReportOk | ReliabilityReportUnavailable;

function isoUtcSeconds(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function settledNotDeliveredFromRow(settled: number, delivered: number, inconclusiveSettled: number, resultUnseen: number): number {
  return Math.max(0, settled - delivered - inconclusiveSettled - resultUnseen);
}

function mapAggregateRow(row: Record<string, unknown>): ReliabilityL1Counts {
  const settled = Number(row.settled ?? 0);
  const delivered = Number(row.delivered ?? 0);
  const inconclusiveSettled = Number(row.inconclusive_settled ?? 0);
  const settledResultUnseen = Number(row.settled_result_unseen ?? 0);
  return {
    attempts: Number(row.attempts ?? 0),
    settled,
    delivered,
    inconclusive: Number(row.inconclusive ?? 0),
    inconclusiveSettled,
    settledNotDelivered: settledNotDeliveredFromRow(settled, delivered, inconclusiveSettled, settledResultUnseen),
    settledResultUnseen,
  };
}

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

export const RELIABILITY_DEFINITIONS: ReliabilityDefinitions = {
  attempts: STATISTICS_DEFINITIONS.attempts,
  settled: STATISTICS_DEFINITIONS.settled,
  delivered: STATISTICS_DEFINITIONS.delivered,
  settledNotDelivered: STATISTICS_DEFINITIONS.settledNotDelivered,
  settledResultUnseen: STATISTICS_DEFINITIONS.settledResultUnseen,
  inconclusive:
    "Paid attempts held rather than counted against the seller (settled 4xx, unsettled 4xx without a receipt, or payer unfunded during vet402's Base wallet outage).",
  inconclusiveSettled: "The settled part of inconclusive. Out of the denominator for delivered.",
  refundTransfers:
    "USDC transfers from seller payTo addresses to vet402's Base payer wallet indexed in the window (one row per log). Operator and vet402 payer wallets are excluded as senders.",
  refundedUnits: "Sum of indexed refund transfer amounts in USDC 6-decimal base units for the window.",
};

async function readRefundsInWindow(
  db: NonNullable<ReturnType<typeof getDb>>,
  windowDays: number,
): Promise<{ refunds: ReliabilityRefunds | null; refundsNote?: string }> {
  const chains = REFUND_NETWORKS_READ;
  const chainList = sql.join(chains.map((c) => sql`${c}`), sql`, `);
  try {
    const raw = await db.execute(sql`
      SELECT t.from_address, t.amount
      FROM x402_payer_refund_transfers t
      WHERE t.block_time >= now() - make_interval(days => ${windowDays})
        AND t.chain IN (${chainList})
        -- 売り手の受取財布（vet402 が払った payTo）からの送金だけ。入金の補充などは数えない。
        AND EXISTS (
          SELECT 1 FROM x402_l1_purchases pu
          WHERE lower(pu.pay_to) = lower(t.from_address)
            AND pu.status IN (${sql.raw(l1PublicAggregateStatusInClause())})
            AND ${sql.raw(publicPurchaseVisible("pu"))}
            AND ${sql.raw(notDeliveryLedgerPurchaseSql("pu"))}
        )
    `);
    let refundTransfers = 0;
    let sum = 0n;
    for (const row of rowsOf(raw)) {
      const from = String(row.from_address ?? "").toLowerCase();
      if (!from || isExcludedPayTo(from)) continue;
      refundTransfers += 1;
      try {
        sum += BigInt(String(row.amount ?? "0"));
      } catch {
        continue;
      }
    }
    return {
      refunds: {
        readThrough: await readRefundIndexThrough(),
        refundTransfers,
        refundedUnits: sum.toString(),
        networksRead: chains,
      },
    };
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return { refunds: null, refundsNote: "refund index not available" };
    }
    throw error;
  }
}

export async function readReliabilityReportUncached(
  windowDays: number = RELIABILITY_WINDOW_DAYS,
  now: Date = new Date(),
): Promise<ReliabilityReport> {
  const db = getDb();
  if (!db) {
    return { status: "unavailable", reason: "database_not_configured" };
  }
  const computedAt = isoUtcSeconds(now);
  const nextRefreshBy = isoUtcSeconds(new Date(now.getTime() + RELIABILITY_REFRESH_SECONDS * 1000));
  const windowEnd = computedAt;
  const windowStart = isoUtcSeconds(new Date(now.getTime() - windowDays * 86_400_000));

  try {
    const [totalRaw, chainRaw, refundPack] = await Promise.all([
      db.execute(sql.raw(reliabilitySql(windowDays))),
      db.execute(sql.raw(reliabilitySql(windowDays, true))),
      readRefundsInWindow(db, windowDays),
    ]);

    const totalRow = rowsOf(totalRaw)[0];
    if (!totalRow) {
      return { status: "unavailable", reason: "query_empty" };
    }
    const totals = mapAggregateRow(totalRow);

    const folded = new Map<string, ReliabilityChainRow>();
    for (const row of rowsOf(chainRaw)) {
      const chainKey = chainLabel(toCaip2(String(row.network ?? "")));
      const id = chainIdentity(chainKey);
      const entry = folded.get(chainKey) ?? {
        chain: id.chain,
        label: id.label,
        network: id.network,
        attempts: 0,
        settled: 0,
        delivered: 0,
        inconclusive: 0,
        inconclusiveSettled: 0,
        settledNotDelivered: 0,
        settledResultUnseen: 0,
      };
      const slice = mapAggregateRow(row);
      entry.attempts += slice.attempts;
      entry.settled += slice.settled;
      entry.delivered += slice.delivered;
      entry.inconclusive += slice.inconclusive;
      entry.inconclusiveSettled += slice.inconclusiveSettled;
      entry.settledNotDelivered += slice.settledNotDelivered;
      entry.settledResultUnseen += slice.settledResultUnseen;
      folded.set(chainKey, entry);
    }
    const byChain = [...folded.values()].sort((a, b) => {
      const aa = Number.isFinite(a.attempts) ? a.attempts : 0;
      const ab = Number.isFinite(b.attempts) ? b.attempts : 0;
      if (ab !== aa) return ab - aa;
      return a.chain.localeCompare(b.chain);
    });

    return {
      status: "ok",
      windowDays,
      windowStart,
      windowEnd,
      computedAt,
      nextRefreshBy,
      totals,
      byChain,
      refunds: refundPack.refunds,
      ...(refundPack.refundsNote ? { refundsNote: refundPack.refundsNote } : {}),
      byTier: null,
      byTierNote: "Seller tiers are not defined yet, so this report has no split by tier.",
      definitions: RELIABILITY_DEFINITIONS,
    };
  } catch (error) {
    logServerErrorSafe("reliability_report", error);
    return { status: "unavailable", reason: "query_failed" };
  }
}

class ReliabilityUnavailable extends Error {
  constructor(readonly report: ReliabilityReportUnavailable) {
    super("reliability unavailable");
  }
}

type CacheFn = typeof unstable_cache;

export function makeReliabilityCachedReader(
  cache: CacheFn,
  read: (windowDays?: number) => Promise<ReliabilityReport> = readReliabilityReportUncached,
): () => Promise<ReliabilityReport> {
  const inner = cache(
    async (): Promise<ReliabilityReport> => {
      const report = await read();
      if (report.status !== "ok") throw new ReliabilityUnavailable(report);
      return report;
    },
    ["reliability:report:v1"],
    { revalidate: RELIABILITY_REFRESH_SECONDS, tags: ["reliability", "observatory"] },
  );
  return async () => {
    try {
      return await inner();
    } catch (error) {
      if (error instanceof ReliabilityUnavailable) return error.report;
      logServerErrorSafe("reliability_report_cache", error);
      return { status: "unavailable", reason: "query_failed" };
    }
  };
}

let cachedReader = makeReliabilityCachedReader(unstable_cache);

export function __setReliabilityCacheForTests(cache: CacheFn | null): void {
  cachedReader = makeReliabilityCachedReader(cache ?? unstable_cache);
}

export function getReliabilityReportCached(): Promise<ReliabilityReport> {
  return cachedReader();
}

/** True when computedAt is older than the refresh interval (for monitoring). */
export function reliabilityStale(report: ReliabilityReportOk, nowMs: number): boolean {
  const computed = Date.parse(report.computedAt);
  if (Number.isNaN(computed)) return true;
  return nowMs - computed > RELIABILITY_REFRESH_SECONDS * 1000;
}

/** Same aggregates with an explicit window (tests and parity checks). */
export async function readReliabilityL1TotalsForWindow(
  db: NonNullable<ReturnType<typeof getDb>>,
  windowDays: number | null,
): Promise<ReliabilityL1Counts> {
  const row = rowsOf(await db.execute(sql.raw(reliabilitySql(windowDays))))[0];
  return mapAggregateRow(row ?? {});
}
