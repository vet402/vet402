## 2026-12-23 gateway_pay_plan の呼び出しを client_usage_daily に数え、プライバシーポリシーの列挙に足す

- **何を**: MCP の `gateway_pay_plan` を route `mcp:gateway_pay_plan` で数える（`src/app/api/mcp/route.ts` の COUNTED_TOOLS、`src/lib/api/client-usage.ts` の MCP_USAGE_ROUTES）。日の上限の行（`src/lib/keyless-daily/limit-route.ts`）も同じ名前にする。`/legal/privacy` の列挙に「2026-12-23 から」を付けて足し、改訂日を 2026-12-23 にした。「Subprocessors and third parties」に、渡された財布の住所を Circle の Gateway API に送ることを足した（文はオーナー承認 2026-12-23 06:03）。`docs/openapi.yaml` の「外への通信は check_8004_agent だけ」を、外を読む道具の並びに直した。`docs/openapi.yaml` の列挙には、抜けていた `mcp:safe_pay_plan` と一緒に足した。
- **なぜ**: この道具だけ呼び出しの数が残らなかった。数えるならポリシーの列挙に要る（オーナー承認 2026-12-23 05:12）。
- **影響**: 列は text なので DDL は無い。旗 `GATEWAY_PAY_PLAN_ENABLED` が `true` でない間は、知らない道具と同じで数えず、日の上限の行も `mcp:other_tool` のまま。数える道具になるので、ほかの道具と同じく週の呼び手の数と、鍵つきの日次（`client_usage_keyed_daily`）にも入る。渡された財布の住所はどの行にも書かない。`tests/gateway-pay-plan.test.ts` が確かめる。
