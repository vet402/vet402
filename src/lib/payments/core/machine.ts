/**
 * D1 K2（2026-12-10）: 支払いの認可の状態と遷移。
 * 表はここ。released → settling は pro_usdc かつ validBefore より前だけ。
 * 本番に流し済みの scripts/sql/2026-12-11-payment-core.sql はその遷移を拒む。
 * 許す関数は scripts/sql/2026-12-12-payment-core-released-resend.sql。
 * tests/payments-core.pg.test.ts がこの表を読み、許されない遷移をすべて DB が拒むことを確かめる。
 *
 *   received  入口の検査と verify を通り、行ができた。まだ何も送っていない
 *   settling  リースを持つ要求が facilitator を呼ぶところ／呼んでいる最中
 *   pending   settle を送った（送ったかもしれない）が、結果を証明できていない
 *   released  放送前の拒否（charged:false）。pro_usdc だけ、validBefore より前なら settling に戻して同じ署名を送り直せる。期限後は戻さない。第三者の使用が見つかれば settled
 *   settled   お金が payTo に動き、台帳の行がある（終わり）
 *   failed    この認可でお金は動かず、もう動かない（チェーンの証明つき・終わり）
 */
export const PAYMENT_STATES = ["received", "settling", "pending", "released", "settled", "failed"] as const;
export type PaymentState = (typeof PAYMENT_STATES)[number];

export const TRANSITIONS: Record<PaymentState, readonly PaymentState[]> = {
  received: ["settling", "released", "settled", "failed"],
  settling: ["settling", "pending", "released", "settled", "failed"],
  pending: ["settling", "settled", "failed"],
  released: ["settling", "settled", "failed"],
  settled: [],
  failed: [],
};

export const TERMINAL_STATES: readonly PaymentState[] = ["settled", "failed"];

export function canTransition(from: PaymentState, to: PaymentState): boolean {
  return TRANSITIONS[from].includes(to);
}

/** チェーンの答えだけが言える failed の理由（K5）。 */
export const FAILURE_REASONS = ["expired_unused", "canceled", "used_elsewhere"] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

/** 1 つの認可に facilitator の settle を呼んでよい回数の上限（DB の CHECK と同じ）。 */
export const MAX_SETTLE_CALLS = 4;

/** リース: route の maxDuration 60 s ＋ 2 s。関数が殺されてもリースは切れ、次の要求か sweep が引き継ぐ。 */
export const LEASE_MS = 62_000;
