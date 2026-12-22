// ============================================================
// 手持ちの支払い資産で直接払える出品の案内（SubEtha 同等の計画 段3・#14 第1段・2026-12-22）。
// 入口: parsePayWith、readPayWithRecords、payWithSql、payWithPublicFields、PAY_WITH_RULE、filterPayable。
//
// 読むだけ。お金は動かさない。決済の道（payments・settlements・billing・spend）は呼ばない。
// 利用者が持っている資産（CAIP-2 のチェーンと、資産のアドレスか記号）を受け、出品の accepts[]
// （x402_endpoints.raw_accepts）にその鎖と資産の組がある物だけを残す。
// 一歩先: vet402 がその鎖とその資産で実際に払って届いたか（L1 の購入記録）を出品ごとに返す。
// ============================================================
import { sql } from "drizzle-orm";
import type { Db, FindListing } from "@/lib/find/reads";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { PAID_ATTEMPT_STATUSES } from "@/lib/observatory/reader";
import {
  canonicalNetworkId,
  eurcAssetForNetwork,
  explorerTxUrl,
  isKnownNetworkFilterInput,
  networkFilterIds,
  usdcAssetForNetwork,
} from "@/lib/observatory/chains";

export const PAY_WITH_QUERY_KEYS = ["pay_network", "pay_asset"] as const;

/** 記号で受ける資産。表に無い鎖の記号は推測せず unknown_asset_symbol にする。 */
const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const EXTRA_SYMBOL_ASSETS: Record<string, Record<string, string>> = {
  USDC: {
    [SOLANA_MAINNET]: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "eip155:137": "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
  },
};

export const PAY_WITH_SYMBOLS = ["USDC", "EURC"] as const;

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ASSET_ID_RE = /^[A-Za-z0-9:._-]{2,128}$/;

export type PayWith = {
  /** Canonical CAIP-2 of the chain the caller holds the asset on. */
  network: string;
  /** Spellings of that chain that can appear in accepts[] and in the purchase ledger. */
  networkIds: string[];
  /** Asset id as the caller would pay it (address or mint). EVM is lower case. */
  asset: string;
  /** Symbol the caller sent, when the asset came from the symbol table. */
  symbol: string | null;
  /** EVM addresses compare without case. Other chains compare exactly. */
  evm: boolean;
};

export type PayWithParse =
  | { ok: true; value: PayWith | null }
  | { ok: false; error: "invalid_pay_with"; reason: "missing_pay_network" | "missing_pay_asset" | "unknown_pay_network" | "invalid_pay_asset" | "unknown_asset_symbol" };

/** 両方なしは null（案内なし）。片方だけ・読めない値は invalid_pay_with。 */
export function parsePayWith(networkRaw: string | null | undefined, assetRaw: string | null | undefined): PayWithParse {
  const n = (networkRaw ?? "").trim();
  const a = (assetRaw ?? "").trim();
  if (networkRaw == null && assetRaw == null) return { ok: true, value: null };
  if (n === "") return { ok: false, error: "invalid_pay_with", reason: "missing_pay_network" };
  if (a === "") return { ok: false, error: "invalid_pay_with", reason: "missing_pay_asset" };
  if (n.length > 128 || !isKnownNetworkFilterInput(n)) {
    return { ok: false, error: "invalid_pay_with", reason: "unknown_pay_network" };
  }
  const network = canonicalNetworkId(n);
  if (!network.includes(":")) return { ok: false, error: "invalid_pay_with", reason: "unknown_pay_network" };
  const evm = network.startsWith("eip155:");
  const ids = networkFilterIds(n);

  const upper = a.toUpperCase();
  if ((PAY_WITH_SYMBOLS as readonly string[]).includes(upper)) {
    const fromTable =
      upper === "USDC" ? usdcAssetForNetwork(network) : upper === "EURC" ? eurcAssetForNetwork(network) : null;
    const asset = fromTable ?? EXTRA_SYMBOL_ASSETS[upper]?.[network] ?? null;
    if (!asset) return { ok: false, error: "invalid_pay_with", reason: "unknown_asset_symbol" };
    return { ok: true, value: { network, networkIds: ids, asset: evm ? asset.toLowerCase() : asset, symbol: upper, evm } };
  }
  if (evm) {
    if (!EVM_ADDRESS_RE.test(a)) return { ok: false, error: "invalid_pay_with", reason: "invalid_pay_asset" };
    return { ok: true, value: { network, networkIds: ids, asset: a.toLowerCase(), symbol: null, evm } };
  }
  if (!ASSET_ID_RE.test(a)) return { ok: false, error: "invalid_pay_with", reason: "invalid_pay_asset" };
  return { ok: true, value: { network, networkIds: ids, asset: a, symbol: null, evm } };
}

export type PayWithAccept = {
  network: string;
  asset: string;
  amount: string | null;
  payTo: string | null;
  scheme: string | null;
};

export type PayWithRecord = {
  accept: PayWithAccept;
  paidAttemptsOnAsset30d: number;
  deliveredOnAsset30d: number;
  lastDeliveredOnAssetAt: string | null;
  lastDeliveredOnAssetTx: string | null;
  lastDeliveredOnAssetNetwork: string | null;
};

const ISO = sql.raw(`'YYYY-MM-DD"T"HH24:MI:SS"Z"'`);
const DELIVERED = sql.raw(deliveredPredicate("pu"));
const PAID_LIST = sql.join(
  PAID_ATTEMPT_STATUSES.map((s) => sql`${s}::text`),
  sql`, `,
);

function textArray(values: readonly string[]) {
  if (values.length === 0) return sql`ARRAY[]::text[]`;
  return sql`ARRAY[${sql.join(
    values.map((v) => sql`${v}::text`),
    sql`, `,
  )}]::text[]`;
}

/**
 * ids の出品のうち、accepts[] に pw の鎖と資産の組がある物と、その組で vet402 が払った L1 の記録。
 * accepts[] の順で最初に合った 1 件を返す。購入は公開してよい行（盲検の期限後）だけを数える。
 */
export function payWithSql(ids: readonly string[], pw: PayWith, windowDays: number) {
  const nets = textArray(pw.networkIds);
  const acceptAsset = pw.evm ? sql`lower(a.value->>'asset') = ${pw.asset}::text` : sql`a.value->>'asset' = ${pw.asset}::text`;
  const paidAsset = pw.evm ? sql`lower(pu.asset) = ${pw.asset}::text` : sql`pu.asset = ${pw.asset}::text`;
  const idList = textArray(ids);
  return sql`
    WITH acc AS (
      SELECT DISTINCT ON (e.id)
             e.id,
             a.value->>'network' AS network,
             a.value->>'asset' AS asset,
             coalesce(a.value->>'amount', a.value->>'maxAmountRequired') AS amount,
             a.value->>'payTo' AS pay_to,
             a.value->>'scheme' AS scheme
      FROM x402_endpoints e
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(e.raw_accepts) = 'array' THEN e.raw_accepts ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS a(value, ord)
      WHERE e.id::text = ANY(${idList})
        AND a.value->>'network' = ANY(${nets})
        AND ${acceptAsset}
      ORDER BY e.id, a.ord
    ),
    paid AS (
      SELECT pu.endpoint_id,
             count(*)::int AS paid_attempts,
             count(*) FILTER (WHERE ${DELIVERED})::int AS delivered
      FROM x402_l1_purchases pu
      JOIN acc ON acc.id = pu.endpoint_id
      WHERE pu.attempted_at > now() - (${windowDays}::int * interval '1 day')
        AND pu.status IN (${PAID_LIST})
        AND ${sql.raw(publicPurchaseVisible("pu"))}
        AND pu.network = ANY(${nets})
        AND ${paidAsset}
      GROUP BY pu.endpoint_id
    ),
    last_delivered AS (
      SELECT DISTINCT ON (pu.endpoint_id)
             pu.endpoint_id, pu.attempted_at, pu.tx_hash, pu.network
      FROM x402_l1_purchases pu
      JOIN acc ON acc.id = pu.endpoint_id
      WHERE pu.attempted_at > now() - (${windowDays}::int * interval '1 day')
        AND pu.status IN (${PAID_LIST})
        AND ${sql.raw(publicPurchaseVisible("pu"))}
        AND ${DELIVERED}
        AND pu.network = ANY(${nets})
        AND ${paidAsset}
      ORDER BY pu.endpoint_id, pu.attempted_at DESC
    )
    SELECT acc.id::text AS id,
           acc.network, acc.asset, acc.amount, acc.pay_to, acc.scheme,
           coalesce(paid.paid_attempts, 0) AS paid_attempts,
           coalesce(paid.delivered, 0) AS delivered,
           to_char(ld.attempted_at AT TIME ZONE 'utc', ${ISO}) AS last_delivered_at,
           ld.tx_hash AS last_tx,
           ld.network AS last_network
    FROM acc
    LEFT JOIN paid ON paid.endpoint_id = acc.id
    LEFT JOIN last_delivered ld ON ld.endpoint_id = acc.id`;
}

const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

export function payWithRecordFromRow(r: Record<string, unknown>): PayWithRecord {
  return {
    accept: {
      network: String(r.network),
      asset: String(r.asset),
      amount: str(r.amount),
      payTo: str(r.pay_to),
      scheme: str(r.scheme),
    },
    paidAttemptsOnAsset30d: Number(r.paid_attempts ?? 0),
    deliveredOnAsset30d: Number(r.delivered ?? 0),
    lastDeliveredOnAssetAt: str(r.last_delivered_at),
    lastDeliveredOnAssetTx: str(r.last_tx),
    lastDeliveredOnAssetNetwork: str(r.last_network),
  };
}

export type PayWithReader = (
  observatoryIds: readonly string[],
  pw: PayWith,
) => Promise<Map<string, PayWithRecord>>;

export async function readPayWithRecords(
  db: Db,
  observatoryIds: readonly string[],
  pw: PayWith,
  windowDays: number,
): Promise<Map<string, PayWithRecord>> {
  const out = new Map<string, PayWithRecord>();
  if (observatoryIds.length === 0) return out;
  const raw = await db.execute(payWithSql(observatoryIds, pw, windowDays));
  for (const r of rowsOf(raw)) out.set(String(r.id), payWithRecordFromRow(r));
  return out;
}

/** 合う出品（順位はそのまま）と、合わずに外した数。 */
export function filterPayable(
  ranked: readonly FindListing[],
  records: ReadonlyMap<string, PayWithRecord>,
): { payable: FindListing[]; notPayable: number } {
  const payable = ranked.filter((s) => records.has(s.observatoryId));
  return { payable, notPayable: ranked.length - payable.length };
}

export type PayWithVerdict = "delivered_with_this_asset" | "paid_with_this_asset_not_delivered" | "delivered_with_other_payment_only";

export function payWithVerdict(rec: PayWithRecord): PayWithVerdict {
  if (rec.deliveredOnAsset30d > 0) return "delivered_with_this_asset";
  if (rec.paidAttemptsOnAsset30d > 0) return "paid_with_this_asset_not_delivered";
  return "delivered_with_other_payment_only";
}

/** 1 行に足す公開の欄。 */
export function payWithPublicFields(rec: PayWithRecord) {
  const txNetwork = rec.lastDeliveredOnAssetNetwork ?? rec.accept.network;
  return {
    pay_with: {
      accept: {
        network: rec.accept.network,
        asset: rec.accept.asset,
        amount: rec.accept.amount,
        pay_to: rec.accept.payTo,
        scheme: rec.accept.scheme,
      },
      verdict: payWithVerdict(rec),
      paid_attempts_on_asset_30d: rec.paidAttemptsOnAsset30d,
      delivered_on_asset_30d: rec.deliveredOnAsset30d,
      last_delivered_on_asset_at: rec.lastDeliveredOnAssetAt,
      last_delivered_on_asset_tx_url: explorerTxUrl(txNetwork, rec.lastDeliveredOnAssetTx),
    },
  };
}

/** 応答の上に足す要約。 */
export function payWithSummary(pw: PayWith, payable: number, notPayable: number) {
  return {
    network: pw.network,
    asset: pw.asset,
    symbol: pw.symbol,
    payable,
    not_payable: notPayable,
    rule: PAY_WITH_RULE,
  };
}

export const PAY_WITH_RULE =
  "pay_network and pay_asset name an asset the caller already holds. pay_network is a CAIP-2 id or a published slug such as base or solana. pay_asset is the asset address on that chain, or the symbol USDC or EURC where vet402 knows its address on that chain. A listing is kept when one entry in its 402 accepts names that chain and that asset, and left out otherwise. EVM addresses match without case. Other asset ids match exactly. Listings that match the job and meet the delivered bar but accept neither are counted in not_payable and left out. accept is the first matching entry, as the seller published it, and amount is in the base units of that asset. verdict reads the vet402 paid tests in the last 30 days on that chain with that asset. delivered_with_this_asset means at least one of them delivered. paid_with_this_asset_not_delivered means vet402 paid with it and none delivered. delivered_with_other_payment_only means the delivered record comes from other chains or assets. last_delivered_on_asset_tx_url links the latest delivered payment with that asset. vet402 reads records and makes no payment.";
