# ARCHITECTURE — vet402

> 監査用の地図（2026-12-12 時点）。このファイルはコードの挙動を変えない。
> A reader's map for auditors. Adding this file changes no behavior.

## 1. 何をするシステムか / What it does

vet402 は x402 の有料 API を自分で購入し、「支払った要求が空でない 2xx を返したか」を公開する。
エージェントは支払う前に `/api/v1/check`・`/api/v1/resources/{id}/decision`・MCP ツールで売り手を確認できる。

## 2. ディレクトリ地図 / Directory map

| パス | 役割 |
|---|---|
| `src/app/` | Next.js App Router。公開ページ（`/observatory`, `/sellers`, `/docs` など）と `src/app/api/**/route.ts`（REST・cron・admin。route.ts は 181 本） |
| `src/app/api/v1/` | 公開 REST API（check / find / decision / resolve / payment-proof / after-pay など）。旧 0-100 スコア系（`*/score`, `scores/batch`）は非推奨ヘッダ付きで残っている |
| `src/app/api/cron/` | Vercel Cron から呼ばれる定期ジョブ（L0 プローブ・L1 購入・照合など） |
| `src/app/api/tokyo/`, `src/app/tokyo/` | 凍結中のイベント用コード（eslint のログ規則から除外） |
| `src/lib/observatory/` | 観測の中核。カタログ同期 → L0 無料プローブ → L1 実購入（`l1-runner.ts`）→ 決済検証（`settlement-verify*.ts`）→ 読み出し（`reader.ts`） |
| `src/lib/decision/` | 判定（`decide.ts`）、売り手ファクト（`seller-facts.ts`）、理由の説明 |
| `src/lib/sellers/` | 売り手一覧・詳細・キャッシュ・評判 |
| `src/lib/settlements/` | 支払い側台帳の照合、遅延着金の回収（`recover-late.ts`） |
| `src/lib/scoring/` | 旧スコアエンジン（payee / wallet / agent）。非推奨 API の裏側 |
| `src/lib/chain/` | チェーン読み取り（viem・Blockscout・Alchemy・x402 検証） |
| `src/lib/api/` | API キー認証・レート制限（`guard.ts`）・非推奨ヘッダ・メソッド制御 |
| `src/lib/mcp/` | ホスト型 MCP の 10 ツール定義（`tools.ts` の `TOOL_NAMES`） |
| `src/lib/db/` | Drizzle スキーマ（`schema.ts`）と書き込みガード |
| `src/lib/util/` | 共通処理。ログは必ず `log-safe.ts` を通す（鍵入り URL を伏せるため） |
| `src/components/` | React コンポーネント |
| `packages/sdk` | `@vet402/sdk`（payOrRefuse / spend-guard / safe-pay）。`dist/` はコミット済みの生成物 |
| `packages/mcp-server` | `@vet402/mcp-server`（stdio、9 ツール。署名器を持つ `pay_if_trusted` はここだけ） |
| `packages/{middleware,vet402,agentkit,ai-sdk,langchain,rwa,python-sdk}` | 周辺 SDK・統合 |
| `scripts/` | 運用 CLI（indexer・backfill・refresh-numbers・listings 生成） |
| `tests/` | `node:test`（tsx）1,020 ファイル。うち `TEST_DATABASE_URL` 必須の 281 ファイルはローカルでは skip |
| `docs/`, `content/`, `data/`, `fixtures/` | 文書・記事・公開データ・テスト用固定データ |
| `vendor/` | 凍結した SDK tarball（root は 0.10.2、tokyo デモは 0.7.0） |
| `contracts/` | オンチェーン成果物 |

## 3. データフロー / Data flow

```mermaid
flowchart LR
  subgraph Ingest[取り込み]
    CAT[catalog-sync<br/>x402 カタログ] --> L0[L0 プローブ<br/>無料 402 読み取り]
    L0 --> L1[L1 実購入<br/>l1-runner / x402-payer]
    L1 --> SV[決済検証<br/>settlement-verify*]
    SV --> REC[遅延着金回収<br/>settlements/recover-late]
  end
  CRON[[Vercel Cron<br/>src/app/api/cron]] --> CAT
  CRON --> L1
  L0 --> DB[(Postgres / Neon<br/>lib/db/schema.ts)]
  SV --> DB
  REC --> DB
  DB --> RD[observatory/reader<br/>sellers/reader]
  RD --> DEC[decision/decide<br/>seller-facts]
  DEC --> API[REST /api/v1/*<br/>check · decision · find]
  DEC --> MCPH[ホスト MCP<br/>lib/mcp/tools.ts]
  RD --> PAGES[公開ページ<br/>observatory · sellers]
  API --> SDK[@vet402/sdk<br/>payOrRefuse]
  API --> MCPS[@vet402/mcp-server<br/>stdio]
  GUARD[lib/api/guard<br/>API キー・レート制限] -.-> API
```

## 4. ビルドとテスト / Build & test

| コマンド | 内容 |
|---|---|
| `npm ci` と `npm ci --prefix packages/{sdk,middleware,mcp-server,vet402}` | 依存の導入（各パッケージが独立した lock を持つ） |
| `npm run typecheck` | `tsc --noEmit`（`packages`・`examples` は除外） |
| `npm run lint` | ESLint（next core-web-vitals + typescript + ログ規則） |
| `npm test` | root の `tests/*.test.ts` と各パッケージのテスト |
| `npm run test:db` | DB 必須スイート（`TEST_DATABASE_URL` が要る） |
| `npm run build` | `next build`（CI では `SKIP_CHAIN_READS=1`） |

CI は `.github/workflows/ci.yml`（typecheck・lint・test・build・python-sdk・db-tests）。ほかに定期ワークフローが 10 本ある。

## 5. 構造上の注意 / Structural notes

- 循環依存は型のみの import を含めると 48 件、実行時の import だけなら分割前は 6 件あった（madge 実測。`answer-check/run-one ↔ index`、`settlement-verify ↔ settlement-verify-tempo`、`decision/l1-window-purchases ↔ seller-facts`、`sellers/cached → seller-detail-cache-view → reputation`、`decision/rules-text ↔ integrity/integrity-copy`）。
- `src` に 1,000 行を超えるファイルが 20 本ある（最大は `observatory/l1-runner.ts` の 6,594 行）。
- 旧名 "Vouch" が環境変数（`VOUCH_API_KEY` など）・ログ接頭辞・Webhook ヘッダに残っている。公開互換を守るため変えていない。
