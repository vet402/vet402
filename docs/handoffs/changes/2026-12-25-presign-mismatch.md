## 2026-12-25 署名の前の確認: 402 の条件が記録と食い違う時は「払わない」と返す
- POST `/api/v1/check/presign` の `next_action` だけ、合う accept が無く payee_mismatch・price_above_declared・chain_or_asset_mismatch のいずれかがあるとき「この 402 の条件では払わない」と書く（BLOCK と合う accept は従来どおり GET check の値）。
- 純関数 `presignNextActionAfterTermsCheck`、試験 `tests/presign-mismatch.test.ts`、openapi と `/docs/api` の presign 説明 1 文。
