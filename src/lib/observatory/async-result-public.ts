// ============================================================
// 「払ったのに vet402 が結果を見届けていない」行と、202 の結果を後で取りに行った結果の公開の数え方（2026-12-08）。
//
// 公開の 2 か所が同じ式を読む:
//   /api/v1/observatory/state  l1.settledResultUnseenByAnswer・l1.asyncResultFollow（reader.ts）
//   /api/v1/observatory/export.csv?include=async_result  末尾の result_unseen・async_result（ledger-export.ts）
//
// 定義は delivery.ts のまま（ここで新しい規則は作らない）:
//   - 見届けていない = settledResultUnseenPredicate（settled かつ 202 か HTTP の答えなし、ただし取りに行って届いた 202 は除く）。
//     保留（held）の行は 4xx なので、この形に入らない（delivered の分母から外す規則と食い違わない）。
//   - 取りに行って届いた = asyncResultDeliveredPredicate（規則 2026-12-08.2 の発効より後の fetchedAt だけ）。l1.delivered に入る行。
//   - 取りに行った結果（raw_response_meta.asyncResult.outcome）は async-result-follow.ts が書く。発効より前の fetchedAt・
//     読めない時刻の印は、判定と同じく「取りに行っていない」（not_followed）に数える。
//
// 和の約束（tests/async-result-public.test.ts が固定する）:
//   l1.settledResultUnseen = settledResultUnseenByAnswer.accepted202 + settledResultUnseenByAnswer.noAnswer
//   asyncResultFollow の各バケツの和 = asyncResultFollow.settledAccepted202（settled の 202 の全部）
//   settledResultUnseenByAnswer.accepted202 = asyncResultFollow.settledAccepted202 − asyncResultFollow.delivered
// HTTP の答えが無い行は取りに行く先が無い（結果の URL を持たない）ので asyncResultFollow には入らない。
// ============================================================
import { ASYNC_RESULT_RULES_ROW } from "@/lib/decision/rules-version";
import {
  ACCEPTED_NOT_DONE_HTTP,
  asyncMetaDeliveredSql,
  asyncResultDeliveredPredicate,
  settledResultUnseenPredicate,
} from "@/lib/observatory/delivery";

/**
 * settled の 202 の行の、取りに行った結果のバケツ（公開の語）。
 *   delivered     取りに行き、完了と確かめた（l1.delivered に入る）
 *   pending       売り手がまだ処理中と答えた
 *   unknown       2xx だが完了とも処理中とも読めない
 *   failed        売り手が失敗・取消・期限切れと答えた
 *   gone          404 / 410（結果が無い・消えた）
 *   error         それ以外の 4xx / 5xx
 *   refused       行き先が vet402 の規則に合わず、取りに行かなかった
 *   unreachable   時間切れ・接続できない（届かない）
 *   not_followed  まだ取りに行っていない（本文に結果の URL が無い行・待ち時間の前の行を含む）
 */
export const ASYNC_RESULT_PUBLIC_BUCKETS = [
  "delivered",
  "pending",
  "unknown",
  "failed",
  "gone",
  "error",
  "refused",
  "unreachable",
  "not_followed",
] as const;
export type AsyncResultPublicBucket = (typeof ASYNC_RESULT_PUBLIC_BUCKETS)[number];

/** outcome の値をそのまま公開のバケツに使う語（delivered と unknown は別の式で決める）。 */
const OUTCOME_AS_IS = ["pending", "failed", "gone", "error", "refused", "unreachable"] as const;

function prefixOf(fn: string, alias: string): string {
  if (alias !== "" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) {
    throw new Error(`${fn}: alias must be a plain identifier, got ${JSON.stringify(alias)}`);
  }
  return alias === "" ? "" : `${alias}.`;
}

/**
 * 規則 2026-12-08.2 の発効より後に取りに行った印があるか（delivered かどうかは問わない）。
 * 時刻の形を確かめてから CASE の中で timestamptz に直す（形の悪い値でキャストが落ちない）。
 */
export function asyncMetaFollowedSql(alias = ""): string {
  const p = prefixOf("asyncMetaFollowedSql", alias);
  const m = `${p}raw_response_meta->'asyncResult'`;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(ASYNC_RESULT_RULES_ROW.effectiveAtUtc)) {
    throw new Error("async-result-public: ASYNC_RESULT_RULES_ROW must be ISO8601 UTC");
  }
  return (
    `(jsonb_typeof(${p}raw_response_meta) = 'object' AND jsonb_typeof(${m}) = 'object' AND ` +
    `CASE WHEN (${m}->>'fetchedAt') ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z$'` +
    ` THEN (${m}->>'fetchedAt')::timestamptz >= '${ASYNC_RESULT_RULES_ROW.effectiveAtUtc}'::timestamptz ELSE false END)`
  );
}

/** settled の 202 の行か（取りに行って届いた行も含む）。 */
export function settledAccepted202Predicate(alias = ""): string {
  const p = prefixOf("settledAccepted202Predicate", alias);
  return `coalesce((${p}status = 'settled' AND ${p}http_status_paid = ${ACCEPTED_NOT_DONE_HTTP}), false)`;
}

/** 見届けていない行のうち 202 の分（取りに行って届いた行を除く）。 */
export function settledResultUnseenAcceptedPredicate(alias = ""): string {
  return `(${settledAccepted202Predicate(alias)} AND NOT ${asyncResultDeliveredPredicate(alias)})`;
}

/** 見届けていない行のうち、支払い付きの要求に HTTP の答えが無かった分。 */
export function settledResultUnseenNoAnswerPredicate(alias = ""): string {
  const p = prefixOf("settledResultUnseenNoAnswerPredicate", alias);
  return `coalesce((${p}status = 'settled' AND ${p}http_status_paid IS NULL), false)`;
}

/**
 * settled の 202 の行のバケツ（ASYNC_RESULT_PUBLIC_BUCKETS の 1 つ）。それ以外の行は NULL。
 * delivered は asyncResultDeliveredPredicate と同じ式（l1.delivered と食い違わない）。
 */
export function asyncResultBucketSql(alias = ""): string {
  const p = prefixOf("asyncResultBucketSql", alias);
  const outcome = `(${p}raw_response_meta->'asyncResult'->>'outcome')`;
  const asIs = OUTCOME_AS_IS.map((o) => `'${o}'`).join(", ");
  return (
    `CASE WHEN NOT ${settledAccepted202Predicate(alias)} THEN NULL` +
    ` WHEN ${asyncMetaDeliveredSql(alias)} THEN 'delivered'` +
    ` WHEN ${asyncMetaFollowedSql(alias)} AND ${outcome} IN (${asIs}) THEN ${outcome}` +
    ` WHEN ${asyncMetaFollowedSql(alias)} THEN 'unknown'` +
    ` ELSE 'not_followed' END`
  );
}

/** export の result_unseen: settled の行で true / false、それ以外の行は NULL（空）。 */
export function resultUnseenColumnSql(alias = ""): string {
  const p = prefixOf("resultUnseenColumnSql", alias);
  return `CASE WHEN ${p}status = 'settled' THEN (CASE WHEN ${settledResultUnseenPredicate(alias)} THEN 'true' ELSE 'false' END) END`;
}

// ------------------------------------------------------------
// state の形
// ------------------------------------------------------------

export type SettledResultUnseenByAnswer = {
  /** settled の 202 で、取りに行って届いたと確かめていない行。 */
  accepted202: number;
  /** settled で、支払い付きの要求に HTTP の答えが無かった行。 */
  noAnswer: number;
};

export type AsyncResultFollowStats = { settledAccepted202: number } & Record<AsyncResultPublicBucket, number>;

export function emptySettledResultUnseenByAnswer(): SettledResultUnseenByAnswer {
  return { accepted202: 0, noAnswer: 0 };
}

export function emptyAsyncResultFollowStats(): AsyncResultFollowStats {
  const o = { settledAccepted202: 0 } as AsyncResultFollowStats;
  for (const b of ASYNC_RESULT_PUBLIC_BUCKETS) o[b] = 0;
  return o;
}

/** SQL の列名（reader.ts の l1 集計の SELECT に足す）。 */
export function asyncResultBucketColumn(b: AsyncResultPublicBucket): string {
  return `async_result_${b}`;
}

/** reader.ts の l1 集計に足す SELECT の断片（先頭にカンマ無し）。 */
export function asyncResultPublicSelectPlain(alias = ""): string {
  const bucket = asyncResultBucketSql(alias);
  const parts = [
    `count(*) FILTER (WHERE ${settledResultUnseenAcceptedPredicate(alias)})::int AS settled_result_unseen_202`,
    `count(*) FILTER (WHERE ${settledResultUnseenNoAnswerPredicate(alias)})::int AS settled_result_unseen_no_answer`,
    `count(*) FILTER (WHERE ${settledAccepted202Predicate(alias)})::int AS settled_accepted_202`,
    ...ASYNC_RESULT_PUBLIC_BUCKETS.map((b) => `count(*) FILTER (WHERE (${bucket}) = '${b}')::int AS ${asyncResultBucketColumn(b)}`),
  ];
  return parts.join(",\n               ");
}

/** l1 集計の 1 行から state の 2 つの形を作る。 */
export function asyncResultPublicFromRow(row: Record<string, unknown>): {
  settledResultUnseenByAnswer: SettledResultUnseenByAnswer;
  asyncResultFollow: AsyncResultFollowStats;
} {
  const n = (k: string) => Number(row[k] ?? 0) || 0;
  const follow = emptyAsyncResultFollowStats();
  follow.settledAccepted202 = n("settled_accepted_202");
  for (const b of ASYNC_RESULT_PUBLIC_BUCKETS) follow[b] = n(asyncResultBucketColumn(b));
  return {
    settledResultUnseenByAnswer: { accepted202: n("settled_result_unseen_202"), noAnswer: n("settled_result_unseen_no_answer") },
    asyncResultFollow: follow,
  };
}

// ------------------------------------------------------------
// export.csv の任意列
// ------------------------------------------------------------

export const EXPORT_CSV_INCLUDE_ASYNC_RESULT = "async_result" as const;
/** `?include=async_result` のときだけ末尾に付く 2 列（既定の 21 列と月次凍結の列は変えない）。 */
export const EXPORT_CSV_COLUMNS_ASYNC_RESULT = ["result_unseen", "async_result"] as const;

export function asyncResultExportSelectSql(alias: string): string {
  return `, (${resultUnseenColumnSql(alias)}) AS result_unseen, (${asyncResultBucketSql(alias)}) AS async_result`;
}
