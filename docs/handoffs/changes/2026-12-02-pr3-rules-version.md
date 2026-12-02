## 2026-12-02 pr3-rules-version

### 構造

- **版表（唯一の直書き）**: `src/lib/decision/rules-version.ts` — `DECISION_RULES_VERSION_SCHEDULE` と `rulesVersionAt(at)`.
- **発効**: `2026-11-30.1` @ `2026-11-30T00:00:00.000Z`; `2026-12-15.1` @ `2026-12-15T00:00:00.000Z`.
- 時刻が最初の発効より前でも、表の最初の版（2026-11-30.1）を返す。
- `rules.ts` から `DECISION_RULES_VERSION` 定数は削除。公開の焼き物 `DECISION_RULES_TEXT` / `METHOD_LIMIT_TEXT` / `PUBLIC_RULES_VERSION` も削除し、`decisionRulesTextAt(at)` / `methodLimitText(at)` / `publicRulesVersion(at)` のみ。

### 研究データの基準時刻

- `RESEARCH_DATASET_RULES_AT = 2026-12-14T23:59:59.999Z` — main が `formula_version: 2026-11-30.1` で凍結していた意味と同じバイトにするため（`git show origin/main:tests/fixtures/decision-regression/v1.json` および `package-period.ts` が常数 `DECISION_RULES_VERSION` を読んでいた時点＝12/15 前のリリース想定）。

### 読み手一覧

| ファイル:行 | 版を決める時刻 | 2026-12-14 末 | 2026-12-15 以降 | 試験 |
|-------------|----------------|---------------|-----------------|------|
| `rules-version.ts` — `rulesVersionAt` | 引数 `at` | 2026-11-30.1 | 2026-12-15.1 | `blind-pr3-rules-version-gate.test.ts` (b) |
| `rules-version-public.ts` — `publicRulesVersion` | 引数 `at`（省略=今） | 同上 | 同上 | gate (b) |
| `rules-text.ts` — `publishedDecisionRulesVersion` / `decisionRulesTextAt` | 引数 `at` | 同上 | 同上 | `blind-pr3-1201.test.ts`, gate (b) |
| `integrity-copy.ts` — `integrity13Active` / `methodLimitText` | 引数 `at` | legacy 文 | 1.3 文 | `blind-pr3-1201.test.ts` |
| `decide.ts` — `rules_version` | `now` 引数 | 同上 | 同上 | 既存 API 試験 |
| `purchase-receipt-store.ts` — 発行 | `issued` と同じ `now()` | 2026-11-30.1 | 2026-12-15.1 | gate (c) |
| `evidence-pack.ts` — `rules_version` | `input.issuedAt` | 同上 | 同上 | gate (b) |
| `bazaar-field.ts` — envelope | `snapshot.as_of` | 同上 | 同上 | gate (b) |
| `decision-regression.ts` — `formula_version` | payee: `input.now`; payer: `input.now` または `RESEARCH_DATASET_RULES_AT` | 2026-11-30.1 | 境界で切替 | `decision-regression-dataset.test.ts`, gate (b) |
| `package-period.ts` — methodology / summary | `RESEARCH_DATASET_RULES_AT` | 2026-11-30.1 | （固定） | `decision-regression-dataset.test.ts` |
| `aeo-check-example.ts` — 例 JSON | `AEO_EXAMPLE_AS_OF`（2026-11-28） | 2026-11-30.1 | — | `seo-aeo-ag1-1129.test.ts` |
| `scripts/decide-cli.ts` / `gen-rules-text.ts` — MCP 生成 | payer/payee の `now` / 書き出し時 `at` | 同上 | 同上 | `decide-cli.test.ts`, `rules-text-canon.test.ts` |
| `mcp/tools.ts`, `find-handler.ts`, API routes | `publicRulesVersion(now)` | 同上 | 同上 | gate (a) import 禁止 |

### 関門試験

`tests/blind-pr3-rules-version-gate.test.ts`: (a) src 直書き禁止、(b) 境界読み手、(c) 12/14 受領証。

### Co-authored

Cursor Agent 実装（オーナー 12/02 18:48「構造から直す」）。