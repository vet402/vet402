// ============================================================
// tools/list の inputSchema に必須の引数（required）を書く（2026-12-28）。
//
// 書くのは一覧だけで、受け取る側の検査は変えない。引数の無い呼び出しには、SDK の検査の断りではなく、
// 直し方の入った道具の答え（missing_x402_url など）を今までどおり返す。
// 「どれか1つ」の道具（check_payment_proof・check_after_payment・get_purchase_receipts・request_payment_approval）には
// 付けない。最上位の anyOf は、道具の一覧をそのままモデルの API に渡す接続先で一覧ごと断られる
// （Claude の API: "input_schema does not support oneOf, allOf, or anyOf at the top level"）。説明文の Required が言う。
// ============================================================

/** zod の schema.meta() に渡す。検査は変わらず、JSON Schema に required が載る。 */
export function listRequired(...names: string[]): { required: string[] } {
  return { required: names };
}
