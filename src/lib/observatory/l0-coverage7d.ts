// coverage7d（公開集計）を上げるための L0 列の定義と、7 日後の見込み（下限）。
// 分母・分子の式は reader.ts の getCoverageShare のまま変えない。変えるのは L0 の確認の量と順番だけ。
//
// 2026-11-10（c36.rr3 の指摘を閉じる形）:
//   - 1 件がレーンを占める最悪の時間 = 要求の上限（10.5 秒）＋行の DB の予算（1.5 秒）= 12 秒。
//     ランナーはこの時間でレーンを空ける（runWithDomainInterval の laneHoldMaxMs）。ドメインは要求が終わるまで離さない。
//   - 期限はルートの開始から数える。drain・優先の選定・優先の段・候補 SELECT は上限で打ち切る。
//     各段の上限 + 普通の列の窓 + 最後の書き込みの余白 + 返却の余白 = maxDuration 300 秒。
//   - 量: drain と優先つきの l0-probe（10:30 UTC・従来どおり）に加え、窓の外を先に測る coverage の回を 1 日 6 本。
//   - 順番: 窓の内の更新を 1 回 L0_COVERAGE7D_IN_WINDOW_PER_RUN 件まで先に（切らさない）、残りは窓の外。
//   - 見込み: 窓の外の行は 7 日の間に同じ出品を 2 度数えない（2 度目は窓の内になる）。7 日後の分子 ≥ 7 日間に
//     書いた窓の外の行の数。起点 28,822 の残りを当てにしない下限。
import { publicPurchaseVisible } from "./blind";
import { sql, type SQL } from "drizzle-orm";
import {
  SELLER_RETEST_REQUEST_SOURCE,
  sellerRetestRequestCatalog,
} from "./seller-retest-requests";
import { PRIORITY_REQUEST_TOTAL_MS } from "./reprobe-priority-const";
import { REPROBE_MIN_INTERVAL_MS } from "./l0-rule-change-reprobe";
import { pct1 } from "@/lib/util/pct";

/** getCoverageShare / state API と同じ 7 日窓。 */
export const L0_COVERAGE7D_WINDOW_DAYS = 7;

/** 1 回の実行で、窓の内（直近 7 日に行がある）出品を先に測り直す上限。残りの枠は窓の外へ。 */
export const L0_COVERAGE7D_IN_WINDOW_PER_RUN = 100;

/**
 * coverage の回だけ: settled / settle_claimed の購入があり、直近 7 日に L0 行が無い active を先頭組へ。
 * 超えた分は通常の 4 段（窓の内の更新 → 未測定 → 窓の外 → 窓の内の残り）へ戻す。
 */
export const L0_COVERAGE_PAID_UNPROBED_PER_RUN = 40;

/** 普通の L0 列の登録ドメインあたり開始間隔（優先の下限と同じ）。 */
export const L0_NORMAL_DOMAIN_INTERVAL_MS = REPROBE_MIN_INTERVAL_MS;

/** Vercel cron（c1・l0-probe）の 1 回あたり既定件数。 */
export const L0_CRON_C1_DEFAULT_LIMIT = 4500;
/** coverage の回（l0-coverage）の 1 回あたり件数。 */
export const L0_COVERAGE_RUN_LIMIT = 4500;
/** cron の回の並行（レーン数）。同じ登録ドメインは同時 1 件なので、別ドメインがこの数まで同時に走る。 */
export const L0_CRON_CONCURRENCY = 40;

/** l0-probe / l0-coverage ルートの maxDuration（ms）。 */
export const L0_CRON_MAX_DURATION_MS = 300_000;
/** ランナーが返ってから HTTP を返し切るまでの余白。 */
export const L0_ROUTE_RETURN_SAFETY_MS = 5_000;
/**
 * drain（公開の再検証キュー）に待つ上限。drainVerificationRequests の予算 45 秒のあと、最後の 1 件の
 * INSERT と status 更新を待つ分を足す。超えたらルートは待たずに先へ進む（残りは pending のまま次の回）。
 */
export const L0_CRON_DRAIN_CAP_MS = 50_000;
/** 優先の候補 SELECT（頁読み・登録ドメインの頭打ち）に待つ上限。超えたら優先の段は飛ばす。 */
export const L0_PROBE_PRIORITY_SELECT_CAP_MS = 20_000;
/** 優先の段（最大 50 件・1 登録ドメイン 5 件）が返り切る上限。新しい開始はこの線から 1 件分の保持を引いた所で止める。 */
export const L0_PROBE_PRIORITY_STAGE_MS = 55_000;
/** c1・c2・all の候補 SELECT に待つ上限。頁の間でも見て、超えたらそこまでの候補で走る。 */
export const L0_PROBE_CANDIDATE_SELECT_CAP_MS = 15_000;
/** coverage の回だけ: 候補 SELECT に待つ上限（30 万行級の窓関数を 1 回で読む）。 */
export const L0_PROBE_COVERAGE_CANDIDATE_SELECT_CAP_MS = 30_000;
/** coverage で主 SELECT が切れたときの逃げ道 SELECT の上限。 */
export const L0_PROBE_COVERAGE_FALLBACK_SELECT_CAP_MS = 15_000;
/** 普通の列のレーンが全部空いたあと、レーンの上限を越えた行の書き込みを待つ余白。 */
export const L0_PROBE_SETTLE_TAIL_MS = 10_000;

/** 1 件の要求の上限（本文まで・優先の段と同じ）。超えた要求は行を書かない（分子に入らない）。 */
export const L0_PROBE_REQUEST_LIMIT_MS = PRIORITY_REQUEST_TOTAL_MS;
/** 1 件の DB の予算: 出品のリース取得・直近 SELECT・INSERT・リース解放。 */
export const L0_PROBE_DB_BUDGET_MS = 1_500;
/** 1 件がレーンを占める上限（見込みの保持と同じ値をランナーが使う）。 */
export const L0_PROBE_LANE_HOLD_MS = L0_PROBE_REQUEST_LIMIT_MS + L0_PROBE_DB_BUDGET_MS;

/** 期限を渡さずに runL0ProbeBatch を呼んだときの全体の上限（手動・テスト）。 */
export const L0_PROBE_BATCH_BUDGET_MS = L0_CRON_MAX_DURATION_MS - L0_ROUTE_RETURN_SAFETY_MS;

/** pct1 で 22.4% を超えるのに要る分子（分母 131,995・2026-11-09）。 */
export const COVERAGE7D_MEASURED_PCT_TARGET = 22.4;
export const COVERAGE7D_MEASURED_COUNT_TARGET = 29_633;

/** 2026-11-09 公開値（オーナー報告）。 */
export const COVERAGE7D_BASELINE_2026_11_09 = {
  activeEndpoints: 131_995,
  measuredLast7d: 28_822,
  pct: 21.8,
} as const;

/**
 * 窓の外の出品の数の下限（2026-11-10 公開 state の publishedPassActiveProbeOlderThan7d）。
 * active で公開 pass、最新の L0 が 7 日より前 = テンプレートでなく、窓の外にある出品。
 * 未測定・fail・unverified の窓の外はここに入らないので、本当の母集団はこれより大きい。
 */
export const COVERAGE7D_OUT_OF_WINDOW_POOL_FLOOR_2026_11_10 = 56_197;

/** 直近 7 日に L0 行があるか（reader.ts の分子と同じ述語・endpoint エイリアスは既定 e）。 */
export function l0ProbedWithinCoverage7dSql(endpointAlias = "e"): SQL {
  return sql`EXISTS (
    SELECT 1 FROM x402_l0_probes p
    WHERE p.endpoint_id = ${sql.raw(endpointAlias)}.id
      AND p.probed_at > now() - interval '7 days'
  )`;
}

/**
 * 候補 SELECT の LATERAL（lp.last_probed_at = max(probed_at)）で見た「窓の内」。
 * max(probed_at) > now() - 7 days ⇔ 7 日以内の行が存在する（上の EXISTS と同じ集合）。未測定（NULL）は窓の外。
 */
export function l0InCoverage7dLpSql(): SQL {
  return sql`COALESCE(lp.last_probed_at > now() - interval '7 days', false)`;
}

/**
 * coverage 候補 SELECT の CTE: 直近の settled / settle_claimed で「購入済み」とみなす endpoint。
 * 依頼レーンは payer と依頼表の id がある行だけ（測れない行は先頭 40 に入れない）。
 * まだ公開していない購入は見ない（測定が先に走ると、買ったことが公開の測定記録から推測できる）。
 * 相関 EXISTS を 23 万行へ掛けない（l0CoveragePaidPurchaseJoinSql とセット）。
 */
export function l0CoveragePaidPurchaseCteSql(): SQL {
  const catalogIds = sellerRetestRequestCatalog().map((r) => r.id);
  const catalogArray = sql`ARRAY[${sql.join(catalogIds.map((id) => sql`${id}`), sql`, `)}]::text[]`;
  return sql`paid_purchase_endpoints AS (
    SELECT s.endpoint_id
    FROM (
      SELECT DISTINCT ON (pu.endpoint_id)
        pu.endpoint_id,
        e.source,
        pu.payer,
        pu.raw_response_meta->>'sellerRequestId' AS request_id
      FROM x402_l1_purchases pu
      INNER JOIN x402_endpoints e ON e.id = pu.endpoint_id
      WHERE pu.status IN ('settled', 'settle_claimed')
        AND ${sql.raw(publicPurchaseVisible("pu"))}
      ORDER BY pu.endpoint_id, pu.attempted_at DESC, pu.id DESC
    ) s
    WHERE s.source <> ${SELLER_RETEST_REQUEST_SOURCE}
       OR (s.payer IS NOT NULL AND btrim(s.payer) <> '' AND s.request_id = ANY(${catalogArray}))
  )`;
}

/** `l0CoveragePaidPurchaseCteSql` と同じクエリの FROM。 */
export function l0CoveragePaidPurchaseJoinSql(): SQL {
  return sql`LEFT JOIN paid_purchase_endpoints ppe ON ppe.endpoint_id = e.id`;
}

/** 購入済み（settled / settle_claimed）かつ直近 7 日に L0 行が無い（候補 SELECT の lp と同じ 7 日窓）。 */
export function l0CoveragePaidUnprobedSql(): SQL {
  return sql`ppe.endpoint_id IS NOT NULL AND NOT ${l0InCoverage7dLpSql()}`;
}

/**
 * 列の先頭キー:
 *  -1 = 購入済みで 7 日以内に L0 が無い（1 回 L0_COVERAGE_PAID_UNPROBED_PER_RUN 件まで・hostSpread の前段）
 *   0 = 窓の内の更新（旧規則の公開 fail → 1 回だけの fail → 古い順に、1 回 L0_COVERAGE7D_IN_WINDOW_PER_RUN 件まで）
 *   1 = 一度も L0 行が無い出品（lp.last_probed_at IS NULL）
 *   2 = 窓の外の残り（7 日より前に測った出品）
 *   3 = 窓の内の残り（次の回へ）
 * 2026-12-19: 1 と 2 を分ける。未測定を「窓の外の古い順」と同じ段に置くと、
 * hostSpread と fillPriorityByDomain の頭打ちのあいだで後ろの頁まで届かず、
 * 受取の大きいホストの未測定が何回も選ばれない（l0-coverage の回）。
 * 窓関数の中に窓関数は入れられないので、更新の順位は lp の列だけで並べる。
 */
export function l0Coverage7dQueueClassSql(): SQL {
  const inWindow = l0InCoverage7dLpSql();
  const neverProbed = sql`lp.last_probed_at IS NULL`;
  const paidUnprobed = l0CoveragePaidUnprobedSql();
  const paidRank = sql`row_number() OVER (PARTITION BY ${paidUnprobed} ORDER BY lp.last_probed_at ASC NULLS FIRST, e.first_seen_at ASC, e.id ASC)`;
  const refreshRank = sql`row_number() OVER (PARTITION BY ${inWindow} ORDER BY lp.rule_change_reprobe DESC NULLS LAST, (lp.probe_count = 1 AND lp.last_verdict = 'fail') DESC NULLS LAST, lp.last_probed_at ASC NULLS FIRST, e.id ASC)`;
  return sql`CASE WHEN ${paidUnprobed} AND ${paidRank} <= ${L0_COVERAGE_PAID_UNPROBED_PER_RUN} THEN -1 WHEN ${inWindow} AND ${refreshRank} <= ${L0_COVERAGE7D_IN_WINDOW_PER_RUN} THEN 0 WHEN ${neverProbed} THEN 1 WHEN NOT ${inWindow} THEN 2 ELSE 3 END`;
}

export type L0RunMode = "full" | "coverage";

/** ルートの開始時刻から、ランナーが返り切る期限（ms epoch）。 */
export function l0RunDeadlineAt(routeStartedAt: number): number {
  return routeStartedAt + L0_CRON_MAX_DURATION_MS - L0_ROUTE_RETURN_SAFETY_MS;
}

/**
 * 普通の列のレーンが走れる最悪の窓（ms）。前の段が全部上限まで使った場合。
 *   full     = 300 − 返却 − 書き込みの余白 − 候補 SELECT − drain − 優先の選定 − 優先の段
 *   coverage = 300 − 返却 − 書き込みの余白 − 候補 SELECT（drain と優先の段は無い）
 */
export function l0CandidateSelectBudgetMs(mode: L0RunMode): number {
  // 届いた店の専用 SELECT（5 秒まで）は候補 SELECT と並べて走らせるので、窓から引かない。
  return mode === "coverage" ? L0_PROBE_COVERAGE_CANDIDATE_SELECT_CAP_MS : L0_PROBE_CANDIDATE_SELECT_CAP_MS;
}

export function l0NormalLaneWindowMs(mode: L0RunMode): number {
  const base =
    L0_CRON_MAX_DURATION_MS - L0_ROUTE_RETURN_SAFETY_MS - L0_PROBE_SETTLE_TAIL_MS - l0CandidateSelectBudgetMs(mode);
  if (mode === "coverage") return base;
  return base - L0_CRON_DRAIN_CAP_MS - L0_PROBE_PRIORITY_SELECT_CAP_MS - L0_PROBE_PRIORITY_STAGE_MS;
}

/**
 * 1 レーンが窓の中で始めて返し切れる件数 = floor(窓 / max(保持, 間隔))。
 * 開始は 0, H, 2H, … で、最後の開始 + H ≤ 窓（ランナーは laneEnd − 保持 を過ぎたら始めない）。
 */
export function l0SlotsPerLane(
  windowMs: number,
  laneHoldMs: number = L0_PROBE_LANE_HOLD_MS,
  intervalMs: number = L0_NORMAL_DOMAIN_INTERVAL_MS,
): number {
  return Math.max(0, Math.floor(windowMs / Math.max(laneHoldMs, intervalMs, 1)));
}

/** 普通の列の 1 登録ドメインあたりの件数（ランナーの fillPriorityByDomain と同じ）。 */
export function l0PerDomainCap(restLimit: number, lanes: number): number {
  return Math.max(1, Math.ceil(restLimit / Math.max(1, lanes)));
}

/**
 * 全件が保持 H を占める最悪の場合の、1 回の開始数と、ドメインごとの消費。
 * 同じドメインは同時 1 件なので、slots 回の各回で、残りの多いドメインから lanes 個を 1 件ずつ取る
 * （runWithDomainInterval の preferLongestDomainQueue と同じ取り方）。
 * 結果は min(lanes × slots, Σ min(n_d, slots))。
 */
export function l0WorstCaseStartsPerRun(
  listDomainSizes: readonly number[],
  lanes: number,
  slots: number,
): { starts: number; consumed: number[] } {
  const rem = listDomainSizes.map((n) => Math.max(0, Math.trunc(n)));
  const consumed = rem.map(() => 0);
  let starts = 0;
  const laneCount = Math.max(1, Math.trunc(lanes));
  for (let round = 0; round < slots; round++) {
    const alive = rem.map((n, i) => [n, i] as const).filter(([n]) => n > 0);
    if (alive.length === 0) break;
    alive.sort((a, b) => b[0] - a[0] || a[1] - b[1]);
    for (const [, i] of alive.slice(0, laneCount)) {
      rem[i]!--;
      consumed[i]!++;
      starts++;
    }
  }
  return { starts, consumed };
}

/**
 * 母集団（ドメインごとの件数）から、1 回の候補の並びが取る件数。SQL はホストごとの順位で交互に並べ
 * （hostSpread）、ランナーは 1 登録ドメイン perDomainCap 件で頭打ちにする。水位を揃えて limit 件まで取る形で近似する。
 */
export function l0CandidateListBySpread(poolDomainSizes: readonly number[], limit: number, perDomainCap: number): number[] {
  const cap = Math.max(0, Math.trunc(perDomainCap));
  const total = (level: number) => poolDomainSizes.reduce((a, n) => a + Math.min(n, level), 0);
  let lo = 0;
  let hi = cap;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (total(mid) <= limit) lo = mid;
    else hi = mid - 1;
  }
  const list = poolDomainSizes.map((n) => Math.min(n, lo));
  let left = limit - list.reduce((a, b) => a + b, 0);
  const order = poolDomainSizes.map((n, i) => [n, i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [n, i] of order) {
    if (left <= 0) break;
    if (list[i]! < Math.min(n, cap)) {
      list[i]!++;
      left--;
    }
  }
  return list;
}

/** 標本の [件数, ドメイン数] を、全体 targetTotal 件の母集団へ同じ形で引き伸ばす（切り捨て）。 */
export function poolFromDomainSample(sizeToDomains: readonly (readonly [number, number])[], targetTotal: number): number[] {
  const sampleTotal = sizeToDomains.reduce((a, [size, count]) => a + size * count, 0);
  if (sampleTotal <= 0) return [];
  const factor = targetTotal / sampleTotal;
  const out: number[] = [];
  for (const [size, count] of sizeToDomains) {
    const scaled = Math.floor(size * factor);
    for (let i = 0; i < count; i++) out.push(scaled);
  }
  return out;
}

export type Coverage7dProjectionInput = {
  /** 1 日の回（l0CronRunModesPerDay）。 */
  runModes: readonly L0RunMode[];
  /** full の回（c1）の窓の外も下限に数えるか。c1 の母集団の大きさを DB で確かめていないので既定は数えない。 */
  countFullRuns: boolean;
  lanes: number;
  laneHoldMs: number;
  intervalMs?: number;
  /** 1 回の候補の件数（窓の内の更新を含む）。 */
  listLimit: number;
  /** 1 回の窓の内の更新の上限。最悪はこの件数がレーンを先に使う。 */
  inWindowQuota: number;
  /** 窓の外の母集団の、登録ドメインごとの件数（前提）。 */
  poolDomainSizes: readonly number[];
  days: number;
  /** 要求が上限を超えて行を書かない割合（0〜1）。 */
  abandonRate?: number;
};

export type Coverage7dProjection = {
  measuredLowerBound: number;
  perRun: { mode: L0RunMode; windowMs: number; slotsPerLane: number; starts: number; outOfWindowStarts: number }[];
  perDay: number[];
  poolLeft: number;
};

/**
 * 7 日後の分子の下限。各回、最悪の保持で始められる数から窓の内の更新を引いた分を、窓の外の行として数える。
 * 窓の外の行は 7 日の間に同じ出品で 2 度は起きない（2 度目の時点では 1 度目が窓の内）。だから 7 日後の分子 ≥ その和。
 * 起点の 28,822 の残り・c2（launchd）・優先の段・drain の行は数えない（足されるだけ）。
 * 測った出品は 7 日の間は窓の内なので、母集団から引いたまま戻さない（窓から落ちて戻る分も数えない）。
 */
export function projectCoverage7dLowerBound(input: Coverage7dProjectionInput): Coverage7dProjection {
  const pool = input.poolDomainSizes.map((n) => Math.max(0, Math.trunc(n)));
  const abandon = Math.min(1, Math.max(0, input.abandonRate ?? 0));
  const perDomainCap = l0PerDomainCap(input.listLimit, input.lanes);
  const perRun: Coverage7dProjection["perRun"] = [];
  const perDay: number[] = [];
  let counted = 0;
  for (let day = 0; day < Math.max(0, input.days); day++) {
    let dayCount = 0;
    for (const mode of input.runModes) {
      const windowMs = l0NormalLaneWindowMs(mode);
      const slotsPerLane = l0SlotsPerLane(windowMs, input.laneHoldMs, input.intervalMs ?? L0_NORMAL_DOMAIN_INTERVAL_MS);
      if (mode === "full" && !input.countFullRuns) {
        if (day === 0) perRun.push({ mode, windowMs, slotsPerLane, starts: 0, outOfWindowStarts: 0 });
        continue;
      }
      const list = l0CandidateListBySpread(pool, Math.max(0, input.listLimit - input.inWindowQuota), perDomainCap);
      const { starts, consumed } = l0WorstCaseStartsPerRun(list, input.lanes, slotsPerLane);
      const outOfWindowStarts = Math.max(0, starts - input.inWindowQuota);
      for (let i = 0; i < pool.length; i++) pool[i]! -= consumed[i]!;
      const rows = Math.floor(outOfWindowStarts * (1 - abandon));
      dayCount += rows;
      if (day === 0) perRun.push({ mode, windowMs, slotsPerLane, starts, outOfWindowStarts });
    }
    perDay.push(dayCount);
    counted += dayCount;
  }
  return { measuredLowerBound: counted, perRun, perDay, poolLeft: pool.reduce((a, b) => a + b, 0) };
}

/** 公開の pct1 が 22.4 を超えるか（分母は渡した値）。 */
export function coverage7dMeetsTarget(measured: number, activeEndpoints: number): boolean {
  const pct = pct1(measured, activeEndpoints);
  return pct !== null && pct > COVERAGE7D_MEASURED_PCT_TARGET;
}

/**
 * 1 回の L0 の実行を 1 行のログにする（2026-11-30・TEN_OUT_OF_TEN A-L1 R1）。
 *
 * それまで l0-probe / l0-coverage は応答の本文にしか件数を返さず、本文は Vercel のログに残らない。
 * 7 日の 79 回（全部 HTTP 200）の 1 回あたりの件数・所要時間・打ち切りを、後から誰も数えられなかった。
 * docs/ops/l0-throughput.md はこの行を数えて書き直す。URL・出品の識別子は載せない（件数だけ）。
 */
/** coverage cron: 主の候補 SELECT が切れ、逃げ道でも 1 件も測れなかった（probed=0）ときだけ HTTP 500 にする。 */
export function l0CoverageCronShould500NoCandidates(summary: { capped: readonly string[]; probed: number }): boolean {
  return summary.capped.includes("candidate_select") && summary.probed === 0;
}

export function l0RunLogDetail(input: {
  tier: string;
  limit: number;
  durationMs: number;
  selection?: "primary" | "fallback";
  summary: {
    probed: number;
    pass: number;
    fail: number;
    unverified: number;
    skippedRecent: number;
    skippedBusy: number;
    priorityAbandoned: number;
    normalAbandoned: number;
    itemErrors: number;
    capped: readonly string[];
    deliveredCadenceUnprobeable?: number;
    deliveredCadenceSelected?: number;
  };
}): string {
  const s = input.summary;
  return [
    `tier=${input.tier}`,
    `limit=${input.limit}`,
    `durationMs=${Math.max(0, Math.round(input.durationMs))}`,
    `probed=${s.probed}`,
    `pass=${s.pass}`,
    `fail=${s.fail}`,
    `unverified=${s.unverified}`,
    `skippedRecent=${s.skippedRecent}`,
    `skippedBusy=${s.skippedBusy}`,
    `priorityAbandoned=${s.priorityAbandoned}`,
    `normalAbandoned=${s.normalAbandoned}`,
    `itemErrors=${s.itemErrors}`,
    `capped=${s.capped.length > 0 ? s.capped.join(",") : "none"}`,
    input.selection ? `selection=${input.selection}` : "",
    s.deliveredCadenceUnprobeable !== undefined
      ? `deliveredCadenceUnprobeable=${Math.max(0, Math.trunc(s.deliveredCadenceUnprobeable))}`
      : "",
    s.deliveredCadenceSelected !== undefined
      ? `deliveredCadenceSelected=${Math.max(0, Math.trunc(s.deliveredCadenceSelected))}`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}
