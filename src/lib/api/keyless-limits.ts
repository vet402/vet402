// ============================================================
// DECISION_KEYLESS_LIMIT、DECISION_KEYLESS_LIMIT_SINCE、DECISION_KEYLESS_WINDOW_MS、RESOLVE_KEYLESS_LIMIT、RESOLVE_KEYLESS_WINDOW_MS、DIAGNOSE_KEYLESS_LIMIT、DIAGNOSE_KEYLESS_WINDOW_MS、PAYMENT_PROOF_KEYLESS_LIMIT、ほか 15 個 を export する。
// 入口: DECISION_KEYLESS_LIMIT、DECISION_KEYLESS_LIMIT_SINCE、DECISION_KEYLESS_WINDOW_MS、RESOLVE_KEYLESS_LIMIT、RESOLVE_KEYLESS_WINDOW_MS、DIAGNOSE_KEYLESS_LIMIT、DIAGNOSE_KEYLESS_WINDOW_MS、PAYMENT_PROOF_KEYLESS_LIMIT、PAYMENT_PROOF_KEYLESS_WINDOW_MS、AFTER_PAY_KEYLESS_LIMIT、AFTER_PAY_KEYLESS_WINDOW_MS、PAYMENT_PROOF_RPC_TIMEOUT_MS、ほか 11 個。
// ============================================================
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL, KEYLESS_DAILY_MCP_LIMIT, keylessDailyEnabled, overagePriceAtomic, overagePriceUsdcLabel } from "@/lib/keyless-daily/config";
import { MCP_DEFAULT_PER_MIN, MCP_FIND_PER_MIN } from "@/lib/mcp/public-limits";
/**
 * 鍵なし読み取りの回数。公開文はここの値から作る（2026-10-26）。
 *
 * /decision は DECISION_KEYLESS_READ が "0" のとき 401 に戻る（env.ts）。
 * 公開文は「いま開いている」と「旗で止まる」の両方を言う。
 */
export const DECISION_KEYLESS_LIMIT = 60;
/** DECISION_KEYLESS_LIMIT が今の値になった日（2026-09-07〜11-14 は 10）。公開文の「since」はここから作る。 */
export const DECISION_KEYLESS_LIMIT_SINCE = "2026-11-15";
export const DECISION_KEYLESS_WINDOW_MS = 60_000;

/** /resolve が publicRateLimit に渡す回数。窓は 60 秒。 */
export const RESOLVE_KEYLESS_LIMIT = 60;
export const RESOLVE_KEYLESS_WINDOW_MS = 60_000;

/** /diagnose が publicRateLimit に渡す回数。窓は 60 秒。売り手へ 1 回取りに行くので /resolve より少ない。 */
export const DIAGNOSE_KEYLESS_LIMIT = 20;
export const DIAGNOSE_KEYLESS_WINDOW_MS = 60_000;

/** POST /api/v1/payment-proof と MCP check_payment_proof が同じ桶で使う回数。窓は 60 秒。 */
export const PAYMENT_PROOF_KEYLESS_LIMIT = 20;
export const PAYMENT_PROOF_KEYLESS_WINDOW_MS = 60_000;

/**
 * POST /api/v1/after-pay と MCP check_after_payment が同じ桶で使う回数。窓は 60 秒。
 * チェーンを 1 回読むので payment-proof と同じ回数にそろえる（2026-12-08）。
 */
export const AFTER_PAY_KEYLESS_LIMIT = PAYMENT_PROOF_KEYLESS_LIMIT;
export const AFTER_PAY_KEYLESS_WINDOW_MS = PAYMENT_PROOF_KEYLESS_WINDOW_MS;

/** チェーン読みの時間切れ。これを超えたら 503。公開 RPC へは倒さない。 */
export const PAYMENT_PROOF_RPC_TIMEOUT_MS = 8_000;

export function requestsPerMinute(limit: number, windowMs: number): number {
  return Math.round((limit * 60_000) / windowMs);
}

export function keylessDecisionPerMinute(): number {
  return requestsPerMinute(DECISION_KEYLESS_LIMIT, DECISION_KEYLESS_WINDOW_MS);
}

export function keylessResolvePerMinute(): number {
  return requestsPerMinute(RESOLVE_KEYLESS_LIMIT, RESOLVE_KEYLESS_WINDOW_MS);
}

export function keylessDiagnosePerMinute(): number {
  return requestsPerMinute(DIAGNOSE_KEYLESS_LIMIT, DIAGNOSE_KEYLESS_WINDOW_MS);
}

export function keylessPaymentProofPerMinute(): number {
  return requestsPerMinute(PAYMENT_PROOF_KEYLESS_LIMIT, PAYMENT_PROOF_KEYLESS_WINDOW_MS);
}

export function keylessAfterPayPerMinute(): number {
  return requestsPerMinute(AFTER_PAY_KEYLESS_LIMIT, AFTER_PAY_KEYLESS_WINDOW_MS);
}

/** 鍵なしが開いている間の回数。旗が閉じている状態を「いつも」とは書かない。 */
export function keylessRatesSentence(): string {
  return `While keyless reads are on, /decision answers at ${keylessDecisionPerMinute()} requests a minute per IP and /resolve at ${keylessResolvePerMinute()}.`;
}

/** One line for /connect under the per-minute keyless note. Matches /pricing when KEYLESS_DAILY_X402 is on. */
export function keylessUtcDayCapConnectSentence(): string | null {
  if (!keylessDailyEnabled()) return null;
  return (
    `Without a key, the first ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} calls per IP each UTC day are free on GET /api/v1/check, /api/v1/decision and /api/v1/resources/{id}/decision together. ` +
    `The /check page and the MCP tools except check_x402_seller have a separate count of ${KEYLESS_DAILY_MCP_LIMIT}.`
  );
}

/**
 * WO-2 (2026-11-30): the daily free tier for keyless /decision. Returns null while
 * KEYLESS_DAILY_X402 is off, so pages never state a limit that is not enforced.
 * 2026-12-14: /api/v1/check and the /check page are in the same count. presign, resolve and check_x402_seller are not.
 */
export function keylessDailySentence(): string | null {
  if (!keylessDailyEnabled()) return null;
  const usd = (Number(overagePriceAtomic()) / 1_000_000).toString();
  return "Without a key, the first " + KEYLESS_DAILY_CHECK_LIMIT_LABEL +
    " calls per IP each UTC day are free on /api/v1/check, /api/v1/decision and /api/v1/resources/{id}/decision, counted together." +
    " After that, each call for a URL vet402 has a verdict for costs $" + usd +
    " in USDC: /api/v1/check takes x402 on Base, and the decision routes take x402 on Base or MPP on Solana." +
    " A URL with no verdict still gets the free answer, and no payment is asked." +
    " The /check page and every MCP tool except check_x402_seller have a separate count: the first " + KEYLESS_DAILY_MCP_LIMIT +
    " per IP each UTC day are free, and after that the MCP tools need an API key." +
    freePlanDailyDecisionNote() +
    " The presign scan, /api/v1/resolve and check_x402_seller are not counted.";
}

/** Free の口座の鍵つき decision の 1 日の無料枠（2026-12-28・guard.ts の applyDecisionRateLimit）。先頭の空白つき。旗が閉じていれば空。 */
export function freePlanDailyDecisionNote(): string {
  return keylessDailyEnabled()
    ? ` With an API key on the Free plan, the first ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} decision calls per account each UTC day are free, and later ones draw on the monthly quota.`
    : "";
}

/**
 * 「鍵は要らない」と書いた文のすぐ後ろに置く上限（先頭の空白つき）。数えるのは /api/v1/check と decision の 2 つの口
 * （MCP の道具と /check のページは別の枠。下の keylessMcpDailyNote）。find・resolve・presign は数えないので、その文には付けない。
 * 旗が閉じている間は空にする（掛かっていない上限を書かない）。
 */
export function keylessDailyNote(): string {
  return keylessDailyEnabled() ? ` Without a key, the first ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} calls per IP each UTC day are free.` : "";
}

/** 同じ上限を、MCP の接続先を案内する文の後ろに置く形で。 */
export function keylessMcpDailyNote(): string {
  return keylessDailyEnabled()
    ? ` Without a key, calls to tools other than check_x402_seller count toward the first ${KEYLESS_DAILY_MCP_LIMIT} free calls per IP each UTC day.`
    : "";
}

/** Short signup copy when the daily free tier is enforced (KEYLESS_DAILY_X402 on). */
export function signupKeylessDailyLine(): string | null {
  if (!keylessDailyEnabled()) return null;
  return (
    "Without a key, decision calls and seller checks are free for the first " +
    KEYLESS_DAILY_CHECK_LIMIT_LABEL +
    " per IP each UTC day." + freePlanDailyDecisionNote()
  );
}

/** What a free key gets a caller that runs on a server: one sentence for the top of /signup. */
export function signupKeylessDailyPreface(): string | null {
  if (!keylessDailyEnabled()) return null;
  return "Keyed calls skip the keyless limits per IP, and a Free account gets " + KEYLESS_DAILY_CHECK_LIMIT_LABEL + " free decision calls each UTC day before the monthly quota.";
}

/** Fragment after the keyless per-minute sentence on the post-signup screen. */
export function signupKeylessDailySuccessFragment(): string | null {
  if (!keylessDailyEnabled()) return null;
  return (
    "The first " +
    KEYLESS_DAILY_CHECK_LIMIT_LABEL +
    " decision calls and seller checks per IP each UTC day stay free without a key. With a key on the Free plan, the first " +
    KEYLESS_DAILY_CHECK_LIMIT_LABEL +
    " decision calls per account each UTC day are free."
  );
}

/**
 * 無料の範囲の 1 文（2026-12-28）。llms.txt・check-a-seller（頁と .md）・短い入口（/index.md）・SDK の頁が同じ文を使う。
 * check と find は数え方が違うので分けて書く: check は毎分の枠と 1 日の枠、find は毎分の枠だけ。
 */
export function freeRangeSentence(): string {
  const check = keylessDailyEnabled()
    ? `Without a key, the first ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} calls per IP each UTC day are free on /api/v1/check and /api/v1/decision together, up to ${keylessResolvePerMinute()} a minute. Past it, /api/v1/check answers 402 or 429: get a free key, or on 402 pay ${overagePriceUsdcLabel()} USDC on Base per call.`
    : `Without a key, /api/v1/check is free up to ${keylessResolvePerMinute()} calls a minute per IP.`;
  return `${check} /api/v1/find is free up to ${keylessResolvePerMinute()} calls a minute per IP.${keylessDailyEnabled() ? " Find, presign and after-pay have no per-day count." : ""}`;
}

/**
 * 鍵なしの枠の、口ごとの表（2026-12-30）。1,000 と 100 が同じ枠に見えたので、口と数え方を 1 行ずつ並べる。
 * public/llms.txt と /connect.md が同じ文字を使い、tests/free-limits-table-1230.test.ts が照合する。
 */
export function freeLimitsTable(): string {
  const day = (n: string) => (keylessDailyEnabled() ? n : "no per-day count");
  const row = (...cells: (string | number)[]) => `| ${cells.join(" | ")} |`;
  return [
    row("Without a key, per IP", "Each UTC day", "Each minute"),
    row("---", "---", "---"),
    row("GET /api/v1/check and /api/v1/decision, counted together", day(KEYLESS_DAILY_CHECK_LIMIT_LABEL), keylessResolvePerMinute()),
    row("GET /api/v1/find", "no per-day count", keylessResolvePerMinute()),
    row("POST /api/v1/check/presign", "no per-day count", keylessResolvePerMinute()),
    row("POST /api/v1/after-pay", "no per-day count", keylessAfterPayPerMinute()),
    row("MCP check_x402_seller", "no per-day count", MCP_DEFAULT_PER_MIN),
    row("Other MCP tools, counted together", day(String(KEYLESS_DAILY_MCP_LIMIT)), `${MCP_DEFAULT_PER_MIN}, and fewer on some tools (find_x402_sellers ${MCP_FIND_PER_MIN})`),
  ].join("\n");
}

export const KEYLESS_READ_STOP = "Keyless reads of /decision can be paused by the operator.";
