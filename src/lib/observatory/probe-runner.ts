// ============================================================
// vet402 Observatory L0 — rolling probe runner (design §4).
//
// Hobby crons fire once a day, and 15k probes don't fit one invocation —
// so each run takes the N endpoints whose last probe is OLDEST (never-probed
// first) and the fleet cycles through the catalog over a few days. Daily
// delisting detection doesn't depend on this: catalog-sync covers presence
// every day; the probe answers "does the payment wall actually stand".
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import type { NeonHttpDatabase } from "drizzle-orm/neon-http";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { payeeId } from "@/lib/ids/canonical";
import { getDb } from "@/lib/db/client";
import { protectTermsFetchEnabled } from "@/lib/protect-terms/config";
import type * as schema from "@/lib/db/schema";
import { isMissingSchemaError, isQueryCanceledError } from "@/lib/db/pg-errors";
import { insertProbeWithTransition } from "./probe-transition";
import { probeEndpoint, type ProbeResult } from "./l0-probe";
import { invalidateDecisionCache } from "@/lib/decision/cache";
import { withDailyFallback } from "@/lib/settlements/rollup";
import {
  l0CoverageCandidateOrderBySql,
  l0CoverageFallbackOrderBySql,
  l0CoverageFallbackProbeWhereSql,
  l0OrderBy,
  l0CoverageProbeWhereSql,
  l0ProbeTierWhere,
} from "./coverage";
import { l0CoveragePaidPurchaseCteSql, l0CoveragePaidPurchaseJoinSql } from "./l0-coverage7d";
import { publicPurchaseVisible } from "./blind";
import { SELLER_RETEST_REQUEST_SOURCE, notSellerRetestRequestSourceSql, sellerRetestRequestById, l0SellerRetestUnpaidHttp } from "./seller-retest-requests";
import { insertRuleChangeReprobe, needsRuleChangeReprobe, needsRuleChangeReprobeSql, readNewestProbeRows } from "./l0-rule-change";
import { attachDeclarationFreshness, declarationFreshnessSelectSql } from "./declaration-current";
import { acquireLeaseFailClosed } from "@/lib/cron/lease-fail-closed";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import {
  L0_NORMAL_DOMAIN_INTERVAL_MS,
  L0_PROBE_BATCH_BUDGET_MS,
  L0_PROBE_CANDIDATE_SELECT_CAP_MS,
  L0_PROBE_COVERAGE_CANDIDATE_SELECT_CAP_MS,
  L0_PROBE_COVERAGE_FALLBACK_SELECT_CAP_MS,
  L0_PROBE_LANE_HOLD_MS,
  L0_PROBE_PRIORITY_SELECT_CAP_MS,
  L0_PROBE_PRIORITY_STAGE_MS,
  L0_PROBE_SETTLE_TAIL_MS,
} from "./l0-coverage7d";
import {
  createDomainHolds,
  type DomainHoldResult,
  PRIORITY_DOMAIN_INTERVAL_MS,
  PRIORITY_LEASE_NAME,
  PRIORITY_LEASE_TTL_SECONDS,
  REPROBE_PRIORITY_LIMIT,
  interleaveByDomain,
  interleaveByHost,
  PRIORITY_MIN_PROBE_AGE_MINUTES,
  ENDPOINT_LEASE_TTL_SECONDS,
  PRIORITY_REQUEST_TOTAL_MS,
  TOTAL_LIMIT_EXCEEDED,
  endpointLeaseName,
  fillPriorityByDomain,
  makeRequestGuard,
  probeResourceHost,
  resourceRegisteredDomain,
  withTotalLimit,
  runWithDomainInterval,
  selectReprobePriority,
  DELISTED_FAIL_PRIORITY_CLASS,
} from "./reprobe-priority";
import {
  countDeliveredCadenceUnprobeable,
  DELIVERED_CADENCE_COVERAGE_SELECT_CAP_MS,
  deliveredCadenceCoverageSelectSql,
} from "./l0-delivered-cadence";

type ObservatoryDb = NonNullable<ReturnType<typeof getDb>>;

/** set_config(..., true) は同一トランザクションの次の文から効く（同一 SELECT 内の CTE では効かない）。 */
async function executeWithLocalStatementTimeout(db: ObservatoryDb, timeoutMs: number, query: SQL) {
  const ms = Math.max(1, Math.floor(timeoutMs));
  const setCap = sql`SELECT set_config('statement_timeout', ${String(ms)}, true)`;
  if (typeof (db as { batch?: unknown }).batch === "function") {
    const neon = db as NeonHttpDatabase<typeof schema>;
    const [, result] = await neon.batch([neon.execute(setCap), neon.execute(query)]);
    return result;
  }
  return await (db as PostgresJsDatabase<typeof schema>).transaction(async (tx) => {
    await tx.execute(setCap);
    return await tx.execute(query);
  });
}

export type ProbeBatchSummary = {
  probed: number;
  pass: number;
  fail: number;
  unverified: number;
  /** 旧規則の公開 fail を測り直した件数と、そのうち公開判定が変わって訂正ログに残した件数（2026-09-29）。 */
  ruleChangeReprobed: number;
  ruleChangeCorrected: number;
  /** 要求の直前に飛ばした件数（この実行で始め済み、または直近 60 分にプローブ行がある）。 */
  skippedRecent: number;
  /** 出品ごとのリースを別の実行が持っていた（または取れたと確かめられなかった）ので飛ばした件数。 */
  skippedBusy: number;
  /** 優先の段で、本文まで含めた合計の上限を超えて結果を書かずに打ち切った件数。 */
  priorityAbandoned: number;
  /** 依頼レーンで台帳から依頼表へ結び付かない行（誤った形で叩かない）。 */
  skippedNoSellerRequest: number;
  /** 1 件の中の例外（直近行の SELECT・要求・書き込み）で、その件だけ飛ばした件数。ログに残す。 */
  itemErrors: number;
  /** 普通の列で、本文まで含めた合計の上限を超えて結果を書かずに打ち切った件数（分子に入らない）。 */
  normalAbandoned: number;
  /** 上限で打ち切った段（priority_select・candidate_select）。この回は残りの時間で走った。 */
  capped: string[];
  /** coverage の回: 主 SELECT を何回流したか（1 回の回で 1 度だけが正）。 */
  candidateSelectCalls?: number;
  /** coverage の回: 主 SELECT が切れたとき fallback で走ったか。 */
  selection?: "primary" | "fallback";
  /** 届いた seller_retest_request のうち依頼表と結び付かず L0 できない件数（公開面には出さない）。 */
  deliveredCadenceUnprobeable?: number;
  /** coverage の回: 届いた店の専用 SELECT で先頭に置いた件数。 */
  deliveredCadenceSelected?: number;
};

type Candidate = {
  id: string;
  resourceUrl: string;
  method: string | null;
  payTo: string | null;
  network: string | null;
  priceAmount: string | null;
  priceAsset: string | null;
  source: string | null;
  declarationNotCurrent?: import("./declaration-current").DeclarationNotCurrentMeta;
  /** 見出しの fail が旧規則のプローブ行に乗っている（l0-rule-change.ts）。測り直しで公開判定が変われば訂正ログへ。 */
  ruleChangeReprobe: boolean;
  /** 優先の段の組（reprobe-priority.ts）。普通の列の候補には無い。 */
  priorityClass?: number;
};

export async function runL0ProbeBatch(
  options: {
    limit?: number;
    concurrency?: number;
    fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
    timeoutMs?: number;
    /**
     * §7.4 カバレッジ階層（2026-09-02）。c1 = 30 日以内に listed/決済のある active、
     * c2 = 決済帰属あり ∨ 問い合わせ多（6 時間周期・5 時間以内に測った行は飛ばす）。
     * all = 従来どおり active 全件（テスト・手動用）。
     * coverage = coverage7d の分母のうちテンプレートでない active（2026-11-10・l0-coverage の回）。
     *   窓の外を先に、窓の内の更新は 1 回 L0_COVERAGE7D_IN_WINDOW_PER_RUN 件まで（l0OrderBy）。
     */
    tier?: "c1" | "c2" | "all" | "coverage";
    /** 優先の段の 1 件あたりの合計の上限（ミリ秒）。既定は PRIORITY_REQUEST_TOTAL_MS。テストが短くする。 */
    priorityRequestLimitMs?: number;
    /** runDeadlineAt が無いときの、この実行全体の上限（ms）。既定は L0_PROBE_BATCH_BUDGET_MS。 */
    batchBudgetMs?: number;
    /** この時刻（ms epoch）までに返す。cron のルートは自分の開始時刻から渡す（l0RunDeadlineAt）。 */
    runDeadlineAt?: number;
    /** 普通の列の 1 件あたりの合計の上限（ミリ秒）。既定は PRIORITY_REQUEST_TOTAL_MS。 */
    normalRequestLimitMs?: number;
    /** 1 件がレーンを占める上限（ms）。既定は L0_PROBE_LANE_HOLD_MS（要求の上限＋行の DB）。 */
    laneHoldMs?: number;
    /** 優先の段を流さない（coverage の回。優先と drain は l0-probe と c2 の回が持つ）。 */
    skipPriority?: boolean;
    /** 試験用: coverage の主候補 SELECT の上限（ms）。 */
    coverageCandidateSelectCapMs?: number;
    /** 試験用: coverage の逃げ道 SELECT の上限（ms）。 */
    coverageFallbackSelectCapMs?: number;
    /** 試験用: coverage の届いた店 SELECT の上限（ms）。 */
    deliveredCadenceCoverageSelectCapMs?: number;
  } = {},
): Promise<ProbeBatchSummary> {
  const {
    limit = 500,
    concurrency = 20,
    fetchImpl,
    timeoutMs,
    tier = "all",
    priorityRequestLimitMs = PRIORITY_REQUEST_TOTAL_MS,
    batchBudgetMs = L0_PROBE_BATCH_BUDGET_MS,
    normalRequestLimitMs = PRIORITY_REQUEST_TOTAL_MS,
    laneHoldMs = L0_PROBE_LANE_HOLD_MS,
    skipPriority = false,
    coverageCandidateSelectCapMs = L0_PROBE_COVERAGE_CANDIDATE_SELECT_CAP_MS,
    coverageFallbackSelectCapMs = L0_PROBE_COVERAGE_FALLBACK_SELECT_CAP_MS,
    deliveredCadenceCoverageSelectCapMs = DELIVERED_CADENCE_COVERAGE_SELECT_CAP_MS,
  } = options;
  // 時間（c36.rr3）: 期限は呼び手（ルート）の開始から。各段は上限で打ち切り、普通の列のレーンは
  // laneEndAt までに空く（最後の開始は laneEndAt − 保持）。レーンの上限を越えた行の書き込みは
  // L0_PROBE_SETTLE_TAIL_MS の間だけ待って返す。
  const now = () => Date.now();
  const runDeadlineAt = options.runDeadlineAt ?? now() + batchBudgetMs;
  const laneEndAt = runDeadlineAt - L0_PROBE_SETTLE_TAIL_MS;
  const capped = new Set<string>();
  const holds = createDomainHolds();
  const outstanding = new Set<Promise<unknown>>();
  const track = <R>(p: Promise<R>): Promise<R> => {
    outstanding.add(p);
    const done = () => {
      outstanding.delete(p);
    };
    p.then(done, done);
    return p;
  };
  const coverageTier = tier === "coverage";
  const where = (daily: boolean) =>
    tier === "all"
      ? sql`e.status = 'active' AND ${notSellerRetestRequestSourceSql()}`
      : tier === "coverage"
        ? l0CoverageProbeWhereSql()
        : l0ProbeTierWhere(tier, daily);
  const freshness = tier === "c2" ? sql`AND (lp.last_probed_at IS NULL OR lp.last_probed_at < now() - interval '5 hours')` : sql``;
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");

  // D-01: 階層の外でも、宣言が変わった公開 fail・旧規則の公開 fail・7 日以内の異議で未測定の出品を
  // 先頭に置く。1 回の上限は REPROBE_PRIORITY_LIMIT。異議は公開 fail が使わなかった枠だけ。
  // 残りの枠は下の並びのまま。record_subscriptions が無い DB では署名付き異議だけを見る。
  // 優先分はリース（PRIORITY_LEASE_NAME）を取れたと確かめられた実行だけが測る（acquireLeaseFailClosed）。
  // c1 と c2 が重なっても同じ優先出品を 2 本の実行が同時に測らない。保持中でも取得の例外でも、
  // 優先分は飛ばして普通の列だけ流す。
  let priority: Candidate[] = [];
  const priorityCap = Math.min(REPROBE_PRIORITY_LIMIT, limit);
  const priorityLease =
    priorityCap > 0 && !skipPriority ? await acquireLeaseFailClosed(PRIORITY_LEASE_NAME, PRIORITY_LEASE_TTL_SECONDS) : null;
  let releasePriority: () => Promise<void> = async () => {};
  if (priorityLease?.acquired) {
    releasePriority = priorityLease.release;
    const selectPriority = async (): Promise<Candidate[]> => {
      const termsQueue = protectTermsFetchEnabled();
      const plans: Array<[boolean, boolean]> = termsQueue
        ? [
            [true, true],
            [true, false],
            [false, true],
            [false, false],
          ]
        : [
            [true, false],
            [false, false],
          ];
      for (const [formTable, terms] of plans) {
        try {
          return await selectReprobePriority(db, priorityCap, formTable, undefined, terms);
        } catch (error) {
          if (!isMissingSchemaError(error)) throw error;
        }
      }
      return [];
    };
    // 選定は L0_PROBE_PRIORITY_SELECT_CAP_MS で打ち切る。超えたらこの回の優先の段は飛ばす（次の回で選び直す）。
    let selected: Candidate[] | typeof TOTAL_LIMIT_EXCEEDED;
    const selecting = selectPriority();
    selecting.catch(() => {}); // 打ち切ったあとの例外を未処理にしない（上限の内の例外は下の await が受ける）
    try {
      selected = await withTotalLimit(selecting, L0_PROBE_PRIORITY_SELECT_CAP_MS);
    } catch (error) {
      await releasePriority();
      throw error;
    }
    if (selected === TOTAL_LIMIT_EXCEEDED) capped.add("priority_select");
    else priority = selected;
  }
  const restLimit = Math.max(0, limit - priority.length);
  // 直近 PRIORITY_MIN_PROBE_AGE_MINUTES 分に測った出品は、普通の列でも次の回へ回す（優先の選定と同じ線）。
  // 重なった別の実行（c1 と c2）が同じ出品を続けて測り、短い fail を 2 行書いて公開 fail にしないため。
  // cron の階層（c1・c2）だけに掛ける。all は手動とテスト用で、続けて 2 回測る使い方がある。
  const recentlyProbed =
    tier === "all"
      ? sql``
      : sql`AND (lp.last_probed_at IS NULL OR lp.last_probed_at < now() - make_interval(mins => ${PRIORITY_MIN_PROBE_AGE_MINUTES}))`;
  const excludePriority =
    priority.length === 0
      ? sql``
      : sql`AND NOT (e.id = ANY(${sql`ARRAY[${sql.join(
          priority.map((c) => sql`${c.id}`),
          sql`, `,
        )}]::uuid[]`}))`;

  // Order: see l0OrderBy — c1 puts single-probe fails first (so the published
  // verdict can be settled), then never-probed, then oldest-probed; c2/all are
  // oldest-probed-first (never-probed before that).
  // 2026-09-29 監査 6 周目: 旧規則の公開 fail（lp.rule_change_reprobe）。c1 はこれを先頭に並べ、
  // どの階層でも、これを測り直して公開判定が変われば訂正ログに残す（insertRuleChangeReprobe）。
  let candidates: Candidate[] = [];
  let candidateSelectCallsForSummary: number | undefined;
  let selectionForSummary: "primary" | "fallback" | undefined;
  let deliveredCadenceSelectedForSummary: number | undefined;
  try {
    if (restLimit === 0) {
      candidates = [];
    } else {
    // c1・c2・all は settlement_daily を読む場合あり（withDailyFallback）。coverage は購入 CTE のみ。
    const candidatesSql = (
      daily: boolean,
      pageSize: number,
      offset: number,
      orderBy: SQL = l0OrderBy(tier, tier === "c1" ? Math.floor(restLimit / 3) : undefined),
    ) => {
      const withClause = coverageTier ? sql`WITH ${l0CoveragePaidPurchaseCteSql()}` : sql``;
      return sql`
      ${withClause}
      SELECT e.id, e.resource_url, e.method, e.pay_to, e.network,
             e.price_amount, e.price_asset, e.source, ${declarationFreshnessSelectSql("e")},
             lp.rule_change_reprobe
      FROM x402_endpoints e
      ${coverageTier ? sql`${l0CoveragePaidPurchaseJoinSql()}` : sql``}
      LEFT JOIN LATERAL (
        SELECT max(p.probed_at) AS last_probed_at,
               count(*)::int AS probe_count,
               (SELECT p2.verdict FROM x402_l0_probes p2 WHERE p2.endpoint_id = e.id
                  ORDER BY p2.probed_at DESC LIMIT 1) AS last_verdict,
               ${needsRuleChangeReprobeSql("e")} AS rule_change_reprobe
        FROM x402_l0_probes p WHERE p.endpoint_id = e.id
      ) lp ON true
      WHERE ${where(daily)}
      ${freshness}
      ${recentlyProbed}
      ${excludePriority}
      ORDER BY ${orderBy}
      LIMIT ${pageSize} OFFSET ${offset}
    `;
    };
    const mapRow = (r: Record<string, unknown>): Candidate => {
      const probeTarget = attachDeclarationFreshness(
        {
          resourceUrl: String(r.resource_url),
          method: (r.method as string | null) ?? null,
          payTo: (r.pay_to as string | null) ?? null,
          network: (r.network as string | null) ?? null,
          priceAmount: (r.price_amount as string | null) ?? null,
          priceAsset: (r.price_asset as string | null) ?? null,
          source: (r.source as string | null) ?? null,
        },
        r,
      );
      return {
        id: String(r.id),
        resourceUrl: probeTarget.resourceUrl,
        method: probeTarget.method,
        payTo: probeTarget.payTo,
        network: probeTarget.network,
        priceAmount: probeTarget.priceAmount,
        priceAsset: probeTarget.priceAsset,
        source: probeTarget.source ?? null,
        declarationNotCurrent: probeTarget.declarationNotCurrent,
        ruleChangeReprobe: r.rule_change_reprobe === true,
      };
    };
    let candidateSelectCalls = 0;
    let selection: "primary" | "fallback" = "primary";
    const coverageFallbackSql = (pageSize: number, offset: number) => {
      const withClause = sql`WITH ${l0CoveragePaidPurchaseCteSql()}`;
      return sql`
      ${withClause}
      SELECT e.id, e.resource_url, e.method, e.pay_to, e.network,
             e.price_amount, e.price_asset, e.source, ${declarationFreshnessSelectSql("e")},
             false AS rule_change_reprobe
      FROM x402_endpoints e
      ${l0CoveragePaidPurchaseJoinSql()}
      WHERE ${l0CoverageFallbackProbeWhereSql()}
      ${excludePriority}
      ORDER BY ${l0CoverageFallbackOrderBySql()}
      LIMIT ${pageSize} OFFSET ${offset}
    `;
    };
    const runCandidateSelect = async (
      capMs: number,
      pageSize: number,
      offset: number,
      query: SQL,
      capTag: "candidate_select" | "candidate_select_fallback",
    ): Promise<Candidate[]> => {
      candidateSelectCalls++;
      const left = capMs;
      const page = executeWithLocalStatementTimeout(db!, left, query);
      let rows;
      try {
        rows = await withTotalLimit(page, left);
      } catch (error) {
        page.catch(() => {});
        if (isQueryCanceledError(error)) {
          capped.add(capTag);
          return [];
        }
        throw error;
      }
      if (rows === TOTAL_LIMIT_EXCEEDED) {
        page.catch(() => {});
        capped.add(capTag);
        return [];
      }
      const list = Array.isArray(rows) ? rows : (rows as { rows?: unknown[] }).rows ?? [];
      return (list as Record<string, unknown>[]).map(mapRow);
    };
    const prependPoolUnique = (front: Candidate[], back: Candidate[]): Candidate[] => {
      if (front.length === 0) return back;
      const seen = new Set(front.map((c) => c.id));
      const tail = back.filter((c) => !seen.has(c.id));
      return [...front, ...tail];
    };
    const runDeliveredCadenceCoverageSelect = async (): Promise<Candidate[]> => {
      const left = deliveredCadenceCoverageSelectCapMs;
      const page = executeWithLocalStatementTimeout(db!, left, deliveredCadenceCoverageSelectSql());
      let rows;
      try {
        rows = await withTotalLimit(page, left);
      } catch (error) {
        page.catch(() => {});
        if (isQueryCanceledError(error)) {
          capped.add("delivered_cadence_select");
          return [];
        }
        logServerErrorSafe("l0.delivered-cadence-coverage-select", error);
        return [];
      }
      if (rows === TOTAL_LIMIT_EXCEEDED) {
        page.catch(() => {});
        capped.add("delivered_cadence_select");
        return [];
      }
      try {
        const list = Array.isArray(rows) ? rows : (rows as { rows?: unknown[] }).rows ?? [];
        return (list as Record<string, unknown>[]).map(mapRow);
      } catch (error) {
        logServerErrorSafe("l0.delivered-cadence-coverage-select", error);
        return [];
      }
    };
    if (coverageTier) {
      const pageSize = Math.max(1, Math.min(5000, restLimit));
      const maxPages = 4;
      const fetchLimit = pageSize * maxPages;
      // 2 本を並べて走らせる。専用 SELECT は投げない（失敗は空）。上限が短いので、時間の予算は主の SELECT の上限のまま。
      const [deliveredFront, mainPool] = await Promise.all([
        runDeliveredCadenceCoverageSelect(),
        runCandidateSelect(
          coverageCandidateSelectCapMs,
          fetchLimit,
          0,
          candidatesSql(true, fetchLimit, 0, l0CoverageCandidateOrderBySql()),
          "candidate_select",
        ),
      ]);
      deliveredCadenceSelectedForSummary = deliveredFront.length;
      let pool = prependPoolUnique(deliveredFront, mainPool);
      if (capped.has("candidate_select") && mainPool.length === 0) {
        selection = "fallback";
        const fallbackPool = await runCandidateSelect(
          coverageFallbackSelectCapMs,
          fetchLimit,
          0,
          coverageFallbackSql(fetchLimit, 0),
          "candidate_select_fallback",
        );
        pool = prependPoolUnique(deliveredFront, fallbackPool);
      }
      candidateSelectCallsForSummary = candidateSelectCalls;
      selectionForSummary = selection;
      const fetchCandidatePage = async (offset: number, size: number) => pool.slice(offset, offset + size);
      const perDomain = Math.max(1, Math.ceil(restLimit / Math.max(1, concurrency)));
      candidates = await fillPriorityByDomain(fetchCandidatePage, {
        perDomain,
        limit: restLimit,
        pageSize,
        maxPages,
        domainOf: (c) => resourceRegisteredDomain(c.resourceUrl),
      });
    } else {
      const selectDeadlineAt = now() + L0_PROBE_CANDIDATE_SELECT_CAP_MS;
      const fetchCandidatePage = async (offset: number, pageSize: number): Promise<Candidate[]> => {
        const left = selectDeadlineAt - now();
        if (left <= 0) {
          capped.add("candidate_select");
          return [];
        }
        const page = withDailyFallback(
          async () => await executeWithLocalStatementTimeout(db!, left, candidatesSql(true, pageSize, offset)),
          async () => await executeWithLocalStatementTimeout(db!, left, candidatesSql(false, pageSize, offset)),
        );
        let rows;
        try {
          rows = await withTotalLimit(page, left);
        } catch (error) {
          page.catch(() => {});
          if (isQueryCanceledError(error)) {
            capped.add("candidate_select");
            return [];
          }
          throw error;
        }
        if (rows === TOTAL_LIMIT_EXCEEDED) {
          page.catch(() => {});
          capped.add("candidate_select");
          return [];
        }
        const list = Array.isArray(rows) ? rows : (rows as { rows?: unknown[] }).rows ?? [];
        return (list as Record<string, unknown>[]).map(mapRow);
      };
      // c1・c2・all は従来の 1 回の LIMIT（並びと選び方は l0OrderBy のまま・頭打ちしない）。
      candidates = await fetchCandidatePage(0, restLimit);
    }
    }
  } catch (error) {
    await releasePriority();
    if (isMissingSchemaError(error)) {
      return { probed: 0, pass: 0, fail: 0, unverified: 0, ruleChangeReprobed: 0, ruleChangeCorrected: 0, skippedRecent: 0, skippedBusy: 0, priorityAbandoned: 0, itemErrors: 0, normalAbandoned: 0, skippedNoSellerRequest: 0, capped: [...capped] };
    }
    throw error;
  }

  const checkRecent = tier !== "all";
  const summary: ProbeBatchSummary = {
    probed: 0,
    pass: 0,
    fail: 0,
    unverified: 0,
    ruleChangeReprobed: 0,
    ruleChangeCorrected: 0,
    skippedRecent: 0,
    skippedBusy: 0,
    priorityAbandoned: 0,
    itemErrors: 0,
    normalAbandoned: 0,
    skippedNoSellerRequest: 0,
    capped: [],
  };

  async function probeTargetFor(c: Candidate): Promise<import("./l0-probe").ProbeTarget | null> {
    const base = {
      resourceUrl: c.resourceUrl,
      method: c.method,
      payTo: c.payTo,
      network: c.network,
      priceAmount: c.priceAmount,
      priceAsset: c.priceAsset,
      source: c.source,
      declarationNotCurrent: c.declarationNotCurrent,
    };
    if (c.source !== SELLER_RETEST_REQUEST_SOURCE) return base;
    const raw = await db!.execute(sql`
      SELECT pu.raw_response_meta->>'sellerRequestId' AS request_id, pu.payer
      FROM x402_l1_purchases pu
      WHERE pu.endpoint_id = ${c.id}::uuid
        AND pu.status IN ('settled', 'settle_claimed')
        AND ${sql.raw(publicPurchaseVisible("pu"))}
        AND pu.raw_response_meta->>'sellerRequestId' IS NOT NULL
      ORDER BY pu.attempted_at DESC, pu.id DESC
      LIMIT 1`);
    const row = (
      Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])
    )[0] as { request_id?: string; payer?: string } | undefined;
    const requestId = typeof row?.request_id === "string" ? row.request_id : "";
    const req = requestId ? sellerRetestRequestById(requestId) : undefined;
    if (!req || !row?.payer) return null;
    const unpaid = l0SellerRetestUnpaidHttp(req, row.payer);
    return {
      ...base,
      resourceUrl: unpaid.url,
      method: unpaid.method,
      sellerRetestPostBody: unpaid.postBody,
    };
  }

  // 要求を出す直前の関門（優先と普通の列の両方）。順に見る:
  //   1. この実行がすでに始めた出品は飛ばす。
  //   2. 出品ごとの短いリース（job_leases の `l0:endpoint:<id>`、fail-closed）を取る。別の実行（c1 と c2）が
  //      要求の途中で、まだ行を書いていなくても、同じ出品へ 2 本目の要求は出ない。保持中・取得の例外なら飛ばす。
  //   3. リースを取ったあとで、直近 PRIORITY_MIN_PROBE_AGE_MINUTES 分のプローブ行を見る（別の実行が書き終えた行）。
  //      行の確認は cron の階層（c1・c2）だけ（all は手動とテスト用で、続けて 2 回測る使い方がある）。
  // リースは行を書いたあとに返す。
  const claimBeforeRequest = makeRequestGuard({
    claim: async (id) => {
      const lease = await acquireLeaseFailClosed(endpointLeaseName(id), ENDPOINT_LEASE_TTL_SECONDS);
      return lease.acquired ? lease.release : null;
    },
  });
  const probedRecently = async (id: string): Promise<boolean> => {
    const raw = await db.execute(sql`
      SELECT 1 AS hit FROM x402_l0_probes
      WHERE endpoint_id = ${id}::uuid
        AND probed_at > now() - make_interval(mins => ${PRIORITY_MIN_PROBE_AGE_MINUTES})
      LIMIT 1`);
    const list = Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? []);
    return list.length > 0;
  };

  async function probeOne(c: Candidate, stage: "priority" | "normal"): Promise<void | DomainHoldResult> {
    let gate: Awaited<ReturnType<typeof claimBeforeRequest>>;
    try {
      gate = await claimBeforeRequest(c.id);
    } catch (error) {
      // リースの取得は fail-closed で投げないが、念のためこの 1 件だけ飛ばす。
      summary.itemErrors++;
      logServerErrorSafe("l0.probe-runner.claim", error);
      return;
    }
    if (gate.skip) {
      if (gate.reason === "busy") summary.skippedBusy++;
      else summary.skippedRecent++;
      return;
    }
    let keepLease = false;
    // リースを取ったあとの直近行の SELECT・要求・行の書き込みは、同じ try/finally の中に置く。
    // どこで例外が出ても、その 1 件だけ飛ばしてリースを返し、段と普通の列は続ける。
    try {
      if (checkRecent && (await probedRecently(c.id))) {
        summary.skippedRecent++;
        return;
      }
      const target = await probeTargetFor(c);
      if (!target) {
        summary.skippedNoSellerRequest++;
        return;
      }
      const request = probeEndpoint({ ...target, network: c.network }, { fetchImpl, timeoutMs });
      let result: ProbeResult;
      if (stage === "priority") {
        // 優先の段は 1 件ごとに、本文の読みまで含めた合計の上限を掛ける（遅い本文の 1 件が段を
        // maxDuration まで引かないため）。超えたら結果を書かずに打ち切る（測れたとは言えない）。
        // 置き去りの要求がまだ走りうるので、その出品のリースは返さず期限で切らせる。
        // 登録ドメインも要求が終わるまで離さない（holdDomainUntil・次の段も同じ holds を見る）。
        const limited = await withTotalLimit(request, priorityRequestLimitMs);
        if (limited === TOTAL_LIMIT_EXCEEDED) {
          request.catch(() => {});
          summary.priorityAbandoned++;
          keepLease = true;
          return { holdDomainUntil: request };
        }
        result = limited;
      } else {
        // 普通の列も同じ上限。超えた件は行を書かない（分子に入らない）。ドメインは要求が終わるまで離さない。
        const limited = await withTotalLimit(request, normalRequestLimitMs);
        if (limited === TOTAL_LIMIT_EXCEEDED) {
          request.catch(() => {});
          summary.normalAbandoned++;
          keepLease = true;
          return { holdDomainUntil: request };
        }
        result = limited;
      }
      // 書く直前の新しい行を読み直す（選定から時間が経っている・並行する c2 が書いたかもしれない）。
      // その間に今の規則の行で片付いていれば、通常の行として書く（訂正ログの対象にしない）。
      const prior = c.ruleChangeReprobe ? await readNewestProbeRows(db!, c.id) : null;
      if (prior && needsRuleChangeReprobe(prior)) {
        const written = await insertRuleChangeReprobe(db!, {
          endpointId: c.id,
          priorNewestFirst: prior,
          result,
          by: `cron_${tier}`,
        });
        summary.ruleChangeReprobed++;
        if (written.corrected) summary.ruleChangeCorrected++;
      } else {
        await insertProbeWithTransition(db!, {
          endpointId: c.id,
          method: result.method,
          verdict: result.verdict,
          dialect: result.dialect,
          httpStatus: result.httpStatus,
          has402Challenge: result.has402Challenge,
          acceptsValid: result.acceptsValid,
          priceConsistent: result.priceConsistent,
          metadataConsistent: result.metadataConsistent,
          latencyMs: result.latencyMs,
          failReason: result.failReason,
          rawResponseMeta: result.rawResponseMeta,
        });
      }
      // MPP（2026-09-17）: directory は受取先を載せない。宣言と一致した壁の受取先を、
      // まだ受取先を知らない行にだけ書く（既にある値は動かさない——「変わった提案」に
      // 見せないため。offer_stability は probe 行の metadata_consistent だけを見るので、
      // ここで endpoint の pay_to を埋めても drifting にはならない）。
      // delisted の測り直し（組 3・DL1）では学ばない。目録の行を書き換えるのは目録の同期の仕事で、測り直しは L0 の行だけ。
      if (
        result.verdict === "pass" &&
        result.learnedPayTo &&
        c.payTo === null &&
        c.network &&
        c.priorityClass !== DELISTED_FAIL_PRIORITY_CLASS
      ) {
        try {
          await db!.execute(sql`
            UPDATE x402_endpoints
            SET pay_to = ${result.learnedPayTo}, payee_id = ${payeeId(c.network, result.learnedPayTo)}
            WHERE id = ${c.id}::uuid AND pay_to IS NULL
          `);
        } catch (error) {
          if (!isMissingSchemaError(error)) throw error;
        }
      }
      invalidateDecisionCache(c.id); // L0 判定は判定材料（このインスタンスのみ・cache.ts 参照）
      summary.probed++;
      summary[result.verdict]++;
    } catch (error) {
      summary.itemErrors++;
      logServerErrorSafe("l0.probe-runner.item", error);
    } finally {
      if (!keepLease) await gate.release();
    }
  }

  // 2 段で流す。先に優先分を、登録ドメインごとに同時 1 件・開始間隔 1 秒で測り、終わったらリースを返して
  // から普通の列を流す。どちらも同じ holds（登録ドメインの保持）を使い、1 件がレーンを占めるのは laneHoldMs まで。
  // 優先の段は L0_PROBE_PRIORITY_STAGE_MS で返り切る（最後の開始はその線 − 保持）。
  const orderedPriority = interleaveByDomain(priority, (c) => resourceRegisteredDomain(c.resourceUrl));
  try {
    const priorityStageEndAt = Math.min(now() + L0_PROBE_PRIORITY_STAGE_MS, laneEndAt);
    await runWithDomainInterval(orderedPriority, {
      concurrency,
      intervalMs: PRIORITY_DOMAIN_INTERVAL_MS,
      deadlineAt: priorityStageEndAt - laneHoldMs + 1,
      laneHoldMaxMs: laneHoldMs,
      holds,
      domainOf: (c) => resourceRegisteredDomain(c.resourceUrl),
      run: (c) => track(probeOne(c, "priority")),
    });
  } finally {
    await releasePriority();
  }

  // 普通の列。どの階層も期限・レーン保持の上限・ドメインの保持（同時 1 件）は同じ。
  // coverage の回: ホストとドメインを交互にし、残りの多い登録ドメインから取り、開始間隔を空ける
  //   （最悪の保持でも開始数が l0WorstCaseStartsPerRun の式どおり）。
  // c1・c2・all: SQL の並び（l0OrderBy）のまま流す。間隔を空けない（空けると、待つドメインを飛ばして後ろの
  //   出品が先に出て、c1 の組の順＝単発 fail → 未測定 → 古い順が崩れる）。c1 は見込みに数えない（countFullRuns）。
  const orderedCandidates = coverageTier
    ? interleaveByDomain(
        interleaveByHost(candidates, (c) => probeResourceHost(c.resourceUrl)),
        (c) => resourceRegisteredDomain(c.resourceUrl),
      )
    : candidates;
  await runWithDomainInterval(orderedCandidates, {
    concurrency,
    intervalMs: coverageTier ? L0_NORMAL_DOMAIN_INTERVAL_MS : 0,
    deadlineAt: laneEndAt - laneHoldMs + 1,
    laneHoldMaxMs: laneHoldMs,
    preferLongestDomainQueue: coverageTier,
    holds,
    domainOf: (c) => resourceRegisteredDomain(c.resourceUrl),
    run: (c) => track(probeOne(c, "normal")),
  });
  // レーンの上限を越えて書き込み中の件を、期限まで待つ（上限超過で捨てた要求は待たない）。
  const settleLeft = runDeadlineAt - now();
  if (outstanding.size > 0 && settleLeft > 0) {
    await withTotalLimit(Promise.allSettled([...outstanding]), settleLeft);
  }
  summary.capped = [...capped];
  if (coverageTier) {
    summary.candidateSelectCalls = candidateSelectCallsForSummary;
    summary.selection = selectionForSummary;
    if (deliveredCadenceSelectedForSummary !== undefined) {
      summary.deliveredCadenceSelected = deliveredCadenceSelectedForSummary;
    }
  }
  if (!skipPriority) {
    try {
      summary.deliveredCadenceUnprobeable = await countDeliveredCadenceUnprobeable();
    } catch (error) {
      logServerErrorSafe("l0.delivered-cadence-unprobeable-count", error);
    }
  }
  return summary;
}
