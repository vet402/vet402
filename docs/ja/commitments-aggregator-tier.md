# まとめ役ティアの約束（概要・2026-11-30）

公開ページ（英語・正本）: `/commitments/aggregator-tier`（`src/app/commitments/aggregator-tier/page.tsx`）。
これは日本語の概要で、食い違ったら公開ページに従う。

## 何を約束するか

- 対象（tier_agg）: (a) 決済インデックスで直近30日の受取額・支払者数が上位の売り手 `AGG_TIER_TOP_N` 件、(b) API キーの監視リスト・Webhook の登録先、(c) データ契約のまとめ役が指定したカタログ。
- 目標周期: L0（払わない確認）は30分（tier 化した巡回が入ってから。今は全件が1つの列）。L1（実購入）は `L1_AGG_TARGET_INTERVAL_H` 時間。
- 予算: 日次の上限 `L1_AGG_DAILY_CAP_USDC` と1回の価格の上限 `L1_AGG_MAX_PRICE_PER_CALL_USDC`。上限に当たったら優先度順に打ち切り、打ち切り件数を公開する。全チェーン共有の日次上限（$25）の内側。
- 保証ではない: SLO（目標）であり、外れても金銭の補償は無い。
- 確かめ方: tier の実績は `/api/v1/observatory/freshness`（署名つき・未実装）。それまでは `/api/v1/observatory/state` の `measurementAge`。

## 既定値

4つとも 0（= 足す購入も支出も無い）。tier_agg 専用の予算は今は無いので、これが今の値。金額はオーナーの承認の後に環境変数で入れる（C5）。壊れた値は 0 に倒し、日次の上限は共有の $25 で、1回の上限は日次の上限で頭打ちにする（`src/lib/observatory/agg-tier-config.ts`）。

## 見積もりの式（A-L2 R4）

日次の支出 ≈ Σ（tier_agg の各売り手の1回の価格 × 1日の購入回数）。1日の購入回数 = 24 ÷ `L1_AGG_TARGET_INTERVAL_H`。1回の価格の上限を超える売り手は買わないので数えない。実装は `estimateAggDailySpendUsdc`。数値はオーナーの承認の前に実データ（決済インデックスの上位の価格）から計算して報告する。

## 順番・スケジューラー

公開ページはスケジューラー変更より前（A-L2 の受け入れ基準）。`L1_AGG_SCHEDULER=1` かつ 4 つの設定が正の値のときだけ `runL1Batch` が決済インデックス上位を候補の先頭に足す（`src/lib/observatory/l1-tier-agg.ts`）。既定（旗オフまたは設定 0）は購入経路を変えない。

2026-12-03: 設定だけ入っているときに頁が「Active」と出ないよう、`L1_AGG_SCHEDULER` が 1 のときだけ「Active with the settings below.」と出す。旗オフでは「まだ動いていない」と出す（#356）。
