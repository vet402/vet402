// ============================================================
// 答えの先頭に置く短い要約（answer_summary.v1）。払う前の答え（check・decision・find）と払った後の答え（after-pay）で同じ形。
// 入口: AnswerSummary、answerSummarySchema、SUMMARY_DO、amountVsLastPrice。
// 決まり:
//   - 判定はここで作らない。呼び手がすでに持っている値から組み立てるだけ。
//   - 確かめていない事は unknown / not_checked / not_compared / null。「届いた」「安全」と読める語を、証拠なしに置かない。
//   - 売り手・呼び手から来た文字（URL・説明・網の名前）を文に写さない。
// 「もう一度払ってよい」の語は SUMMARY_DO に無い。言ってよいのは、次の 3 つを同じブロックで読めた時だけ:
//   1. その署名（EIP-3009 の nonce、Solana の blockhash と memo など）がチェーンで未使用
//   2. ブロックの時刻が、その署名の期限（validBefore など）を過ぎている
//   3. その署名を使った取引が、確定した範囲に無い
// 取引の番号だけでは 1 と 2 を読めない。失敗した取引の署名は、期限までは別の取引で通りうる（src/lib/approve/authorization-use.ts と同じ考え）。
// ============================================================
import { z } from "zod";
import type { TokenAmount } from "./amount";
import { WARN_KINDS } from "./warn-kind";

/**
 * 払う前: pay / compare_first / ask_user / do_not_pay。
 * 払った後: do_not_pay_again（お金は動いた）/ do_not_pay_again_yet（動いていないか、動いたと言えない。まだ払い直さない）/
 *           find_your_hash（渡された取引が vet402 自身の購入。自分の番号を探して送り直す。払い直してよいとは言わない）。
 */
export const SUMMARY_DO = ["pay", "compare_first", "ask_user", "do_not_pay", "do_not_pay_again", "do_not_pay_again_yet", "find_your_hash"] as const;
export type SummaryDo = (typeof SUMMARY_DO)[number];
/** 払った後の答えが返す値の全部。afterPaySummary の型がこれなので、足し忘れは tsc が止める。 */
export const AFTER_PAY_DO = ["do_not_pay_again", "do_not_pay_again_yet", "find_your_hash"] as const satisfies readonly SummaryDo[];
export type AfterPayDo = (typeof AFTER_PAY_DO)[number];
/**
 * 払い直しの決まりはこの 1 つだけ。値を並べると、値を足した時に漏れるので、並べずに言う。入口・docs・openapi・llms.txt・MCP・after-payment 頁が同じ文を使う。
 * 「どの値でも払い直すな」と「期限が切れたら署名し直してよい」を別々に書くと、読み手には 2 つの決まりに見える。
 */
export const AFTER_PAY_DO_RULE = "Whatever summary.do says, pay again only after your signed payment has expired and a later finalized block shows it unused.";

/** その時刻がどれだけ前か。人の支払いか、さっきの自分の支払いかを見分けるため。読めない・未来の時刻なら null。 */
export function agoText(at: string | null, now: string): string | null {
  const s = at === null ? Number.NaN : (Date.parse(now) - Date.parse(at)) / 1000;
  if (!(s >= 0)) return null;
  const [n, unit] = s < 60 ? [0, ""] : s < 3600 ? [Math.floor(s / 60), "minute"] : s < 172_800 ? [Math.floor(s / 3600), "hour"] : [Math.floor(s / 86_400), "day"];
  return n === 0 ? "less than a minute ago" : `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}

/** not_checked = 支払いを読む答えではない（払う前）。unknown = 読もうとしたが言えない。 */
export const SUMMARY_MOVED = ["yes", "no", "unknown", "not_checked"] as const;
/** この額が、record.last_price と比べて同じか。同じ網・同じ資産の時だけ比べる（払う前の答えは、網が違っても両方が 6 桁の USDC なら比べる）。 */
export const SUMMARY_AMOUNT_VS = ["same", "higher", "lower", "not_compared"] as const;
export type SummaryAmountVs = (typeof SUMMARY_AMOUNT_VS)[number];

export const answerSummarySchema = z
  .object({
    answer: z.string(),
    do: z.enum(SUMMARY_DO),
    next: z.string(),
    money: z
      .object({
        about: z.string().optional(),
        moved: z.enum(SUMMARY_MOVED),
        amount: z.string().nullable(),
        network: z.string().nullable(),
        to: z.string().nullable(),
        at: z.string().nullable(),
        amount_vs_last_price: z.enum(SUMMARY_AMOUNT_VS),
      })
      .strict()
      .optional(),
    record: z
      .object({
        last_price: z.string().nullable(),
        last_paid_to: z.string().nullable(),
        last_delivered_at: z.string().nullable(),
        tests: z.string().optional(),
        others_30d: z.string().optional(),
      })
      .strict(),
    warn_kind: z.enum(WARN_KINDS).optional(),
  })
  .strict();

/** 払う前の答えの money.about。moved の not_checked を、自分の支払いの失敗と読ませない。 */
export const MONEY_BEFORE_PAYING = "The payment you have not made yet, so not_checked is no failure.";

/**
 * 並びも決まりの一部: 先頭の 3 つ（answer・do・next）だけ読めば動けるようにする。
 * answer  1 文。払う前は「払ってよいか」、払った後は「お金は動いたか・いくら」。
 * next    次にする事。
 * money   払う前は、渡された 402 の額と受取先（1 つも渡されていなければ欄ごと無い）。払った後はチェーンで読んだ額と受取先（いつもある）。
 * record  vet402 自身の過去の購入。呼び手の要求の結果ではない。last_* は、同じ網で最後に届いた購入の値。tests は、無料の REST の check には無い（answer が同じ数を言う）。
 */
export type AnswerSummary = z.infer<typeof answerSummarySchema>;
/** 払った後の答え。money と record.tests はいつもある。 */
export const afterPaymentSummarySchema = answerSummarySchema.required({ money: true }).extend({ record: answerSummarySchema.shape.record.required({ tests: true }) });
export type AfterPaymentSummary = z.infer<typeof afterPaymentSummarySchema>;

/**
 * null の欄の理由。none_found = 読んで無かった / not_looked_up = 読んでいない / could_not_read = 読もうとして終わらなかった /
 * could_not_tell = 読んだが、1 つに決められない。
 */
export const NULL_REASONS = ["none_found", "not_looked_up", "could_not_read", "could_not_tell"] as const;
export type NullReason = (typeof NULL_REASONS)[number];

/** 桁の違う綴り（台帳は 6 桁、Stellar は 7 桁、BNB は 18 桁）を、桁をそろえてから比べる。 */
export function amountVsLastPrice(amount: TokenAmount | null, last: TokenAmount | null): SummaryAmountVs {
  if (!amount || !last || amount.symbol !== last.symbol) return "not_compared";
  const a = amount.units * 10n ** BigInt(last.decimals);
  const b = last.units * 10n ** BigInt(amount.decimals);
  return a === b ? "same" : a > b ? "higher" : "lower";
}

/** 試行の数。1 件だけ単数。 */
export function paidAttemptsText(n: number): string {
  return `${n} paid ${n === 1 ? "attempt" : "attempts"}`;
}

/** 届いてもなく、お金が動いて使える答えが無かったのでもない試行。売り手の失敗と読ませない。 */
export const UNJUDGED_ATTEMPT = "had no confirmed payment, or a result vet402 could not judge or caused itself";

/** 署名した試行のうち、届いた数と使える答えが無かった数のどちらにも入らない数。 */
export const unjudgedAttempts = (paid: number, delivered: number, unusable: number): number => Math.max(0, paid - delivered - unusable);

/** record.tests の数。足すと必ず試行の数になるように、残りがあれば何の数かと一緒に言う。 */
export function testCountsText(paid: number, delivered: number, unusable: number): string {
  const rest = unjudgedAttempts(paid, delivered, unusable);
  return `${paidAttemptsText(paid)}, ${delivered} delivered, ${unusable} settled without a usable response${rest > 0 ? `, and ${rest} ${UNJUDGED_ATTEMPT}` : ""}`;
}
