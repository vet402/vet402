## 2026-12-05 MCP Server Card と AI Catalog を出す（SEP-2127）

- **何を**: `GET /mcp/server-card`（実体 `src/app/api/mcp/server-card/route.ts`）に MCP Server Card、`/.well-known/ai-catalog.json` にそれを指す AI Catalog、`/.well-known/mcp/server-card.json` に同じカード（古い案の場所を見に来るクローラー向け）。中身は `src/lib/mcp/server-card.ts`。名前・版・題・アイコン・リポは `data/listings/mcp/server.json`（openapi から生成・`MCP_SERVER_INFO` と同じ元）から取り、description だけ 100 字以内の別文。`supportedProtocolVersions` は本番の /mcp に initialize と server/discover を送って測った 5 版（2026-07-28・2025-11-25・2025-06-18・2025-03-26・2024-11-05）。CORS 開放・`Cache-Control: public, max-age=3600`・ETag と 304。`/.well-known/api-catalog` の /mcp に service-desc としてカードを足した。openapi と /docs/api にも載せた。
- **なぜ**: 2026-12-05 オーナー「進めて」。support@ に届いた売り込み（APEX）の指摘を測ると `/.well-known/mcp/server-card.json` などが 404 だった。MCP の索引・IDE が接続前に vet402 を見つける入口が無かった。
- **影響**: 読むだけ・鍵なし・DB を読まない静的な JSON。支払い・判定・枠には触れない。版を上げるときは server.json（openapi の serverVersion）を変えればカードも追う。対応版を変えたら `SUPPORTED_PROTOCOL_VERSIONS` を直す。
