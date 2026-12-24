// ============================================================
// §7.4 カバレッジ階層。全 URL を毎日 L1 購入してはならない。
//
//   C0 発見   公開カタログ全件                          日次   掲載の有無のみ
//   C1 生存   直近 30 日に listed または決済があった URL  日次   L0
//   C2 重点   決済帰属あり、または問い合わせの多い URL    6h L0 / 24h L1
//   C3 適合   schema/宣言がある C2                       L1 成功後に L2
//   C4 再検証 売り手異議・判定変更・障害後                即時   異議対象レベル
//
// 新規 URL は C1 から入る。L1 は金額上限と日次バジェットを持つ。バジェットを超えたら
// C2 をサンプリングし、未実施を unverified とする。未実施を pass と書かない。
//
// Vercel Hobby の cron は日次まで。C2 の 6 時間 L0 は管理リポの launchd が
// `?tier=c2` で叩く（scripts/launchd/vet402_c2_probe.sh）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { SETTLEMENT_DAY, UTC_TODAY, withDailyFallback } from "@/lib/settlements/rollup";
import { isPathTemplate, notPathTemplateSql } from "./path-template";
import { l0CoverageTierSourceSql, notSellerRetestRequestSourceSql } from "./seller-retest-requests";
import { RULE_CHANGE_PRIORITY_PER_HOST } from "./l0-rule-change";
import { l0Coverage7dQueueClassSql } from "./l0-coverage7d";
import { censusHostSql } from "./retest-sellers-sql";
import { KEYED_CALLER_HASH_PREFIX } from "@/lib/decision/lookup-caller";

export type CoverageTier = "C0" | "C1" | "C2" | "C3" | "C4";

export type TierSignals = {
  listedWithin30d: boolean;
  settledWithin30d: boolean;
  attributedSettlements: number;
  /** 直近 7 日に問い合わせた別々の鍵の持ち主の数（鍵なしは数えない・lookup-caller.ts）。 */
  lookupCallers7d: number;
  /** 直近 7 日のうち、鍵ありの問い合わせがあった別々の UTC 日の数。 */
  lookupDays7d: number;
  hasDeclaration: boolean;
  reverifyRequested: boolean;
  /**
   * 2026-09-02 監査 A1: 未置換パスパラメータの URL（isPathTemplate）。正しい要求を
   * 作れないので C1〜C3 に入れない（日次枠を使わない）。C4 だけは残す。
   */
  pathTemplate?: boolean;
};

/**
 * 「問い合わせ多」で C2 に上げる条件（2026-09-29 監査 6 周目・中）: 直近 7 日に**別々の鍵の持ち主 3 以上** かつ
 * **別々の UTC 日 2 以上**。以前は呼び手 × 日の行が 5（1 つの IP から 5 日で届き、鍵なしは別サイトの `<img>` で
 * 閲覧者の IP を借りられた）。鍵なしの問い合わせは数えない（lookup-caller.ts lookupCallerMaterial）。
 */
export const LOOKUP_CALLERS_C2_THRESHOLD = 3;
export const LOOKUP_DAYS_C2_THRESHOLD = 2;

/**
 * decision_lookups.day（UTC の 'YYYY-MM-DD'・decide.ts が JS の UTC 日で書く）と比べる「7 日前の UTC 日」。
 * 2026-09-29 監査 6 周目: `(current_date - 7)::text` は接続の TimeZone（と DateStyle）で決まっていた。
 * 本番は GMT なので値は同じ。UTC を明示し、書式も固定する（tests/audit-r6-consistency.pg.test.ts）。
 */
export const UTC_DAY_MINUS_7: SQL = sql`to_char(${UTC_TODAY} - 7, 'YYYY-MM-DD')`;

/** 純関数。上位の階層ほど優先（C4 > C3 > C2 > C1 > C0）。 */
export function tierOf(s: TierSignals): CoverageTier {
  if (s.reverifyRequested) return "C4";
  if (s.pathTemplate) return "C0";
  const c2 =
    s.attributedSettlements > 0 ||
    (s.lookupCallers7d >= LOOKUP_CALLERS_C2_THRESHOLD && s.lookupDays7d >= LOOKUP_DAYS_C2_THRESHOLD);
  if (c2 && s.hasDeclaration) return "C3";
  if (c2) return "C2";
  if (s.listedWithin30d || s.settledWithin30d) return "C1";
  return "C0";
}

/** 各階層の L0 周期（時間）。C0 は L0 を測らない（掲載の有無だけ）。 */
export const L0_INTERVAL_HOURS: Record<CoverageTier, number | null> = {
  C0: null,
  C1: 24,
  C2: 6,
  C3: 6,
  C4: 0,
};

/**
 * 階層判定が見る決済の窓（UTC の丸ごと日数）。センサス（census.ts）と同じ 30 日。
 *
 * 2026-09-04 W16: 生行 `settlements` は RAW_RETENTION_DAYS 日しか残らない
 * （rollup.ts）。生行だけを見る 30 日述語は、畳んだ瞬間に窓が 7 日へ縮む——
 * **例外も警告も出ない**。C2 だった endpoint が C1 に落ち、L1 の対象から静かに
 * 消える。だから読む側は必ず「生行 ∪ 日次集約」で数える（census.ts と同じ方式）。
 * 1 件の決済がこの 2 つに同時に載る瞬間は無い（rollup が単一文で「消して畳む」）
 * ので、OR で足しても二重には数えない。
 *
 * 窓の単位を UTC の丸ごと日にしたのは、集約が日単位でしか時刻を持たないから。
 * センサスの定義文（CENSUS_DEFINITION）と同じ規則に揃えた。
 */
export const SETTLEMENT_WINDOW_DAYS = 30;

/** 窓の内側の生行（畳まれた日はここに残っていない）。 */
const settledRaw = (extra: SQL) => sql`EXISTS (
    SELECT 1 FROM settlements s WHERE s.endpoint_id = e.id ${extra}
      AND ${SETTLEMENT_DAY} > ${UTC_TODAY} - ${SETTLEMENT_WINDOW_DAYS}::int)`;
/** 窓の内側の日次集約（畳まれた日はここに居る）。 */
const settledDaily = (extra: SQL) => sql`EXISTS (
    SELECT 1 FROM settlement_daily sd WHERE sd.endpoint_id = e.id ${extra}
      AND sd.day > ${UTC_TODAY} - ${SETTLEMENT_WINDOW_DAYS}::int)`;

const ATTRIBUTED_RAW: SQL = sql`AND s.attribution IN ('confirmed', 'probable')`;
const ATTRIBUTED_DAILY: SQL = sql`AND sd.attribution IN ('confirmed', 'probable')`;

/**
 * 30 日以内に決済があったか（生行 ∪ 集約）。
 * `daily=false` は `settlement_daily` がまだ無い環境（コードだけ先に本番へ出て
 * DDL が未実行）への退避。呼び手が withDailyFallback で切り替える。
 */
export function settledWithinWindowSql(daily = true): SQL {
  const raw = settledRaw(sql``);
  return daily ? sql`(${raw} OR ${settledDaily(sql``)})` : raw;
}

/** 30 日以内に帰属（confirmed/probable）付きの決済があったか（生行 ∪ 集約）。 */
export function attributedWithinWindowSql(daily = true): SQL {
  const raw = settledRaw(ATTRIBUTED_RAW);
  return daily ? sql`(${raw} OR ${settledDaily(ATTRIBUTED_DAILY)})` : raw;
}

/**
 * endpoint e の直近 7 日の鍵ありの問い合わせ（decision_lookup_callers の `k2:` の行）: 別々の鍵の持ち主の数 callers と
 * 別々の日の数 days の 1 行（副問い合わせ・FROM に置く）。IP の行（鍵なし・監査 5 周目の形）と、鍵 id で数えた
 * `k1:` の行（1 人が鍵を 10 本持てるので数えない・独立レビュー）は数えない。
 */
function lookupCallersSql(): SQL {
  return sql`(SELECT count(DISTINCT lk.caller_hash) AS callers, count(DISTINCT lk.day) AS days
    FROM decision_lookup_callers lk
    WHERE lk.endpoint_id = e.id AND lk.day > (current_date - 7)::text AND lk.caller_hash LIKE ${`${KEYED_CALLER_HASH_PREFIX}%`})`;
}

/**
 * L0 候補の WHERE 句（x402_endpoints e）。
 *   c1: active かつ（30 日以内に listed ∨ 30 日以内に決済あり）
 *   c2: 決済帰属（confirmed/probable）あり ∨ 7 日で別々の鍵の持ち主 ≥ 3 かつ別々の日 ≥ 2（lookupCallersSql）
 * どちらもパステンプレート URL（path-template.ts）を除く——tierOf の pathTemplate と同じ。
 * 直近の probe が古い順に並べるのは呼び手（probe-runner）。
 */
export function l0TierWhere(tier: "c1" | "c2", daily = true): SQL {
  if (tier === "c1") {
    return sql`e.status = 'active' AND ${notPathTemplateSql()} AND (e.last_seen_at > now() - interval '30 days' OR ${settledWithinWindowSql(daily)})`;
  }
  const lookups = sql`EXISTS (
    SELECT 1 FROM ${lookupCallersSql()} lc
    WHERE lc.callers >= ${LOOKUP_CALLERS_C2_THRESHOLD} AND lc.days >= ${LOOKUP_DAYS_C2_THRESHOLD})`;
  return sql`e.status = 'active' AND ${notPathTemplateSql()} AND (${attributedWithinWindowSql(daily)} OR ${lookups})`;
}

/** L0 プローブ候補（c1/c2/all の tier 句 + 依頼行の除外）。L1 の l1TierWhere には混ぜない（lazyPrimary の CTE に source 列が無い）。 */
export function l0ProbeTierWhere(tier: "c1" | "c2", daily = true): SQL {
  return sql`${l0TierWhere(tier, daily)} AND ${notSellerRetestRequestSourceSql()}`;
}

/** coverage の回の候補 WHERE（paid_purchase_endpoints の LEFT JOIN が付いていること）。 */
export function l0CoverageProbeWhereSql(): SQL {
  return sql`e.status = 'active' AND ${notPathTemplateSql()} AND ${l0CoverageTierSourceSql()}`;
}

/**
 * L0 候補の並び（x402_endpoints e + LATERAL lp: last_probed_at / probe_count / last_verdict /
 * rule_change_reprobe）。
 *
 * 2026-12-24 coverage の回: 購入済みで 7 日 L0 無し → 窓の内の更新 → 未測定 → 窓の外 → 窓の内の残り（l0-coverage7d.ts）。
 * 2026-11-10 coverage7d（coverage の回だけ）: 窓の内の更新 → 未測定 → 窓の外の古い測定 → 窓の内の残り の 4 段、
 *   そのあとホスト交互（hostSpread）・同順位だけ 30 日受取（多い順）・古い順（l0-coverage7d.ts）。式は reader.ts のまま。
 *   c1・c2・all の並びは変えない（c1 は単発 fail → 未測定 → 古い順で、古い順が窓の外を先に取る。c2 は 6 時間の
 *   測り直しが役目）。c1 の組の順と旧規則のホスト上限は DB 試験が固定している（2026-11-11 CI で前置が壊した）。
 *
 * c1（2026-09-02 是正 B）: 「プローブ 1 回で最新が fail」→ 未測定 → 最終プローブが古い順。
 * 本番実測（9/2 19:05 JST）: 最新が fail の 9,769 件のうち 9,713 件はプローブが 1 回だけで、
 * 公開判定（2 回連続 fail・publishedVerdict）が出せなかった。日次枠（3,000）は変えず、
 * 2 回目を先に測って判定を確定させる。同じ組の中は古い順。
 *
 * 2026-09-29 監査 6 周目: その前に「見出しの fail が旧規則のプローブ行に乗っている出品」
 * （l0-rule-change.ts・lp.rule_change_reprobe）を置く。1 回の実行で優先するのは 1 ホスト
 * RULE_CHANGE_PRIORITY_PER_HOST 件まで（本番では 1 ホストに 820 件ある）、組の中はホストごとの
 * 順位で並べてホストを交互にする——並行 40 の worker が同じ売り手へ一度に向かわないため。
 * 上限を超えた分は通常の並びに戻る（一度に掃くのは scripts/reprobe-legacy-l0-fails.ts）。
 * c2 / all: 従来どおり古い順（未測定が先）。
 *
 * circleUnprobedCap（c1 の実行だけ）: circle_discovery で未測定の行は、残り枠の
 * この件数までを Circle 以外の未測定（3。CDP・MPP・operator_benchmark）より前の組（2）に置き、超えた分は測定済み（4）の後ろ（5）へ下げる。
 * 1 回失敗の組（1）は上限を掛けない。
 * 2026-10-26: 上限だけでは前に出る仕組みが無く、10/26 に入った Circle の行は 18,660 件の古い CDP 未測定の
 * 後ろに並んだ。Gateway でしか払えない Circle の 1,902 件は L0 が一度も走らず、購入候補（L0 pass が条件）が
 * 0 件のままだった。上限の内側は CDP より先に測る。
 */
/**
 * coverage 候補 SELECT 用: ホスト単位の 30 日帰属付き受取（生行 ∪ 日次）。
 * rollup は 1 文で生行を消して日次へ畳むが、遅延や手元の試験で同じ endpoint・日が両方に居るときは
 * 生行を数えない（日次を正とする）。ORDER BY ではなく WITH で 1 回集計し、相関副問い合わせを避ける。
 */
export function l0CoverageHostReceiptCteSql(daily = true): SQL {
  const hostKey = censusHostSql(sql`eh.resource_key`);
  const rawNoDailyOverlap = sql`AND NOT EXISTS (
      SELECT 1 FROM settlement_daily sd_ov
      WHERE sd_ov.endpoint_id = s.endpoint_id
        AND sd_ov.day = ${SETTLEMENT_DAY}
        AND sd_ov.wash_flag = s.wash_flag
        AND sd_ov.source = s.source
        AND sd_ov.attribution = s.attribution
    )`;
  const rawRows = sql`
    SELECT ${hostKey} AS host,
           CASE WHEN s.amount ~ '^[0-9]+$' THEN s.amount::numeric ELSE 0::numeric END AS amt
    FROM settlements s
    JOIN x402_endpoints eh ON eh.id = s.endpoint_id
    WHERE s.wash_flag = 'none'
      AND s.attribution IN ('confirmed', 'probable')
      AND ${SETTLEMENT_DAY} > ${UTC_TODAY} - ${SETTLEMENT_WINDOW_DAYS}::int`;
  const rawForUnion = daily ? sql`${rawRows} ${rawNoDailyOverlap}` : rawRows;
  const union =
    daily ?
      sql`${rawForUnion}
    UNION ALL
    SELECT ${hostKey} AS host, sd.amount_sum::numeric AS amt
    FROM settlement_daily sd
    JOIN x402_endpoints eh ON eh.id = sd.endpoint_id
    WHERE sd.wash_flag = 'none'
      AND sd.attribution IN ('confirmed', 'probable')
      AND sd.day > ${UTC_TODAY} - ${SETTLEMENT_WINDOW_DAYS}::int`
    : rawForUnion;
  return sql`host_receipt_30d AS (
    SELECT host, COALESCE(sum(amt), 0)::numeric AS receipt
    FROM (${union}) u
    GROUP BY host
  )`;
}

/** coverage 候補の FROM に付ける。`l0CoverageHostReceiptCteSql` とセット。 */
export function l0CoverageHostReceiptJoinSql(): SQL {
  return sql`LEFT JOIN host_receipt_30d hr ON hr.host = ${censusHostSql(sql`e.resource_key`)}`;
}

export function l0OrderBy(tier: "c1" | "c2" | "all" | "coverage", circleUnprobedCap?: number): SQL {
  const coverage7dFirst = l0Coverage7dQueueClassSql();
  const oldestFirst = sql`lp.last_probed_at ASC NULLS FIRST, e.first_seen_at ASC`;
  const hostFromUrl = sql`lower(split_part(split_part(e.resource_url, '://', 2), '/', 1))`;
  if (tier === "coverage") {
    const censusHost = censusHostSql(sql`e.resource_key`);
    const hostSpread = sql`row_number() OVER (PARTITION BY ${censusHost} ORDER BY ${oldestFirst})`;
    const hostReceipt = sql`COALESCE(hr.receipt, 0)`;
    return sql`${coverage7dFirst}, ${hostSpread}, ${hostReceipt} DESC, ${oldestFirst}`;
  }
  if (tier !== "c1") return oldestFirst;
  const hostRank = sql`row_number() OVER (PARTITION BY ${hostFromUrl}, lp.rule_change_reprobe ORDER BY ${oldestFirst})`;
  const circleRank = sql`row_number() OVER (PARTITION BY (e.source = 'circle_discovery' AND lp.last_probed_at IS NULL) ORDER BY e.first_seen_at ASC NULLS LAST, e.id ASC)`;
  if (circleUnprobedCap === undefined) {
    return sql`CASE WHEN lp.rule_change_reprobe AND ${hostRank} <= ${RULE_CHANGE_PRIORITY_PER_HOST} THEN 0 WHEN lp.probe_count = 1 AND lp.last_verdict = 'fail' THEN 1 WHEN lp.last_probed_at IS NULL THEN 2 ELSE 3 END, CASE WHEN lp.rule_change_reprobe THEN ${hostRank} ELSE 0 END, ${oldestFirst}`;
  }
  return sql`CASE WHEN lp.rule_change_reprobe AND ${hostRank} <= ${RULE_CHANGE_PRIORITY_PER_HOST} THEN 0 WHEN lp.probe_count = 1 AND lp.last_verdict = 'fail' THEN 1 WHEN lp.last_probed_at IS NULL AND e.source = 'circle_discovery' AND ${circleRank} > ${circleUnprobedCap} THEN 5 WHEN lp.last_probed_at IS NULL AND e.source = 'circle_discovery' THEN 2 WHEN lp.last_probed_at IS NULL THEN 3 ELSE 4 END, CASE WHEN lp.rule_change_reprobe THEN ${hostRank} ELSE 0 END, ${oldestFirst}`;
}

/**
 * L1 候補は C2 のみ（決済帰属あり ∨ 問い合わせ多）。宣言ありは C3 として L1 成功後に
 * L2 を必ず行う（l1-runner が l2Schema を判定する）。
 */
export function l1TierWhere(daily = true): SQL {
  return l0TierWhere("c2", daily);
}

// ------------------------------------------------------------
// ERC-8004 Validation Registry に書く階層（2026-09-02 監査 P1-6）。
// 計画書 2026-09-02-spec-1-2.md: env `REGISTRY_WRITE_TIERS=C2,C3`（既定）。
// endpoint の階層がこの集合に入るときだけ書く。
// ------------------------------------------------------------
export const DEFAULT_REGISTRY_WRITE_TIERS: readonly CoverageTier[] = ["C2", "C3"];

const TIER_NAMES = new Set<string>(["C0", "C1", "C2", "C3", "C4"]);

/** 未設定・空白は既定。知らない語は捨てる（知らない語だけなら空集合＝何も書かない）。 */
export function parseRegistryWriteTiers(raw: string | undefined): Set<CoverageTier> {
  if (!raw || raw.trim() === "") return new Set(DEFAULT_REGISTRY_WRITE_TIERS);
  const out = new Set<CoverageTier>();
  for (const token of raw.split(",")) {
    const t = token.trim().toUpperCase();
    if (TIER_NAMES.has(t)) out.add(t as CoverageTier);
  }
  return out;
}

type TierSignalRow = {
  id: string;
  resource_url: string;
  listed_30d: boolean;
  settled_30d: boolean;
  attributed: number | string;
  lookup_callers7d: number | string;
  lookup_days7d: number | string;
  has_declaration: boolean;
  reverify_requested: boolean;
};

/**
 * endpoint 群の階層を SQL で写す（tierOf と同じ表。l0TierWhere の c1/c2 条件と同じ式）。
 * 未知の id は結果に入らない（呼び手は C0 に倒す）。
 */
export async function loadCoverageTiers(endpointIds: readonly string[]): Promise<Map<string, CoverageTier>> {
  const out = new Map<string, CoverageTier>();
  if (endpointIds.length === 0) return out;
  const db = getDb();
  if (!db) return out;
  // attributed は件数のまま返す（tierOf は > 0 しか見ないが、意味を変えない）。
  // 集約は 1 行が n 件を表すので、生行の count(*) に sum(n) を足す。
  const attributedCount = (daily: boolean) => {
    const raw = sql`(SELECT count(*)::int FROM settlements s WHERE s.endpoint_id = e.id
               ${ATTRIBUTED_RAW} AND ${SETTLEMENT_DAY} > ${UTC_TODAY} - ${SETTLEMENT_WINDOW_DAYS}::int)`;
    if (!daily) return raw;
    return sql`(${raw} + coalesce((SELECT sum(sd.n)::int FROM settlement_daily sd WHERE sd.endpoint_id = e.id
               ${ATTRIBUTED_DAILY} AND sd.day > ${UTC_TODAY} - ${SETTLEMENT_WINDOW_DAYS}::int), 0))`;
  };
  const q = (daily: boolean) => sql`
    SELECT e.id::text AS id,
           e.resource_url,
           (e.last_seen_at > now() - interval '30 days') AS listed_30d,
           ${settledWithinWindowSql(daily)} AS settled_30d,
           ${attributedCount(daily)} AS attributed,
           (SELECT lc.callers::int FROM ${lookupCallersSql()} lc) AS lookup_callers7d,
           (SELECT lc.days::int FROM ${lookupCallersSql()} lc) AS lookup_days7d,
           (e.declared_schema IS NOT NULL) AS has_declaration,
           EXISTS (SELECT 1 FROM disputes d WHERE d.endpoint_id = e.id AND d.status = 'open') AS reverify_requested
    FROM x402_endpoints e
    WHERE e.id = ANY(${sql`ARRAY[${sql.join(endpointIds.map((id) => sql`${id}`), sql`, `)}]::uuid[]`})
  `;
  const raw = await withDailyFallback(
    async () => await db.execute(q(true)),
    async () => await db.execute(q(false)),
  );
  const rows = (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as TierSignalRow[];
  for (const r of rows) {
    out.set(
      r.id,
      tierOf({
        listedWithin30d: r.listed_30d === true,
        settledWithin30d: r.settled_30d === true,
        attributedSettlements: Number(r.attributed ?? 0),
        lookupCallers7d: Number(r.lookup_callers7d ?? 0),
        lookupDays7d: Number(r.lookup_days7d ?? 0),
        hasDeclaration: r.has_declaration === true,
        reverifyRequested: r.reverify_requested === true,
        pathTemplate: isPathTemplate(String(r.resource_url ?? "")),
      }),
    );
  }
  return out;
}

/** 1 件版。未知・DB なしは C0（書かない側に倒す）。 */
export async function loadCoverageTier(endpointId: string): Promise<CoverageTier> {
  return (await loadCoverageTiers([endpointId])).get(endpointId) ?? "C0";
}
