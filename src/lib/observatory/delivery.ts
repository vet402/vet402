// ============================================================
// settled と delivered（2026-09-04 外部監査 E・P0-3）。
//
//   settled   — vet402 がチェーンで転送を読み直した。金は動いた。
//   delivered — settled であり、かつ有料リクエストが 2xx を返した。品も来た。
//
// この 2 語を分けるまで、公開面は settled だけを出していた。本番実測
// （2026-09-04）では settled 1,452 件のうち 120 件が非 2xx で、api.exa.ai/search は
// 「10/10 settled」と描かれながら 10 件すべてが HTTP 400 だった。LP §2 は L1 を
// "Does payment settle and a response arrive?" と定義しているので、片方だけを
// 出すのは自分の定義に対して偽になる。
//
// 判定はこのファイルに 1 つだけ置く。SQL 側の述語も同じ定数から組み立てるので、
// TS と SQL で 2xx の境界が食い違うことがない。
// ============================================================
import { ASYNC_RESULT_CONTENT_RULES_ROW, ASYNC_RESULT_RULES_ROW } from "@/lib/decision/rules-version";

export const DELIVERED_HTTP_MIN = 200;
export const DELIVERED_HTTP_MAX = 299;
/**
 * 2026-09-29（監査 7 周目・高 1）: 202 Accepted は「受け付けた・まだ処理中」（本番の本文は
 * `settlement_pending_reconciliation`・`processing`・`queued` と poll_url）。vet402 は後から結果を取りに行かないので、
 * 支払い後の 202 は配達に数えない（お金は動いた・届いたかは未確定＝判定は WARN）。
 */
export const ACCEPTED_NOT_DONE_HTTP = 202;

/** 有料の応答の HTTP が「届いた」形か（2xx・202 を除く）。L2 を判定する条件もこれ（l1-runner）。 */
export function isDeliveryHttp(code: number | null | undefined): code is number {
  return typeof code === "number" && code >= DELIVERED_HTTP_MIN && code <= DELIVERED_HTTP_MAX && code !== ACCEPTED_NOT_DONE_HTTP;
}

/**
 * 有料リクエストの応答が「届いた」と数えられる形か: settled かつ 2xx（202 を除く）かつ本文が空でない。
 * payloadNonEmpty を持たない呼び手（未記録）は本文の条件を問わない（false と記録された行だけ外す）。
 * 判定（seller-facts）・/sellers・export.csv は fix-modes.ts の classifySellerRow を通してこの 1 つを読む。
 */
export function isDelivered(row: {
  status: string;
  httpStatusPaid: number | null;
  payloadNonEmpty?: boolean | null;
  /** 2026-12-08: 202 の後に結果の URL を支払いなしの GET で取り、届いたと確かめた（raw_response_meta.asyncResult.delivered）。 */
  asyncResultDelivered?: boolean | null;
}): boolean {
  if (row.status !== "settled") return false;
  if (row.httpStatusPaid === ACCEPTED_NOT_DONE_HTTP && row.asyncResultDelivered === true) return true;
  if (row.payloadNonEmpty === false) return false;
  return isDeliveryHttp(row.httpStatusPaid);
}

// ------------------------------------------------------------
// inconclusive（2026-09-05）。
//
// 方法論 §2 は既に正しい原則を持っていた——「我々が正しく組めなかったリクエスト
// から返る 400 は、**我々の限界であって売り手の不履行ではない**」。ただし適用先は
// `path_template`（URL に `{id}` が残っていて要求を出していない場合）だけだった。
//
// 原則は URL に限らない。**ボディも認証ヘッダも同じ**。我々の L1 は POST に `{}` を
// 送り、API キーを一切持たずに買う。だから支払い後の `400`（要求が不正）・`401`
// （未認証）・`403`・`404`・`422`（実体が不正）は、**売り手が納品しなかった証拠に
// ならない**。2026-09-05 の実測: settled 1,669 行のうち支払い後 4xx/5xx が 180 行、
// うち 157 行(87%)が 4xx。api.exa.ai は `10/10 settled · 0 delivered` と配布されて
// いた——実名の会社が「金を取って納品しなかった」と読める形で。
//
// 行は**消さない**。delivered の判定から外し、理由をつけて保留にする。5xx は
// 売り手側の障害なので保留にしない（我々の要求の形では説明できない）。
//
// 売り手の不履行として数えない行（Issue #29・2026-09-17）。
//
// 2026-09-05 の inconclusive は「決済が成立したうえで有料応答が 4xx」だけだった。
// ところが売り手が**決済する前に**我々の要求を検証して 4xx で断ると、行は
// `settle_failed`・tx なしで記録され、厳しい箱に入る——誠実に事前検証する売り手ほど
// 悪く見える逆転（公開 export 2026-09-16 取得・直近 30 日: settle_failed・tx なし・
// 402 以外の 4xx が 2,487 行、決済後 4xx の 266 行の 9 倍）。ラベルは理由に従う
// （我々が要求を組めなかった）のであって、金が動いたかどうかには従わない。
//
// もう 1 つは我々自身の資金切れ（PAYER_UNFUNDED_WINDOWS）。その期間に売り手が
// 402 で断ったのは我々の支払いに中身が無かったからで、売り手の記録ではない。
//
// 理由（HeldReason）:
//   settled_4xx     settled かつ有料応答 4xx（2026-09-05 からの既存規則のまま）
//   unsettled_4xx   settle_failed・tx なし・有料応答 4xx（402 を除く）
//   payer_unfunded  settle_failed・tx なし・402 または 5xx・Base・資金切れ期間の内側
// 期間の外の 5xx は救わない（売り手側の障害は我々の要求の形で説明がつかない）。期間の外の
// 402 は「売り手が我々の支払いを受け付けなかった」事実として従来どおり数える。
//
// 注意（2026-09-17 実測）: `settle_failed`・4xx・tx なしで書かれた行の一部は、売り手が
// 後から決済していて recover-late.ts が settle_claimed → settled へ戻す（09-11〜16 の
// 遅延回収 27 行のうち 15 行が 4xx）。だから unsettled_4xx は「決済前に断られた」と
// 断定する語ではなく「決済レシートが返らずに 4xx」を指す。回収されれば settled_4xx に
// 移るので、どちらの時点でも同じく保留に入る（途中の settle_claimed の間だけは保留に入らない）。
//
// 行は消さない。公開面の件数（n_attempts / attempts）には入ったまま、判定の分母
// （rules.ts の conclusive = n_attempts − n_inconclusive）と delivered の分母から外す。
// JS（heldReasonOf）と SQL（heldReasonSql）は同じ定数から作り、DB テスト
// （tests/l1-held-rows.pg.test.ts）が同じ台帳を両方から数えて一致を固定する。
// ------------------------------------------------------------
export const INCONCLUSIVE_HTTP_MIN = 400;
export const INCONCLUSIVE_HTTP_MAX = 499;
/** 402 は「支払いが受け付けられなかった」であって要求の形の問題ではない（A から除く）。 */
export const PAYMENT_REQUIRED_HTTP = 402;
/** 資金切れ期間に payer_unfunded として保留にする 5xx の範囲。 */
export const SERVER_ERROR_HTTP_MIN = 500;
export const SERVER_ERROR_HTTP_MAX = 599;

export type HeldReason = "settled_4xx" | "unsettled_4xx" | "payer_unfunded";
export const HELD_REASONS: readonly HeldReason[] = ["settled_4xx", "unsettled_4xx", "payer_unfunded"];

/**
 * 我々の購入元ウォレットの USDC が尽きていた期間。[from, until)。
 *
 * Base の購入元 0xc9c7b38C0942914fC8EA12063BC92dcd3b581670 の USDC 残高は 2026-09-16 の
 * 実測で 0.000275 USDC。公開 export（2026-09-16 取得）では 2026-09-13 の最初のバッチから
 * 支払い付き要求が 402 で断られ始め（09-12 は 402 が 0 件、09-13/14/15 は 314/313/352 件）、
 * 補充後の最初の成立は 2026-09-15T23:49Z（手動実行）。期間内の settle_failed・402・tx なしは
 * 972 行・965 エンドポイント、うち 57 エンドポイントが「納品 0・署名 3 件以上」で BLOCK に
 * 届きうる状態だった。
 *
 * 5xx も同じ期間に含める（2026-09-17 独立検証役の実測・公開 export）: Base の支払い付き要求への
 * 5xx（settle_failed・tx なし）が 09-13/14/15 に 17/27/17 件、前後の日は 0〜11 件（09-12 は 11、
 * 09-16 は 3）。期間内 60 行・60 エンドポイント（500×50・503×8・502×2）。中身の無い支払いを
 * 検証できずに落ちる売り手の実装が 5xx を返したと読むのが自然で、期間の外の 5xx とは区別する。
 * 以後は l1-runner の残高の関門（payer-funds.ts）が署名の前に止めるので、
 * この表に行を足す運用にはしない。
 */
export const PAYER_UNFUNDED_WINDOWS: readonly { networks: readonly string[]; from: string; until: string }[] = [
  { networks: ["eip155:8453", "base"], from: "2026-09-13T00:00:00Z", until: "2026-09-15T23:49:00Z" },
];

export type HeldRowInput = {
  status: string;
  httpStatusPaid: number | null;
  txHash: string | null;
  /** Date、ISO8601、または Postgres の timestamptz::text。読めなければ期間の外として扱う。 */
  attemptedAt: string | Date | null;
  network: string | null;
};

function epochMs(v: string | Date | null): number | null {
  if (v === null || v === undefined) return null;
  const t = v instanceof Date ? v.getTime() : new Date(v).getTime();
  return Number.isNaN(t) ? null : t;
}

function is4xx(code: number | null | undefined): code is number {
  return typeof code === "number" && code >= INCONCLUSIVE_HTTP_MIN && code <= INCONCLUSIVE_HTTP_MAX;
}

/** 売り手の不履行として数えない理由。数える行は null。 */
export function heldReasonOf(row: HeldRowInput): HeldReason | null {
  const code = row.httpStatusPaid;
  if (row.status === "settled") return is4xx(code) ? "settled_4xx" : null;
  if (row.status !== "settle_failed" || (row.txHash !== null && row.txHash !== undefined)) return null;
  if (is4xx(code) && code !== PAYMENT_REQUIRED_HTTP) return "unsettled_4xx";
  const unfundedShape =
    code === PAYMENT_REQUIRED_HTTP ||
    (typeof code === "number" && code >= SERVER_ERROR_HTTP_MIN && code <= SERVER_ERROR_HTTP_MAX);
  if (!unfundedShape) return null;
  const at = epochMs(row.attemptedAt);
  if (at === null) return null;
  for (const w of PAYER_UNFUNDED_WINDOWS) {
    if (!w.networks.includes(row.network ?? "")) continue;
    if (at >= Date.parse(w.from) && at < Date.parse(w.until)) return "payer_unfunded";
  }
  return null;
}

/**
 * 判定を保留にした行（`heldReasonOf` が理由を返す行）。**我々が正しいリクエストを
 * 組めなかった、または我々の支払いに中身が無かった可能性が消せない**ので、
 * 売り手の不履行として数えない。
 */
export function isInconclusive(row: HeldRowInput): boolean {
  return heldReasonOf(row) !== null;
}

function assertAlias(fn: string, alias: string): string {
  if (alias !== "" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) {
    throw new Error(`${fn}: alias must be a plain identifier, got ${JSON.stringify(alias)}`);
  }
  return alias === "" ? "" : `${alias}.`;
}

/**
 * 同じ判定の SQL 述語。alias は呼び出し側のコードが決める識別子だけを許す
 * （利用者入力は通らないが、境界を式で伸ばせないことを型でなく検査で固定する）。
 */
export function deliveredPredicate(alias = ""): string {
  assertAlias("deliveredPredicate", alias);
  // isDelivered と同じ: 202 と本文が空と記録された行は外す（2026-10-29 まで SQL だけ 202 を数えていた）。
  // coalesce で NULL を false にする。HTTP が NULL の行は NOT(述語) でも「届いていない」側に入る。
  // 2026-12-08: 202 のうち、結果の URL を支払いなしの GET で取って届いたと確かめた行（asyncResultDeliveredPredicate と同じ条件）は数える。
  // 全体を 1 つの coalesce(..., false) で包む（NOT(述語) で NULL の行を落とさない）。
  const p = alias === "" ? "" : `${alias}.`;
  return (
    `coalesce((${p}status = 'settled' AND ((${p}http_status_paid BETWEEN ${DELIVERED_HTTP_MIN} AND ${DELIVERED_HTTP_MAX}` +
    ` AND ${p}http_status_paid <> ${ACCEPTED_NOT_DONE_HTTP} AND ${p}payload_non_empty IS DISTINCT FROM false)` +
    ` OR (${p}http_status_paid = ${ACCEPTED_NOT_DONE_HTTP} AND ${asyncMetaDeliveredSql(alias)}))), false)`
  );
}

/**
 * 2026-12-08 より前の deliveredPredicate と同じ文字列（支払い付きの要求への答えだけで決める）。
 * **購入の判断（l1-runner.ts の実績の関門・測り直しの候補・retest-sellers-sql.ts）はこちらを使う**。202 の結果を後で
 * 取りに行く処理（async-result-follow.ts）が、署名・支払い・購入の選び方を変えないため。tests/l1-async-result-follow.test.ts が
 * 文字列の一致と、購入側のファイルが deliveredPredicate を呼ばないことを固定する。
 */
export function deliveredHttpOnlyPredicate(alias = ""): string {
  const p = assertAlias("deliveredHttpOnlyPredicate", alias);
  return (
    `coalesce((${p}status = 'settled' AND ${p}http_status_paid BETWEEN ${DELIVERED_HTTP_MIN} AND ${DELIVERED_HTTP_MAX}` +
    ` AND ${p}http_status_paid <> ${ACCEPTED_NOT_DONE_HTTP} AND ${p}payload_non_empty IS DISTINCT FROM false), false)`
  );
}

/**
 * 2026-12-08: settled の 202 で、結果の URL を支払いなしの GET で取り、届いたと確かめた行
 * （raw_response_meta.asyncResult.delivered = true・async-result-follow.ts が書く）。isDelivered の asyncResultDelivered と同じ。
 */
export function asyncResultDeliveredPredicate(alias = ""): string {
  const p = assertAlias("asyncResultDeliveredPredicate", alias);
  return (
    `coalesce((${p}status = 'settled' AND ${p}http_status_paid = ${ACCEPTED_NOT_DONE_HTTP} AND ${asyncMetaDeliveredSql(alias)}), false)`
  );
}

/**
 * 規則 2026-12-08.2 の発効（rules-version.ts ASYNC_RESULT_RULES_ROW）の後に取りに行き、完了と確かめた印か（SQL）。
 * 発効より前の fetchedAt の行は数えない（判定と公開の数を遡って変えない）。時刻が ISO8601 で読めない行も数えない。
 * 行の種類（settled・202）は呼び手が足す。台帳の読み手の射影（sellers/reader.ts・l1-window-purchases.ts）も同じ式を使う。
 */
export function asyncMetaDeliveredSql(alias = ""): string {
  const p = assertAlias("asyncMetaDeliveredSql", alias);
  const m = `${p}raw_response_meta->'asyncResult'`;
  const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  if (!iso.test(ASYNC_RESULT_RULES_ROW.effectiveAtUtc)) throw new Error("delivery: ASYNC_RESULT_RULES_ROW must be ISO8601 UTC");
  if (!iso.test(ASYNC_RESULT_CONTENT_RULES_ROW.effectiveAtUtc)) throw new Error("delivery: ASYNC_RESULT_CONTENT_RULES_ROW must be ISO8601 UTC");
  // 2026-12-09.1: 発効より後に取りに行った行は、結果の本文に状態の語以外の中身がある印（hasContent）も要る。
  // 印の鍵そのものが無い行は、配備の前の古いコードが書いた行（新しいコードは hasContent を必ず書く）。発効を過去に置いたので、
  // その行を新しい規則で読むと売り手の落ち度なしに「届いた」から外れ、final なので取り直しもされない。古い行は 2026-12-08.2 で読む
  // （2026-12-09 監査 6 回目・failedRule と同じ版の印の考え方）。
  return (
    `(jsonb_typeof(${p}raw_response_meta) = 'object' AND (${m}->>'delivered') = 'true'` +
    ` AND (${m}->>'fetchedAt') ~ '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z$'` +
    ` AND (${m}->>'fetchedAt')::timestamptz >= '${ASYNC_RESULT_RULES_ROW.effectiveAtUtc}'::timestamptz` +
    ` AND ((${m}->>'fetchedAt')::timestamptz < '${ASYNC_RESULT_CONTENT_RULES_ROW.effectiveAtUtc}'::timestamptz` +
    ` OR (${m}->'hasContent') IS NULL OR (${m}->>'hasContent') = 'true'))`
  );
}

/**
 * 2026-12-09.1（オーナー決定 12/09）: 202 で待たせた売り手を、vet402 が自分で追いかけて final の failed と確かめた行。
 * 売り手の側の失敗の候補にする（fix-modes.ts async_result_failed。確定は他の失敗と同じく別の UTC 日に 2 回。日は vet402 が
 * final を確かめた時刻 fetchedAt の UTC 日で数える・fix-modes.ts sellerFailureDayOf）。
 * 誤って非難しないため、数えるのは次を全部満たす行だけ:
 *   - settled の 202・盲検でない（blind_until IS NULL。盲検の行は数えない）
 *   - 規則 2026-12-09.1 の発効以後に買った行（attempted_at ≥ 発効。デプロイ後に古い行をまとめて数えない）
 *   - asyncResult.final = true で、fetchedAt が ISO8601 で発効以後
  *   - outcome が failed（最上位の status が failed・cancelled で中身の無い答え・failedRule 2）。gone（404・410）は数えない（2026-12-09 証明の監査:
 *     取り直しが 6 時間おきで、結果を早めに消す売り手と渡さない売り手を分けられない）。
 *   追いかけられなかった行＝印なし・refused、途中で止まった行＝final でない・回数切れで pending / unknown / unreachable / error
 *   のまま、は入らない。
 */
export const ASYNC_FINAL_FAILURE_OUTCOMES = ["failed"] as const;
/** gone を数えるのに要る、pending の後に続いた 404 / 410 の回数（別の時刻）。async-result-follow.ts と同じ値。 */
export const ASYNC_GONE_CONFIRM_STREAK = 2;

const ISO_TS_RE = `'^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z$'`;

export function asyncMetaFinalFailureSql(alias = ""): string {
  const p = assertAlias("asyncMetaFinalFailureSql", alias);
  const m = `${p}raw_response_meta->'asyncResult'`;
  const eff = ASYNC_RESULT_CONTENT_RULES_ROW.effectiveAtUtc;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(eff)) throw new Error("delivery: ASYNC_RESULT_CONTENT_RULES_ROW must be ISO8601 UTC");
  return (
    `coalesce((${p}status = 'settled' AND ${p}http_status_paid = ${ACCEPTED_NOT_DONE_HTTP} AND ${p}blind_until IS NULL` +
    ` AND ${p}attempted_at >= '${eff}'::timestamptz` +
    ` AND jsonb_typeof(${p}raw_response_meta) = 'object' AND jsonb_typeof(${m}) = 'object'` +
    ` AND (${m}->>'final') = 'true'` +
    ` AND CASE WHEN (${m}->>'fetchedAt') ~ ${ISO_TS_RE}` +
    ` THEN (${m}->>'fetchedAt')::timestamptz >= '${eff}'::timestamptz ELSE false END` +
    // 2026-12-09 証明の監査・監査 4〜5 回目: gone（404・410・expired・error 等）は数えない。取り直しは数時間おきなので、
    // 結果を早めに消す・期限を付ける売り手と、結果を渡さない売り手を分けられない（誤って公に非難しないことを優先）。
    // 数えるのは、最上位の status が failed・cancelled で中身の無い答え（async-result-follow.ts classifyAsyncAnswer）だけ。
    // failedRule = 2 は今の分け方で書いた印。配備の前に古い分類（expired・入れ物の中の failed も failed）で付いた行は数えない。
    ` AND (${m}->>'outcome') = 'failed' AND (${m}->>'failedRule') = '2'), false)`
  );
}

/**
 * 読み手の射影に入れる印の 2 つの鍵（jsonb_build_object の引数・3 つの読み手が同じこの 1 本を使う）:
 *   asyncFinal    final の outcome（failed だけ）
 *   asyncFinalAt  vet402 が final を確かめた時刻（fetchedAt・2 回確定の日はこの UTC 日）
 * 印の無い行は両方 NULL（jsonb_strip_nulls で消える）。
 */
export function asyncFinalMetaPairsSql(alias = ""): string {
  const p = assertAlias("asyncFinalMetaPairsSql", alias);
  const m = `${p}raw_response_meta->'asyncResult'`;
  const pred = asyncMetaFinalFailureSql(alias);
  return (
    `'asyncFinal', CASE WHEN ${pred} THEN to_jsonb(${m}->>'outcome') END,` +
    ` 'asyncFinalAt', CASE WHEN ${pred} THEN to_jsonb(${m}->>'fetchedAt') END`
  );
}

/** Host badge / export 照合用: settled かつ有料 HTTP が 2xx（202 除く）。本文の有無は問わない。 */
export function answeredHttpPredicate(alias = ""): string {
  const p = assertAlias("answeredHttpPredicate", alias);
  return (
    `coalesce((${p}status = 'settled' AND ${p}http_status_paid BETWEEN ${DELIVERED_HTTP_MIN} AND ${DELIVERED_HTTP_MAX}` +
    ` AND ${p}http_status_paid <> ${ACCEPTED_NOT_DONE_HTTP}), false)`
  );
}

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
function sqlStringList(values: readonly string[]): string {
  for (const v of values) {
    if (!/^[A-Za-z0-9:_-]+$/.test(v)) throw new Error(`delivery: unexpected network literal ${JSON.stringify(v)}`);
  }
  return values.map((v) => `'${v}'`).join(", ");
}

/** `heldReasonOf` と同じ規則の SQL 式（理由の文字列、数える行は NULL）。 */
export function heldReasonSql(alias = ""): string {
  const p = assertAlias("heldReasonSql", alias);
  const windows = PAYER_UNFUNDED_WINDOWS.map((w) => {
    if (!ISO_RE.test(w.from) || !ISO_RE.test(w.until)) throw new Error("delivery: PAYER_UNFUNDED_WINDOWS must be ISO8601 UTC");
    return `(${p}network IN (${sqlStringList(w.networks)}) AND ${p}attempted_at >= '${w.from}'::timestamptz AND ${p}attempted_at < '${w.until}'::timestamptz)`;
  });
  const inWindow = windows.length ? windows.join(" OR ") : "false";
  const fourxx = `${p}http_status_paid BETWEEN ${INCONCLUSIVE_HTTP_MIN} AND ${INCONCLUSIVE_HTTP_MAX}`;
  return (
    `CASE` +
    ` WHEN ${p}status = 'settled' AND ${fourxx} THEN 'settled_4xx'` +
    ` WHEN ${p}status = 'settle_failed' AND ${p}tx_hash IS NULL AND ${fourxx} AND ${p}http_status_paid <> ${PAYMENT_REQUIRED_HTTP} THEN 'unsettled_4xx'` +
    ` WHEN ${p}status = 'settle_failed' AND ${p}tx_hash IS NULL AND (${p}http_status_paid = ${PAYMENT_REQUIRED_HTTP} OR ${p}http_status_paid BETWEEN ${SERVER_ERROR_HTTP_MIN} AND ${SERVER_ERROR_HTTP_MAX}) AND (${inWindow}) THEN 'payer_unfunded'` +
    ` END`
  );
}

/** `isInconclusive` と同じ規則の SQL 述語。 */
export function inconclusivePredicate(alias = ""): string {
  assertAlias("inconclusivePredicate", alias);
  return `(${heldReasonSql(alias)}) IS NOT NULL`;
}

/**
 * payer_unfunded ではない行（2026-09-17 Issue #29 の独立検証）。status を直接読む公開面
 * （/decisions の損失・backtest の事前シグナル・受取スコアの天井）が、我々の資金切れの行を
 * 売り手や支出の事実として数えないために使う。
 */
export function notPayerUnfundedPredicate(alias = ""): string {
  assertAlias("notPayerUnfundedPredicate", alias);
  return `(${heldReasonSql(alias)}) IS DISTINCT FROM 'payer_unfunded'`;
}

/** settled のうち保留にした行（delivered の分母から外す分）。 */
export function inconclusiveSettledPredicate(alias = ""): string {
  assertAlias("inconclusiveSettledPredicate", alias);
  return `(${heldReasonSql(alias)}) = 'settled_4xx'`;
}

/**
 * deliveryRatePct の分母（reader.ts）。settled から、settled のまま保留にした行
 * （inconclusiveSettled、held が settled_4xx）を除く。判定できた行が無いときは 0。
 */
export function judgedSettledCount(settled: number, heldSettled: number): number {
  return Math.max(0, settled - heldSettled);
}

// ------------------------------------------------------------
// vet402 が結果を見届けなかった支払い済みの行（2026-12-08）。
//
// 202 Accepted（非同期ジョブを受け付けた）と、支払い付きの要求に HTTP の答えが無かった行（vet402 が待ちを打ち切った）は、
// どちらも「売り手が届けなかった」ではなく「vet402 が結果を見届けなかった」。vet402 は 202 の後に結果を取りに行かず、
// 待ちは 20 秒（チェーン・掲載によって 45〜60 秒）で切る。
// 本番の読み取り（2026-12-08）: 直近 30 日に l1_paid_not_delivered だけで WARN になっていた 32 掲載は、最後の配達より後の
// 支払い済み・未配達が全部この形（202 が 4 件・応答なし 32 件）。応答なしの支払い済み行はどれも tx が付いており、
// fix-modes.ts の waitEvidenceOf が cut_short にする（売り手の側に置かれた行は 0）。
//
// この形の行は、売り手の側（確定）に置かれていない限り、判定の l1_paid_not_delivered と settled_not_delivered（届いた率の
// 分母）に数えない。行は消さない（/sellers は not sorted のまま）。払う側には判定の l1_paid_result_unseen（WARN）で残す
// （規則 2026-12-08.1）。公開の集計（/api/v1/observatory/state）は l1.settledResultUnseen に分けて出す。
// ------------------------------------------------------------

/** 支払い付きの要求の答えが「vet402 が結果を見届けていない」形か（HTTP が無い・202 Accepted）。 */
export function isUnwatchedPaidAnswer(code: number | null | undefined): boolean {
  return code === null || code === undefined || code === ACCEPTED_NOT_DONE_HTTP;
}

/** 202 の本文で結果の在処を指す鍵（本番の bodyHead に出た名前・2026-12-08 読み取り）。 */
const ASYNC_RESULT_URL_KEYS = ["poll_url", "pollUrl", "status_url", "statusUrl", "result_url", "resultUrl", "poll", "location", "Location"] as const;

/**
 * 202 の本文（bodyHead・先頭 500 文字）から、結果を取りに行く URL を 1 つ取り出す。無ければ null。
 * 相対パスは掲載の URL を基準に解決する。https で、ホストが掲載と同じものだけを返す（他のホストへは向けない）。
 * 認証情報を含む URL は返さない。本文が JSON として読めない（500 文字で切れた等）ときは鍵の文字列を正規表現で探す。
 */
export function asyncResultUrlOf(bodyHead: unknown, resourceUrl: string | null | undefined): string | null {
  if (typeof bodyHead !== "string" || bodyHead.length === 0) return null;
  let base: URL | null = null;
  try {
    base = resourceUrl ? new URL(resourceUrl) : null;
  } catch {
    base = null;
  }
  const candidates: string[] = [];
  try {
    const parsed: unknown = JSON.parse(bodyHead);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const o = parsed as Record<string, unknown>;
      for (const k of ASYNC_RESULT_URL_KEYS) if (typeof o[k] === "string") candidates.push(o[k] as string);
    }
  } catch {
    for (const k of ASYNC_RESULT_URL_KEYS) {
      const m = new RegExp(`"${k}"\\s*:\\s*"([^"\\\\]{1,400})"`).exec(bodyHead);
      if (m) candidates.push(m[1]);
    }
  }
  for (const c of candidates) {
    let u: URL;
    try {
      u = base ? new URL(c, base) : new URL(c);
    } catch {
      continue;
    }
    if (u.protocol !== "https:" || u.username !== "" || u.password !== "") continue;
    if (base && u.hostname.toLowerCase() !== base.hostname.toLowerCase()) continue;
    return u.toString();
  }
  return null;
}

/** `isUnwatchedPaidAnswer` の settled 版の SQL 述語（公開の集計 l1.settledResultUnseen・settledNotDelivered から外す分）。 */
export function settledResultUnseenPredicate(alias = ""): string {
  const p = assertAlias("settledResultUnseenPredicate", alias);
  // 2026-12-08: 202 の結果を後で取りに行き、届いたと確かめた行は外す（delivered に数える）。
  return `coalesce((${p}status = 'settled' AND (${p}http_status_paid IS NULL OR ${p}http_status_paid = ${ACCEPTED_NOT_DONE_HTTP})), false) AND NOT ${asyncResultDeliveredPredicate(alias)}`;
}
