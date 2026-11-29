// ============================================================
// Delivery counts and rates by payment protocol (WO-22 MPP).
//
// Protocol buckets for purchases follow challenge_402 and network:
//   mpp      Tempo networks (eip155:4217, eip155:42431) or challenge_402.protocol = mpp
//   x402_v1  challenge_402.protocol = x402 with x402Version 1 (top level or document)
//   x402_v2  challenge_402.protocol = x402 with x402Version 2
//   unknown  anything else
//
// Listing counts use the latest L0 probe dialect per endpoint (v1, v2, mpp, else unknown),
// same vocabulary as l0-probe.ts. Operator endpoints are excluded (operator-sql.ts).
//
// delivered uses deliveredPredicate (delivery.ts). Rates use delivered / settled;
// settled below minSample returns null (same spirit as scoring/accuracy.ts).
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { deliveredPredicate, notPayerUnfundedPredicate } from "@/lib/observatory/delivery";
import { operatorExclusionPredicate } from "@/lib/observatory/operator-sql";
import { TEMPO_QUERY_NETWORKS } from "@/lib/observatory/request-query";

export const PAYMENT_PROTOCOLS = ["x402_v1", "x402_v2", "mpp", "unknown"] as const;
export type PaymentProtocolKey = (typeof PAYMENT_PROTOCOLS)[number];

/** Below this many settled purchases in a bucket, deliveryRate is null. */
export const DELIVERY_BY_PROTOCOL_MIN_SAMPLE = 20;

export const DELIVERY_BY_PROTOCOL_DEFINITION =
  "Counts and delivery rates for vet402's own settled purchases, grouped by payment protocol. " +
  "MPP means Tempo (Machine Payments Protocol) purchases on eip155:4217 or eip155:42431, or a stored challenge_402 record with protocol mpp. " +
  "x402 v1 and x402 v2 come from the x402Version on the stored challenge_402 record for that purchase (the same field purchase-evidence.ts writes). " +
  "Rows vet402 cannot classify are unknown. " +
  "delivered means settled and the paid response passed delivery.ts isDelivered (2xx other than 202, non-empty body when recorded). " +
  "deliveryRate is delivered divided by settled when settled is at least " +
  String(DELIVERY_BY_PROTOCOL_MIN_SAMPLE) +
  ", otherwise null. " +
  "listings is the count of catalog endpoints whose latest L0 probe dialect maps to the same protocol bucket (v1, v2, mpp, else unknown), excluding operator endpoints.";

export type ProtocolWindowStats = {
  protocol: PaymentProtocolKey;
  settled: number;
  delivered: number;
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

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function tempoNetworksSqlList(): string {
  return TEMPO_QUERY_NETWORKS.map((n) => `'${n}'`).join(", ");
}

/** SQL expression for a purchase row protocol bucket. alias is e.g. pu. */
export function purchaseProtocolSql(alias: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(alias)) throw new Error(`purchaseProtocolSql: unsafe alias ${JSON.stringify(alias)}`);
  const p = `${alias}.`;
  const tempo = tempoNetworksSqlList();
  return (
    `CASE` +
    ` WHEN ${p}network IN (${tempo}) THEN 'mpp'` +
    ` WHEN ${p}challenge_402->>'protocol' = 'mpp' THEN 'mpp'` +
    ` WHEN ${p}challenge_402->>'protocol' = 'x402' AND ${p}challenge_402->'x402Version' = '1'::jsonb THEN 'x402_v1'` +
    ` WHEN ${p}challenge_402->>'protocol' = 'x402' AND ${p}challenge_402->'x402Version' = '2'::jsonb THEN 'x402_v2'` +
    ` WHEN ${p}challenge_402->>'protocol' = 'x402' AND ${p}challenge_402->'document'->'x402Version' = '1'::jsonb THEN 'x402_v1'` +
    ` WHEN ${p}challenge_402->>'protocol' = 'x402' AND ${p}challenge_402->'document'->'x402Version' = '2'::jsonb THEN 'x402_v2'` +
    ` ELSE 'unknown' END`
  );
}

/** SQL expression for listing protocol from latest probe dialect. lp must expose dialect. */
export function listingProtocolSql(lpAlias = "lp"): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(lpAlias)) throw new Error(`listingProtocolSql: unsafe alias ${JSON.stringify(lpAlias)}`);
  const d = `${lpAlias}.dialect`;
  return (
    `CASE WHEN ${d} = 'v1' THEN 'x402_v1' WHEN ${d} = 'v2' THEN 'x402_v2' WHEN ${d} = 'mpp' THEN 'mpp' ELSE 'unknown' END`
  );
}

/**
 * 2026-11-30: x402Version は売り手が書く値なので ::int に cast しない（"2.5" や "v2" で SQL ごと落ちる）。
 * jsonb の数値として 1 か 2 と等しい時だけ数える。文字列の "2" は unknown（純関数も同じ）。
 */
/** Pure mirror of purchaseProtocolSql for unit tests and row-level checks. */
export function purchaseProtocolKey(input: { network: string | null; challenge402: unknown }): PaymentProtocolKey {
  const net = (input.network ?? "").trim();
  if ((TEMPO_QUERY_NETWORKS as readonly string[]).includes(net)) return "mpp";
  const ch = asRecord(input.challenge402);
  if (!ch) return "unknown";
  if (ch.protocol === "mpp") return "mpp";
  if (ch.protocol !== "x402") return "unknown";
  const top = ch.x402Version;
  if (top === 1) return "x402_v1";
  if (top === 2) return "x402_v2";
  const doc = asRecord(ch.document);
  const dv = doc?.x402Version;
  if (dv === 1) return "x402_v1";
  if (dv === 2) return "x402_v2";
  return "unknown";
}

export function listingProtocolKey(dialect: string | null | undefined): PaymentProtocolKey {
  if (dialect === "v1") return "x402_v1";
  if (dialect === "v2") return "x402_v2";
  if (dialect === "mpp") return "mpp";
  return "unknown";
}

export function deliveryRateOrNull(delivered: number, settled: number): number | null {
  if (settled < DELIVERY_BY_PROTOCOL_MIN_SAMPLE) return null;
  if (settled === 0) return null;
  return Math.round((delivered / settled) * 10_000) / 10_000;
}

function mergeCounts(
  purchaseRows: { protocol: string; settled: number; delivered: number }[],
  listingRows: { protocol: string; listings: number }[],
): ProtocolWindowStats[] {
  const base = new Map(PAYMENT_PROTOCOLS.map((p) => [p, { settled: 0, delivered: 0, listings: 0 }]));
  for (const r of purchaseRows) {
    const key = PAYMENT_PROTOCOLS.includes(r.protocol as PaymentProtocolKey) ? (r.protocol as PaymentProtocolKey) : "unknown";
    const slot = base.get(key)!;
    slot.settled += Number(r.settled ?? 0);
    slot.delivered += Number(r.delivered ?? 0);
  }
  for (const r of listingRows) {
    const key = PAYMENT_PROTOCOLS.includes(r.protocol as PaymentProtocolKey) ? (r.protocol as PaymentProtocolKey) : "unknown";
    const slot = base.get(key)!;
    slot.listings += Number(r.listings ?? 0);
  }
  return PAYMENT_PROTOCOLS.map((protocol) => {
    const { settled, delivered, listings } = base.get(protocol)!;
    return { protocol, settled, delivered, deliveryRate: deliveryRateOrNull(delivered, settled), listings };
  });
}

export async function readDeliveryByProtocol(): Promise<DeliveryByProtocol | null> {
  const db = getDb();
  if (!db) return null;
  const retrievedAt = new Date().toISOString();
  const since30 = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const protoPu = purchaseProtocolSql("pu");
  const protoList = listingProtocolSql("lp");

  const purchases = async (windowSql: ReturnType<typeof sql>) => {
    const deliveredFlag = `(${deliveredPredicate("pu")})`;
    const raw = await db.execute(sql`
      SELECT bucket AS protocol,
             count(*)::int AS settled,
             count(*) FILTER (WHERE is_delivered)::int AS delivered
      FROM (
        SELECT ${sql.raw(protoPu)} AS bucket,
               ${sql.raw(deliveredFlag)} AS is_delivered
        FROM x402_l1_purchases pu
        WHERE pu.status = 'settled'
          AND ${sql.raw(notPayerUnfundedPredicate("pu"))}
          ${windowSql}
      ) t
      GROUP BY bucket
    `);
    return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as {
      protocol: string;
      settled: number;
      delivered: number;
    }[];
  };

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
      WHERE ${operatorExclusionPredicate("e")}
      GROUP BY 1
    `);
    return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as { protocol: string; listings: number }[];
  };

  const listingRows = await listings();
  const last30dPurchases = await purchases(sql`AND pu.attempted_at >= ${since30}::timestamptz`);
  const allTimePurchases = await purchases(sql``);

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