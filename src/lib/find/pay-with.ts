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
import type { JobRoles } from "@/lib/find/fit";
import {
  countLeftOut,
  emptyLeftOut,
  filterPayablePoolForCall,
  type CallFilterActive,
  type LeftOutCounts,
} from "@/lib/find/call-filter";
import { rankFindAlternatives, type ProtectFindRanking } from "@/lib/find/rank";
import { PAY_WITH_POOL_SIZE } from "@/lib/find/pool";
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
import { RLUSD_ISSUER } from "@/lib/observatory/xrpl402-payer";

export const PAY_WITH_QUERY_KEYS = ["pay_network", "pay_asset"] as const;

/** 記号で受ける資産。表に無い鎖の記号は推測せず unknown_asset_symbol にする。 */
const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
/**
 * Algorand mainnet。CAIP-2 の reference は 32 文字までなので、目録には切った形（1,700 件）と genesis の全体（88 件）が
 * 並んでいる（2026-12-22 実測）。chains.ts の絞り込みの綴りは Algorand を持たないので、ここだけで同じ鎖として扱う。
 */
const ALGORAND_MAINNET_CAIP2 = "algorand:wGHE2Pwdvd7S12BL5FaOP20EGYesN73k";
const ALGORAND_MAINNET_GENESIS = "algorand:wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8=";
const LOCAL_NETWORKS: Record<string, { network: string; ids: string[] }> = {
  [ALGORAND_MAINNET_CAIP2]: { network: ALGORAND_MAINNET_CAIP2, ids: [ALGORAND_MAINNET_CAIP2, ALGORAND_MAINNET_GENESIS] },
  [ALGORAND_MAINNET_GENESIS]: { network: ALGORAND_MAINNET_CAIP2, ids: [ALGORAND_MAINNET_CAIP2, ALGORAND_MAINNET_GENESIS] },
  algorand: { network: ALGORAND_MAINNET_CAIP2, ids: [ALGORAND_MAINNET_CAIP2, ALGORAND_MAINNET_GENESIS] },
};

/**
 * 同じ資産の別の綴り（2026-12-22 に本番の accepts で見た物だけ）。記号で引けて、どれか 1 つを渡せば全部で照合する。
 * Stellar の Circle USDC は SAC の契約 id（2,180 件）と code:issuer（45 件）。XRPL の RLUSD は通貨コードの 16 進（3,536 件）と記号。
 */
type AssetGroup = { network: string; symbol: string; ids: string[] };
const ASSET_GROUPS: AssetGroup[] = [
  { network: SOLANA_MAINNET, symbol: "USDC", ids: ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"] },
  { network: "eip155:137", symbol: "USDC", ids: ["0x3c499c542cef5e3811e1192ce70d8cc03d5c3359"] },
  {
    network: "stellar:pubnet",
    symbol: "USDC",
    ids: [
      "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
      "USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    ],
  },
  { network: "xrpl:0", symbol: "RLUSD", ids: ["524C555344000000000000000000000000000000", "RLUSD"] },
  { network: ALGORAND_MAINNET_CAIP2, symbol: "USDC", ids: ["31566704"] },
  { network: "hedera:mainnet", symbol: "USDC", ids: ["0.0.456858"] },
];

export const PAY_WITH_SYMBOLS = ["USDC", "EURC", "RLUSD"] as const;

const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ASSET_ID_RE = /^[A-Za-z0-9:._=-]{2,128}$/;

export type PayWith = {
  /** Canonical CAIP-2 of the chain the caller holds the asset on. */
  network: string;
  /** Spellings of that chain that can appear in accepts[] and in the purchase ledger. */
  networkIds: string[];
  /** Asset id as the caller would pay it (address or mint). EVM is lower case. The first of assets. */
  asset: string;
  /** Every spelling of that asset on that chain that vet402 matches. EVM is lower case. */
  assets: string[];
  /** Symbol the caller sent, when the asset came from the symbol table. */
  symbol: string | null;
  /** EVM addresses compare without case. Other chains compare exactly. */
  evm: boolean;
};

export type PayWithReason =
  | "missing_pay_network"
  | "missing_pay_asset"
  | "unknown_pay_network"
  | "invalid_pay_asset"
  | "unknown_asset_symbol";

export const PAY_WITH_REASONS: readonly PayWithReason[] = [
  "missing_pay_network",
  "missing_pay_asset",
  "unknown_pay_network",
  "invalid_pay_asset",
  "unknown_asset_symbol",
];

export type PayWithParse =
  | { ok: true; value: PayWith | null }
  | { ok: false; error: "invalid_pay_with"; reason: PayWithReason };

function resolveNetwork(n: string): { network: string; ids: string[] } | null {
  const local = [n, n.toLowerCase()].find((k) => Object.hasOwn(LOCAL_NETWORKS, k));
  if (local !== undefined) return LOCAL_NETWORKS[local]!;
  if (n.length > 128 || !isKnownNetworkFilterInput(n)) return null;
  const network = canonicalNetworkId(n);
  if (!network.includes(":")) return null;
  return { network, ids: networkFilterIds(n) };
}

function symbolAssets(network: string, symbol: string): string[] | null {
  const group = ASSET_GROUPS.find((g) => g.network === network && g.symbol === symbol);
  if (group) return group.ids;
  const one = symbol === "USDC" ? usdcAssetForNetwork(network) : symbol === "EURC" ? eurcAssetForNetwork(network) : null;
  return one ? [one] : null;
}

/** その網で受ける支払い資産（記号と綴り）。上の表と chains.ts から引くだけで、別の表は持たない。 */
export function payableAssetsOnNetwork(network: string): { symbol: (typeof PAY_WITH_SYMBOLS)[number]; ids: string[] }[] {
  return PAY_WITH_SYMBOLS.flatMap((symbol) => {
    const ids = symbolAssets(network, symbol);
    return ids ? [{ symbol, ids }] : [];
  });
}

/** 記号・表の綴り・1 つの id を、同じ資産の綴り一覧に直す（ERC-8004 の token 照合で使う）。 */
export function assetSpellingsOnNetwork(network: string, asset: string): string[] | null {
  const a = asset.trim();
  if (!a) return null;
  const upper = a.toUpperCase();
  if ((PAY_WITH_SYMBOLS as readonly string[]).includes(upper)) return symbolAssets(network, upper);
  const group = ASSET_GROUPS.find((g) => g.network === network && g.ids.includes(a));
  if (group) return group.ids;
  if (network === "xrpl:0" && a.toUpperCase().startsWith("RLUSD:")) {
    const issuer = a.slice(a.indexOf(":") + 1);
    return issuer === RLUSD_ISSUER ? symbolAssets(network, "RLUSD") : null;
  }
  if (network.startsWith("eip155:") && EVM_ADDRESS_RE.test(a)) return [a];
  const usdc = usdcAssetForNetwork(network);
  if (usdc && a.toLowerCase() === usdc.toLowerCase()) return [usdc];
  const eurc = eurcAssetForNetwork(network);
  if (eurc && a.toLowerCase() === eurc.toLowerCase()) return [eurc];
  return null;
}

/** 両方なしは null（案内なし）。片方だけ・読めない値は invalid_pay_with。 */
export function parsePayWith(networkRaw: string | null | undefined, assetRaw: string | null | undefined): PayWithParse {
  const n = (networkRaw ?? "").trim();
  const a = (assetRaw ?? "").trim();
  if (networkRaw == null && assetRaw == null) return { ok: true, value: null };
  if (n === "") return { ok: false, error: "invalid_pay_with", reason: "missing_pay_network" };
  if (a === "") return { ok: false, error: "invalid_pay_with", reason: "missing_pay_asset" };
  const net = resolveNetwork(n);
  if (!net) return { ok: false, error: "invalid_pay_with", reason: "unknown_pay_network" };
  const { network, ids } = net;
  const evm = network.startsWith("eip155:");
  const norm = (v: string) => (evm ? v.toLowerCase() : v);
  const value = (assets: string[], symbol: string | null): PayWithParse => {
    const list = [...new Set(assets.map(norm))];
    return { ok: true, value: { network, networkIds: ids, asset: list[0]!, assets: list, symbol, evm } };
  };

  const upper = a.toUpperCase();
  if ((PAY_WITH_SYMBOLS as readonly string[]).includes(upper)) {
    const assets = symbolAssets(network, upper);
    if (!assets) return { ok: false, error: "invalid_pay_with", reason: "unknown_asset_symbol" };
    return value(assets, upper);
  }
  if (evm) {
    if (!EVM_ADDRESS_RE.test(a)) return { ok: false, error: "invalid_pay_with", reason: "invalid_pay_asset" };
    return value([a], null);
  }
  if (!ASSET_ID_RE.test(a)) return { ok: false, error: "invalid_pay_with", reason: "invalid_pay_asset" };
  // 表にある綴りの 1 つなら、同じ資産の他の綴りも照合する。
  const group = ASSET_GROUPS.find((g) => g.network === network && g.ids.includes(a));
  return value(group ? group.ids : [a], null);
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 出品の id を uuid[] で渡す。text に直して比べると主キーの索引が使えず、本番で Parallel Seq Scan になった
 * （2026-12-22 点検 H1: cost 196007 → uuid[] で Bitmap Index Scan on x402_endpoints_pkey cost 7074）。
 * uuid の形でない id は落とす（DB の id はすべて uuid）。
 */
export function uuidArray(values: readonly string[]) {
  const ok = values.filter((v) => UUID_RE.test(v));
  if (ok.length === 0) return sql`ARRAY[]::uuid[]`;
  return sql`ARRAY[${sql.join(
    ok.map((v) => sql`${v}::uuid`),
    sql`, `,
  )}]::uuid[]`;
}

/**
 * ids の出品のうち、accepts[] に pw の鎖と資産の組がある物と、その組で vet402 が払った L1 の記録。
 * accepts[] の順で最初に合った 1 件を返す。購入は公開してよい行（盲検の期限後）だけを数える。
 */
export function payWithSql(ids: readonly string[], pw: PayWith, windowDays: number) {
  const nets = textArray(pw.networkIds);
  const assets = textArray(pw.assets);
  const acceptAsset = pw.evm ? sql`lower(a.value->>'asset') = ANY(${assets})` : sql`a.value->>'asset' = ANY(${assets})`;
  const paidAsset = pw.evm ? sql`lower(pu.asset) = ANY(${assets})` : sql`pu.asset = ANY(${assets})`;
  const idList = uuidArray(ids);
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
      WHERE e.id = ANY(${idList})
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

const RANK_ALL = Number.MAX_SAFE_INTEGER;

/**
 * 払える出品だけで順位を付け直し、上から cap 件を返す。
 * 照合は候補の全行（同じ resource_key の重複も含む）に当て、払える行だけで重複を消す。
 * 先に重複を消すと、accepts の無い行が残って、払える行が落ちる（2026-12-22 点検 L5）。
 * notPayable は job に合って足切りを越えたのに、その鎖でその資産を受けない resource_key の数。
 */
export type PlainGetRankOpts = {
  callFilter: CallFilterActive;
  schemaFor: (observatoryId: string) => unknown | null | undefined;
};

export async function rankPayable(
  pool: readonly FindListing[],
  opts: {
    excludeUrl: string | null;
    job: JobRoles | null | undefined;
    protectRanking: ProtectFindRanking | null | undefined;
    cap: number;
    payWith: PayWith;
    reader: PayWithReader;
    plainGet?: PlainGetRankOpts | null;
  },
): Promise<{
  alternatives: FindListing[];
  records: Map<string, PayWithRecord>;
  payable: number;
  notPayable: number;
  leftOut: LeftOutCounts;
  /** call と max_usd の後に残った売り手の数（件数の上限と判定の前）。 */
  kept: number;
}> {
  const { excludeUrl, job, protectRanking, cap, payWith, reader, plainGet } = opts;
  const allFit = rankFindAlternatives([...pool], excludeUrl, RANK_ALL, job, protectRanking).alternatives;
  const ids = [...new Set(pool.map((s) => s.observatoryId))];
  const records = await reader(ids, payWith);
  const payablePool = pool.filter((s) => records.has(s.observatoryId));
  const payRankedBeforeCall =
    payablePool.length === 0
      ? []
      : rankFindAlternatives(payablePool, excludeUrl, RANK_ALL, job, protectRanking).alternatives;
  const payableKeysBefore = new Set(payRankedBeforeCall.map((s) => s.resourceKey.toLowerCase()));
  const notPayable = allFit.filter((s) => !payableKeysBefore.has(s.resourceKey.toLowerCase())).length;
  let rankInput = payablePool;
  let leftOut = emptyLeftOut();
  if (plainGet) {
    const schemaFor = plainGet.schemaFor;
    leftOut = countLeftOut(payablePool, payableKeysBefore, records, schemaFor, plainGet.callFilter.maxMicros, plainGet.callFilter.call !== null);
    rankInput = filterPayablePoolForCall(payablePool, records, schemaFor, plainGet.callFilter.maxMicros, plainGet.callFilter.call !== null);
  }
  const ranked =
    rankInput.length === 0
      ? []
      : rankFindAlternatives(rankInput, excludeUrl, RANK_ALL, job, protectRanking).alternatives;
  // その網と資産で届いた実績のある行を先に。中の順は今までの順位のまま（2026-12-30: 実績 0 の行が 1 位だった）。
  const deliveredHere = (s: FindListing) => (records.get(s.observatoryId)?.deliveredOnAsset30d ?? 0) > 0;
  const payRanked = [...ranked.filter(deliveredHere), ...ranked.filter((s) => !deliveredHere(s))];
  return {
    alternatives: payRanked.slice(0, Math.max(0, cap)),
    records: new Map(records),
    payable: payRankedBeforeCall.length,
    notPayable,
    leftOut,
    kept: payRanked.length,
  };
}

/** 判定の後の並べ方に渡す物。名指しが無ければ null。 */
export function payPickOf(pw: PayWith | null, records: ReadonlyMap<string, PayWithRecord> | null) {
  return pw && { network: pw.network, deliveredHere: (s: FindListing) => (records?.get(s.observatoryId)?.deliveredOnAsset30d ?? 0) > 0 };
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
  "pay_network and pay_asset name an asset the caller already holds. pay_network is a CAIP-2 id or a published slug such as base or solana. pay_asset is the asset id on that chain, or one of the symbols USDC, EURC and RLUSD where vet402 knows its id on that chain. Where vet402 has seen the same asset under two ids on a chain, such as the Stellar USDC contract and USDC with its issuer, either id matches both. For each use word, vet402 reads up to " +
  PAY_WITH_POOL_SIZE +
  " listings that meet the delivered bar and matches the 402 accepts of each. A listing is kept when one entry in its 402 accepts names that chain and that asset, and left out otherwise. EVM addresses match without case. Other asset ids match exactly. not_payable counts the listings that fit the job and meet the delivered bar but do not accept that asset on that chain. accept is the first matching entry, as the seller published it, and amount is in the base units of that asset. verdict reads the vet402 paid tests in the last 30 days on that chain with that asset. delivered_with_this_asset means at least one of them delivered. paid_with_this_asset_not_delivered means vet402 paid with it and none delivered. delivered_with_other_payment_only means the delivered record comes from other chains or assets. Rows that delivered with that asset on that chain come first, and check in a row is the answer for that chain. last_delivered_on_asset_tx_url links the latest delivered payment with that asset. vet402 reads records and makes no payment.";
