## 2026-12-02 pr3-rules-version

### 構造

- **版表（唯一の直書き）**: `src/lib/decision/rules-version.ts` — `DECISION_RULES_VERSION_SCHEDULE` と `rulesVersionAt(at)`.
- **発効**: `2026-11-30.1` @ `2026-11-30T00:00:00.000Z`; `2026-12-15.1` @ `2026-12-15T00:00:00.000Z`.
- 時刻が最初の発効より前でも、表の最初の版（2026-11-30.1）を返す。
- `rules.ts` から `DECISION_RULES_VERSION` 定数は削除。公開の焼き物 `DECISION_RULES_TEXT` / `METHOD_LIMIT_TEXT` / `PUBLIC_RULES_VERSION` も削除し、`decisionRulesTextAt(at)` / `methodLimitText(at)` / `publicRulesVersion(at)` のみ。

### 研究データの基準時刻

- `RESEARCH_DATASET_RULES_AT = 2026-12-14T23:59:59.999Z` — main が `formula_version: 2026-11-30.1` で凍結していた意味と同じバイトにするため（`git show origin/main:tests/fixtures/decision-regression/v1.json` および `package-period.ts` が常数 `DECISION_RULES_VERSION` を読んでいた時点＝12/15 前のリリース想定）。

### 読み手一覧

上記 API を参照するファイルは git grep で数え、**50 件**（`rules-version.ts` 除く）。表の行数と grep の件数は一致する（申し送り `2026-12-03-pr3-review-fixes.md` の表を正）。

```bash
git grep -l -E 'rulesVersionAt|publicRulesVersion|decisionRulesTextAt|methodLimitText|publishedDecisionRulesVersion|integrity13Active' \
  -- ':!src/lib/decision/rules-version.ts' | wc -l
```

| ファイル | 時刻の決め方（要約） | 試験 |
|----------|----------------------|------|
| `.github/workflows/rules-image.yml` | `rulesVersionAt(new Date())`（Docker タグ） | — |
| `docs/claims.yaml` | 静的記述 | claims-registry |
| `docs/handoffs/changes/2026-12-01-blind-pr3.md` | ドキュメント | — |
| `docs/handoffs/changes/2026-12-02-pr3-rules-version.md` | ドキュメント | — |
| `docs/handoffs/changes/2026-12-03-pr3-review-fixes.md` | ドキュメント | — |
| `scripts/decide-cli.ts` | 判定の `now` | `decide-cli.test.ts` |
| `scripts/gen-rules-text.ts` | 書き出し `at` | `rules-text-canon.test.ts` |
| `src/app/api/demo/score/route.ts` | 応答時刻 | — |
| `src/app/how-verdicts-work/page.tsx` | ページ `at` | — |
| `src/app/integrity/page.tsx` | `integrityTermsAt(at)` / ISR 60s | `blind-pr3-public-surfaces.test.ts` |
| `src/app/llms-full.txt/route.ts` | `decisionRulesTextAt(at)` | gate / rules-text-canon |
| `src/app/observatory/methodology/page.tsx` | §7 `at` | `blind-pr3-1201.test.ts` |
| `src/components/docs/ApiDocsRest.tsx` | `publishedDecisionRulesVersion(new Date())` | rules-text-canon |
| `src/components/observatory/MethodologyL1IdentityParagraph.tsx` | 親 `at` | `blind-pr3-1201.test.ts` |
| `src/lib/api/score-deprecation.ts` | `publicRulesVersion(at)` | `f8-version-facilitator.test.ts` |
| `src/lib/decision/decide.ts` | `now` | API / `decision-build.test.ts` |
| `src/lib/decision/rules-text.ts` | `at` | gate (b) |
| `src/lib/decision/rules-version-public.ts` | `at`（省略=今） | gate (b) |
| `src/lib/delivery/bazaar-field.ts` | `snapshot.as_of` | gate (b) |
| `src/lib/docs/api-endpoints-data.tsx` | `at` | rules-text-canon |
| `src/lib/find/find-handler.ts` | `as_of` から `at` | `f8-version-facilitator.test.ts` |
| `src/lib/integrity/integrity-copy.ts` | `at` | `blind-pr3-1201.test.ts` |
| `src/lib/integrity/integrity-page-terms.ts` | `at` | `blind-pr3-public-surfaces.test.ts` |
| `src/lib/markdown/public-pages.ts` | `renderIntegrityMarkdown(at)` | `blind-pr3-public-surfaces.test.ts` |
| `src/lib/mcp/tools.ts` | `deps.now` / `pool.fetchedAt` | gate (b) |
| `src/lib/observatory/evidence-pack.ts` | `issuedAt` | gate (b) |
| `src/lib/observatory/methodology-l1-identity-copy.ts` | `at` | `blind-pr3-1201.test.ts` |
| `src/lib/receipts/purchase-receipt-store.ts` | `issued` | gate (c) |
| `src/lib/research-dataset/decision-regression.ts` | `input.now` / 研究固定 | `decision-regression-dataset.test.ts` |
| `src/lib/research-dataset/package-period.ts` | `RESEARCH_DATASET_RULES_AT` | 同上 |
| `src/lib/x402/aeo-check-example.ts` | `AEO_EXAMPLE_AS_OF` | `seo-aeo-ag1-1129.test.ts` |
| `tests/blind-pr3-1201.test.ts` | 境界固定 | — |
| `tests/blind-pr3-public-surfaces.test.ts` | 境界 / main 本文 | — |
| `tests/blind-pr3-rules-version-gate.test.ts` | 関門 (a)(b)(c) | — |
| `tests/check-seller-cache.test.ts` | `as_of` | — |
| `tests/client-usage.test.ts` | 固定 `at` | — |
| `tests/decide-cli.test.ts` | 固定 `now` | — |
| `tests/decision-build.test.ts` | `NOW` | — |
| `tests/decision-payee-short-interval.test.ts` | 版固定 | — |
| `tests/decision-reason-codes.test.ts` | openapi 版行 | — |
| `tests/decision-regression-dataset.test.ts` | 研究 `at` | — |
| `tests/decision-rules-2026-09-29-2.test.ts` | `2026-12-02Z` | — |
| `tests/decision-rules.test.ts` | 境界 | — |
| `tests/f8-version-facilitator.test.ts` | BEFORE/AFTER | — |
| `tests/l1-inconclusive.test.ts` | BEFORE/AFTER | — |
| `tests/l2-no-required-keys.test.ts` | 固定版 | — |
| `tests/payto-change-decision.test.ts` | 固定版 | — |
| `tests/rules-text-canon.test.ts` | BEFORE/AFTER | — |
| `tests/s1-1-acceptance.test.ts` | BEFORE/AFTER | — |
| `tests/seo-aeo-ag1-1129.test.ts` | `AEO_EXAMPLE_AS_OF` | — |

grep に無い追加読み手: `src/app/integrity.md/route.ts`（`renderIntegrityMarkdown(new Date())`・revalidate 60）、`src/components/docs/ApiEndpointsSection.tsx`（`apiDocEndpoints(new Date())`）、静的 `docs/openapi.yaml` / `public/llms-full-prose.txt` / `packages/mcp-server/src/rules-text.generated.ts` / `tests/fixtures/decision-regression/v1.json`。

### 関門試験

`tests/blind-pr3-rules-version-gate.test.ts`: (a) src 直書き禁止、(b) 境界読み手、(c) 12/14 受領証。

### Co-authored

Cursor Agent 実装（オーナー 12/02 18:48「構造から直す」）。