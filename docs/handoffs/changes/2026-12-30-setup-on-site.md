## 2026-12-30 財布を作る1行をサイトに載せる

**何を**: `cd ~ && npx -y vet402@latest setup` の頁 `/docs/wallet`（と `.md`）を足し、ホームの Local MCP の例、`/connect`、`/docs/mcp`、`/docs/safe-pay`、`/docs.md`、`/index.md`、`/llms.txt`、`/llms-full.txt`、`/updates`、`/ja` から案内する。手で鍵を書く設定は `/connect` の後ろに「Set it up yourself」として移した。`/index.md` の check と presign の例に、払うチェーンの指定を入れた。
**なぜ**: 1行は npm の README にしか無く、初めて使う AI が見つけられなかった（12/30 の実測）。手で鍵を書く例を先にすると、`setup` は何も変えずに止まる。
**影響**: 文だけ。API の答え・決済の道・package は変わらない。文の元は `src/lib/docs/wallet-page-text.ts`、package の実物との突き合わせは `tests/wallet-page-1230.test.ts`。
