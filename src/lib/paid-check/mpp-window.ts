// MPP の時間の決まり（mpp-verify.ts と mpp-replay.ts の両方が使う）。
/** Clock slack between our server and the Solana block time. */
export const MPP_BLOCK_TIME_SLACK_MS = 60_000;
/** 払い終えた取引の答えを、challenge の期限から後に返す時間（x402 の RESEND_WINDOW_SEC と同じ 24 時間）。 */
export const MPP_RESEND_WINDOW_MS = 86_400_000;
/** 期限のすぐ後は、着地したばかりの取引がまだ見えないことがある。ここまでは「払っていない」と言わない。 */
export const MPP_LANDING_GRACE_MS = 120_000;
