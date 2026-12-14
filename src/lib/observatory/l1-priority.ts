// ============================================================
// L1 の「優先して毎日買い直す出品」の判定（2026-12-09）。判定はこのファイルの 1 か所だけに置く。
//
// 優先 = 固定ホスト（PRIORITY_SELLER_HOSTS）に一致する ∨ 動的な優先（dynamicPriorityIdsSql の上位 N 本）。
// l1-runner.ts（候補 SQL・予約の窓）と /sellers の「次に買う目安」（src/lib/sellers/next-buy.ts・reader.ts）は
// どちらもここを import する。/sellers は l1-runner を import できない（tests/sellers-no-payment-imports.test.ts）
// ので、このファイルに支払いの依存（viem・payer・l1-runner）を足さない。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { publicPurchaseVisible } from "./blind";
import { DELIVERED_HTTP_MAX, DELIVERED_HTTP_MIN, ACCEPTED_NOT_DONE_HTTP, deliveredHttpOnlyPredicate } from "./delivery";
import { isPathTemplate, PATH_TEMPLATE_PG_REGEX } from "./path-template";
import { censusHostSql } from "./retest-sellers-sql";
import { censusHostOfResourceKey } from "./census-host";

/**
 * Sellers with independently verified organic demand (要件定義v2 2026-08-14
 * §0.5): the rikocr8orh8 Bazaar survey (data 2026-07-28, methodology
 * reproducible, verified against the primary source) names these four as
 * carrying 73% of ALL organic Bazaar calls. The moat is the receipt
 * TIME-SERIES — a settle-through record with 3+ points on an endpoint buyers
 * actually depend on is worth more than 3 one-shot rows on the long tail —
 * so these hosts are pinned to the head of candidate selection and swept on
 * the shorter window below.
 *
 * 2026-12-09: Bazaar の実測（discovery API 47,401 件）では x402.tavily.com の payers30d は 0、x402.twit.sh は 16。
 * それでも外さない——堀は時系列なので、需要が落ちた日に系列を切ると、戻った日に穴が残る。今の需要は
 * 下の動的な優先が上に足す。
 */
export const PRIORITY_SELLER_HOSTS = [
  "x402.twit.sh",
  "x402.tavily.com",
  "stableenrich.dev",
  "api.exa.ai",
] as const;

/**
 * 動的な優先（2026-12-09）。Bazaar の実測の需要（x402_endpoints.quality_payers_30d＝Bazaar の l30DaysUniquePayers）で
 * 毎日買い直す出品を決める。2026-12-09 の実測（Bazaar discovery API 47,401 件）: payers30d ≥ 100 が 24 本、≥ 50 が 74 本。
 *
 * 払い手の数は売り手が自分の財布で水増しできる（実測でも payers ≒ calls の出品が上位に並ぶ）。だから条件は
 * 「被害を上限で締める」形にする。次の全部を満たし、payers の多い順で上位 DYNAMIC_PRIORITY_TOP_N 本まで:
 *   - quality_payers_30d ≥ DYNAMIC_PRIORITY_MIN_PAYERS_30D
 *   - その売り手（payTo かホスト）に、vet402 の settled で届いた購入（deliveredHttpOnlyPredicate）が 1 件以上ある
 *   - 1 回の金額（price_amount＝カタログ accepts[0] の額）≤ DYNAMIC_PRIORITY_MAX_PRICE_UNITS、かつ資産が 6 桁の USDC
 *   - 候補 SQL が買わない形（active でない・https でない・pay_to が無い・未置換のパス）ではない。固定ホストの出品も数えない
 *     （固定ホストはもう優先なので、枠は「上に足す」分だけに使う）
 * 1 回のバッチで水増しに吸われる額は最大 DYNAMIC_PRIORITY_DAILY_EXPOSURE_UNITS（10 本 × $0.05 = $0.5）。
 * 1 日の合計ではない: デモ購入と有料の優先測り直しも runL1Batch を呼び、その時点の上位 10 本で判定し直す。
 * それらは各経路の上限と日次予算 $25 で別に締まる（2026-12-09 検証役の指摘）。
 *
 * 副作用型（送金・購入の名前の出品）は外していない。2026-12-09 の確認: send-token / send-native は 9〜11 月に $0.05 で
 * 数回決済済み、応答はどちらも同じ hash（a29ee2b1…）で引数なしの GET に固定の応答が返っただけ・トークンは動いていない。
 * clashofcoins の shop/x402/buy は 3 回とも settle_failed。除外の規則を作るかは別の判断（今回は範囲外）。
 */
export const DYNAMIC_PRIORITY_MIN_PAYERS_30D = 100;
export const DYNAMIC_PRIORITY_TOP_N = 10;
/** USDC 6 桁で $0.05。 */
export const DYNAMIC_PRIORITY_MAX_PRICE_UNITS = 50_000n;
/**
 * 動的な優先に入れてよい資産: 6 桁の USDC だけ（2026-12-09 監査の指摘）。price_amount を USDC 6 桁と読む上限
 * （DYNAMIC_PRIORITY_MAX_PRICE_UNITS）は、桁の違う資産や USDC 以外では額を守らない。EVM は小文字、Solana は原文で比べる。
 * 値は src/lib/diagnose/assets.ts の PINS（decimals 6）から写した。
 */
export const DYNAMIC_PRIORITY_USDC6_ASSETS: readonly string[] = [
  "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", // Base
  "0xceba9300f2b948710d2653dd7b07f33a8b32118c", // Celo
  "0xaf88d065e77c8cc2239327c5edb3a432268e5831", // Arbitrum
  "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e", // Avalanche
  "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359", // Polygon
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // Solana
];
const usdc6SqlArray = () => sql`ARRAY[${sql.join(DYNAMIC_PRIORITY_USDC6_ASSETS.map((a) => sql`${a}`), sql`, `)}]::text[]`;
/** price_asset の比較の形（normalizedPayTo と同じ: EVM は小文字、それ以外は原文）。 */
export function isUsdc6Asset(asset: string | null | undefined): boolean {
  if (!asset) return false;
  return DYNAMIC_PRIORITY_USDC6_ASSETS.includes(/^0x/i.test(asset) ? asset.toLowerCase() : asset);
}

/** 動的な優先が 1 日に使える額の上限（試験が固定する）。 */
export const DYNAMIC_PRIORITY_DAILY_EXPOSURE_UNITS = BigInt(DYNAMIC_PRIORITY_TOP_N) * DYNAMIC_PRIORITY_MAX_PRICE_UNITS;

/**
 * resource_key is host+path; a priority host matches itself and any path under
 * it — but NOTHING else. The old `${h}%` matched any prefix, so a look-alike
 * host an attacker can register (`api.exa.aique.com/paid` under `api.exa.ai%`,
 * `x402.twit.shady.io/x` under `x402.twit.sh%`) would be pinned to the head of
 * candidate selection and re-purchased daily, siphoning the $25/day budget off
 * the real priority sellers. Anchoring each host on an exact match OR a `/`
 * path boundary closes that. SQL patterns and the JS predicate below are both
 * derived from the same host list so they cannot drift.
 */
const PRIORITY_PATTERNS = PRIORITY_SELLER_HOSTS.flatMap((h) => [h, `${h}/%`]);

/**
 * True iff a catalog resource_key belongs to a fixed priority host: exactly the host,
 * or the host followed by a `/` path. Case-insensitive to mirror SQL ILIKE.
 */
export function isPriorityResourceKey(resourceKey: string): boolean {
  const key = resourceKey.toLowerCase();
  return PRIORITY_SELLER_HOSTS.some((h) => {
    const host = h.toLowerCase();
    return key === host || key.startsWith(`${host}/`);
  });
}

/**
 * `ILIKE ANY(ARRAY[$1, $2, …]::text[])` with each pattern as its own bound
 * parameter — a bare JS array binds as a single scalar on postgres-js and
 * fails with 42809 (wrong object type).
 */
export const prioritySqlArray = () =>
  sql`ARRAY[${sql.join(PRIORITY_PATTERNS.map((p) => sql`${p}`), sql`, `)}]::text[]`;

/**
 * payTo の比較の形: EVM（0x…）は小文字、それ以外（Solana の base58 など）は原文（小文字化すると別のアドレスになる）。
 */
export function normalizedPayTo(payTo: string): string {
  return /^0x/i.test(payTo) ? payTo.toLowerCase() : payTo;
}

/** normalizedPayTo の SQL 版。 */
export const payToNormSql = (col: SQL) => sql`(CASE WHEN ${col} ILIKE '0x%' THEN lower(${col}) ELSE ${col} END)`;

/** censusHostSql の JS 版（resource_key の最初の `/` の前・末尾の `:ポート` を落として小文字）。 */
export function sellerHostOfResourceKey(resourceKey: string): string {
  return censusHostOfResourceKey(resourceKey);
}

/**
 * 動的な優先の出品の id（多くて DYNAMIC_PRIORITY_TOP_N 件）を返す副問い合わせ。相関しないので、1 文の中で何度
 * 使っても Postgres は 1 回だけ評価する（hashed subplan）。
 *
 * publicOnly: /sellers の公開の読み手は盲検中の購入行（blind_until が未来）を実績に数えない（数えると、盲検の購入が
 * 届いたことが「優先」の表示から漏れる）。そのため盲検の期間だけ、公開の目安と買い手の判定が違いうる。
 */
export function dynamicPriorityIdsSql(opts: { publicOnly: boolean }): SQL {
  const vis = (alias: string) => (opts.publicOnly ? sql`AND ${sql.raw(publicPurchaseVisible(alias))}` : sql``);
  return sql`
        SELECT dpe.id FROM x402_endpoints dpe
        WHERE dpe.status = 'active'
          AND dpe.quality_payers_30d >= ${DYNAMIC_PRIORITY_MIN_PAYERS_30D}
          AND (CASE WHEN dpe.price_amount ~ '^[0-9]{1,30}$'
                    THEN dpe.price_amount::numeric <= ${String(DYNAMIC_PRIORITY_MAX_PRICE_UNITS)}::numeric
                    ELSE false END)
          AND (CASE WHEN dpe.price_asset ILIKE '0x%' THEN lower(dpe.price_asset) ELSE dpe.price_asset END) = ANY(${usdc6SqlArray()})
          AND dpe.pay_to IS NOT NULL AND dpe.pay_to <> ''
          AND lower(dpe.resource_url) LIKE 'https://%'
          AND split_part(dpe.resource_url, '?', 1) !~* ${PATH_TEMPLATE_PG_REGEX}
          AND NOT (dpe.resource_key ILIKE ANY(${prioritySqlArray()}))
          AND (
            ${payToNormSql(sql`dpe.pay_to`)} IN (
              SELECT ${payToNormSql(sql`dpp.pay_to`)} FROM x402_l1_purchases dpp
              -- blind-allow: buyer selection counts every delivered row; the public reader passes publicOnly and adds publicPurchaseVisible
              WHERE ${sql.raw(deliveredHttpOnlyPredicate("dpp"))} AND dpp.pay_to IS NOT NULL ${vis("dpp")}
            )
            OR ${censusHostSql(sql`dpe.resource_key`)} IN (
              SELECT ${censusHostSql(sql`dphe.resource_key`)} FROM x402_l1_purchases dph
              -- blind-allow: buyer selection counts every delivered row; the public reader passes publicOnly and adds publicPurchaseVisible
              JOIN x402_endpoints dphe ON dphe.id = dph.endpoint_id
              WHERE ${sql.raw(deliveredHttpOnlyPredicate("dph"))} ${vis("dph")}
            )
          )
        ORDER BY dpe.quality_payers_30d DESC, dpe.id ASC
        LIMIT ${DYNAMIC_PRIORITY_TOP_N}`;
}

/**
 * 優先の判定（SQL）。候補 SQL の is_priority・並びのキー・スイープ窓は全部これを通す。
 */
export function isPrioritySql(idRef: SQL, resourceKeyRef: SQL): SQL {
  return sql`(${resourceKeyRef} ILIKE ANY(${prioritySqlArray()}) OR ${idRef} IN (${dynamicPriorityIdsSql({ publicOnly: false })}))`;
}

// ------------------------------------------------------------
// JS の写像（DB 無しで試験するため。SQL と同じ入力で同じ答えになることを tests/l1-dynamic-priority.pg.test.ts が固定する）
// ------------------------------------------------------------

export type DynamicPriorityEndpoint = {
  id: string;
  resourceKey: string;
  resourceUrl: string;
  status: string;
  payTo: string | null;
  priceAmount: string | null;
  priceAsset: string | null;
  payers30d: number | null;
};

export type DynamicPriorityPurchase = {
  endpointId: string;
  payTo: string | null;
  status: string;
  httpStatusPaid: number | null;
  payloadNonEmpty: boolean | null;
};

/** deliveredHttpOnlyPredicate の JS 版。 */
export function isDeliveredHttpOnly(p: Pick<DynamicPriorityPurchase, "status" | "httpStatusPaid" | "payloadNonEmpty">): boolean {
  return (
    p.status === "settled" &&
    typeof p.httpStatusPaid === "number" &&
    p.httpStatusPaid >= DELIVERED_HTTP_MIN &&
    p.httpStatusPaid <= DELIVERED_HTTP_MAX &&
    p.httpStatusPaid !== ACCEPTED_NOT_DONE_HTTP &&
    p.payloadNonEmpty !== false
  );
}

/** dynamicPriorityIdsSql({ publicOnly: false }) の JS 版。 */
export function selectDynamicPriorityIds(
  endpoints: readonly DynamicPriorityEndpoint[],
  purchases: readonly DynamicPriorityPurchase[],
): string[] {
  const byId = new Map(endpoints.map((e) => [e.id, e]));
  const deliveredPayTos = new Set<string>();
  const deliveredHosts = new Set<string>();
  for (const p of purchases) {
    if (!isDeliveredHttpOnly(p)) continue;
    if (p.payTo) deliveredPayTos.add(normalizedPayTo(p.payTo));
    const ep = byId.get(p.endpointId);
    if (ep) deliveredHosts.add(sellerHostOfResourceKey(ep.resourceKey));
  }
  return endpoints
    .filter((e) => {
      if (e.status !== "active") return false;
      if (e.payers30d === null || e.payers30d < DYNAMIC_PRIORITY_MIN_PAYERS_30D) return false;
      if (e.priceAmount === null || !/^[0-9]{1,30}$/.test(e.priceAmount)) return false;
      if (BigInt(e.priceAmount) > DYNAMIC_PRIORITY_MAX_PRICE_UNITS) return false;
      if (!isUsdc6Asset(e.priceAsset)) return false;
      if (!e.payTo) return false;
      if (!e.resourceUrl.toLowerCase().startsWith("https://")) return false;
      if (isPathTemplate(e.resourceUrl)) return false;
      if (isPriorityResourceKey(e.resourceKey)) return false;
      return deliveredPayTos.has(normalizedPayTo(e.payTo)) || deliveredHosts.has(sellerHostOfResourceKey(e.resourceKey));
    })
    .sort((a, b) => (b.payers30d! - a.payers30d!) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, DYNAMIC_PRIORITY_TOP_N)
    .map((e) => e.id);
}
