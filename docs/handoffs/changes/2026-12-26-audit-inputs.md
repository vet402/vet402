## 2026-12-26 audit-inputs

外の相手の応答に上限・SSRF 関門・ホスト一致・伏せ・cron lease を足した。`read-external-response.ts` が目録／402／well-known の JSON を読む。`/api/v1/find` の `seller_description` は MCP と同じ `redactSellerInstructions` を通す。`allowlist-notify` はイベントごとにカーソルを進め、cron 両方に `acquireLeaseFailClosed`。`smoke-production.sh` は monitor-health 503 を不合格にし、`uptime-cron.sh` は health 200 + monitor 503 の知らせを重ねない。`recover-late` の Base も `deadlineAt` で頭打ち。

試験: `tests/audit-inputs-guards.test.ts`・`tests/audit-inputs-external-reads.test.ts`・触った既存試験・`tests/l1-runner-characterization.test.ts`・tsc。

未着手: src 全体の外応答読みの除外表はまだ多く、設計 C の「全部」を一段で終えていない。除外表とスキャナで増分を止める。