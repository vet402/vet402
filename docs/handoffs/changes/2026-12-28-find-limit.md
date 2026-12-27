## 2026-12-28 find の limit・https:// なしの URL・MCP の必須の引数・鍵なしの上限・openapi の例

- **何を**:
  1. `GET /api/v1/find` が `limit`（1〜10 の整数）を受ける。送った時だけ答えに `limit` が載り、`rule` の件数の文が変わる。省略時の答えは欄も文も同じ。範囲外・小数・空・重複は 400 `invalid_query`（`expected: "limit"` と直し方）。`/api/v1/paid/find` は受けない。
  2. `api.exa.ai/search` のような名前と path を https として読む。補うのは `completeHttpsUrl`（src/lib/ids/url-text.ts）だけ。使う口は GET /api/v1/check・GET /api/v1/decision・check/batch・find・MCP の url を受ける道具・host の記録。`http://`・localhost・IP・ポートつき・`user:pass@`・`//host`・点の無い名前・半角の英数字と点とハイフン以外を含むホスト・`xn--` のラベル・空白や改行を含む入力は今までどおり断る（MCP の一部の道具は前後の空白を先に落とす）。path の日本語は通す。check/batch は `url` が https でない時、先に `payment_requirements.resource` の https の URL を読み、それも無い時だけ補う。有料の口・presign・diagnose は補わない。ホームの欄は元の `withHttpsScheme` のまま。
  3. MCP の 8 道具の `inputSchema` に `required` を書いた。検査は変えていないので、引数なしの返事は今までの vet402 の文のまま。「どれか 1 つ」の 4 道具は説明文の `Required: … or …` に残した。最上位の `anyOf` は Claude の API が道具の一覧ごと 400 で断るので使わない。
  4. 「鍵は要らない」と書いた公開の面の横に、鍵なしの 1 日の上限を書いた。文は `keylessDailyNote`・`keylessMcpDailyNote`（src/lib/api/keyless-limits.ts）と `MCP_TOOL_DAILY_NOTE`（src/lib/keyless-daily/config.ts）から作る。README・llms.txt など定数を読めない面は試験が数を照合する。
  5. openapi.yaml の 10 操作に例を足した。例の要求を本物の処理に渡し、答えの欄と型が例と同じかを試験が見る。`/check` の例は鍵なしの答えなので `api_key` があり、`/decision` の例には無い。find の例の `rule` は本物の全文と一致させる。例にはその全文が要るので、`FIND_RULE` を変えたら openapi.yaml の例も直す（試験が落ちて知らせる）。batch の答えの `oneOf` は 2 つの形の両方に合ってしまっていたので、`required` で分けた。
- **影響**: 鍵なしの上限を超えた後、https:// なしの `/api/v1/check` と `/api/v1/decision` は、以前の 400 でなく https つきと同じ答え（判定のある URL は 402）になる。402 の中身は同じ。
- **残り**: `public/.well-known/agent-skills/check-x402-before-paying/SKILL.md` は vet402-plugin の同じファイルとバイトまで揃える決まりなので、上限を書いていない。書くなら両方のリポを一緒に変える。
- **検証**: `tests/find-limit-url-1228.test.ts`・`tests/find-limit-url-1228.pg.test.ts`・`tests/mcp-required-args-1228.test.ts`・`tests/openapi-examples-1228.test.ts`・`tests/keyless-limit-beside-claims-1228.test.ts`
