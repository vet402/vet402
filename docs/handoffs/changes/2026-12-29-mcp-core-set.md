## 2026-12-29 道具を3つに絞った MCP の入口 https://vet402.com/mcp/pay

- **何を**: `find_x402_sellers`・`check_x402_seller`・`check_after_payment` だけを出す `/mcp/pay` を足した。handler は `/mcp` と同じ1つ（`src/app/api/mcp/route.ts` の `mcpEntryHandlers`）で、違いは `src/lib/mcp/entries.ts` の表だけ。答えは `structuredContent` も短い形（`src/lib/mcp/answer-text.ts` の `compactAnswer`）。`/docs/mcp` に2つの URL の道具の数と字数を、実物から測って載せた。
- **なぜ**: Claude Code・Codex・VS Code は `structuredContent` がある時、それだけを model に渡す。12/28 に text を短くしただけでは、つないだ AI の文脈は減っていなかった。
- **影響**: `/mcp` の道具・説明・答えは1字も変えていない。上限（分・日）と利用の数え方は2つの入口で1つ。`client_usage_daily` の route の名前も同じなので、どちらの入口から来たかは分けて数えない（分けるにはプライバシーポリシーの route の列挙に足す必要があり、オーナー承認の後）。
