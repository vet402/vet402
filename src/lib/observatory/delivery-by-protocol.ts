// ============================================================
// Delivery counts and rates by payment protocol (WO-22 MPP).
//
// Protocol buckets for purchases follow the purchase network and the listing's L0 dialect:
//   mpp      Tempo networks (eip155:4217, eip155:42431), or L0 dialect mpp
//   x402_v1  L0 dialect v1
//   x402_v2  L0 dialect v2, or both (header and body; the probe reads the v2 header first)
//   unknown  anything else (unpayable, or no L0 probe with a dialect for that listing)
// For a purchase the dialect is the latest L0 probe of that endpoint that recorded a dialect
// at or before attempted_at, or, when none is kept from before, the first one after it. The purchase evidence columns are not read here: only the
// writers named in tests/l1-purchase-evidence.pg.test.ts may name them.
//
// Listing counts use the latest L0 probe dialect per endpoint with the same mapping,
// same vocabulary as l0-probe.ts. Operator endpoints are excluded (operator-sql.ts).
//
// delivered uses deliveredPredicate (delivery.ts). Rates use delivered / settled;
// settled below minSample returns null (same spirit as scoring/accuracy.ts).
// ============================================================
import { sql } from "drizzle-orm";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { notDeliveryLedgerPurchaseSql } from "@/lib/observatory/l1-public-aggregate";
import { getDb } from "@/lib/db/client";
import { deliveredPredicate, notPayerUnfundedPredicate, settledResultUnseenPredicate } from "@/lib/observatory/delivery";
import { operatorExclusionPredicate } from "@/lib/observatory/operator-sql";
import { notSellerRetestRequestSourceSql } from "@/lib/observatory/seller-retest-requests";
import { TEMPO_QUERY_NETWORKS } from "@/lib/observatory/request-query";

export const PAYMENT_PROTOCOLS = ["x402_v1", "x402_v2", "mpp", "unknown"] as const;
export type PaymentProtocolKey = (typeof PAYMENT_PROTOCOLS)[number];

/** Below this many settled purchases in a bucket, deliveryRate is null. */
export const DELIVERY_BY_PROTOCOL_MIN_SAMPLE = 20;

export const DELIVERY_BY_PROTOCOL_DEFINITION =
  "Counts and delivery rates for vet402's own settled purchases, grouped by payment protocol. " +
  "MPP means Tempo (Machine Payments Protocol) purchases on eip155:4217 or eip155:42431, or a purchase whose listing spoke the mpp dialect. " +
  "x402 v1 and x402 v2 come from the dialect of the latest L0 probe of that listing at or before the purchase, or the first one after it when none is kept from before (v1, v2, and both counted as v2 because the probe reads the v2 header first). " +
  "Rows vet402 cannot classify (unpayable, or no L0 probe with a dialect for that listing) are unknown. " +
  "delivered means settled and the paid response passed delivery.ts isDelivered (2xx other than 202, non-empty body when recorded, or a 202 Accepted whose result vet402 later fetched and found complete with a result beyond status words, since rules 2026-12-08.2, the result part since 2026-12-09.1). " +
  "resultUnseen counts settled purchases whose result vet402 did not see (a 202 Accepted not fetched and found complete with a result beyond status words, or no HTTP answer before vet402 stopped waiting); they are not counted against the seller (except a 202 whose result URL vet402 found finally failed, which stays in this count and counts against the seller since rules 2026-12-09.1). " +
  "deliveryRate is delivered divided by settled minus resultUnseen when that is at least " +
  String(DELIVERY_BY_PROTOCOL_MIN_SAMPLE) +
  ", otherwise null (since rules 2026-12-08.1; before it the denominator was settled). " +
  "listings is the count of catalog endpoints whose latest L0 probe dialect maps to the same protocol bucket, excluding operator endpoints.";

export type ProtocolWindowStats = {
  protocol: PaymentProtocolKey;
  settled: number;
  delivered: number;
  /** settled のうち 202 Accepted・HTTP なし（結果を見届けていない・2026-12-08.1）。deliveryRate の分母から外す。 */
  resultUnseen: number;
  deliveryRate: number | null;
  listings: number;
};

export type DeliveryByProtocol = {
  retrievedAt: string;
  definition: string;
  minSample: number;
  windows: {
    last30d: { since: string; protocols: ProtocolWindowStats[] };
    allTime: { protocols: ProtocolWindowStats[] };
  };
};

function tempoNetworksSqlList(): string {
  return TEMPO_QUERY_NETWORKS.map((n) => `'${n}'`).join(", ");
}

function assertSafeAlias(fn: string, alias: string): void {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) throw new Error(`${fn}: unsafe alias ${JSON.stringify(alias)}`);
}

/** SQL CASE that maps an L0 dialect column to a protocol bucket. column is e.g. lp.dialect. */
function dialectCaseSql(column: string): string {
  return (
    `CASE WHEN ${column} = 'v1' THEN 'x402_v1'` +
    ` WHEN ${column} IN ('v2', 'both') THEN 'x402_v2'` +
    ` WHEN ${column} = 'mpp' THEN 'mpp'` +
    ` ELSE 'unknown' END`
  );
}

/**
 * SQL expression for a purchase row protocol bucket.
 * purchaseAlias is the x402_l1_purchases alias (reads network only). dialectAlias exposes the
 * dialect of the listing's latest L0 probe at or before the purchase (see readDeliveryByProtocol).
 */
export function purchaseProtocolSql(purchaseAlias: string, dialectAlias: string): string {
  assertSafeAlias("purchaseProtocolSql", purchaseAlias);
  assertSafeAlias("purchaseProtocolSql", dialectAlias);
  return `CASE WHEN ${purchaseAlias}.network IN (${tempoNetworksSqlList()}) THEN 'mpp' ELSE ${dialectCaseSql(`${dialectAlias}.dialect`)} END`;
}

/** SQL expression for listing protocol from latest probe dialect. lp must expose dialect. */
export function listingProtocolSql(lpAlias = "lp"): string {
  assertSafeAlias("listingProtocolSql", lpAlias);
  return dialectCaseSql(`${lpAlias}.dialect`);
}

export function listingProtocolKey(dialect: string | null | undefined): PaymentProtocolKey {
  if (dialect === "v1") return "x402_v1";
  if (dialect === "v2" || dialect === "both") return "x402_v2";
  if (dialect === "mpp") return "mpp";
  return "unknown";
}

/** Pure mirror of purchaseProtocolSql for unit tests and row-level checks. */
export function purchaseProtocolKey(input: { network: string | null; dialect: string | null | undefined }): PaymentProtocolKey {
  const net = (input.network ?? "").trim();
  if ((TEMPO_QUERY_NETWORKS as readonly string[]).includes(net)) return "mpp";
  return listingProtocolKey(input.dialect);
}

/** 分母は settled − resultUnseen（2026-12-08.1）。resultUnseen を省くと v1 と同じ（settled）。 */
export function deliveryRateOrNull(delivered: number, settled: number, resultUnseen = 0): number | null {
  const judged = Math.max(0, settled - Math.max(0, resultUnseen));
  if (judged < DELIVERY_BY_PROTOCOL_MIN_SAMPLE) return null;
  if (judged === 0) return null;
  return Math.round((delivered / judged) * 10_000) / 10_000;
}

function mergeCounts(
  purchaseRows: { protocol: string; settled: number; delivered: number; resultUnseen: number }[],
  listingRows: { protocol: string; listings: number }[],
): ProtocolWindowStats[] {
  const base = new Map(PAYMENT_PROTOCOLS.map((p) => [p, { settled: 0, delivered: 0, resultUnseen: 0, listings: 0 }]));
  for (const r of purchaseRows) {
    const key = PAYMENT_PROTOCOLS.includes(r.protocol as PaymentProtocolKey) ? (r.protocol as PaymentProtocolKey) : "unknown";
    const slot = base.get(key)!;
    slot.settled += Number(r.settled ?? 0);
    slot.delivered += Number(r.delivered ?? 0);
    slot.resultUnseen += Number(r.resultUnseen ?? 0);
  }
  for (const r of listingRows) {
    const key = PAYMENT_PROTOCOLS.includes(r.protocol as PaymentProtocolKey) ? (r.protocol as PaymentProtocolKey) : "unknown";
    const slot = base.get(key)!;
    slot.listings += Number(r.listings ?? 0);
  }
  return PAYMENT_PROTOCOLS.map((protocol) => {
    const { settled, delivered, resultUnseen, listings } = base.get(protocol)!;
    return { protocol, settled, delivered, resultUnseen, deliveryRate: deliveryRateOrNull(delivered, settled, resultUnseen), listings };
  });
}

export async function readDeliveryByProtocol(): Promise<DeliveryByProtocol | null> {
  const db = getDb();
  if (!db) return null;
  const retrievedAt = new Date().toISOString();
  const since30 = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const protoPu = purchaseProtocolSql("pu", "ld");
  const protoList = listingProtocolSql("lp");

  // One pass over the purchases for both windows. The dialect is the listing's latest L0 probe with a
  // dialect at or before the purchase. When none is kept from before (L1 bought before L0 recorded one),
  // the first one after the purchase is used instead.
  const deliveredFlag = `(${deliveredPredicate("pu")})`;
  const unseenFlag = `(${settledResultUnseenPredicate("pu")})`;
  const raw = await db.execute(sql`
    SELECT bucket AS protocol,
           count(*)::int AS settled,
           count(*) FILTER (WHERE is_delivered)::int AS delivered,
           count(*) FILTER (WHERE in30)::int AS settled30,
           count(*) FILTER (WHERE in30 AND is_delivered)::int AS delivered30,
           count(*) FILTER (WHERE is_unseen)::int AS result_unseen,
           count(*) FILTER (WHERE in30 AND is_unseen)::int AS result_unseen30
    FROM (
      SELECT ${sql.raw(protoPu)} AS bucket,
             ${sql.raw(deliveredFlag)} AS is_delivered,
             ${sql.raw(unseenFlag)} AS is_unseen,
             (pu.attempted_at >= ${since30}::timestamptz) AS in30
      FROM x402_l1_purchases pu
      LEFT JOIN LATERAL (
        SELECT p.dialect FROM x402_l0_probes p
        WHERE p.endpoint_id = pu.endpoint_id
          AND p.dialect IS NOT NULL
          AND p.probed_at <= pu.attempted_at
        ORDER BY p.probed_at DESC
        LIMIT 1
      ) lb ON true
      LEFT JOIN LATERAL (
        SELECT p.dialect FROM x402_l0_probes p
        WHERE lb.dialect IS NULL
          AND p.endpoint_id = pu.endpoint_id
          AND p.dialect IS NOT NULL
          AND p.probed_at > pu.attempted_at
        ORDER BY p.probed_at ASC
        LIMIT 1
      ) la ON true
      CROSS JOIN LATERAL (SELECT coalesce(lb.dialect, la.dialect) AS dialect) ld
      WHERE pu.status = 'settled'
        AND ${sql.raw(notPayerUnfundedPredicate("pu"))}
        AND ${sql.raw(publicPurchaseVisible("pu"))}
        AND ${sql.raw(notDeliveryLedgerPurchaseSql("pu"))}
    ) t
    GROUP BY bucket
  `);
  const purchaseRows = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as {
    protocol: string;
    settled: number;
    delivered: number;
    settled30: number;
    delivered30: number;
    result_unseen: number;
    result_unseen30: number;
  }[];

  const listings = async () => {
    const raw = await db.execute(sql`
      SELECT ${sql.raw(protoList)} AS protocol, count(*)::int AS listings
      FROM x402_endpoints e
      LEFT JOIN LATERAL (
        SELECT p.dialect FROM x402_l0_probes p
        WHERE p.endpoint_id = e.id
        ORDER BY p.probed_at DESC
        LIMIT 1
      ) lp ON true
      WHERE ${operatorExclusionPredicate("e")} AND ${notSellerRetestRequestSourceSql()}
      GROUP BY 1
    `);
    return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { protocol: string; listings: number }[];
  };

  const listingRows = await listings();
  const last30dPurchases = purchaseRows.map((r) => ({
    protocol: r.protocol,
    settled: r.settled30,
    delivered: r.delivered30,
    resultUnseen: Number(r.result_unseen30 ?? 0),
  }));
  const allTimePurchases = purchaseRows.map((r) => ({
    protocol: r.protocol,
    settled: r.settled,
    delivered: r.delivered,
    resultUnseen: Number(r.result_unseen ?? 0),
  }));

  return {
    retrievedAt,
    definition: DELIVERY_BY_PROTOCOL_DEFINITION,
    minSample: DELIVERY_BY_PROTOCOL_MIN_SAMPLE,
    windows: {
      last30d: {
        since: since30,
        protocols: mergeCounts(last30dPurchases, listingRows),
      },
      allTime: {
        protocols: mergeCounts(allTimePurchases, listingRows),
      },
    },
  };
}