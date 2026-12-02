## 2026-12-03 pr3-review-fixes（review_pr3f 不合格の塞ぎ）

### こちらの手番

独立審査 `review_pr3f.out` の FAIL 項目（試験緩み・/integrity 本文・openapi 差分・読み手表・時刻注入）を、この worktree だけで直した。

### 変えたもの

- **試験**: `decision-rules-2026-09-29-2`・`l1-inconclusive`・`f8-version-facilitator`・`rules-text-canon`・`s1-1-acceptance` を境界時刻の両側で固定。新規 `tests/blind-pr3-public-surfaces.test.ts`（/integrity・openapi と main の差分）。
- **/integrity・/integrity.md**: 12/14 末の `renderIntegrityMarkdown` が `origin/main` とバイト同一になるよう末尾の UA 行を main に合わせた。`integrity.md` は `force-dynamic` をやめ `revalidate = 60`（HTML 頁も 60）。12/15 以降は最長 60 秒で 1.3 文に切り替わる。
- **score-deprecation / find / MCP**: `publicRulesVersion(at)`・`withScoreDeprecationBody(..., at)`・find の `as_of` と版を同じ時刻に。how-verdicts-work は明示的な `at`。
- **fixtures**: `tests/fixtures/integrity-markdown-origin-main.txt`・`integrity-terms-origin-main.json`（`origin/main` から採取）。
- **dist**: `packages/mcp-server/dist/rules-text.generated.d.ts` と `packages/sdk/dist/index.d.ts` を `origin/main` に戻した（SDK の DemandShape 差分は枝の成果物ではない）。

### 見つけたもの

- **`purchase-receipts.pg.test`**: `vouch_test` に `scripts/sql/2026-12-01-purchase-receipts.sql` を当てると 42P01 は消える。1 本目の INSERT は `origin/main` でも同じ `purchase_receipts_insert_clock`（P0001）で落ちるため **環境／DB 時計** であり枝起因ではない。
- **読み手表**: 下記 git grep と **49 件一致**（版表 `rules-version.ts` を除く）。

```bash
git grep -l -E 'rulesVersionAt|publicRulesVersion|decisionRulesTextAt|methodLimitText|publishedDecisionRulesVersion|integrity13Active' \
  -- ':!src/lib/decision/rules-version.ts' | wc -l
# → 49
```

grep に載らないが審査で挙がった読み手（表は grep 件数と一致させるため別票）: `src/app/integrity.md/route.ts`（`renderIntegrityMarkdown(new Date())`）、`src/components/docs/ApiEndpointsSection.tsx`（`apiDocEndpoints(new Date())`）、静的 `docs/openapi.yaml`・`public/llms-full-prose.txt`・`packages/mcp-server/src/rules-text.generated.ts`・`tests/fixtures/decision-regression/v1.json`。

### 検証

- `npx tsc --noEmit` → exit 0
- `env -u DATABASE_URL -u POSTGRES_URL npm test` → fail 0
- `npm run build` → exit 0
- `npx tsx --test tests/blind-pr3-public-surfaces.test.ts tests/blind-pr3-rules-version-gate.test.ts` → pass

### Co-authored

Cursor Agent