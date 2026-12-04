## 2026-12-03 外部評価の修正 項目 5（3つの配達率の小さな表）

- **何を**: トップと /observatory/state に、L1 の配達率を 3 つの分母で並べた小さな表を足し、llms.txt に同じ定義の 1 行を足した。X 向けはテンプレ草案のみ。
- **なぜ**: EVAL_FIX_SPEC（2026-12-03）P0 項目 5。率の分母が面ごとに読み違えられないようにする。
- **影響**: 公開 HTML 2 面と llms.txt。state API の値・定義は変えていない。ブランチ上の変更のみで、デプロイ・X 投稿はしていない（本番反映はオーナー承認後）。

### 変えたもの

- `src/lib/observatory/l1-delivered-rates-copy.ts`（新規）: 3 行の見出しと定義文、llms.txt の 1 行を 1 か所に置く。
- `src/components/observatory/L1DeliveredRatesTable.tsx`（新規）: 分子／分母／率の小さな表。率は `formatPct1`（state API の `l1Rates` と同じ `pct1` 丸め）。
- `src/app/page.tsx`・`src/app/observatory/state/page.tsx`: 上の表を、既存の `deliveredRates()`（state API の `l1Rates` と同じ関数）の値で出す。数字は固定値で埋めていない。
- `public/llms.txt`: Key figures に `l1Rates` の 1 行（共有定数と逐語一致）。
- `docs/drafts/x-l1-delivery-rates-post.md`: X 向けテンプレ草案（投稿しない）。
- `tests/eval-fix-p0-5-l1-delivery-rates.test.ts`（新規）。

### ライブの値（参考・コードには埋めない）

GET https://vet402.com/api/v1/observatory/state を 1 回読んだ（2026-12-03 11:58 UTC / 20:58 JST、`retrievedAt` 2026-12-03T11:36:40Z）。
attempts 24,088、delivered 15,356、inconclusive 6,420、awaitingReread 2、settled 16,771。
`l1Rates`: 試行基準 63.7%（15,356/24,088）、保留除き 86.9%（15,356/17,668）、結果確定基準 86.9%（15,356/17,666）。

### 仕様との差（未採用と理由）

仕様の例の 3 本目「決済済み基準 91.6%（15,356/16,771）」は delivered / l1.settled で、公開中の `l1Rates` には無い。
state API の disclaimer は「l1.inconclusiveSettled は delivered の分母から外す」と定めているため、settled をそのまま分母にした率を足すと既存の定義と食い違う。
新しい率を足すのは定義の追加で、過去の公開値との並記と版の扱いを決める必要がある。この差分では足さず、既存の 3 本（attempts／notHeld／finalOutcome）で各面をそろえた。
3 本目を「決済済み基準」に替えるかは、オーナーの判断事項として残す。

### 受け入れ条件の合否

| 条件 | 合否 | 根拠 |
|---|---|---|
| トップと /observatory/state に 3 つの率を 1 つの小さな表で出す | 合（ブランチ上） | 両ページが `L1DeliveredRatesTable` を描く（試験で確認） |
| ライブの分子・分母を使い、例の数字を固定値で埋めない | 合 | 値は `getObservatoryStatsCached` → `deliveredRates()`。数字の直書きなし |
| retrievedAt を添える | 合 | 既存の「Read at {readAt}」の直前に表を置いた（同じ読取の値） |
| トップ・/observatory/state・state API・llms.txt で同じ定義と数字 | 合（ブランチ上） | 表と API は同じ `deliveredRates()` と `pct1`。llms.txt は共有定数と逐語一致（試験） |
| 定義文が各面で食い違わない | 合 | 見出し・定義文は `l1-delivered-rates-copy.ts` の 1 か所 |
| X はテンプレ草案のみ・投稿しない | 合 | `docs/drafts/` のみ。「do not post」を試験で確認 |
| 仕様例の「決済済み基準（delivered/settled）」 | 未採用 | 上の「仕様との差」 |
| 本番での表示 | 未確認 | デプロイ承認後に確認 |

### 試験

- `npx tsc --noEmit` → exit 0
- `env -u DATABASE_URL -u POSTGRES_URL npm test` → 全段 fail 0（結果は commit メッセージの直前に実行）
