/**
 * Celo の USDC の承認を新しく開いてよいか。既定は切。"true" の時だけ入る。
 * 見るのは新しい承認を開く所（request.ts・from-query.ts）と道具の説明だけ。開いた行の表示・署名の検証・使用済みの読みは見ない。
 */
export function approvalCeloEnabled(): boolean {
  return process.env.APPROVAL_CELO_ENABLED?.trim() === "true";
}
