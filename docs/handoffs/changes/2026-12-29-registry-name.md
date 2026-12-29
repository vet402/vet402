## 2026-12-29 MCP 登録所の名前を com.vet402/x402-seller-check に変える準備

- **何を**: 登録所に出す server.json の名前を `com.vet402/vet402` から `com.vet402/x402-seller-check` に、題と説明も合わせた。repository の欄を `directory` から `subfolder` に直した（登録所の検証が 422 で落としていた）。値も npm 版の `packages/mcp-server` から、ホストした側のコードの `src/lib/mcp` に直した。Server Card も同じ欄を読むので一緒に直した。
- **なぜ**: 登録所の検索は名前だけを見る。今の名前には x402 が無く、「x402」で出ない。
- **影響**: `https://vet402.com/mcp` の接続先・initialize・tools/list は変わらない（serverInfo.name は `vet402` のまま）。Server Card の name・title・subfolder は新しい値になる。登録所への publish と旧名の deprecated はまだしていない（オーナーの手番）。
