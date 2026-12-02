## 2026-12-02 MCP の最初の道具呼び出しを増やす（q07）

- **何を**: `check_x402_seller` で url 省略・空文字は `missing_x402_url` の入力エラーに変更（以前は `not_in_catalog: true` の成功応答）。`tools/list` の各道具説明・`INPUT_TEXT`・`ERROR_TEXT`・`SERVER_INSTRUCTIONS` に必須引数と具体例（`https://api.exa.ai/search` など）を先頭付け。URL の zod refine を外し、裸のホストパスや http もハンドラの `invalid_url` 英文に流す。`tests/mcp-first-call.test.ts` で初回失敗パターンと list 文案を固定。
- **なぜ**: 公開 stats で MCP 接続は多いが `tools/call` が少ない。空 url がカタログ無し成功になってエージェントが迷うのと、SDK の zod エラーが英文の決まりと違うのが初回失敗要因。
- **影響**: 空 `check_x402_seller` は HTTP 200・`isError: true`（以前と同じトランスポート、意味だけ変化）。list の description は全道具で `Required:` 始まり。packages/dist は触っていない。
- **検証**: `npx tsc --noEmit` exit 0、`env -u DATABASE_URL -u POSTGRES_URL npm test` fail 0。
- **申し送り**: 本番 DB 未確認。実トラフィックで初回呼び出し比率の変化は別途 stats で見る。