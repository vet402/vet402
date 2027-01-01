// どの階層の L0 実行でも、次に当たる出品を先頭に置く（D-01）。
//
// (a) 公開判定が fail で、最新プローブより後にカタログの宣言が変わった出品。
//     catalog-sync は毎回 last_seen_at を now() にするだけで、price_amount /
//     price_asset / pay_to / network / method の変更時刻は残さない。catalog-diff も
//     掲載の出入りと settle_drop だけ。だから「変わった時刻」は使えず、最新プローブ行に
//     残した比べた宣言（raw_response_meta.declared と method 列）と今のカタログの不一致で見る。
// (a') 旧規則の行に乗った公開 fail（needsRuleChangeReprobeSql）で、c1 の掲載窓（30 日）の外のもの。
//     最新行に declared が無くても入る。
// 優先は組をまたいで 1 登録ドメイン PRIORITY_PER_DOMAIN（5）件まで、全体 REPROBE_PRIORITY_LIMIT（50）件まで。
// (b) 7 日以内の異議のあと、まだプローブが無い出品。署名付きは disputes、
//     フォームは record_subscriptions（kind = dispute）。メールだけでは無い。
//     異議は (a)(a') が使わなかった枠だけを使う（異議を大量に出しても公開 fail の測り直しを押し出せない）。
// (d) 直近 30 日に届いた active で、最後の L0 が 40 時間より古い出品（l0-delivered-cadence.ts・組 5）。
//     cdp_bazaar / circle_discovery / vet402_delivery_ledger / 形の分かる seller_retest_request。
//     宣言ずれ・旧規則・異議・delisted・protect より後で、残り枠だけ（枠の上限は同じ 50・5）。
// (c) 目録から外れた（delisted）公開 fail（2026-12-21 DL1・DELISTED_FAIL_PRIORITY_CLASS）。delisted_at が
//     DELISTED_FAIL_REPROBE_DAYS（30）日以内、直近 2 回が連続 fail、最新プローブから DELISTED_FAIL_MIN_PROBE_AGE_HOURS（24）時間以上。
//     最新プローブが delisted_at より後の出品も入れる（普通の列は外れた後に測らないので、組 (c) で測り直した出品だけ）。
//     組 (c) で pass に戻した出品を 30 日まで毎日見張り、また 2 回 fail なら BLOCK に戻すため。外れた時に pass だった出品は入らない。
//     (a)(a')(b) が使わなかった枠だけを使う。410 で閉じた出品（bazaar-retired-410.ts の reconcile）と、
//     最新の答えが HTTP 410 の出品は入れない（売り手が自分で引退を告げている。1 出品あたり 410 を 1 回受けたら止まるので、
//     30 日毎日測り直すより呼び出しが少ない）。測り直しは L0 の行を書くだけで、status は delisted のまま。
//
// 同じ登録ドメインは同時 1 件、開始の間隔は旧規則の測り直しと同じ 1 秒
// （l0-rule-change-reprobe.ts の REPROBE_MIN_INTERVAL_MS）。
import { attachDeclarationFreshness, declarationFreshnessSelectSql, type DeclarationNotCurrentMeta } from "./declaration-current";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { toCaip2 } from "./chains";
import { MIN_CONSECUTIVE_FAILS_TO_PUBLISH } from "./l0-probe";
import { needsRuleChangeReprobeSql } from "./l0-rule-change";
import { SETTLEMENT_WINDOW_DAYS } from "./coverage";
import { REPROBE_MIN_INTERVAL_MS } from "./l0-rule-change-reprobe";
import { notPathTemplateSql } from "./path-template";
import { notSellerRetestRequestSourceSql } from "./seller-retest-requests";
import { registeredDomainOf } from "./registered-domain";
import {
  DELISTED_FAIL_MIN_PROBE_AGE_HOURS,
  DELISTED_FAIL_PRIORITY_CLASS,
  DELISTED_FAIL_REPROBE_DAYS,
  DELIVERED_CADENCE_PRIORITY_CLASS,
  PROTECT_TERMS_PRIORITY_CLASS,
  PROTECT_TERMS_STALE_PROBE_HOURS,
  DISPUTE_PRIORITY_DAYS,
  PRIORITY_CLASS,
  PRIORITY_LEASE_NAME,
  PRIORITY_LEASE_TTL_SECONDS,
  PRIORITY_MIN_PROBE_AGE_MINUTES,
  ENDPOINT_LEASE_TTL_SECONDS,
  PRIORITY_MAX_PAGES,
  PRIORITY_PAGE_SIZE,
  PRIORITY_PER_DOMAIN,
  PRIORITY_REQUEST_TOTAL_MS,
  REPROBE_PRIORITY_LIMIT,
} from "./reprobe-priority-const";
import { deliveredCadencePriorityEligibleSql } from "./l0-delivered-cadence";

export {
  DELISTED_FAIL_MIN_PROBE_AGE_HOURS,
  DELISTED_FAIL_PRIORITY_CLASS,
  DELISTED_FAIL_REPROBE_DAYS,
  DELIVERED_CADENCE_PRIORITY_CLASS,
  PROTECT_TERMS_PRIORITY_CLASS,
  PROTECT_TERMS_STALE_PROBE_HOURS,
  ENDPOINT_LEASE_TTL_SECONDS,
  PRIORITY_REQUEST_TOTAL_MS,
  PRIORITY_PER_DOMAIN,
  DISPUTE_PRIORITY_DAYS,
  PRIORITY_CLASS,
  PRIORITY_LEASE_NAME,
  PRIORITY_LEASE_TTL_SECONDS,
  PRIORITY_MIN_PROBE_AGE_MINUTES,
  REPROBE_PRIORITY_LIMIT,
};

/** toCaip2 の `key === "..."` と同じ鍵。足すときは両方と tests/reprobe-priority.test.ts。 */
export const CAIP2_SLUG_KEYS = [
  "base",
  "base-sepolia",
  "celo",
  "polygon",
  "kaia",
  "arc",
  "arc-testnet",
  "solana",
  "solana-mainnet",
  "solana-devnet",
  "xrpl",
  "xrpl:mainnet",
] as const;

/** 登録ドメインあたり、優先プローブの開始間隔。旧規則の測り直しの下限と同じ。 */
export const PRIORITY_DOMAIN_INTERVAL_MS = REPROBE_MIN_INTERVAL_MS;

export type PriorityCandidate = {
  id: string;
  resourceUrl: string;
  method: string | null;
  payTo: string | null;
  network: string | null;
  priceAmount: string | null;
  priceAsset: string | null;
  source: string | null;
  ruleChangeReprobe: boolean;
  /** PRIORITY_CLASS の値か DELISTED_FAIL_PRIORITY_CLASS。 */
  priorityClass: number;
  /** 宣言が今のものでないとき（declaration-current.ts）。通常の列と同じく probe に渡す（2026-12-10）。 */
  declarationNotCurrent?: DeclarationNotCurrentMeta;
};

/** 出品 URL の登録ドメイン。読めない URL は文字列そのもの。 */
export function resourceRegisteredDomain(resourceUrl: string): string {
  try {
    return registeredDomainOf(new URL(resourceUrl).hostname);
  } catch {
    return registeredDomainOf(resourceUrl);
  }
}

/** 出品 URL のホスト（l0OrderBy の host 分割と同じ粒度）。 */
export function probeResourceHost(resourceUrl: string): string {
  try {
    return new URL(resourceUrl).hostname.toLowerCase();
  } catch {
    return resourceUrl.toLowerCase();
  }
}

/**
 * 最新プローブが比べた宣言と、今のカタログが違うか。
 * declared が無い行は価格・資産・受取先・網を推測しない（method 列だけ見る）。
 * 網は toCaip2 に寄せてから比べる（プローブは declared.network に CAIP-2 を書く）。
 * method 未宣言は GET で測るので、カタログの null とプローブの GET は違いではない。
 */
export function declarationDrifted(input: {
  probeMethod: string | null;
  declared: { amount?: unknown; asset?: unknown; payTo?: unknown; network?: unknown } | null;
  catalog: {
    method: string | null;
    priceAmount: string | null;
    priceAsset: string | null;
    payTo: string | null;
    network: string | null;
  };
}): boolean {
  const sent = (input.probeMethod ?? "").toUpperCase();
  // 空文字は未宣言。プローブは null を GET にする。SQL の nullif(..., '') と同じ。
  const catalogRaw = input.catalog.method;
  const catalogMethod = (catalogRaw === null || catalogRaw === "" ? "GET" : catalogRaw).toUpperCase();
  if (sent !== catalogMethod) return true;
  const declared = input.declared;
  if (declared === null) return false;
  if (textOrNull(declared.amount) !== input.catalog.priceAmount) return true;
  if (textOrNull(declared.asset) !== input.catalog.priceAsset) return true;
  if (textOrNull(declared.payTo) !== input.catalog.payTo) return true;
  if (toCaip2(textOrNull(declared.network)) !== toCaip2(input.catalog.network)) return true;
  return false;
}

/** 到達失敗の理由（l0-probe.ts の classifyNetworkError で fail になるもの）。この行は宣言を比べていない。 */
export const REACH_FAILURE_REASONS = ["dns", "timeout", "network"] as const;

export type ProbeRowForDrift = {
  verdict: string;
  method: string | null;
  failReason: string | null;
  rawResponseMeta: Record<string, unknown> | null;
};

/** 宣言を比べていない到達失敗の行か（declared が無い dns / timeout / network）。 */
export function isReachFailureRow(row: ProbeRowForDrift): boolean {
  const reach = (REACH_FAILURE_REASONS as readonly string[]).includes(row.failReason ?? "");
  const hasDeclared = row.rawResponseMeta !== null && Object.prototype.hasOwnProperty.call(row.rawResponseMeta, "declared");
  return reach && !hasDeclared;
}

/**
 * 組 0 の判定（純関数。reprobePrioritySql の cmp と同じ）。新しい順の行。
 * 公開判定が fail で、公開 fail を作っている新しい MIN 行のうち到達失敗でない一番新しい行の宣言が、
 * 今のカタログと違う。優先の測り直しが 1 回タイムアウトしても、その前の比べた行で判定し続ける。
 * MIN 行がどれも到達失敗なら、公開 fail は到達の話なので組 0 には入れない。
 */
export function publishedFailDrifted(
  newestFirst: readonly ProbeRowForDrift[],
  catalog: Parameters<typeof declarationDrifted>[0]["catalog"],
): boolean {
  const head = newestFirst.slice(0, MIN_CONSECUTIVE_FAILS_TO_PUBLISH);
  if (head.length < MIN_CONSECUTIVE_FAILS_TO_PUBLISH || head.some((r) => r.verdict !== "fail")) return false;
  const cmp = head.find((r) => !isReachFailureRow(r));
  if (!cmp) return false;
  const declared = cmp.rawResponseMeta?.declared;
  return declarationDrifted({
    probeMethod: cmp.method,
    declared: declared && typeof declared === "object" ? (declared as Record<string, unknown>) : null,
    catalog,
  });
}

function textOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value : String(value);
}

function caip2Sql(value: SQL): SQL {
  const branches = CAIP2_SLUG_KEYS.map((key) => sql`WHEN ${key} THEN ${toCaip2(key)}`);
  return sql`(CASE lower(${value}) ${sql.join(branches, sql` `)} ELSE ${value} END)`;
}

/** 到達失敗の行（別名 r）。isReachFailureRow と同じ。 */
function reachFailureRowSql(r: string): SQL {
  const a = sql.raw(r);
  const reasons = sql.join(REACH_FAILURE_REASONS.map((x) => sql`${x}`), sql`, `);
  return sql`(${a}.fail_reason IN (${reasons}) AND NOT coalesce(${a}.raw_response_meta ? 'declared', false))`;
}

/**
 * 比べる行（別名 cmp）と出品 e の宣言が違う。declarationDrifted と同じ表。
 * cmp は公開 fail を作る新しい MIN 行のうち到達失敗でない一番新しい行（publishedFailDrifted と同じ）。
 */
function declarationDriftSql(): SQL {
  const declared = sql`cmp.raw_response_meta->'declared'`;
  const norm = (side: SQL) => sql`nullif(${caip2Sql(side)}, '')`;
  return sql`(cmp.probed_at IS NOT NULL AND (
    upper(cmp.method) IS DISTINCT FROM upper(coalesce(nullif(e.method, ''), 'GET'))
    OR (
      cmp.raw_response_meta ? 'declared'
      AND (
        (${declared}->>'amount') IS DISTINCT FROM e.price_amount
        OR (${declared}->>'asset') IS DISTINCT FROM e.price_asset
        OR (${declared}->>'payTo') IS DISTINCT FROM e.pay_to
        OR ${norm(sql`${declared}->>'network'`)} IS DISTINCT FROM ${norm(sql`e.network`)}
      )
    )
  ))`;
}

function disputeWindowSql(): SQL {
  return sql`created_at > now() - make_interval(days => ${DISPUTE_PRIORITY_DAYS})`;
}

/**
 * 最新プローブより後の、7 日以内の異議のうち一番古い時刻。無ければ NULL（= 待っていない）。
 * 同時刻（probed_at = created_at）は測り済みとする。別のメールで送り直しても一番古い時刻は動かない。
 */
function disputeAtSql(formTable: boolean): SQL {
  const signed = sql`SELECT created_at FROM disputes WHERE endpoint_id = e.id AND ${disputeWindowSql()}`;
  const union = formTable
    ? sql`${signed} UNION ALL SELECT created_at FROM record_subscriptions WHERE endpoint_id = e.id AND kind = 'dispute' AND ${disputeWindowSql()}`
    : signed;
  return sql`(SELECT min(u.created_at) FROM (${union}) u WHERE latest.probed_at IS NULL OR u.created_at > latest.probed_at)`;
}

/** delisted で、外れてから DELISTED_FAIL_REPROBE_DAYS 日以内（出品 e の列だけ。laterals の前に絞る）。 */
function delistedWindowSql(): SQL {
  return sql`(e.status = 'delisted' AND e.delisted_at > now() - make_interval(days => ${DELISTED_FAIL_REPROBE_DAYS}))`;
}

/**
 * 組 (c): delisted の公開 fail か、外れた後に組 (c) で測った出品。410 で閉じた出品（最新の delisted 出来事が bazaar_retired_410）と、
 * 最新プローブの答えが HTTP 410 の出品は外す。最新プローブが DELISTED_FAIL_MIN_PROBE_AGE_HOURS より新しいものも外す。
 */
function delistedFailSql(): SQL {
  return sql`(${delistedWindowSql()}
    AND (pub.published_fail OR latest.probed_at > e.delisted_at)
    AND latest.probed_at < now() - make_interval(hours => ${DELISTED_FAIL_MIN_PROBE_AGE_HOURS})
    AND latest.http_status IS DISTINCT FROM 410
    AND NOT coalesce((
      SELECT de.prev_value->>'reconcile' = 'bazaar_retired_410'
      FROM x402_delisting_events de
      WHERE de.endpoint_id = e.id AND de.event_type = 'delisted'
      ORDER BY de.created_at DESC NULLS LAST, de.id DESC
      LIMIT 1
    ), false))`;
}

/**
 * 優先候補。階層の WHERE は掛けない（c1 の 30 日窓の外が、この欠陥の本体）。
 * active かつパステンプレート以外。最新プローブが PRIORITY_MIN_PROBE_AGE_MINUTES より新しい出品は外す。
 * 並びは組（PRIORITY_CLASS）の順: 宣言ずれの公開 fail → 旧規則の公開 fail → 異議 → delisted の公開 fail（組 (c)）。
 * 異議は前の 2 組が、組 (c) は前の 3 組が使わなかった枠だけを使う。delisted の出品は組 (c) にだけ入る。formTable が false のときは署名付き異議だけ
 * （record_subscriptions がまだ無い DB）。
 */
function protectTermsPrioritySql(): SQL {
  return sql`(
    e.status = 'active'
    AND latest.probed_at IS NOT NULL
    AND latest.probed_at < now() - make_interval(hours => ${PROTECT_TERMS_STALE_PROBE_HOURS})
    AND EXISTS (
      SELECT 1
      FROM protect_terms_snapshot pts
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(pts.items) = 'array' THEN pts.items ELSE '[]'::jsonb END
      ) elem
      WHERE pts.id = 1
        AND pts.accepting_new = true
        AND pts.valid_until IS NOT NULL
        AND pts.valid_until >= floor(extract(epoch FROM now()))::bigint
        AND elem->>'origin' = (
          CASE
            WHEN e.resource_url ~ '^https?://'
              THEN 'https://' || lower(split_part(split_part(e.resource_url, '://', 2), '/', 1))
            ELSE NULL
          END
        )
    )
  )`;
}

export function reprobePrioritySql(limit: number, formTable: boolean, offset = 0, protectTermsQueue = false): SQL {
  const protectCase = protectTermsQueue
    ? sql`WHEN ${protectTermsPrioritySql()} THEN ${PROTECT_TERMS_PRIORITY_CLASS}::int`
    : sql``;
  const deliveredCadenceCase = sql`WHEN ${deliveredCadencePriorityEligibleSql()} THEN ${DELIVERED_CADENCE_PRIORITY_CLASS}::int`;
  const host = sql`lower(split_part(split_part(cand.resource_url, '://', 2), '/', 1))`;
  return sql`
    WITH cand AS (
      SELECT e.id, e.resource_url, e.method, e.pay_to, e.network, e.price_amount, e.price_asset, e.source,
             ${declarationFreshnessSelectSql("e")},
             e.first_seen_at, rc.rule_change_reprobe, cls.priority_class,
             CASE WHEN cls.priority_class = ${PRIORITY_CLASS.dispute}::int THEN disp.dispute_at ELSE latest.probed_at END AS queue_at
      FROM x402_endpoints e
      LEFT JOIN LATERAL (
        SELECT p.probed_at, p.method, p.raw_response_meta, p.http_status
        FROM x402_l0_probes p
        WHERE p.endpoint_id = e.id
        ORDER BY p.probed_at DESC
        LIMIT 1
      ) latest ON true
      LEFT JOIN LATERAL (
        SELECT coalesce((count(*) = ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH} AND bool_and(v.verdict = 'fail')), false) AS published_fail
        FROM (
          SELECT verdict FROM x402_l0_probes
          WHERE endpoint_id = e.id
          ORDER BY probed_at DESC
          LIMIT ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH}
        ) v
      ) pub ON true
      LEFT JOIN LATERAL (
        SELECT r.probed_at, r.method, r.raw_response_meta
        FROM (
          SELECT q.probed_at, q.method, q.raw_response_meta, q.fail_reason
          FROM x402_l0_probes q
          WHERE q.endpoint_id = e.id
          ORDER BY q.probed_at DESC
          LIMIT ${MIN_CONSECUTIVE_FAILS_TO_PUBLISH}
        ) r
        WHERE NOT ${reachFailureRowSql("r")}
        ORDER BY r.probed_at DESC
        LIMIT 1
      ) cmp ON true
      LEFT JOIN LATERAL (
        SELECT ${needsRuleChangeReprobeSql("e")} AS rule_change_reprobe
      ) rc ON true
      LEFT JOIN LATERAL (
        SELECT ${disputeAtSql(formTable)} AS dispute_at
      ) disp ON true
      LEFT JOIN LATERAL (
        SELECT CASE
          -- delisted の出品は組 (c) にだけ入る（宣言ずれ・旧規則・異議の組は active だけ）。
          WHEN e.status <> 'active' THEN (CASE WHEN ${delistedFailSql()} THEN ${DELISTED_FAIL_PRIORITY_CLASS}::int END)
          WHEN pub.published_fail AND ${declarationDriftSql()} THEN ${PRIORITY_CLASS.declarationDrift}::int
          -- 旧規則の公開 fail のうち c1 の掲載窓の外だけ。窓の中は c1 の並び（l0OrderBy）が先頭に置く。
          WHEN rc.rule_change_reprobe
            AND NOT (e.last_seen_at > now() - make_interval(days => ${SETTLEMENT_WINDOW_DAYS})) THEN ${PRIORITY_CLASS.ruleChange}::int
          WHEN disp.dispute_at IS NOT NULL THEN ${PRIORITY_CLASS.dispute}::int
          ${protectCase}
          ${deliveredCadenceCase}
        END AS priority_class
      ) cls ON true
      WHERE (e.status = 'active' OR ${delistedWindowSql()})
        AND ${notPathTemplateSql()}
        AND (
          cls.priority_class = ${DELIVERED_CADENCE_PRIORITY_CLASS}::int
          OR ${notSellerRetestRequestSourceSql()}
        )
        AND cls.priority_class IS NOT NULL
        AND (latest.probed_at IS NULL OR latest.probed_at < now() - make_interval(mins => ${PRIORITY_MIN_PROBE_AGE_MINUTES}))
    ), ranked AS (
      SELECT cand.*,
             row_number() OVER (
               PARTITION BY ${host}
               ORDER BY cand.priority_class ASC, cand.queue_at ASC NULLS FIRST, cand.first_seen_at ASC, cand.id ASC
             ) AS host_rank
      FROM cand
    )
    SELECT id, resource_url, method, pay_to, network, price_amount, price_asset, source, last_seen_at, strong_passes_since,
           rule_change_reprobe, priority_class
    FROM ranked
    -- 組をまたいで 1 ホスト PRIORITY_PER_DOMAIN 件まで（1 ホストに旧規則の fail が 820 件ある）。
    -- 登録ドメイン単位の上限は selectReprobePriority が fillPriorityByDomain で掛け、落ちた分は次の頁で埋める。
    WHERE host_rank <= ${PRIORITY_PER_DOMAIN}
    ORDER BY priority_class ASC, queue_at ASC NULLS FIRST, first_seen_at ASC, id ASC
    LIMIT ${limit}
    OFFSET ${Math.max(0, Math.trunc(offset))}
  `;
}

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

function mapCandidate(r: Record<string, unknown>): PriorityCandidate {
  const fresh = attachDeclarationFreshness(
    {
      resourceUrl: String(r.resource_url),
      method: null,
      payTo: null,
      network: null,
      priceAmount: null,
      priceAsset: null,
      source: (r.source as string | null) ?? null,
    },
    r,
  );
  return {
    ...(fresh.declarationNotCurrent ? { declarationNotCurrent: fresh.declarationNotCurrent } : {}),
    id: String(r.id),
    resourceUrl: String(r.resource_url),
    method: (r.method as string | null) ?? null,
    payTo: (r.pay_to as string | null) ?? null,
    network: (r.network as string | null) ?? null,
    priceAmount: (r.price_amount as string | null) ?? null,
    priceAsset: (r.price_asset as string | null) ?? null,
    source: (r.source as string | null) ?? null,
    ruleChangeReprobe: r.rule_change_reprobe === true,
    priorityClass: Number(r.priority_class),
  };
}

type Db = NonNullable<ReturnType<typeof getDb>>;

export async function selectReprobePriority(
  db: Db,
  limit: number,
  formTable: boolean,
  pageSize: number = PRIORITY_PAGE_SIZE,
  protectTermsQueue = false,
): Promise<PriorityCandidate[]> {
  const cap = Math.min(Math.max(Math.trunc(limit) || 0, 0), REPROBE_PRIORITY_LIMIT);
  if (cap === 0) return [];
  // SQL はホスト単位で 5 件に切る。登録ドメイン単位の 5 件はここで切り、落ちた分は次の頁で埋める。
  return fillPriorityByDomain(
    async (offset, size) =>
      rowsOf(await db.execute(reprobePrioritySql(size, formTable, offset, protectTermsQueue))).map(mapCandidate),
    {
      perDomain: PRIORITY_PER_DOMAIN,
      limit: cap,
      pageSize: Math.max(1, Math.trunc(pageSize)),
      maxPages: PRIORITY_MAX_PAGES,
      domainOf: (c) => resourceRegisteredDomain(c.resourceUrl),
    },
  );
}

/**
 * 並び順の頁を読みながら、1 登録ドメイン perDomain 件・全体 limit 件まで詰める。
 * 頁が足りなくなったか、limit が埋まったか、maxPages を読んだら止める。
 */
export async function fillPriorityByDomain<T>(
  fetchPage: (offset: number, size: number) => Promise<T[]>,
  opts: { perDomain: number; limit: number; pageSize: number; maxPages: number; domainOf: (item: T) => string },
): Promise<T[]> {
  const counts = new Map<string, number>();
  const out: T[] = [];
  for (let page = 0; page < opts.maxPages && out.length < opts.limit; page++) {
    const rows = await fetchPage(page * opts.pageSize, opts.pageSize);
    for (const item of rows) {
      if (out.length >= opts.limit) break;
      const domain = opts.domainOf(item);
      const n = counts.get(domain) ?? 0;
      if (n >= opts.perDomain) continue;
      counts.set(domain, n + 1);
      out.push(item);
    }
    if (rows.length < opts.pageSize) break;
  }
  return out;
}

/** 同じホストが並ばないよう、ホスト内の順は保って交互に出す（SQL の hostSpread の補助）。 */
export function interleaveByHost<T>(items: readonly T[], hostOf: (item: T) => string): T[] {
  const groups = new Map<string, T[]>();
  const order: string[] = [];
  for (const item of items) {
    const host = hostOf(item);
    const group = groups.get(host);
    if (group) group.push(item);
    else {
      groups.set(host, [item]);
      order.push(host);
    }
  }
  const out: T[] = [];
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const host of order) {
      const group = groups.get(host);
      const next = group?.shift();
      if (next !== undefined) {
        out.push(next);
        progressed = true;
      }
    }
  }
  return out;
}

/** 同じ登録ドメインが並ばないよう、ドメインの中の順は保って交互に出す。 */
export function interleaveByDomain<T>(items: readonly T[], domainOf: (item: T) => string): T[] {
  const groups = new Map<string, T[]>();
  const order: string[] = [];
  for (const item of items) {
    const domain = domainOf(item);
    const group = groups.get(domain);
    if (group) group.push(item);
    else {
      groups.set(domain, [item]);
      order.push(domain);
    }
  }
  const out: T[] = [];
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const domain of order) {
      const group = groups.get(domain);
      const next = group?.shift();
      if (next !== undefined) {
        out.push(next);
        progressed = true;
      }
    }
  }
  return out;
}

/**
 * 登録ドメインの保持（同時 1 件・次の開始時刻）。優先の段と普通の列で同じものを渡すと、前の段で
 * 置き去りにした要求が終わるまで、次の段も同じドメインへ出さない（c36.rr3）。
 */
export type DomainHolds = {
  inFlight: Set<string>;
  nextAt: Map<string, number>;
  /** ドメインを離したときに呼ぶ（待っている列を起こす）。 */
  listeners: Set<() => void>;
};

export function createDomainHolds(): DomainHolds {
  return { inFlight: new Set(), nextAt: new Map(), listeners: new Set() };
}

/** run の返り値。上限超過で結果を捨てた要求など、run が返ったあともドメインを離さない間の約束。 */
export type DomainHoldResult = { holdDomainUntil: Promise<unknown> };

function holdOf(value: unknown): Promise<unknown> | null {
  if (value && typeof value === "object" && "holdDomainUntil" in value) {
    const p = (value as DomainHoldResult).holdDomainUntil;
    if (p && typeof (p as Promise<unknown>).then === "function") return p;
  }
  return null;
}

/**
 * 同じ登録ドメインは同時 1 件。開始間隔は intervalMs 以上。
 * 別ドメインは concurrency まで同時に出す。
 *
 * レーン（concurrency の 1 枠）とドメインの保持は別に数える（c36.rr3）:
 *   - レーンは run が返るか laneHoldMaxMs が過ぎたら空く（DB の書き込みが詰まっても列は止まらない）。
 *   - ドメインは run が返り、かつ run が返した holdDomainUntil が終わるまで離さない
 *     （上限超過で捨てた要求が走っている間に、同じドメインへ次の要求を出さない）。
 * deadlineAt 以降は新しく始めない。保持中のドメインだけが残ったときも、期限で返る（ランナーは必ず期限を渡す）。
 * preferLongestDomainQueue: 始められる中で、残りの件数が多いドメインを先に取る。全件が同じ時間を占める
 * 最悪の場合に、期限までの開始数が min(レーン × 回数, Σ min(ドメインの件数, 回数)) になる（l0-coverage7d.ts）。
 */
export async function runWithDomainInterval<T>(
  items: readonly T[],
  opts: {
    concurrency: number;
    intervalMs: number;
    domainOf: (item: T) => string;
    run: (item: T) => Promise<void | DomainHoldResult>;
    /** この時刻（ms epoch）以降は新規開始を打ち切る。 */
    deadlineAt?: number;
    /** 1 件がレーンを占める上限（ms）。過ぎたらレーンだけ空ける（ドメインは run が返るまで持つ）。 */
    laneHoldMaxMs?: number;
    /** 段をまたいで共有するドメインの保持。省略時はこの呼び出しだけのもの。 */
    holds?: DomainHolds;
    preferLongestDomainQueue?: boolean;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<void> {
  if (items.length === 0) return;
  const now = opts.now ?? Date.now;
  // 待ちの時計。既定は解除できるタイマー（待ち終えたら消す・期限まで何本も残さない）。テストは仮想の sleep を渡す。
  const timedWait = (ms: number, unref = false): { done: Promise<void>; cancel: () => void } => {
    if (opts.sleep) return { done: opts.sleep(ms), cancel: () => {} };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, ms));
      if (unref) (timer as { unref?: () => void }).unref?.();
    });
    return { done, cancel: () => clearTimeout(timer) };
  };
  const concurrency = Math.max(1, Math.trunc(opts.concurrency) || 1);
  const intervalMs = Math.max(0, opts.intervalMs);
  const holds = opts.holds ?? createDomainHolds();
  const pending = items.slice();
  const remaining = new Map<string, number>();
  for (const it of pending) {
    const d = opts.domainOf(it);
    remaining.set(d, (remaining.get(d) ?? 0) + 1);
  }
  let active = 0;
  let wakeGen = 0;
  const pendingWaits: (() => void)[] = [];
  const wake = () => {
    wakeGen++;
    const all = pendingWaits.splice(0);
    for (const resolve of all) resolve();
  };
  const waitForWake = (seen: number) =>
    new Promise<void>((resolve) => {
      if (wakeGen !== seen) {
        resolve();
        return;
      }
      pendingWaits.push(resolve);
    });
  holds.listeners.add(wake);
  const releaseDomain = (domain: string) => {
    holds.inFlight.delete(domain);
    for (const listener of [...holds.listeners]) listener();
  };

  const claim = async (): Promise<{ item: T; domain: string } | null> => {
    for (;;) {
      if (pending.length === 0) return null;
      const n = now();
      if (opts.deadlineAt !== undefined && n >= opts.deadlineAt) return null;
      let earliest = Number.POSITIVE_INFINITY;
      let pick = -1;
      let pickRemaining = -1;
      for (let i = 0; i < pending.length; i++) {
        const domain = opts.domainOf(pending[i] as T);
        if (holds.inFlight.has(domain)) continue;
        const at = holds.nextAt.get(domain) ?? 0;
        if (n >= at) {
          if (!opts.preferLongestDomainQueue) {
            pick = i;
            break;
          }
          const r = remaining.get(domain) ?? 0;
          if (r > pickRemaining) {
            pick = i;
            pickRemaining = r;
          }
          continue;
        }
        if (at < earliest) earliest = at;
      }
      if (pick >= 0) {
        const item = pending.splice(pick, 1)[0] as T;
        const domain = opts.domainOf(item);
        remaining.set(domain, (remaining.get(domain) ?? 1) - 1);
        holds.inFlight.add(domain);
        holds.nextAt.set(domain, n + intervalMs);
        active++;
        return { item, domain };
      }
      // 始められるものが無い。保持が離れるか、間隔が明けるか、期限が来るまで待つ。
      const seen = wakeGen;
      const timers: { done: Promise<void>; cancel: () => void }[] = [];
      if (earliest !== Number.POSITIVE_INFINITY) timers.push(timedWait(earliest - now()));
      if (opts.deadlineAt !== undefined) timers.push(timedWait(opts.deadlineAt - now()));
      try {
        await Promise.race([waitForWake(seen), ...timers.map((w) => w.done)]);
      } finally {
        for (const w of timers) w.cancel();
      }
    }
  };

  const startOne = (claimed: { item: T; domain: string }): Promise<void> =>
    new Promise<void>((laneFree) => {
      let laneFreed = false;
      const freeLane = () => {
        if (laneFreed) return;
        laneFreed = true;
        active--;
        laneFree();
        wake();
      };
      let runPromise: Promise<void | DomainHoldResult>;
      try {
        runPromise = Promise.resolve(opts.run(claimed.item));
      } catch (error) {
        runPromise = Promise.reject(error);
      }
      let laneTimer: { done: Promise<void>; cancel: () => void } | null = null;
      if (opts.laneHoldMaxMs !== undefined) {
        laneTimer = timedWait(opts.laneHoldMaxMs, true);
        void laneTimer.done.then(freeLane);
      }
      runPromise.then(
        (value) => {
          laneTimer?.cancel();
          freeLane();
          const hold = holdOf(value);
          if (hold) hold.then(() => releaseDomain(claimed.domain), () => releaseDomain(claimed.domain));
          else releaseDomain(claimed.domain);
        },
        () => {
          laneTimer?.cancel();
          freeLane();
          releaseDomain(claimed.domain);
        },
      );
    });

  try {
    const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      for (;;) {
        const claimed = await claim();
        if (!claimed) return;
        await startOne(claimed);
      }
    });
    await Promise.all(workers);
  } finally {
    holds.listeners.delete(wake);
  }
}

/** 出品ごとのリースの名前（job_leases.name）。 */
export function endpointLeaseName(id: string): string {
  return `l0:endpoint:${id.toLowerCase()}`;
}

export type RequestGate =
  | { skip: true; reason: "started" | "busy" }
  | { skip: false; release: () => Promise<void> };

/**
 * 要求を出す直前の関門（直近行の確認より前の部分）。
 *   1. この実行ですでに始めた id は飛ばす（await の前に印を付けるので、並行の 2 本が同じ id を通さない）。
 *   2. claim（出品ごとのリース）が取れなければ飛ばす。別の実行が要求の途中でも止まる。
 * 通った id は release を持つ。呼び手は直近行の確認・要求・行の書き込みを 1 つの try/finally に入れ、
 * finally で release する（probe-runner.ts の probeOne）。
 */
export function makeRequestGuard(opts: {
  claim: (id: string) => Promise<(() => Promise<void>) | null>;
}): (id: string) => Promise<RequestGate> {
  const started = new Set<string>();
  return async (id: string) => {
    if (started.has(id)) return { skip: true, reason: "started" };
    started.add(id);
    const release = await opts.claim(id);
    if (!release) return { skip: true, reason: "busy" };
    return { skip: false, release };
  };
}

export const TOTAL_LIMIT_EXCEEDED: unique symbol = Symbol("total_limit_exceeded");

/** promise が ms 以内に終わらなければ TOTAL_LIMIT_EXCEEDED。promise 自体は止めない（呼び手が結果を捨てる）。 */
export async function withTotalLimit<T>(promise: Promise<T>, ms: number): Promise<T | typeof TOTAL_LIMIT_EXCEEDED> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<typeof TOTAL_LIMIT_EXCEEDED>((resolve) => {
    timer = setTimeout(() => resolve(TOTAL_LIMIT_EXCEEDED), Math.max(0, ms));
  });
  try {
    return await Promise.race([promise, limit]);
  } finally {
    clearTimeout(timer);
  }
}
