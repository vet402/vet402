## 2026-12-03 外部評価 P0-1 — 運営者表記の統一（D1）

- **何を**: 公開上の運営者・発行者・データ引用の名義を **vet402 Inc.**（日本法人名: 株式会社vet402）に揃えた。`src/lib/operator.ts` を追加し、`citeAs`・Organization `legalName`・credentials・各法律頁（特商法ページ除く）・API `cite` ・LICENSE 類を更新。特商法の改訂案は `docs/drafts/legal-notice-draft-2026-12-03.md` にのみ置き、`/legal/notice` には配線していない。
- **なぜ**: 2026-12-03 オーナー決定（評価修正 EVAL_FIX_SPEC 項目 1）。
- **影響**: ブランチ上の文案・メタデータのみ。本番反映はデプロイ承認後。

### 項目 1 受け入れ条件

| 条件 | 合否 | 根拠 |
| --- | --- | --- |
| 意図的な履歴を除き、現行の運営者表記が株式会社vet402（英語面は vet402 Inc.） | **合（ブランチ）** | `rg 'KIZUNA Creation' --glob '!docs/handoffs/**'` → 残件は下表「残件一覧」のとおり（本番 `/legal/notice` は意図的に旧表記のまま） |
| 特商法差分が草案・専門家確認待ちと区別でき、確認前に本番へ出る経路がない | **合** | 草案のみ `docs/drafts/legal-notice-draft-2026-12-03.md`、冒頭に公開手順チェックリスト。`src/app/legal/notice/page.tsx` は本コミットで未変更 |
| 法的適合の断言がない | **合** | 草案に「未判断」「専門家確認前」と明記 |

### KIZUNA Creation 残件一覧（2026-12-03 ブランチ実測）

| パス | 理由 |
| --- | --- |
| `src/app/legal/notice/page.tsx` | 特商法・運営者表示は専門家確認後に草案から反映予定（本番経路は現状のまま） |
| `docs/handoffs/CHANGELOG.md` ほか handoffs 履歴 | 過去事実の記録（書き換え対象外） |
| `docs/drafts/legal-notice-draft-2026-12-03.md` | 移行前名称の説明文・差分表 |
| `src/lib/operator.ts` | 旧名称定数 `OPERATOR_FORMER_NAME_EN`（履歴用） |
| `docs/PENTEST_SCOPE.md` | 「KIZUNA staff」等、攻撃対象の一般名（運営者表記ではない） |

### 試験

- `npx tsc --noEmit` → exit 0
- `env -u DATABASE_URL -u POSTGRES_URL npm test` → exit 0（tsx 本体 fail 0、sdk/middleware/mcp/rwa/vet402 各段 fail 0）

### Takeshi さんの手番

- 特商法草案の専門家レビュー後、`/legal/notice` への反映 PR とデプロイ承認
- 法人名義へのドメイン・口座等の実名義移行（`docs/ip-inventory.md` 記載の「名義移行予定」）