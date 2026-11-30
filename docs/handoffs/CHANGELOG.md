# 申し送り台帳（グラント戦略 → vet402.com コア開発）

**使い方（2026-11-30 から）**: 申し送りは `docs/handoffs/changes/YYYY-MM-DD-<ブランチ名>.md` に **1変更1ファイル** で書く（書き方は同じフォルダの README.md）。
この台帳の先頭への追記はやめた。並行する PR が全部ここの先頭を取り合い、1本マージするたびに残りが衝突していたため。下の節は 2026-11-30 までの記録として残す。
1エントリは「日時 / 何を変えたか / なぜ / そちらが知っておくべき影響」の4点＋コミットハッシュ（ファイルに分けても同じ）。

**なぜこの形か**: グラント戦略セッションから他セッションへ直接メッセージを送る手段が無い（ツールが無い）。
ファイル追記と push が唯一の経路。2026-09-05 Takeshi 指示「実装や変更を実施したら随時申し送りして共有する」。

**対象**: 申請文書・公開面（`/demo` 等）・計器（`grant-figures.py`）・監視（カナリア/窓口監視）・cron・
WORK_ORDERS への発注。読むだけの調査は対象外。`docs/applications/` はそちらが触らない領域だが、
**数字や主張が変わったら書く**——そちらの実測と食い違えば、そちらが気づける。

---

## 2026-11-30 有料の check の MPP pull で Solana 手数料を肩代わりする

- **何を**: `PAID_CHECK_MPP_FEE_SPONSOR=1` と手数料用秘密鍵がそろい MPP pull が ON のとき、challenge の `methodDetails` に `feePayer` / `feePayerKey` を載せ、pull の取引を vet402 が検証して手数料分だけ co-sign して流す（IP あたり `paid-check-sponsor` 10/分）。試験 tests/mpp-fee-sponsor-1130.test.ts。
- **なぜ**: 11/30、pay CLI（solana-foundation/pay）で本番の `GET /api/v1/paid/check` を払うと `pull_settle:broadcast_failed` で止まった。払い手は SOL 0・USDC だけ。pay-kit は challenge の `feePayer: true` を読みサーバー鍵を手数料の払い手にするが、vet402 は肩代わりしていなかった。
- **影響**: 旗と鍵が無い環境は従来どおり（手数料は払い手自身）。有効時は challenge の request バイト列が変わる（`feePayer` 欄の追加）。拒否理由は `sponsored_tx_rejected:<語>` とログの語だけ。秘密鍵は応答・ログに出さない。

---

## 2026-11-30 MPP の challenge の request を正準形の JSON にし、断った理由をログに残す

- **何を**: `buildMppSolanaChallenge` の request を、キーを全段で並べ替えた JSON（`canonicalJson`）の base64url にした。有料の check が MPP の支払いの証明を断ったとき、`paid_check_mpp_rejected`（pull_prepare / pull_settle / push_verify と理由の語だけ）をログに出す。試験 tests/mpp-mppx-roundtrip-1130.test.ts（実物の mppx で challenge を読み、証明を組み立て、vet402 の照合に通す）。
- **なぜ**: #320 の後、オーナーが pay CLI で払うと「Server returned 402 again after payment」（お金は動いていない）。断った理由はサーバーに残っていなかった。直したのは別々の2つ。(1) mppx（TypeScript の client）は送り返す request を `Json.canonicalize` で作り直すので、書いた順の request は別のバイト列になり、challenge の id（request のバイト列の HMAC）が合わない（前のコードで round trip の試験が落ちる）。mppx を使う払い手は全員ここで止まっていた。(2) pay CLI の土台の Rust の pay-kit は request を発行されたまま返すので、キーの並びは pay CLI の失敗の説明にならない。pay CLI の理由は、今回足したログで次の試行に分かる。
- **影響**: request のバイト列が変わる（中身は同じ）。push・pull とも発行と照合は同じ関数。ログはエラーの語だけで、鍵・署名・取引は出さない。

---

## 2026-11-30 有料の check の MPP の challenge に decimals と network を足す

- **何を**: `buildMppSolanaChallenge`（src/lib/paid-check/mpp-challenge.ts）の `methodDetails` に `decimals: 6`（Solana の USDC）と `network: "mainnet"` を足した。試験 tests/mpp-challenge-spl-fields-1130.test.ts。
- **なぜ**: 11/30 にオーナーが pay CLI（solana-foundation/pay）で `/api/v1/paid/check` を1回払おうとして、`MPP payment error: Failed to build credential: Invalid challenge: methodDetails.decimals is required for SPL charges (spec §7.2)` で止まった（お金は動いていない）。pay-kit の Rust・TypeScript の client はどちらも decimals を読む。
- **影響**: challenge の request が変わるので id の HMAC も変わる（発行と検証は同じ関数なので互換の問題はない）。PAID_CHECK_MPP_PULL は 11/30 から本番で ON。

---

## 2026-11-30 L0 の1回あたりの量を測る（A-L1 R1）

- **何を**: `/api/cron/l0-coverage` と `/api/cron/l0-probe` が、1回ごとに件数と所要時間を1行ログに残す（`cron.l0-run`・件数だけで URL は出さない）。`docs/ops/l0-throughput.md` に、7日の実行回数（1日11回・79回とも HTTP 200）、1回の上限（最悪 coverage 880 件・c1/c2 480 件）、公開 state の実績（24時間で 7,153 件）を書いた。
- **なぜ**: 応答の本文はログに残らず、1回に何件測れたかを後から誰も数えられなかった。24時間の実績が最悪の上限（1日 7,680）に近く、4,500 の上限よりずっと下にあるので、詰まりは件数の上限でなくレーンの時間（遅い・答えない出品が 10.5 秒まで握る）と読める。全件 30 分は今の約1,000倍が要り、tier 化（R2）が要る。
- **影響**: 周期・上限・判定は変えていない。ログが1行増えるだけ。1週間たまったら doc の未測定の欄を埋める。

---

## 2026-11-30 ベンチマークの2つ目の known-good 集合（L1 の配達記録がある売り手・A-X (a)）

- **何を**: 選び方の規則 v1 を `src/lib/benchmark/delivered-set.ts` と `docs/ops/benchmark-delivered-set.md` に固定（直近30日・delivered 5件以上・judged settled に対する delivered 90%以上・EVM の payTo・運営自身を除く・最大25件）。売り手は `l1d-` + sha256 の ID で持つ。payee エンジンで週1回採点（`/api/cron/benchmark-delivered-scan`・水 10:30 UTC）。`/api/v1/accuracy` の `operatorBenchmarkDelivered` と /accuracy に、1つ目と並べて件数だけ出す。
- **なぜ**: 1つ目の集合は Base の外で評判を得た財布で、エンジンが見る Base の支払いの証拠をほぼ持たない。執行の判断 (a)。
- **影響**: 1つ目の集合・その数字・規則・閾値・rules_version は変えていない。行は source = operator_benchmark のままなので、外部の正確性レポートと payee エンジンの結果フィードからは今までどおり外れる。`evidence.benchmarkSet = l1_delivered` で分け、`fetchBenchmarkRows` はこの行を読まない。この集合は配達記録で選び、エンジンも配達記録を証拠に使うので、ALLOW 率は独立した検証ではない（API と頁に注記）。

---

## 2026-11-30 匿名の1日100回の無料枠（WO-2）を ON にするための説明文

- **何を**: `keylessDailySentence()`（src/lib/api/keyless-limits.ts）を足し、料金頁（PricingSection）と /docs/api に「鍵なしの /api/v1/decision は IP ごと UTC の1日100回まで無料、その後は1回 $0.002（USDC・Base の x402 か Solana の MPP）、/api/v1/check は無料のまま」を出す。旗 `KEYLESS_DAILY_X402` が OFF の間は何も出さない。
- **なぜ**: WO-2 の仕様「文言は旗を ON にする同じ PR で出す」。11/30 13:09 オーナーが WO-2 の ON を承認。
- **影響**: 旗 ON と本番の表 `keyless_daily_usage`（scripts/sql/2026-12-01-keyless-daily-usage.sql）が揃うまで、公開面も判定も変わらない。表が無い間はゲートが素通し（unavailable → null）。

---

## 2026-11-30 ベンチマークの「届く17件が全部 WARN」の原因を出す（A-X R1）

- **何を**: `/api/v1/accuracy` の `operatorBenchmark.knownGood` に `notAllowedCauses`（ALLOW でなかった1件ごとの原因。固定の順で1つ・合計は warned + blocked）と `scanAgeDays` を足した。原因は保存済みの signals から読む。/accuracy の注記に「支払いの記録が無い件数」を1文足した。`docs/ops/benchmark-2026-12.md` に原因の分析を ID で残した。engine.ts の誤った注記（確立した財布の履歴で WARN を越えられる）を直した。
- **なぜ**: 登録の無い財布は、x402 の決済も L1 の購入も 0 だと、重みの計算で最高 50（ALLOW は 70）。known-good 17件は大半が Base の履歴をほぼ持たない（9件は Base で送信 1回以下。2026-11-30 00:22 UTC に mainnet.base.org で実測）。規則を緩めても直らず、緩めれば静かな財布が全部通る。
- **影響**: 判定の規則・閾値・rules_version・ベンチマークの集合は変えていない。原因の内訳は、デプロイ後の最初の走査から API に出る（11/18 から走査が止まっている件は tenA-wallet-index で別に直す）。

---

## 2026-11-30 まとめ役ティアの約束文書と予算の設定値（A-L2 R1〜R4）

- **何を**: `/commitments/aggregator-tier`（英語）を新設し、対象の定義・目標周期・予算の上限があること・保証でないこと・確かめ方を書いた。日本語の概要は `docs/ja/commitments-aggregator-tier.md`。設定値 `AGG_TIER_TOP_N`・`L1_AGG_TARGET_INTERVAL_H`・`L1_AGG_DAILY_CAP_USDC`・`L1_AGG_MAX_PRICE_PER_CALL_USDC` を `src/lib/observatory/agg-tier-config.ts` で読む（ページが描画時に表示）。見積もりの式 `estimateAggDailySpendUsdc`。
- **なぜ**: 承認事項2「先に約束文書を公開してからスケジューラーを変える」。
- **影響**: 既定値は4つとも 0（tier_agg 専用の予算は今は無いので、これが今の値）。スケジューラー・L1 の購入・共有の日次 $25 は変えていない。金額はオーナーの承認の後に環境変数で入れる。

---

## 2026-11-30 wallet→agent の逆引きを直す（素のウォレットの採点と週次ベンチマークが 11/18 から止まっていた）

- **何を**: (1) `/api/cron/index-owners` で Base の WalletSet ログ索引（`indexAgentWallets`）を再び並べて回す。(2) 状態読みの索引（`erc8004-state-indexer.ts`）: Base の wallet だけの周回を所有者索引の最大 id で区切る・周回の終わりに id の位置を本当に 0 に戻す（`resetIndexerCheckpoint`）・周回の開始ブロックを覚え、周回が終わったら `identity_registry_wallets` をそこまで進める・Base の1回の上限を 450,000 id に。
- **なぜ**: 11/17 の状態読みへの切り替え（468bba9b）で `identity_registry_wallets` を進める物が無くなり、58,572,147（11/17 08:40 UTC）で止まった。tip との差が2日を超えた後、`resolveAgentIdByWallet` が `index_gap_too_large` で `agent_resolve_unavailable` を投げ、`scoreWallet` が全部落ちる。週次ベンチマークは 11/18・11/25 とも HTTP 500・記録0件（Vercel のログで確認）。Base の周回は、`getAgentWallet` が未発行の id にも 0 を返すので終わらず、11/29 に id 15,150,000（Base の最大 id は 1,231,827）。Ethereum・BNB は周回の終わりの 0 への書き戻しが GREATEST に負け、毎回同じ 500 件を読み直していた。
- **影響**: デプロイ後の最初の回で Base の周回が終わり、次の周回（約3回・約9時間）が終わると逆引きが戻る。その後の水曜 09:30 UTC のベンチマークから記録が再開する見込み。判定の規則・rules_version は変えていない。

---

## 2026-11-30 A-L9/L10 payTo change detection and endpoint webhooks (ten-c-payto)

- **何を**: 判定 `payto_changed_unverified` / `payto_changed_declared`（rules `2026-11-30.1`）。`PAID_CHANGE_NOTIFY=1` のとき L0 プローブ後に `x402_delisting_events` へ `payto_changed`・`endpoint_down`・`endpoint_recovered`・`price_changed` を書き、既存の allowlist-notify から `endpoint.*` Webhook を送る（同じ実行の中で同じ event id で最大 2 回送り直す）。公開 changes フィードにも同じ行（売り手ホストの扱いは既存と同じ）。
- **なぜ**: payTo の即時検知（A-L9）と seller 監視 Webhook の拡張（A-L10）。
- **影響**: 旗 OFF のとき巡回・カタログ・既存 Webhook は従来どおり（旗 OFF では追加の読みも無い）。行の書き込みが失敗しても L0 の巡回は止めない。`delivery.failed`・`delivery.refunded` は発火する経路が無いので購読の語に載せず、名前だけ予約。本番に event_type の CHECK 制約があるときは、旗を ON にする前に `scripts/sql/2026-12-01-endpoint-events.sql` を当てる。

## 2026-11-29 examples/x402-before-pay（払う前の確認フックの例・WO-4）

- **何を**: `@x402/fetch` の既存の `x402Client.onBeforePaymentCreation` に差す確認の例。業者に固定しない型 `CounterpartyCheck` と、その実装の1つ `vet402Check`（`vet402` の `check()`・鍵なし）。読むだけの `dry-run`、Base Sepolia の `testnet`、偽の scheme で「止めたら署名しない」を確かめる試験。
- **なぜ**: WO-4（x402 公式文書 #4205 の行から例へリンクする）。MCP の接続の大半が巡回だったので 12/5 に前倒し。
- **影響**: リポの他の部分は変えない。依存は例の中だけ（`@x402/fetch`・`@x402/core`・`@x402/evm` 2.32.0、`vet402` 0.1.6）。

## 2026-11-29 MCP の initialize を巡回と実行環境に分けて数える・いつ使うかの1文

- **何を**: `mcp:initialize` の client を `mcpInitializeUsageLabel`（`src/lib/api/client-usage.ts`）で決める。clientInfo が表（cursor・claude・chatgpt・grok-bot・paybox）に当たらなければ UA も表に当て、clientInfo か UA が巡回の語（probe・indexer・liveness・registry・`+https://` の連絡先など）を含めば `crawler`。保存する値は今までの決まった名前だけ。`SERVER_INSTRUCTIONS` の先頭と `check_x402_seller` の description の先頭に、402 を受けた x402 URL について何を返すかの1文を足した。道具の名前・引数・出力の形は変えない。
- **なぜ**: 11/22〜11/28 の initialize 4,857 件のうち 4,621 件が `other` で、巡回と実行環境を分けられなかった（WORK_ORDERS「つないだのに道具を呼ばない」）。
- **影響**: 本番に出た後の `mcp:initialize` の `other` が減り `crawler` が増える。`publicApiUsage.byDay.mcpHandshakes` の合計は変わらない（client を問わず数える）。tools/call の数え方は変えない。

## 2026-11-27 L1 に Hedera のレーン（hedera network (pre-agenticmarkets, product work)）

- **何を**: `hedera:mainnet` の x402 exact（`@x402/hedera` 2.31.0・HBAR だけ・facilitator は Blocky402 の fee payer だけ）を L1 のレーンに足した（`src/lib/observatory/hedera402-payer.ts`・`l1-runner.ts`）。Blocky402 の `/discovery/resources` を目録の同期に足した（本番は `source = blocky402_discovery` の出品、試験網は件数の写し `blocky402_testnet_discovery` だけ・aux の 01:30 UTC）。決済の読み直しは mirror node（`settlement-verify-hedera.ts`・取引 ID と tinybar の完全一致）。公開名 Hedera・HashScan のリンク・facilitator `blocky402`。
- **なぜ**: 会期前の製品の仕事（2026-11-27 オーナー承認）。本番網で第三者の売り手から買い、`l1.byChain` に Hedera の行を出す。
- **影響**: 旗 `OBSERVATORY_HEDERA_L1_ENABLED`（既定 OFF）。上限は 1 回 0.1 HBAR・合計 5 HBAR（コードで頭打ち・環境変数は下げるだけ）・日次 $0.05（`L1_HEDERA_DAILY_CAP_USD`）。台帳の amount_units / spent_units は Hedera ネットワークの為替で USD 6 桁へ切り上げ、払った tinybar と為替は `raw_response_meta.hedera`。Base 先頭の出品の Hedera の accept（secondary）は買わない。旗 OFF・準備不足の間は主ネットワークが hedera:mainnet の出品を候補から外す。

## 2026-11-19 delivery feed の `?network=` を購入チェーンでも一致させる

- **何を**: `GET /api/v1/delivery/sellers.json` の `network` クエリを、行の `network` 列（カタログ掲載ネットワーク）に加え、30 日窓内で vet402 が署名した購入の `purchase_network` が一致する listing も残すようにした（`src/lib/delivery/sellers-feed.ts`）。公開 JSON の 12 列と件数の意味は不変。
- **なぜ**: カタログが Base（`eip155:8453`）で実決済が Stellar（`stellar:pubnet`）の listing が `?network=stellar:pubnet` で 0 件になっていた。観測所の network 絞り込みと同型のギャップ。
- **影響**: `mcp-page-text.ts` と `docs/openapi.yaml` に列とフィルタの注記を追加。`tests/delivery-sellers.pg.test.ts` にカタログ Base・購入 Stellar のケースを追加。
## 2026-11-19 November State of x402 report: ten chains plus Tempo

- **What**: We fixed the chain count in `content/reports/state-of-x402-2026-11.md` preamble from nine chains to ten chains plus Tempo over MPP, matching Robinhood Chain purchases on the production ledger through 2026-11-09. We updated the pinned sha256 in `tests/state-of-x402-report.test.ts`.
- **Why**: vet402 already paid on Robinhood Chain (eip155:4663) before the report date, so the prose was wrong.
- **Impact**: Report table numbers are unchanged (still the 2026-11-09 snapshot). The small-chain omission note in the By chain section stays consistent. Redeploy only if we want the live page to pick up the markdown file.

## 2026-11-18 AgentKit・LangChain・AI SDK 用の支払い道具（wave2 M3）

- 変更: `packages/agentkit`（`vet402ActionProvider`）、`packages/langchain`（`vet402PayTool`）、`packages/ai-sdk`（`vet402PayTool`）を追加。いずれも `@vet402/sdk` の `pay()` を呼ぶ薄い層。
- なぜ: 主要なエージェント枠組みから数行で vet402 付きの x402 支払いを使えるようにする。
- 影響: `packages/sdk` は読むだけ。npm 公開は別途。LLM が渡せるのは URL・メソッド・本文・ヘッダのみ（`account`・`maxUsd` 等は開発者コード側）。

## 2026-11-18 SDK に確認してから払う `pay()` を追加（vet402.com）

- 変更: `@vet402/sdk` に `pay(url, init, { account })` を追加した。判断はすべて既存の `payOrRefuse` に任せ、既定では ALLOW だけ支払う。
- なぜ: 開発者が payTo・金額・メソッドを渡さずに、確認から支払いまで1回で終えられるようにする。
- 影響: `payOrRefuse` の挙動は変えていない。npm 公開はオーナーの承認後。README の鍵なし上限を毎分60回に直した。

---
## 2026-11-18 — M5a: GET /api/v1/check の seller 読み取りを 60 秒サーバキャッシュ

- **何を**: `checkSeller` の成功応答（`not_in_catalog` 含む）を正規化 URL と method を鍵に `unstable_cache` で最大 60 秒使い回す（`src/lib/api/check-seller-cache.ts`）。回数制限は従来どおり先。`as_of` と `x-vet402-retrieved-at` は `checkSeller` が返した時刻のまま。`Server-Timing: check;dur=…` を付与。外向きの `Cache-Control: private, no-store` は不変。
- **なぜ**: 東京実測で `/api/v1/check` 中央値 0.65s・最大 1.49s。毎回 `checkSeller` が DB を読んでいた。
- **影響**: MCP の `check_x402_seller` はキャッシュせず（形は不変）。失敗は保存せず、`spending_halted: true` は再利用しない。`diagnose_url` は要求ごとに作る。`as_of` は判定を作った時刻で、判定の中身は既存の 5 分の LRU を含めて最大約 6 分前のものになり得る。`spending_halted` の反映は 60 秒以内。試験 `tests/check-seller-cache.test.ts`。

## 2026-11-18 /status の履歴の読み取りを30日分に絞った（vet402.com）

- 変更: `getStatusHistory` が health_snapshots の全行（23,360行）を毎リクエスト読んでいたのを、30日の窓の行と最新・最古の1行ずつに変えた。
- なぜ: 行は増え続け、頁の表示に使わない行まで毎回運んでいた。
- 影響: 頁の表示と判定は同じ。頁はリクエスト時に読むままで、キャッシュは足していない。

---

## 2026-11-18 — ERC-8004: 週次 rollup の Check と W47 以降の proofOfPayment

- **何を**: `GET /api/v1/erc8004/check` が週次 JSON（`transactions[]`）から代表 tx を再読できるようになった（`checks.proof_source`）。`2026-W47` 以降の週次 JSON は `buildProofOfPayment` の代表行で top-level `proofOfPayment` を付与。`2026-W46` 以前の本文は不変（鎖上の feedbackHash 固定）。
- **なぜ**: 2026-11-18 に書いた W46 週次 attest が `proofOfPayment` 無しで `no_proof` になっていた。
- **影響**: W46 の HTTP 応答バイトは変わらない。methodology・OpenAPI・MCP スキーマに `proof_source` を追記。

## 2026-11-18 — ERC-8004 Check: 鎖の読み取り失敗は 500 でなく 503

- **何を**: `GET /api/v1/erc8004/check` で RPC の読み取りが例外を投げたとき（評価の索引に未登録の新しい評価を全域の getLogs で探し、回数制限に当たった等）、500 ではなく `503 {"error":"chain_unreadable"}`・`Retry-After: 30` を返す。
- **なぜ**: 11/18 06:10 に vet402 が書いた評価10件が、索引（index-feedback・30分ごと）に入るまで 500 を返していた。
- **影響**: 成功・入力の誤りの応答は変わらない。

## 2026-11-18 — J1/B4: 未宣言掲載は最初の答えを形の基準に

- **What**: `answer-check` cron が掲載ごとに全期間で最古の complete 2xx JSON を基準形として取り、L2 未宣言行に `shape_drift`（pass/fail）を走らせる。`answerCheck.version` 2・v1 行の再処理マージ。`l1.answerCheck.shapeSame` / `shapeChanged` を公開。
- **Why**: 宣言の無い掲載の unknown を減らし `checkedShare` を上げる（追加購入なし）。
- **Impact**: 公開 `match` は L2 のみのまま。形の変化は `unknown` + `shape_changed`（mismatch にしない）。export・購入経路は不変。
- **Tests**: `tests/answer-check-baseline.test.ts`, `tests/answer-check.pg.test.ts`（B4）, 既存 answer-check 試験更新。

## 2026-11-18 — MCP: find_x402_sellers を /api/v1/find と同じ順位に／check_8004_agent 追加

- **What**: MCP `find_x402_sellers` now calls `readFindAlternatives` and `rankFindAlternatives` (80% delivered floor, Wilson lower bound, resource_key dedupe) instead of `readFindSellers`; rows add `delivered_rate_pct` and `wilson_lower_bound`. New MCP tool `check_8004_agent` calls `getErc8004CheckCached` / `runErc8004Check` in-process (same JSON as `GET /api/v1/erc8004/check`), keyless, bucket `erc8004-check` 30/min per IP.
- **Why**: Hosted MCP と Find API の順位の食い違いをなくし、ERC-8004 再読を MCP からも使えるようにする。
- **Impact**: `readFindUntested` だけ別 SQL。公開一覧（docs/mcp、llms-install、llms.txt、packages/mcp-server README、`mcp:check_8004_agent` usage）。OpenAPI `/api/mcp` 記述更新。verdict・価格・export 列は不変。
- **Tests**: `tests/mcp-find-parity.pg.test.ts`, `tests/mcp-erc8004.test.ts`, `packages/mcp-server/test/hosted-tools-doc.test.mjs`。

## 2026-11-17 — J1: 答えチェックの配線（vet402・保存済み購入のみ）

- **何を**: `checkStoredPurchaseAnswer` が保存済み購入行に `answer-check` 判定器を走らせ、`/api/cron/answer-check` が直近 30 日の settled で `raw_response_meta.answerCheck` を jsonb merge で書く（冪等）。`l1.answerCheck` を `/api/v1/observatory/state` と方法論に公開。`l2-check.ts` で 402 の見本が JSON Schema 文書のとき、カタログ宣言があると `type`/`properties`/`required` を欠落キーと誤認していたのを修正（`readOutputNode` で解釈）。
- **なぜ**: 計画 J1（払った応答の中身を、追加購入なしでチェック可能な割合を上げる）。
- **試験**: `tests/answer-check-wiring.test.ts`, `tests/answer-check.pg.test.ts`, `tests/l2-declaration-priority.test.ts`（回帰）。
- **影響**: export.csv 列は変更なし。l1-runner の購入経路は触っていない。
## 2026-11-17 — J4: 判定・check に売り手ホストの返金集計と理由コード

- **What**: `GET /api/v1/resources/{id}/decision`, key-less `/check`, MCP `check_x402_seller`, and daily judgments now carry `refunds` for role=payer: host-level sums of the same payTo refund stats as `/sellers/[host]` (`window_days`, `networks_read`, `read_through`, `failures_counted`, `paid_units`, `refunded_units`, `refund_rate`). When `failures_counted >= 1` and `refund_rate >= 0.5`, an informational `seller_refunded_failures` reason code and explanation are added (effect none; verdict change waits for the 2026-11-30 review). Read failures leave `refunds: null` and keep the recommendation unchanged.
- **Why**: Buyers should see both sides of outcomes—on-chain refunds after seller-side failures—not only delivery counts.
- **Impact**: Uses `getSellerRefundStatsCached` only (no new hot-path SQL). OpenAPI, docs `#reason-codes`, and MCP measurement pass-through updated. export.csv unchanged.
- **Tests**: `tests/decision-refunds.test.ts`, `tests/decision-refunds.pg.test.ts`, `packages/mcp-server/test/decision-refunds.test.mjs`.

## 2026-11-17 — ERC-8004 feedback・weekly の 503 を直す／段階 D（Attest）の送信経路

- **何を（直し）**: `erc8004-purchase-match.ts` が存在しない列 `pu.l2_detail`・`pu.l2_body_head`・`pu.l2_content_type` を読んでいて、本番の `/api/v1/observatory/erc8004/feedback/{purchase_id}` と `/weekly/{agentId}` が 503 だった。`l2ReadingColumnsSql("pu")`（raw_response_meta から読む共通の列）に置き換え、週の範囲と agent 番号は型つきの引数に。`tests/erc8004-purchase-match.pg.test.ts` で本物の表に当てる。
- **何を（D）**: `npm run erc8004:attest -- --week YYYY-Www [--send]` と `npm run erc8004:writer-keygen`。送信は `--send` かつ `ERC8004_ATTEST_ENABLED=1` のときだけ。台帳は `~/.vet402/erc8004-attest/<week>.json`（worktree の外・送る前に pending を書く）で、同じ週・同じ agent に二度書かない。対象は agentWallet でも一致した agent だけ。書き手 `0x2180A4d582B0551c596830320139adb163bd271a`（購入元・agent の owner と同じなら止める）。methodology に節 `#erc8004-attest`。
- **なぜ**: 2026-11-12 オーナー承認（6条件）。
- **影響**: 送信はまだ一度もしていない。書き手の Base ETH はオーナーが入れる。

## 2026-11-17 — ERC-8004 Identity 状態読み索引（eth_getLogs 代替）

- **何を**: `src/lib/indexer/erc8004-state-indexer.ts` を追加。Multicall3 `aggregate3` で `ownerOf` と `getAgentWallet` を鎖ごとに 500 件ずつ読み、checkpoint `erc8004_state:<caip2>`（`last_block` = 最後に読んだ agent 番号、`last_cursor` = 周回）に保存。200 件連続 revert で周回完了し cursor を 0 に戻す。`runIdentityIndexes` はログ索引（`erc8004-chain-indexer`・Base WalletSet）の代わりに状態読みを呼ぶ（Base owner は従来どおり）。RPC は `ERC8004_STATE_RPC_*`（未設定は publicnode 既定）。`erc8004.byChain` に `stateIndexToken`・`stateSupplyEstimate`・`stateLap` を追加。`index_not_started` は状態読み checkpoint が無いときのみ。
- **なぜ**: 本番・無料 RPC が広い `eth_getLogs` を拒否し、Ethereum・BNB・Base wallet 索引が進まなかったため。
- **試験**: `tests/erc8004-state-indexer.test.ts`・`tests/erc8004-state-indexer.pg.test.ts`、既存 erc8004 acceptance の更新。
- **影響**: `ETHEREUM_RPC_URL` / `BNB_RPC_URL` は決済・旧用途のまま。状態読みは別 env（既定 RPC で cron が動く）。既存 `erc8004_chain_agents`・`agents`・`indexer_checkpoints` の列だけ使用。

## 2026-11-17 — ERC-8004 段階 W・B・C（Identity 索引・export・鎖外フィードバック）

- **何を（W）**: `scripts/sql/2026-11-17-erc8004-chain-agents.sql` を追加。`npm run check:env` が本番で `ETHEREUM_RPC_URL` / `BNB_RPC_URL` 未設定を WARN（cron `index-owners` が Ethereum・BNB の ERC-8004 索引を skip し、`byChain` が `index_not_started` のままになる理由の切り分け用）。state `erc8004.matchBinding`（owner のみ vs agentWallet も一致した payTo の比）を `erc8004-match.ts` に追加。
- **何を（B）**: export.csv 末尾に `erc8004_agent`（`eip155:8453:{id}`・不一致は空）。methodology・openapi を更新。
- **何を（C）**: `GET /api/v1/observatory/erc8004/feedback/{purchase_id}`（`ars-evidence/0.1`・`proofOfPayment`・delivery・`contentSha256`）、`GET /api/v1/observatory/erc8004/weekly/{agentId}?week=YYYY-Www`。Lumi の `ars-evidence/0.1` は `version`・`proofOfPayment.chain`（CAIP）・`delivery` ブロックを踏襲。vet402 は `lumiReceipt` / 署名者ブロックを置かず、`vet402` メタと `inconclusive_held` を足す。
- **なぜ**: WORK_ORDERS 2026-11-12 オーナー承認「全て推奨ですすめて」。段階 D は未実行（鎖への書き込みなし）。
- **本番で W を直す手順**: (1) `psql "$DATABASE_URL" -f scripts/sql/2026-11-17-erc8004-chain-agents.sql` (2) Vercel に `ETHEREUM_RPC_URL` と（BNB 索引用）`BNB_RPC_URL` を設定 (3) cron `/api/cron/index-owners` が `chainIndexes` で `status:ok` と checkpoint 進行を返すまで待つ（既に vercel.json に 1 日 8 回）。agentWallet 0 行は Base の WalletSet 索引が `agents.wallet` を埋めるまで同じ cron に依存。
- **試験**: `tests/erc8004-feedback.test.ts`・`tests/erc8004-match.test.ts`（matchBinding）・`tests/export-request-body.test.ts`（列）。
## 2026-11-17 — ERC-8004 Check API（柱4）: proofOfPayment の再読

- **何を**: `GET /api/v1/erc8004/check`（Base・`eip155:8453`）。Reputation Registry の `readFeedback`＋`NewFeedback` ログから feedbackURI／feedbackHash を取り、URI の `proofOfPayment` の tx を再読して verdict（verified／verified_payment_unlinked_client／mismatch／no_proof／unreadable）を返す。払い手を書き手に結べない別チェーン支払いは `verified_payment_unlinked_client`（失点ではない）。`mismatch` は hash・受け手・額・資産のいずれかの矛盾で `reasons[]` を付ける。vet402 `state.erc8004` の payTo と owner／agentWallet で受け手を照合。30 分キャッシュ。`lib/erc8004-check/*`・`erc8004.ts` に readFeedback／getLastIndex ABI を一元化。
- **なぜ**: ERC-8004 融合の柱4（誰の評価でも支払いを検算する公開 API）。台帳・鎖への書き込みなし。
- **試験**: `tests/erc8004-check.test.ts`（fixture・RPC／IPFS 差し替え）。
- **影響**: MCP `check_8004_agent` は次段。新 DB 表なし。


## 2026-11-17 one purchase of Brave's x402 Search on Base

- What: `SELLER_RETEST_REQUESTS` gets one entry for `https://search.agent.s.brave.app/res/v1/web/search?q=x402` (Base, 5000 units, payTo pinned from today's 402). It is a vet402 pick, not a seller request: Brave launched x402 Search (Base announced it on Nov 13) and the CDP Bazaar no longer lists the route, so the catalog lane would not buy it.
- Why: record Brave the same way as any seller. Expires 2026-12-17.
- Tests: `tests/*retest*.test.ts`.
- Impact: one purchase of 0.005 USDC within the existing caps.
## 2026-11-17 — skill-live: SKILL.md §3 tools/list に diagnose_x402_url を追記

- **何を**: `SKILL.md` の `# live:` ブロック（§3 MCP stdio `tools/list`）の期待ツール名配列と直後の説明を、repo ビルドの 8 ツール（`diagnose_x402_url` 追加後）に合わせた。
- **なぜ**: 11/15 以降の skill-live（Issue #97）が §3 だけ `expect → false` で赤。MCP 実装は `packages/mcp-server/test/tool-contract.test.mjs` と一致しており、文書側が 7 ツールのままだった。
- **試験**: `node scripts/skill-live-check.mjs`（workflow と同じ sdk→mcp-server build 後）。
- **影響**: npm の `@vet402/mcp-server@0.3.0` は公開時 7 ツールの記述のまま（歴史的文言）。本 runbook の repo ビルド経路のみ 8 ツール。

## 2026-11-17 — surface-canary: 記録頁 Stage 行を Whose side から外す・mcp-server zod 4.6.7

- **何を**: `parseRecordPage` の fact-subrow で `Whose side` の語だけ取り、続く `Stage:` 行を latest_row_side の語比較から外す（2026-11-14 wave1 B1）。`tests/surface-consistency-canary.test.ts` に unsorted×Stage の型を追加。`packages/mcp-server` の runtime `zod` を `^4.6.7` に上げ GHSA-mrhx-c7xc-m3w5 を解消。
- **なぜ**: 11/14 以降の surface-canary が 11 件の `side/latest_row_side` 赤になっていたが、sellers・売り手頁・記録頁の区分は揃っており、記録頁 HTML に Stage が付いただけで canary の正規表現が Stage まで食っていた。dependabot の high は mcp-server の lockfile だけが zod 3 系のままだった。
- **試験**: `tests/surface-consistency-canary.test.ts`、`packages/mcp-server` の `npm run build`・`npm test`、本番向け `npx tsx scripts/surface-consistency-canary.ts --recheck-wait-sec 0`（0 discrepancies）。
- **影響**: 面の表示は変えない（canary の読み方だけ）。root / sdk の dev 依存 `bigint-buffer` は未着手（development のみ）。

## 2026-11-16 — L1: XRPL の支払い付き要求だけ 45 秒待つ（l1/xrpl-paid-timeout-1116）

- **何を**: `L1_XRPL_PAID_TIMEOUT_MS = 45_000`（`l1-timing.ts`）。XRPL mainnet（`xrpl:0`・chains.ts の `XRPL_MAINNET_CAIP2`）の支払い付き要求だけ 45 秒待つ。無払いは 20 秒、ほかのチェーンは従来どおり。予算は Celo と同型（`laneChain === "xrpl"` または主ネットワーク `xrpl:0`）。`L1_BATCH_BUDGET_MS` 210 秒 + 最悪 88 秒 = 298 秒で `maxDuration` 300 秒の内側。方法論の頁に Celo と同じ形式で 2 か所追記。`paidTimeoutMs` は行の `raw_response_meta` に書く（fix-modes は network では決めない・変更なし）。
- **なぜ**: 2026-11-05 の api.vextorium.com/v1/filing-summary は約 21 秒で 200 を返したが、vet402 の支払い付き行は HTTP 応答なしになった。売り手が ledger 確定まで応答を持つと 20 秒では足りない。
- **試験**: `tests/l1-xrpl-paid-timeout.test.ts`, `tests/l1-celo-paid-timeout.test.ts`, `tests/observatory-l1-deadline.test.ts`, `tests/observatory-l1-runner.test.ts`, `tests/claims-registry.test.ts`, `tests/docs-surface-parity.test.ts`.
- **影響**: 2026-11-16 以降に書いた XRPL 行だけ `paidTimeoutMs` 45000。それより前は 20 秒として分類。export 列は変えない。

## 2026-11-16 measure: H-PRICE rate-limit hits and watch-sellers interest (hprice)

- What: Keyless check/decision routes record `client_usage_daily` rows with client `rate_limited` on 429. Seller reputation pages add a small watch-all-sellers interest block (`watch_sellers_interest` in `site_events_daily`). `GET /api/v1/stats/interest?days=14` returns `{ days, watch_sellers_interest }`.
- Why: H-PRICE validation — count demand hitting keyless limits and pre-pay interest before building a multi-seller watch product.
- Tests: `tests/site-events.test.ts`, `tests/site-interest-stats.test.ts`, `tests/client-usage.test.ts`, `tests/check-decision-1116.test.ts`, `tests/pmf85-pages-reputation.test.ts`, `tests/openapi-route-parity.test.ts`, `tests/docs-surface-parity.test.ts`.
- Impact: Existing tables only. No payment paths, pricing, or paste-field experiment changes.

## 2026-11-16 privacy: how Privacy choices and Clarity fit together (legal3)

- What: The Privacy choices block on /legal/privacy now says, in one paragraph, what the code does: EEA, UK, Switzerland or unknown country wait for Accept; elsewhere Clarity loads by default and Decline stops it; a Global Privacy Control signal stops it and hides the banner; the answer is kept for 180 days; token pages from email links never run Clarity.
- Why: A third-party audit found the relation between the choice and Clarity's default unclear. Owner approved the text on 2026-11-16.
- Tests: `tests/clarity-consent.test.ts`, `tests/legal-*.test.ts`, `tests/claims-*.test.ts`.
- Impact: Text only. Behaviour is `src/lib/clarity.ts` `clarityPlan` and `isClarityTokenPage`, unchanged.
## 2026-11-16 PMF85 r6: seller reputation evidence age, pricing wording, signup and docs check-first, observatory pass probe age

- What: `/x402/sellers/[host]` uses `reputationHostEvidence` (`evidenceAgeOf` + `L1_FRESH_DAYS`) for summary, WARN headline when every listed delivery is stale, per-row delivery age, fixed listing paths (no `//`), and `listingPathFromResourceKey` shared with the forbidden-word scan. PricingSection says monthly score lookup quota. Signup H1 leads with score lookups vs seller checks and links methodology. `/docs/api` quickstart opens with `GET /api/v1/check` (resolve/decision second; `KEYLESS_READ_STOP` after check). Observatory caption splits active L0 pass probes within 7 days vs older (`publishedPassActiveProbeOlderThan7d`).
- Why: Third-party audit (pmf85 r6): seller reputation pages contradicted `/api/v1/check` on stale hosts; pricing said Usage-based; signup and API docs buried the check path; pass legend hid probe freshness.
- 50-host index: stale sellers stay listed with WARN copy and row labels rather than dropped from `getReputationHostsCached` (same `reputationPageEligible` gate and sitemap rules).
- Tests: `tests/pmf85-r6-acceptance.test.ts`, `tests/pmf85-pages-reputation.test.ts`, `tests/audit-text-batch2.test.ts`.
- Impact: Public copy and reputation rendering only. No SQL, billing amounts, or payment routes.

## 2026-11-16 deps: @x402/stellar 2.31.0 clears the zod high advisory; audit allowlist emptied

- What: `@x402/stellar` 2.28.0 -> 2.31.0 (exact). It pulls `@x402/core` 2.31.0, which uses zod 4.6.7, so `npm audit --omit=dev` reports 0 vulnerabilities. `scripts/ci-audit-gate.mjs` ships an empty `AUDIT_ALLOWLIST`; `gateAuditReport` takes an optional allowlist so the tests keep a dated fixture.
- Why: GHSA-mrhx-c7xc-m3w5 (zod memory exhaustion on oversized constrained collections) sat in the payment-path dependency under a dated CI exception until 2026-12-16. Owner approved the upgrade on 2026-11-16.
- Tests: `tests/ci-audit-gate.test.ts` (shipped allowlist is empty, fixture exceptions still expire), `tests/*stellar*.test.ts`, `tests/settlement-verify-*.test.ts`. The payer uses only `validateStellarDestinationAddress` from the package; valid G and C addresses still pass and garbage still fails.
- Impact: No payment code change. No SQL.
## 2026-11-16 PMF85 r5: /connect keyless paths, /status Cause and 7-day degraded share, /legal/notice dates

- What: `/connect` opens with three keyless paths (`GET /api/v1/check`, home paste anchor, SDK `check` aligned with `/memo` snippets). MCP moves to its own section above the buyer/seller chooser. `/status` adds a last-7-days degraded sample line and a Cause column mapped from `health_snapshots.detail` (no raw detail on the public page). `/legal/notice` Revision and Last updated are November 16, 2026.
- Why: PMF85 r5 acceptance: surface keyless integration paths, publish degraded causes without internal tokens, align notice dates with the Contact change.
- Tests: `tests/pmf85-r5-acceptance.test.ts`, updated `tests/connect-page.test.ts`, `tests/health-snapshot.test.ts`.
- Impact: Public copy and status aggregation only. No billing, paste experiment, new SQL, or payment routes.


## 2026-11-16 privacy: raw IP on free verification requests cleared after 90 days (legal2)

- What: The privacy policy's request-metadata line now says the raw IP stored with a free verification request is cleared after 90 days. The commercial disclosure's Contact section now says operator disclosure requests are answered without delay, matching the Article 11 proviso above it; support and billing keep a few business days.
- Why: `src/lib/cron/log-retention.ts` already sets `verification_requests.requester_ip` to NULL after the free 90 days, but the policy only said "as long as needed". Found by the PMF85 LEGAL pass.
- Tests: `tests/legal-*.test.ts`, `tests/claims-*.test.ts`.
- Impact: Text only. No code or SQL change.
## 2026-11-16 PMF85 r4: hero ledger split, paste record alert, narrow-screen fixes, skip to paste, vet402 voice, legal lastmod, DB restore runbook

- What: The home hero counts split **Settled, not delivered** from **Settled, inconclusive (4xx)** using `l1.inconclusiveSettled` (same partition as `/observatory/state`). PasteCheck adds the record email-update sentence on record and same-host results. Home placeholder shortens; observatory Network filter is full width below `sm`. A **Skip to the URL check** link targets `#lp-paste-url`. Public copy on `/memo`, `/status`, `/faq`, `/docs/api`, and `faq-data` drops we/our/us for vet402 or I. Sitemap `/legal/terms` and `/legal/privacy` lastmod shares `src/lib/legal/document-dates.ts` with the pages. `docs/INCIDENT_RUNBOOK.md` gains §9 (Neon point-in-time restore).
- Why: PMF85 r4 acceptance: numbers match state, paste-to-subscribe path, 360px layout, keyboard path to paste, public English voice, legal index dates, operator DB rollback steps.
- Tests: `tests/pmf85-r4-acceptance.test.ts`, updated `tests/home-ledger.test.ts`, `tests/home-density.test.ts`, `tests/audit-text-batch2.test.ts`, `docs/claims.yaml` home hero claims.
- Impact: Copy, sitemap dates, runbook, and UI only. No billing, rate limits, paste state machine, or legal body text changes.

## 2026-11-16 scoring: indexed feedback when tail getLogs times out

- What: `fetchRecentFeedbackStats` still reads the feedback index and scans a short tail via `eth_getLogs`. If that tail read fails while the index already covers the 7-day window, the scorer returns indexed rows only when the missing tail is at most `FEEDBACK_TAIL_FAILOPEN_MAX_BLOCKS` (default 18,000 = 1 h of Base 0.2 s blocks; env-overridable). It logs `feedback_stats_tail_skipped` with `tailBlocks`. Wider gaps still throw → `feedback_stats_unavailable`.
- Why: Production health showed most scoring degradations as `feedback_stats_unavailable(deadline:getLogsChunked)` even when the indexer had the window; unconditional fail-open would treat multi-hour indexer lag as “checked and fine”. The feedback indexer normally keeps the tail within ~30 minutes.
- Tests: `tests/feedback-stats-tail-fallback.test.ts`, plus existing `tests/*scor*`, `tests/*health*`, `tests/*feedback*`.
- Impact: Sybil rules may slightly undercount feedback in the last ≤1 h indexer gap when RPC is slow (fail-open). Fail-closed unchanged when the index is absent, does not cover the window, or the tail gap exceeds the cap.
## 2026-11-16 PMF85 legal copy (terms §0, signup, privacy Clarity and weekly key-less counts)

- What: Terms §0 is retitled "Who can use vet402" with the PMF85 free-account and paid-business sentences (duplicate B2B-only line removed). Terms §9, §11, and §16 cross-references match §0 (free for anyone, paid for business, consumer law prevails when it applies). Signup shows the same pair with a link to `/legal/terms`. Privacy adds `c.bing.com` for Clarity, "Weekly key-less caller counts" (H-2: weekly salt rotation, hash with current and previous week salt for cross-week tally, UTC calendar date only for multi-day count, three hash-free aggregates kept without expiry, `client_usage_daily` rows hold no raw IP or UA or hash, erasure deletes all matching rows and recounts), separate GDPR legitimate-interest bullet, retention, erasure note), and terms §12 survival now includes §16 (Paid subscriptions). Revision and Last updated on both legal pages are November 16, 2026.
- Why: Align public legal text with free signup, Clarity CSP (`c.bing.com`), and the weekly key-less caller metric before PMF85 sign-off.
- Tests: `tests/legal-pmf85-1116.test.ts`; date lines in `tests/clarity-consent.test.ts` and `tests/legal-r4-disclosures.test.ts`.
- Impact: Copy and tests only. No API, CSP, or database behavior changes in this entry.

## 2026-11-16 PMF85 r3 (二巡目): monthly quota is score lookups, seller checks stay keyless

- What: Public pricing, home JSON-LD, signup, docs API quickstart, and FAQ name the monthly BILLING_PLANS quota score lookups again. PricingSection adds a line that seller checks at GET /api/v1/check need no key and do not count against the monthly quota.
- Why: applyRateLimit meters score API routes only. Seller checks via handleKeylessCheckRoute are per-minute per IP and never debit monthlyLimit.
- Tests: `tests/pmf85-quota-wording.test.ts`, updated `tests/pricing-home-lock.test.ts`, `tests/pmf85-home-acceptance.test.ts`, `tests/lp-first-screen.test.ts`.
- Impact: Copy only. No SQL, billing logic, or rate-limit behavior changes.

## 2026-11-16 PMF85 r3: paste a11y, signup eyebrow, observatory network, sellers sitemap, home title, record alerts

- What: PasteCheck announces same-host listing counts in the standing `aria-live` region and drops `aria-live` from the visible same-host block. Signup eyebrow reads Free API key. Observatory network filter keeps `eip155:8453` placeholder visible on narrow viewports. robots.txt lists three sitemaps again (sitemap-sellers.xml). Home `pageMetadata` title matches the H1 job statement. Reputation seller pages link to the latest delivered record for email alerts.
- Why: PMF85 r3 acceptance: accessible paste results without double announcement, signup clarity, filter UX, SEO sitemap recovery, title alignment, and a path from reputation pages to RecordSubscribe.
- Tests: `tests/home-paste-check-u1.test.ts`, `tests/pmf85-pages-seo.test.ts`, `tests/pmf85-pages-reputation.test.ts`, `tests/sitemap.test.ts`, `tests/seo-technical-gaps.test.ts`.
- Impact: No SQL or DATABASE_URL changes. Payment, legal, and privacy surfaces unchanged.

## 2026-11-16 HOME (PMF85 r2): paste events, listing copy, seller-check wording, referral stats

- What: PasteCheck emits first-party `home_paste_submit`, `home_result_state` (source column stores `record`, `same_host`, or `none` only), and `home_snippet_copy`. Same-host summary uses singular or plural listing copy once, with `aria-live` on the visible block only. Pricing table and JSON-LD on `/`, `/pricing`, `/signup`, and `/docs/api` say seller checks and seller check quota, not lookups. `GET /api/v1/stats/referrals?days=7` returns `page_view` counts by coarse referrer label (X visits roll up under `x` via existing PageViewBeacon referrer host mapping).
- Why: PMF85 acceptance items I7, listing copy, D4 referrer counts, and consistent quota wording on public pricing surfaces.
- Tests: `tests/site-events.test.ts`, `tests/site-referral-stats.test.ts`, `tests/home-paste-check-u1.test.ts`, `tests/pmf85-home-paste-states.test.ts`, `tests/pmf85-home-acceptance.test.ts`, `tests/pricing-home-lock.test.ts`.
- Impact: No SQL migration (reuses `site_events_daily`). No change to `export.csv` columns or payment paths.

## 2026-11-16 revert funnel r2 seller check call (ae1199b4)

- What: Reverts the buyer check `curl` on `/sellers/{host}`.
- Why: The vet402.com session registered `exp-1116-paste-same-host` (r1, 56d02fb3) in `state/vet402_funnel.json` while this change was in flight. The funnel loop runs one change at a time. Also found: the snippet added `method=GET`, and `GET /api/v1/check` with `method=GET` answered `not_in_catalog: true` for a listed URL that answers with a record when method is omitted. A rerun should drop `method`, and the method matching in check is worth a look by the vet402.com session.
- Impact: Seller page returns to its previous state. No API or SQL changes.
## 2026-11-16 HOME (PMF85): front page copy, PasteCheck states, shared header on /

- What: The home H1 and subcopy now lead with delivery records and paste-check. PasteCheck splits results into a full record, same-host listings, or a diagnose curl when vet402 has not paid the URL. The shared SiteHeader and SiteFooter wrap the home page too (five nav items, mobile menu button with aria-expanded). Connect lead, signup metadata, FAQ, SEO defaults, and OG alt follow the public English rules on the home surface. Signup and FAQ say seller checks instead of score lookups. One pricing section on home, with "Records are measurements, not a guarantee." before it. Paid monthly prices appear only in that pricing section, not in the hero note. 404 drops the Status report label.
- Why: PMF85 acceptance for the public home surface.
- Tests: `tests/pmf85-home-acceptance.test.ts`, `tests/pmf85-home-paste-states.test.ts`, plus updates to `tests/home-paste-check-u1.test.ts`, `tests/lp-first-screen.test.ts`, `tests/a11y-r5-forms.test.ts`, `tests/connect-page.test.ts`, `tests/journey-surface.test.ts`, `tests/mobile-menu-closes.test.ts`, `tests/about.test.ts`, `tests/audit-ux1-a15-a21.test.ts`, `tests/availability-seo-audit-0902.test.ts`.
- Impact: Home no longer renders its own header or footer. Header nav no longer lists Sellers, Verify, FAQ, or Connect.
- SiteFooter disclaimer: "for agent and service operators" replaces "offered for B2B API use", aligned with terms §0 (free account, paid plans for business use).
## 2026-11-16 pmf85 PAGES: /pricing, ways-to-check, 50 x402 seller reputation pages, cached first paint

- What: Standalone `/pricing` (PricingSection only). New `/x402/ways-to-check-a-seller` comparison page. Up to fifty indexable `/x402/sellers/{host}` pages: `getReputationHostsCached` walks `selectReputationHosts` order, reads seller detail (cap 150), and keeps hosts that pass the same `reputationPageEligible` gate as the page (purchased-only copy, no newer undelivered other-chain signal, no withdrawn routes, forbidden-word scan on rendered text). `sitemap-sellers.xml` and `sitemap()` list only that cached set. Removed `/pricing` redirect. Playground loads the catalog on first Run using returned candidates (not stale React state). Decisions and status use cached reads; chain freshness stays ISO inside `unstable_cache` and becomes `Date` after read. Status chain copy uses chain freshness `readAt` for “as of”.
- Why: SEO audit pmf85: pricing URL, comparison intent, delivered-only seller pages in search, fix sitemap listing noindex seller URLs, shorten first byte on heavy public pages.
- Tests: `tests/pmf85-pages-reputation.test.ts`, `tests/pmf85-pages-seo.test.ts`, `tests/pmf85-pages-ttfb.test.ts`.
- Impact: `/sellers/{host}` stays noindex. robots.txt sitemap lines unchanged (2 lines). No API or SQL changes.
## 2026-11-16 PMF85 API: check/decision alias, keyless caller metrics, badge fetch stats

- What: vet402 added `GET /api/v1/decision` as a key-less alias of `GET /api/v1/check`, `diagnose_url` on `not_in_catalog` answers, full `RateLimit-*` headers including `RateLimit-Policy`, weekly keyless caller counts with rotating salts (no stored IP or UA), badge image fetch tallies by referer host, dashboard session tokens hashed with HMAC-SHA256 and pepper, stats routes `GET /api/v1/stats/keyless-callers` and `GET /api/v1/stats/badge-fetches?days=7`, daily cron `/api/cron/close-keyless-week`, CI `npm audit --omit=dev --audit-level=high`, and an incident runbook section for rollback targets.
- Why: PMF85 audit items B-2, B-3, B4/F-5, H-1, D-R1, D1 copy, F-S1, F-3, and F-4.
- Tests: `tests/check-decision-1116.test.ts`, `tests/keyless-callers.pg.test.ts`, `tests/badge-fetch.pg.test.ts`, `tests/dashboard-session-hmac-1116.test.ts` (pg tests need `TEST_DATABASE_URL`).
- Impact: `export.csv` columns are unchanged. SQL is in `scripts/sql/2026-11-16-keyless-callers-and-badge-fetches.sql` and is not applied in this commit. Missing tables degrade to no write for metrics, not API failure.
- r3 follow-up (2026-11-16): `GET /api/v1/check` and `GET /api/v1/decision` respond with `Cache-Control: private, no-store` so per-IP `RateLimit-Remaining` is not shared on a CDN. docs/openapi and `/docs/api` already describe that policy.
- r3 follow-up (2026-11-16): Existing dashboard sessions keep working and are re-stored as HMAC on next use until 2026-12-16.

## 2026-11-16 Seller signed receipts from the offer-and-receipt extension are kept on each purchase (wave2 receipt)

- What: When a seller returns `extensions["offer-receipt"]` in PAYMENT-RESPONSE (v2) or X-PAYMENT-RESPONSE (v1), vet402 keeps it as sent in `raw_settlement.offerReceipt` on that L1 purchase, up to 8 KB. A larger extension is not kept and the check says `over_cap`. Next to it, `raw_settlement.offerReceiptCheck` records the EIP-712 signer recovered under the domain `x402 receipt`, version 1, chainId 1, from the payload as sent, and whether the payload resourceUrl, payer and network match the purchase. When storage cleaning changes the kept copy (a U+0000, for example), the check adds `storedAltered: true`. A JWS receipt is kept and marked `unverified_jws`. Key authorization (did:web, DNS, payTo) is marked `not_checked`.
- Why: The seller receipt already arrives in the settlement header of each daily purchase. Keeping it gives a signed seller statement per purchase with no extra request and no extra payment.
- Tests: `tests/offer-receipt.test.ts` (v1 and v2 headers, missing or broken headers, the 8 KB cap, a hand built EIP-712 digest, a known key, payload mismatches, JWS), the three offer-receipt cases in `tests/observatory-l1-runner.test.ts` (a signed receipt, an extension over 8 KB, a receipt with a U+0000) and `tests/offer-receipt-untyped-params.pg.test.ts` (the purchase UPDATE with untyped parameters, as neon-http sends them).
- Impact: export.csv columns and values are unchanged. The five existing settlement fields and the existing raw_settlement keys are unchanged. Purchases do not increase and no new outbound request is made. No new column and no new SQL. The keys ride on the existing jsonb UPDATE.

## 2026-11-15 P2d: trade claims and chain facts on Base Sepolia (wave1 3.4)

- What: vet402 publishes the signed claim of each side with its history, next to chain facts read at a fixed block number on each GET. vet402 does not publish fault stages on this path. Only paymentInfo.payer or paymentInfo.receiver from the authorize calldata can submit, and the calldata hash must equal tradeId. The authorize tx on the real escrow comes from the operator, so vet402 reads the parties from the calldata and not from tx.from. Limits are per wallet per UTC day and per trade side history. The global write cap is gone. Ops counts trades where both sides have a current claim for the seller wallet, and the seller dashboard names that number as records signed by both sides. A submit that names a tx the chain does not have returns payment_tx_not_found. A test fixes tradeId against getHash of a known Base Sepolia authorize tx. Draft APIs in /docs/api and `/connect/trade-dispute` (noindex).
- Tests: `tests/dispute-acceptance.test.ts`, `tests/dispute-acceptance.pg.test.ts`, `tests/ops-dashboard.test.ts`, `tests/ops-dashboard.pg.test.ts`, `tests/purchase-stage.test.ts`, fixture `tests/fixtures/auth-capture-known-authorize-84532.json`.
- Impact: `trade_dispute_legs` uses `id bigserial` and unique `(trade_id, side, issued)`. Each write is one conditional INSERT with no transaction and no advisory lock, because the production driver (neon-http) has no transactions. Every argument in that INSERT and in the follow up reads carries an explicit type, since neon-http sends arguments as text. Apply `scripts/sql/2026-11-16-trade-claims.sql` before this code ships. It stops if an older trade_dispute_legs shape exists. The owner applied it on production on 2026-11-16. `e4OutcomeForStage` and `e6PublicStage` are removed.
## 2026-11-15 U1: paste a URL on the front page, see the verdict, three alternatives and one line of code

- What: vet402 added `GET /api/v1/find`, pure rank and term helpers, and a paste box on `/` that calls check and find together. The first screen keeps two pill actions for the buyer path and paste Check, with the seller path as a text link. Check shows last delivered paid test from `evidence_age`, reason sentences from the check body, alternatives (including when there is no catalog row), and before-pay snippets. Find uses one term from the later part of the path (or a host label), one find-only store read (`readFindAlternatives`, cutoff and order before LIMIT) per request, and `q` trimmed to 3 through 80 characters.
- Why: Lumière returns a verdict from a URL but not replacements or a one-line guard. The first screen should show delivery evidence, up to three better same-use listings, and one line to call check before pay without a second store read on a second path word.
- Tests: `tests/find-rank-u1.test.ts`, `tests/find-handler-u1.test.ts`, `tests/home-paste-check-u1.test.ts`, `tests/u1-public-english.test.ts`, and with `TEST_DATABASE_URL` set `tests/find-u1.pg.test.ts` and `tests/paste-latency-u1.pg.test.ts` (20 paste checks, p50 6.2 ms on a local Postgres with 20,000 listings).
- Impact: `export.csv` columns are unchanged. Purchases do not increase. Find uses one dedicated SQL read per HTTP request (MCP `find_x402_sellers` still uses `readFindSellers`).

## 2026-11-15 U4 fix steps on diagnose and C4 refund rate per seller (wave2 u4j4)

- What: vet402 adds English one-line fix steps and free retest links on GET /api/v1/diagnose (how_to_fix per check, retest on WARN and BLOCK). vet402 indexes Base USDC transfers from seller payTo addresses back to the vet402 Base payers and shows refunds on each seller page by payTo, as amounts. For each payTo, the amount paid is the sum paid on settled purchases by the vet402 Base payers that the seller page puts on the seller's side and whose 30-day window vet402 has read. Held rows (any settled 4xx, a 202, an unconfirmed payment) are left out. The amount back is the sum of USDC sent back from that payTo to the vet402 Base payers within 30 days after one of those purchases, each transfer counted once and capped at the amount paid. The rate is back divided by paid, and there is no rate when nothing is paid. Refund transfers are counted as a number of transfers and are not tied to one purchase. A payTo shared by several listings shows the same payTo-level number on each page with a note. Operator payTo addresses and the vet402 payer wallets themselves are left out.
- Why: Sellers need a single actionable sentence per failed check. Buyers and sellers need an on-chain refund measure that does not depend on guessing which purchase a transfer belongs to, so a seller that refunds is never shown as one that does not.
- Tests: tests/diagnose-fix-steps.test.ts, tests/seller-refunds.test.ts, tests/seller-refund-section.test.ts, tests/seller-refund-index.pg.test.ts, tests/seller-refund-untyped-params.pg.test.ts (raw SQL with untyped parameters, as neon-http sends them), tests/seller-refund-no-paid-rpc.test.ts, and updates where existing diagnose tests assert the response shape.
- Impact: The refund section on /sellers/[host] stays hidden until scripts/sql/2026-11-15-payer-refund-transfers.sql is applied on production. The new cron /api/cron/index-payer-refunds reads the same free log path as the settlement index (about 1,000 blocks per getLogs call). Decision API wiring for refund stats is deferred (readPayToRefundStats is ready). export.csv columns are unchanged.

## 2026-11-15 U3: daily judgments JSON at the CDN and key-less /decision at 60 a minute

- What: vet402 adds `GET /api/v1/judgments/{file}` for daily judgment JSON (index, hex shards, one document per active listing), built once per UTC day from the same payer decision as key-less `/decision` without score or caller_policy. vet402 raises the key-less `/decision` limit to 60 requests per minute per IP and updates public copy, OpenAPI, llms.txt, and llms-full.txt.
- Why: vet402 serves a daily judgment bundle cached at the CDN so agents can read judgments without spending the key-less decision IP window. Database reads do not grow with call volume: an id missing from the day's shard listing answers 404 before any judgment is built, and each shard and each judgment is built at most once per UTC day. The operator blacklist applies the same way as on key-less `/decision`.
- Tests: `tests/judgments-cdn-1115.test.ts`, `tests/judgments-build.pg.test.ts`, `tests/keyless-decision-limit-60-1115.test.ts`, updates to `tests/decision-keyless-read.test.ts` (limit read from `DECISION_KEYLESS_LIMIT`), plus `docs/claims.yaml` entries for `tests/claims-registry.test.ts`.
- Fix (review): a judgment whose `spending_halted` or `degraded` is true is not kept in the daily cache and answers with `s-maxage=300`. Nested fields of the judgment are copied through an allowlist built from the DecisionResult types, so a key those types do not have is dropped at any depth. Key-less `/decision` no longer reads the transitional payee score (`skipScore`), so a key-less `include_score=1` returns `score: null`. The recommendation does not change. Keyed calls are unchanged. The public docs date the 60 a minute limit from 2026-11-15 (10 a minute from 2026-09-07).
- Tests (fix): `tests/judgments-cdn-1115.test.ts` (nested allowlist, transient judgments), `tests/keyless-decision-limit-60-1115.test.ts` (since date, score does not change the decision, skipScore only for key-less), `tests/decision-keyless-read.test.ts` (key-less reads the noscore entry, keyed does not).
- Impact: Keyed plan monthly limits (Free 1,000, Pro 50,000, Scale 500,000 a month) and prices are unchanged. export.csv is unchanged. Reading judgment JSON does not count toward usage.
## 2026-11-15 wave2 index: Bazaar quality read time, seller called vs delivered, snapshot catalogs, settlement index on state

- What: vet402 adds `quality_observed_at` and `bazaar_curated` on Bazaar catalog sync, a seller page section comparing CDP Bazaar call counts with vet402 delivered rate, snapshot-only catalog counts for PayAI and Rail402 discovery, `settlementIndex.byChain` on the state API, Tempo held copy on chain pages, and `coverage7dDefinition` on state.
- Tests: `tests/bazaar-quality-observed.test.ts`, `tests/bazaar-quality-observed.pg.test.ts`, `tests/called-vs-delivered.test.ts`, `tests/called-vs-delivered.pg.test.ts`, `tests/catalog-snapshot-status.test.ts`, `tests/snapshot-only-catalogs.pg.test.ts`, `tests/rail402-discovery.test.ts`, `tests/settlement-index-status.test.ts`, `tests/settlement-index-status.pg.test.ts`, `tests/chain-held-lines.test.ts`, `tests/observatory-state-wave2.test.ts`, plus updates to `tests/erc8004-match.test.ts`.
- SQL: apply `scripts/sql/2026-11-15-bazaar-quality-observed.sql` before deploy. If the code ships first, the catalog sync keeps writing the existing columns and logs one warning line, and the seller page hides the Called and delivered section. The two columns are written with raw SQL and are not declared on the drizzle table, so other reads and writes of `x402_endpoints` do not depend on them. Tests: `tests/bazaar-quality-meta.test.ts`, `tests/bazaar-quality-missing-columns.pg.test.ts`.
- Raw SQL parameters carry explicit casts (`::text`, `::boolean`, `::int`), because neon-http sends untyped parameters and an untyped value inside VALUES becomes text. `tests/bazaar-quality-untyped-params.pg.test.ts` runs the new raw SQL with untyped parameters.
## 2026-11-16 delivery.csv: body size, whose purchases, and as-of headers

- `GET /api/v1/observatory/delivery.csv` has a `body_bytes` column next to `http_status_paid`. It is the size of the paid response body vet402 read (`raw_response_meta.bodyBytes`, recorded since 2026-09-29), `0` for an empty body, blank when the row has no record. A body over the 262144-byte read cap shows 262144, the read cap, not the full size.
- New response headers: `x-vet402-buyer: vet402`, `x-vet402-as-of` (the latest `attempted_at` among the rows in the file, blank when there are none) and `x-vet402-generated-at`. The CSV body carries no comment line.
- The methodology section `#delivery-values` says every row is a purchase vet402 made with its own wallets, so the rates describe vet402's own purchases, not every buyer of the seller. /docs/api and the methodology render the header meanings from one constant.
- The frozen ledger export `GET /api/v1/observatory/export.csv` is unchanged.
- Tests: `tests/delivery-csv-1116.test.ts`, `tests/delivery-export.pg.test.ts` (body_bytes and the three headers).

## 2026-11-15 delivery.csv: the three delivery values beside the raw ledger fields

- Added `GET /api/v1/observatory/delivery.csv` (settled rows only) with columns for the three delivery values (`delivered`, `no_body_observed`, `not_established`), `delivery_reason`, `observed_at`, and raw fields (`http_status_paid`, `payload_non_empty`, `held_reason`, `tx_hash`, `buyer`, `payer`). Logic lives in `src/lib/observatory/delivery-values.ts` and `src/lib/observatory/delivery-export.ts`.
- The three definitions live in one constant (`DELIVERY_VALUE_DEFINITIONS`) that /docs/api, the methodology section `#delivery-values` and the `x-vet402-column-notes` header all render. The source is named as the definition discussed in x402-foundation/x402#3226.
- `delivery.csv` is in the robots allow list and the Freshness table (`s-maxage=3600`, `stale-while-revalidate=7200`), like the ledger export.
- The frozen ledger export `GET /api/v1/observatory/export.csv` is unchanged (columns, headers, and cache keys).
- Tests: `tests/delivery-values.test.ts`, `tests/delivery-export.pg.test.ts`.

## 2026-11-15 J1: binary output declarations and answer checks on stored bodies (internal)

- What: vet402 adds binary media type extraction and `checkL2Binary` in `l2-check.ts` (additive only). vet402 adds `src/lib/observatory/answer-check/` judges on stored purchase bodies without new network calls or purchases, and `checkedPurchaseShare` for the share of settled purchases with a checked answer over 30 days. vet402 adds tests for binary L2 and answer checks.
- Why: vet402 must judge paid binary responses (PNG and JPEG from agent402) using ledger `bodyHead` after UTF-8 decode, before wiring l1-runner on 11/19.
- Rule: when vet402 has no firm evidence, the judge says not_checked. Only three judges can fail a seller: `json_valid` (a JSON content type with a body that is not valid JSON), `declared_type` (a value type that differs from a type declared in a JSON Schema, not from an example value) and `binary_kind` (exact leading bytes of another type). The JPEG guess from a decoded body, a missing echo and a change of shape never fail a seller.
- Tests: `tests/l2-binary-declaration.test.ts`, `tests/answer-check-judges.test.ts`, `tests/answer-check-share.test.ts`, `tests/answer-check-no-network.test.ts`.
- Impact: vet402 does not change `export.csv` columns or values, `l2_schema`, `l2_reading`, or public verdicts. vet402 does not connect this path to l1-runner yet (after 11/19).

## 2026-11-15 Verdict reasons: one sentence, effect and evidence per reason code, and the age of the last delivery first

- vet402 adds reason-text.ts with one English sentence per reason code, reason-explain.ts with effect, evidence links and evidence_age tiers (fresh within 7 days, aging through 30, stale after 30, none without delivery).
- The decision API and check_x402_seller put evidence_age first and reasons after reason_codes with purchase, transaction and hash references when the record names them.
- Tests: tests/decision-reason-explain-1115.test.ts.

## 2026-11-14 /x402/refunds: where a 4xx can count on the seller's side

- On /x402/refunds, vet402 now says settled 4xx calls are held out of delivered rates, and that /sellers can put a settled Base 400 or 422 with a structured input validation error for declared input on the seller's side after seller-side failures on two UTC days (S1-1 `seller_fixable_input`). Numbers unchanged.

## 2026-11-13 B1: purchase lifecycle stages on the state API and the record page

- What: vet402 adds `src/lib/observatory/purchase-stage.ts` with shared JS and SQL stage rules. vet402 exposes `lifecycle` stage counts on the state API via `getObservatoryStats`. vet402 adds `stage` and `revokedAt` on each purchase row on the record page and in purchases JSON.
- Why: vet402 publishes every purchase row in exactly one lifecycle stage or outside box on the state API and on each endpoint record. vet402 keeps uncertain rows visible. vet402 keeps revoked rows in lifecycle totals when a chain re-read correction moves settled to another status.
- Tests: `tests/purchase-stage.test.ts`, `tests/purchase-stage.pg.test.ts`, updates to `tests/observatory-state-api.test.ts` and `tests/observatory-purchases-api.test.ts`.
- Impact: vet402 adds `lifecycle` on the state API only. vet402 leaves existing `l1` counts and `disclaimer` text unchanged. vet402 leaves `export.csv` columns frozen.
- Fix (independent review): vet402 keeps a settled row whose paid request answered HTTP 2xx with a body vet402 recorded as empty in settled, the same box as 202 Accepted and the same rule as accepted_not_delivered on /sellers, in both the JS rule and the SQL rule. An empty 5xx or 3xx stays not_delivered. The not_delivered definition now says the stage does not say whose side the failure is on. The record page lists each Stage shown under Terms in this table. Tests: `tests/purchase-stage.test.ts`, `tests/purchase-stage.pg.test.ts`.

## 2026-11-13 L2: purchase-time 402 declaration drives conform when catalog output is empty

- What: `assembleSellerFacts` reads the latest delivery L2 re-read when the catalog declares output, and also when the purchase row recorded a declaration hash. `l2RequiredKeysOf` and `l2ReadingLabelOf` in `l2-check.ts` power `l2_conform_no_required_keys` and the record page line `match (no required keys)`. export `l2_reading` and `l2ReadingOf` are unchanged.
- Why: live listings such as landingen24h had `l2_schema=match` in export but `/check` returned `l2_undeclared` because `declared_schema` was null.
- Tests: `tests/l2-no-required-keys.test.ts` (A through I), updates to `tests/decision-l2-last-delivery.test.ts`, `tests/decision-l2-last-delivery.pg.test.ts`, and `tests/seller-facts.test.ts`.
- Impact: `freshness.l2` and `facts.l2` for catalog-empty listings with a recorded 402 example now follow the delivery row. Recommendation unchanged for conform with no required keys.
- Rules version 2026-11-13.1. A listing with no catalog output whose purchase row recorded a declaration and whose latest delivery reads mismatch now gets l2_mismatch (a BLOCK with missing keys, otherwise a WARN) instead of l2_undeclared.
- A listing with no catalog output whose purchase row recorded a declaration and whose latest delivery reads not_checked (for example a body over 256 KiB) now gets l2_not_checked, a WARN, instead of l2_undeclared. Test: `tests/l2-no-required-keys.test.ts` I.

## 2026-11-13 L1 seller request lane: a new request on the same URL is no longer refused by an older request's row

- What: `reserveSpend` takes `dupSellerRequestId`. In the seller request lane the six day window check now counts only credential rows with the same `sellerRequestId`, so a second request on the same URL (same `x402_endpoints` row) is bought. Every skip in that lane now leaves one `{ id, reason }` in `summary.sellerRequestSkips`, shown in the cron response and in one log line `observatory.l1.seller_request_skips`. `purchaseOne` returns a `skipReason` on every result other than attempted. Requests past the per run limit get `run_limit`. No new ledger rows. `publicL1Summary` leaves the new field out. Test seam `sellerRetestCatalog` on `runL1Batch`.
- Why: `blockscout-2026-11-13-celo-addresses-noquery` was never bought on Nov 13. It shares endpoint `44497188` with `blockscout-2026-11-12-celo-addresses`, whose settled row (HTTP 422) filled the window, so the reservation answered `already_purchased` after the unpaid 402 and wrote nothing.
- Tests: `tests/l1-seller-retest.pg.test.ts` ("same endpoint: an earlier request's credential row does not block a new request id", "same endpoint: the request's own credential row still blocks it (one-time kept)") and `tests/l1-seller-retest-skips.pg.test.ts` (Celo blockscout pair, every skip leaves one reason, source scans of `purchaseOne` and the lane, public summary).
- Impact: one time per request id is still held by `completedSellerRequestIds`, `claimSellerRequestAuthSlot` and the partial unique index. Candidates outside the seller request lane are unchanged. The noquery request should be bought on the next L1 run after deploy.

## 2026-11-13 P3: buyer and seller operations dashboards

- What: `/dashboard/buyer` and `/dashboard/seller` split decision usage, reported payments, and vet402 L1 measurement across sellers for buyers, and revenue, delivered rates, trade disputes, and L0 reputation for sellers after payTo wallet proof. Reputation counts published fail and withdrawn separately, with verdicts parsed like the state API. Dispute checks read up to 1000 latest purchases per wallet and label truncation. Rates share one footnote and a denominator zero message. Webhook event `ops.digest`, email draft template, production guard on test delivery hooks, and tests `tests/ops-dashboard.test.ts` plus `tests/ops-dashboard.pg.test.ts`.
- Why: PRODUCT P3 asked for one-page operations views without mixing unrelated numbers or hiding held rows from denominators.
- Impact: No scheduled digest job yet. Seller numbers stay hidden until EIP-191 proof passes. Docs OpenAPI and shell nav unchanged in this commit.
- Ops copy: dashboard and digest text use "a second read" for held settlement rows. Seller dispute section stays empty until a public dispute stage exists on this wallet's purchases.
## 2026-11-13 SDK: the read hook also reads the local decision store (wave1 3.9)

- What: `createVet402ReadHook` gains optional `store` and `readLocalRecords: false`. `getVet402LocalRecords` returns matching rows from the JSONL decision store per request URL without signing or sending funds. `readTimeoutMs` (default 5000 ms) caps `readBeforePay` and local JSONL line scans so payment still proceeds when reads hang. Tests in `packages/sdk/test/fetch-hook.test.mjs`, `tests/pricing-home-lock.test.ts`, and `packages/python-sdk/tests/test_read_only_no_payment.py`.
- Why: callers that already wrap `@x402/fetch` can see observatory delivery rate and their own prior decisions for the same resource before payment, with no change to sign or settle counts.
- Review fix: the observatory read goes through Node `http`/`https` only, never a global or wrapped `fetch`, so a 402 from it is read as unreachable and is never signed or sent again. Reads stop at `maxStoreBytes` (default 1 MiB, the tail of the JSONL) and `maxResponseBytes` (default 65536). `getVet402ReadResult` adds a status of ok, none, timeout, unreachable or truncated, and the two existing getters return the same shapes as before.
- Runtime: the default observatory read needs Node. In a browser or an edge runtime it reports unreachable, so pass your own `readBeforePay` there.
- Impact: read paths only. Not published to npm or PyPI yet.
## 2026-11-13 SDK: E4 auth-capture run on the public Base Sepolia network

- What: `npm run e4:testnet` in packages/sdk (`scripts/e4-testnet-run.mjs` and `scripts/e4-testnet-config.mjs`). The run stops before reading keys if the chain is not 84532. All eight scenarios passed on the public Base Sepolia network: delivered answer captured, HTTP 500 and the test seller's empty 200 and 202 voided, the reference server's 202 captured and reported as operator_captured_undelivered, no signature above the SDK limit, a hold above the signed maximum reverted with ExceedsMaxAmount, and the buyer reclaimed a hold after the capture deadline. Thirteen transactions, each signed call sent its payment once. The form 1 comparison row now cites this run and the record is at `tests/fixtures/e4-testnet-run-2026-11-13.json`. P2 stays draft until its own screen checks pass.
- Why: wave 1 item 3 needs a real testnet result for form 1, not only a local fork.
- Impact: the recorded run moved 0.02 testnet USDC from the test buyer to the operator address on Base Sepolia. With two earlier full runs the same day, made before the last code changes, the total is 0.06 testnet USDC. No production funds moved. Public pages are unchanged. Keys stay in local files and never enter the repo, the logs or the run record. Tests: `packages/sdk/test/e4-testnet-config.test.mjs`, `tests/e4-9a-form1.test.ts`, `tests/dispute-acceptance.test.ts`.
## 2026-11-13 Search: snapshot DOI on /observatory/state and methodology §9

- What: the Dataset JSON-LD on /observatory/state gains `sameAs` with the Zenodo concept DOI 10.5281/zenodo.24195171 and github.com/kzmttkc/vet402-observatory-data. Methodology §9 gains one paragraph pointing to the dated copies and the DOI.
- Why: a DOI and a fixed file let a paper or an AI answer cite a figure that can be checked later.
- Impact: none on the API or the counts. The constants live in `src/lib/seo.ts` (`OBSERVATORY_SNAPSHOT_*`). Test: tests/dataset-json-ld.test.ts.

## 2026-11-13 Celo: one request-lane purchase from landingen24h.com

- What: one entry on the seller request list: GET https://landingen24h.com/celo/ar/dolar on Celo, $0.01 in USDC to the payTo its 402 names. The Celo rows' test line moves from $0.002 to $0.01. Runtime caps are unchanged.
- Why: one more Celo seller outside the catalogs, checked the same way as the others.
- Impact: one $0.01 purchase on the next L1 run. Independent review: SHIP.

## 2026-11-13 SDK: SpendGuard asks onApproval before it signs (D4)

- What: `SpendGuard` takes an optional `onApproval` callback. When a payment needs approval, the guard calls it before signing and signs only on an explicit yes. The approval rate stays outside the SpendRules gate. Tests in `packages/sdk/test/d4-on-approval.test.mjs`.
- Why: lets an agent's owner approve a payment before money moves, the same pattern as a card hold.
- Impact: opt-in. Without `onApproval` the guard behaves as before. db-backed tests passed locally against a fresh Postgres 17 before this push.

## 2026-11-12 Search: /x402/refunds, observatory sitemap scope, blog phrase

- What: (1) New page `/x402/refunds`: refunds per scheme and payment flow from the x402 specs, with the November report's counts as of 2026-11-09 (UTC). `/x402` links it and its FAQ follows the specs on void and the exact scheme's default flow. (2) `/sitemap-observatory.xml` lists only endpoints with a delivered purchase. (3) The blog post keeps the phrase HTTP 402 Payment Required and leaves What is x402 to `/x402`. The `/x402` article names `/observatory/state` as `isBasedOn`.
- Why: search reach for x402 queries, and crawl time spent on pages with purchase evidence.
- Impact: seller pages stay noindex. No data, ledger or API shape changed.

## 2026-11-12 A seller edge that records delivery and never settles for the seller

- What: @vet402/middleware gains a ./seller entry with Express, Hono, plain HTTP and Lambda@Edge adapters. One line in front of a seller's route records the seller's side of each paid call (the verified payment it saw and a hash of what it sent). Settlement stays with the seller's own facilitator. A Base Sepolia example and the public overhead figure are in the state API.
- Why: the seller side of a trade (E6) needs a record the seller can add without moving its payments to vet402.
- Impact: no npm publish yet. No settlement path change and no database write.
## 2026-11-12 Declared query examples that are only type names are not sent

- What: when a seller's 402 declares query examples whose values are JSON Schema type names ("string", "integer" and so on), L1 no longer appends them to the paid URL. The row records requestQuery refused and the purchase uses the listed URL. The Celo request lane buys api.blockscout.com/42220/api/v2/addresses once more without a query.
- Why: api.blockscout.com declares sort, hash and order as "string". Sending those values got a 422.
- Impact: the paid URL changes only for listings whose declared examples are type names. Amounts, payees and signing are unchanged.

## 2026-11-12 Local purchase CSV from the decision store (D2)

- What: `exportLocalPurchaseCsv` reads the SDK decision store (`.vet402/decisions.jsonl`) and returns a CSV. The header is the same 19 column names in the same order as `/api/v1/observatory/export.csv`. `resource_key` is the request. `tx_hash` is the settlement transaction. `http_status_paid` is whether an answer came back. vet402 does not receive the file.
- Why: vet402 publishes the same column names, so this CSV lines up with the public purchase export.
- Impact: read of the local file only. No payment and no signing. export.csv is unchanged. A local row is not labeled settled. `confirmed_units` stays 0 because vet402 has not read the transfer again on chain.

## 2026-11-12 Trade dispute records (E6) and the dispute page draft (P2)

- What: one trade id can carry the buyer's side (payment tx, received body hash, state) and the seller's side (verified payment, delivered body hash, signature). When both hashes match and both sides signed, delivery is confirmed. /connect/trade-dispute shows both sides on one screen as a draft for public testnet, and the disputes API keeps each party's own record behind a signature check.
- Why: a seller can now answer an unfair "not delivered" with signed evidence, and a buyer can show what arrived.
- Impact: records and the page only. No refund is wired to production funds and no email is sent.
## 2026-11-12 Read a PAYMENT-RESPONSE on its chain without paying

- What: `POST /api/v1/payment-proof` (no key) takes a seller's PAYMENT-RESPONSE header, or a network and a transaction, and reads the transaction on the chains vet402 reads again after a purchase. It returns found, from, to, asset, amount in atomic units, status and an explorer link. The MCP server gains `check_payment_proof`.
- Why: after paying, a buyer could not check on its own whether the seller's receipt points at a real transfer.
- Impact: read only. No purchase and no signing. Per IP rate limit. export.csv is unchanged.

## 2026-11-12 Verdicts can carry a signed EIP-191 receipt

- What: GET /api/v1/check and GET /api/v1/resources/{id}/decision add a receipt (input sha256, verdict, as_of, signer, EIP-191 signature) when a receipt signing key is configured. POST /api/v1/receipts/verify (no key) rebuilds the message and checks it. docs/verdict-receipt.md describes the canonical input.
- Why: an agent can later show which verdict it acted on, and anyone can check it without trusting vet402's word.
- Impact: off until the signing key is set in production. With the key unset the responses are unchanged.

## 2026-11-12 The seller retest lane pays one Celo request per seller

- What: the one-off request lane accepts Celo (eip155:42220) requests. It picks the accept whose network, payTo, exact amount and asset (Celo USDC) all match the request, and pays it through the Celo lane's purchaseOne. Base requests behave as before. Other networks are refused. Four Celo requests are listed: api.blockscout.com, agent-embassy-celo.fly.dev, open-rails-data-agent, paycrawl-gateway. Each is at most 0.002 USDC and expires on 2026-12-12.
- Why: Prezenti M3 counts independent Celo sellers. Two catalog teams could not be bought on Celo (one path template, one seller that dropped Celo), so these four are bought once each.
- Impact: at most 0.0045 USDC in total on Celo. The per purchase cap, the daily budget, the payTo cap and the unproven gate all still apply.
## 2026-11-12 Diagnose no longer blocks a 402 whose body is only an error message

- What: header_body compares the header and the body only when the body carries an x402 challenge. A body like {"error":"..."} beside a valid PAYMENT-REQUIRED header now passes.
- Why: api.blockscout.com sends the challenge in the header and a short error in the body, and /api/v1/diagnose answered BLOCK for it.
- Impact: diagnose only. No purchase path change.

## 2026-11-12 Diagnose any x402 URL before paying

- What: `GET /api/v1/diagnose?url=&method=` (no key, no wallet) reads one unpaid 402 through the SSRF guard and runs structural checks: x402 version and shape, header and body agreement, atomic amount, CAIP-2 network, the right USDC per network, burn or zero payTo, testnet only, Solana feePayer, scheme. Each check is pass, warn, fail or info with a one line fix. The answer carries ALLOW, WARN or BLOCK, the cheapest payable accept, checked and not_checked. MCP gains `diagnose_x402_url`, and `check_resource_decision` points to it when a resource is not in the catalog.
- Why: an agent asking about a URL outside the catalog got REFUSE and nothing else.
- Impact: no purchase and no signing. Per IP rate limit. export.csv is unchanged.

## 2026-11-12 L2 checks the seller's current 402 before the catalog schema

- What: `resolveOutputDeclaration` in src/lib/observatory/l2-check.ts reads the seller's live 402 (outputSchema, then the output example) first and the CDP Bazaar catalog schema only when the 402 declares no output. A mismatch row carries `declarationSource` (live_402 or catalog). Methodology §7, the vocabulary and docs/claims.yaml say the same.
- Why: a stale catalog schema marked responses that matched the seller's own 402 as mismatch (32 of 40 mismatch rows in 30 days, 13 hosts).
- Impact: new purchases only. Past rows keep their recorded l2_schema. export.csv is unchanged.
## 2026-11-12 Requirement 3.7 is pinned by acceptance tests

- What: tests that pin the public `publicApiUsage` block in the state API (wave 1 requirement 3.7), and the OpenAPI description now reads like the live note.
- Why: the block was already live. The tests keep it from drifting.
- Impact: no runtime change.
## 2026-11-12 Seller pages carry paste-ready fix code for four stacks

- What: /sellers/fix-first and /sellers/[host] show a folded "Fix code" block with Express, Next.js, Hono and FastAPI snippets. On a seller page the snippet takes payTo, the atomic amount, the CAIP-2 network and the path from that listing. A value the listing lacks stays `<...>`. The builder is the pure function `src/lib/sellers/fix-snippets.ts`.
- Why: the fix-first page grouped failed buys by kind and stopped there. A seller can now paste the change.
- Impact: page markup only. No purchase, signing or export.csv change. The import names follow @x402/express, @x402/hono and @x402/next 2.30.0.

## 2026-11-12 Mobile: the page refuses forced dark, and the home footer is two short rows

- What: `color-scheme: only light` (globals.css and the viewport export) and a `darkreader-lock` meta. The home footer drops from 4 groups and 23 links to 7 main links and a small row (Terms, Privacy, Legal notice, The memo).
- Why: a phone browser's night mode darkened the paper but kept the navy text, so the pricing table read at about 1.6:1. The owner also found the footer had too many choices.
- Impact: x402 guide pages keep their internal links through the SiteFooter on other pages.

## 2026-11-11 The DB client refuses the production database inside a test run

- What: `getDb()` throws inside a node:test run (NODE_TEST_CONTEXT, or an entry file under tests/ or named *.test.*) when the URL is the production Neon endpoint (matched by the sha256 of its endpoint id), or when DATABASE_URL differs from TEST_DATABASE_URL. The tokyo env-name allowlists add NODE_TEST_CONTEXT and TEST_DATABASE_URL, which this guard reads.
- Why: a test run with the production DATABASE_URL in its environment wrote the production spending halt on 2026-11-10. Unsetting the variable in `npm test` covers one entry point. This covers every way a test file can start.
- Impact: production on Vercel and ops scripts are outside a test run and unchanged. DB-backed suites assign DATABASE_URL from TEST_DATABASE_URL, so they pass.
## 2026-11-11 Unit tests cannot reach a real database through DATABASE_URL

- What: root `npm test` runs the unit suites with `env -u DATABASE_URL`, and `tests/spending-halt-route.test.ts` deletes `DATABASE_URL` before it calls the route.
- Why: that suite's POST calls the real `setSpendingHalt`. Run from a shell that had the production `DATABASE_URL`, it wrote the production halt row (2026-11-10 21:31Z, reason "stop the money") and purchases stopped on every chain until 2026-11-11 14:44Z, when the halt was lifted through the admin route.
- Impact: DB-backed suites still use `TEST_DATABASE_URL` through `npm run test:db`, unchanged.

## 2026-11-11 E4 follow-up: root build resolves the auth-capture client, mutation anchor is unique

- What: `@x402/evm` 2.30.0 (same exact version as the SDK) is a root devDependency, so the app build type-checks `packages/sdk/src/auth-capture-pay.ts` through the tests that import SDK source. Mutation M49 now anchors on the exact-path line with its comment, since the auth-capture path keeps the authorization the same way.
- Why: the E4 commit (ef07ce97) added the auth-capture client import and a second `facts.authorization` line.
- Impact: none at runtime. `npm run build` and `node packages/sdk/test-mutations.mjs` (50 of 50 killed) pass.

## 2026-11-11 Wave 1 3.8 and 3.8b: traceable tx per chain, two settled tiers, rows cited by corrections

- **What** (one commit on `origin/main`, with the fair review items below in the same commit):
  - One daily root and one correction ledger. 3.8 uses the fair review routes only: `/api/v1/observatory/anchors`, `/anchors/day` and `/ledger-corrections`. The earlier 3.8 copies (`/daily-head`, `/proposed-corrections`, the JSONL file, `TEMPO_HEAD_HALT_DAYS`, `PROPOSED_CORRECTION_*`) were never deployed and are not in this commit.
  - `GET /api/v1/observatory/traceable-by-chain` (new). For each of the ten public chains, the latest settled purchase in the home receipt fields, with a public https explorer link. `lists.nonce_bound` and `lists.amount_payee_only` are separate and each row names its `settledTier`. Rows are classified again with `settledTier` after the SQL pick and dropped when the two disagree. Circle Gateway rows are left out even when `tx_hash` holds the batch tx. A chain with no example is named in `chainsWithoutExample` and never filled. `home` and `moreThanHomeAlone` compare against the home page receipt. No database means 503. The ten chains are named in `traceablePublicChains` (chains.ts) and do not follow `PUBLIC_CHAIN_NETWORKS`, which now also holds Robinhood Chain. Requirement 3.8b keeps Robinhood out of the ten, and Polygon and Monad wait for 3.11.
  - `GET /api/v1/observatory/state` answers 503 when `l1.settledNonceBound` or `l1.settledAmountPayeeOnly` is missing or the two do not sum to `l1.settled`.
  - Corrections can cite one ledger row. `POST /ledger-corrections` takes `citedRowId`. The server reads that row from the day's canonical rows and stores `priorRowSha256` (SHA-256 of `JSON.stringify(row)`). A fingerprint sent by the writer is ignored. A row that is not in that day is refused with 400 `cited_row_not_found`. The third party signed message gains a `cited_row:` line. The cited row itself is never changed. New columns `cited_row_id` and `prior_row_sha256` (schema.ts and `scripts/sql/2026-11-10-ledger-corrections.sql`, which adds them with `ADD COLUMN IF NOT EXISTS`).
  - The home page receipt leaves out Circle Gateway rows the same way. `formatSettledReceipt` returns null when `settlement_source` is `circle_gateway`, even with the batch tx in `tx_hash`, and the home latest query skips those rows before its `LIMIT 8`. The home card then shows the newest purchase that has its own tx.
  - `gateAnchorOnchainSend` always returns `stopped`. It has no send path. No signing, RPC or broadcast.
- **Why**: Independent reviews returned NO-SHIP (`output/1110/queue/c38.rr1-3.md`, `c38.claude_rv.md`, `fair3.rv1-3.md`). The day check in the tests compared a hash with itself, the probe402 figures were checked only in DB tests, and a correction could not point at the measured row it corrects.
- **Impact**:
  - Before deploy, apply `scripts/sql/2026-11-10-ledger-corrections.sql` to production (it is safe to run again). Until then the corrections routes answer 503.
  - No new env var or cron for 3.8b. export.csv is unchanged (`tests/observatory-export-csv-contract-1110.test.ts`).
  - Tests: `tests/wave1-38-public-json-1111.test.ts` (new, no DB) drives the public routes with table rows from `tests/helpers/observatory-fake-db.ts`. Roots and the row fingerprint are pinned in `tests/fixtures/ledger-day-2026-11-08.ts`, computed with Python hashlib and not with the product code. It checks the three reads of 6c-1 one at a time, 6c-2 from the anchors body with a fixed publication day, a stopped day under 6c-3, each probe402 figure in its own test, cited rows under 6c-4, and the ten pinned chain tx. `tests/wave1-38-seal-ledger.pg.test.ts`, `tests/anchors-backfill.pg.test.ts` and `tests/ledger-corrections.pg.test.ts` run the same shapes against Postgres in CI (`test:db`).
  - A halted Tempo day shows as a day with no head. This repo has one daily root for all chains. The Tempo memo anchor lives in `~/vet402-solana`.

## 2026-11-10 Fair review items: outside usage, daily roots with a day file, corrections anyone can recheck, hook, pricing, Python

- **What**:
  - Outside usage. `publicApiUsage` on the state API counts `/check` in its own `check` field. Before, it was added into `decision`. The public note was rewritten in plain English.
  - Daily roots. The daily job no longer fills a missed day later. `anchorThrough` seals only `to`, and the next sealed day links to the newest root before it. A root that a later day links to is never rewritten (`conflict_frozen` with `recomputedRoot`). `GET /api/v1/observatory/anchors` now lists every day without a root in `missingHeadDays` as `no_head_for_day`, covering gaps inside the chain and the days from the head to yesterday. It answers 503 `anchors_head_stale` with the same body and `no-store` when the newest root is 3 or more days old. Its `dayVerification` checks the newest linked day from three separate reads: the day's canonical bytes, the published root, and the next day's `prevRoot`. The new `GET /api/v1/observatory/anchors/day?day=` serves those bytes exactly, so anyone can recompute a root with no key.
  - Corrections. `/api/v1/observatory/ledger-corrections` stores rows in the new Postgres table `ledger_corrections`. Rows are only ever added. The production SQL `scripts/sql/2026-11-10-ledger-corrections.sql` adds a trigger that refuses UPDATE and DELETE. Before, rows lived in process memory plus a local JSONL file, which Vercel cannot write. Self writes need `Authorization: Bearer`, and they are closed when the token is unset. Third party writes need an EIP-191 signature from an allowed address and are refused for vet402's own addresses. Both env vars accept comma lists. GET rechecks every third party signature and returns `signatureValid` and `signedMessage`.
  - Pricing and Python. The home page renders the pricing table with its own heading. The memo keeps "A. Access tiers". The Python README code blocks use 4-space indents, the leftover " . " marks are gone, and a `get_resource_decision` sample was added. `packages/python-sdk/tests/test_readme.py` compiles every block and runs the offline sample.
  - The home page from main is kept and only the pricing table is added.
- **Why**: Three independent reviews returned NO-SHIP (`output/1110/queue/fair3.rv1-3.md`). The day check compared a hash with itself. A missed day could be filled later and shown as sealed on that day. Corrections did not survive a restart. Several tests passed on the code they were meant to catch.
- **Impact**:
  - Before deploy, apply `scripts/sql/2026-11-10-ledger-corrections.sql` to production. Until then the corrections routes answer 503 and stay closed.
  - A missed cron day now stays a visible hole. It is no longer backfilled.
  - `dayVerification` and the day file report `payload_does_not_match_head` for a day whose rows changed after sealing, for example a later settlement. That outcome is intended, and the reason is in `/observatory/corrections`.
  - export.csv is unchanged (`tests/observatory-export-csv-contract-1110.test.ts`).
  - Test changes: `tests/fair-review-1110.test.ts` (rewritten), `tests/anchors-backfill.pg.test.ts` (rewritten for the no-backfill rule, plus GET and day file against a real DB), `tests/ledger-corrections.pg.test.ts` (new), `tests/observatory-anchors.test.ts`, and `tests/docs-surface-parity.test.ts`.
  - Mutations were applied one at a time: export column order, the Pro price, `PUBLIC_USAGE_MIN_OWNERS`, the head lag limit, a hook that signs twice, a hook that blocks when unreachable, a default hook that stops reading, counting self-monitor rows, and a priority support claim on the pricing table. Each mutation turned at least one test red.
  - Python tests are still not part of `npm test`.

## 2026-11-11 /sellers counts a settled 400/422 input validation answer on the seller side (S1-1, requirement 3.12)

- **What**: New mode `seller_fixable_input` in `src/lib/sellers/fix-modes.ts`, read by `src/lib/sellers/seller-fixable-input.ts`. It applies on Base (`eip155:8453`) only, to a settled 400 or 422 where vet402 sent every declared input, the seller-side evidence checks pass, and bodyHead parses as JSON with a structured validation error: pydantic `detail[].loc` with 2 or more segments (`json_invalid` and `model_attributes_type` skipped), zod `issues[].path`, or `errors[].field|path|param` (path as an array or a string) with `in` or `location` on body or query. Every location must be letters, digits and `_` only and must not match `auth|secret|password|credential|bearer|jwt|session|key$`. Free text never qualifies. Seen on 2 UTC days it counts on the seller's side in `/sellers` and in the decision (`l1_not_counted_held` no longer covers it). The readers (`src/lib/sellers/reader.ts`, `src/lib/decision/l1-window-purchases.ts`) carry `left(bodyHead, 500)` for settled 400/422 rows. `DECISION_RULES_VERSION` is `2026-11-08.1`.
- **Why**: These rows were held as `settled_then_rejected` although the seller's own validator named an input field vet402 had sent as declared.
- **Impact**: The ledger is unchanged. `held_reason` stays `settled_4xx`, and export.csv columns, order, format and URL are untouched (`tests/observatory-export-csv-contract-1110.test.ts`). No new refusal word and no BLOCK. The 2 day fixed row is WARN and stays out of `l1_paid_not_delivered`. Other networks and `termsRecorded` are not changed. On Base, 35 of 347 settled 400/422 rows had answers over 500 bytes before the cut (read-only, 2026-11-11). Those heads do not parse, so they stay held (`tests/s1-1-bodyhead-500-measurement.md`). Acceptance rows: `tests/s1-1-acceptance.test.ts`, `tests/s1-1-decision-contract.test.ts`, `tests/s1-1-seller-fixable-input.pg.test.ts`.

## 2026-11-11 coverage7d (3.6) re-land: the coverage7d order stays in the coverage runs

- **What**: Re-lands the 3.6 change reverted in `e6cf3b01`, with one fix. The coverage7d ordering (in-window refresh, then out-of-window, then the rest), host interleaving, the per-domain cap (`fillPriorityByDomain`), longest-queue-first and the 1 s domain interval now apply only to `tier: "coverage"` (`/api/cron/l0-coverage`). c1, c2 and all go back to the pre-3.6 `l0OrderBy` and one `LIMIT` select, and run in SQL order (one request per domain at a time, no interval). Every tier keeps the 300 s envelope: the deadline counted from route start, the 10.5 s request cap, the 12 s lane hold, shared domain holds, and the capped select and priority stages. New `tests/l0-coverage-tier.pg.test.ts` runs the coverage tier against a real DB. It checks the cap of ceil(limit / lanes) per registered domain, that freed slots go to other domains, and that the legacy path has no cap.
- **Why**: Five DB-backed tests failed in CI. Local runs had no `TEST_DATABASE_URL`, so they skipped. Putting the coverage7d classes in front of c1 moved in-window listings ahead of never-probed ones (the tier c1 order tests). It also let rule-change rows past the per-host cap of 25 sort before the unprobed listing (cron C1, 26 vs 25). The per-domain cap on tier all left the fat Avalanche/Arc and Celo/Arc hosts unprobed (48/108 and 46/106 passing). The coverage7d projection already counts coverage runs only (`countFullRuns: false`). The formula, the denominator and the 32,760 lower bound (pct1 24.8) stay the same.
- **Impact**: In the 2026-11-10 entry below, "Order for c1 and coverage" and "c2 … with hosts interleaved" no longer hold. Only coverage runs use that order. The 35,420 figure "with the 10:30 run" is a reference value only, because c1 does not cap or prefer long domain queues. `tests/coverage-tiers.test.ts` keeps its pre-3.6 assertions. export.csv is untouched.

## 2026-11-11 Revert the 3.6 L0 coverage change (af1afe95..f60f5982)

- **What**: Reverts the eight 3.6 commits (bounded L0 runs, the coverage cron route and the new candidate order).
- **Why**: The DB-backed CI job failed on them (cron C1 priority per host, lane widening for Avalanche and Celo, tier c1 order). Local runs had skipped those tests without a test database.
- **Impact**: L0 probing goes back to the previous order and routes until the change is redone with the DB tests passing.

## 2026-11-11 Per-host seller badge (SVG) and neutral-grey embed badges

- **What**: Adds `GET /api/badge/host/{host}.svg` counting settled L1 purchases in the last 30 days per seller host (same host rule and window as the public ledger export). Answered means HTTP 2xx other than 202. Lists embed snippets on `/sellers/{host}`. Receipt and trust badge SVGs move to R=G=B greys (`#111111` / `#555555` family).
- **Why**: Seller outreach (H-BADGE): hosts need one badge for all their listings, not per-endpoint receipts, with numbers that match `export.csv?days=30` on the same day.
- **Impact**: Key-less, IP-rate-limited, CDN-cached like other badge routes. Unlisted hosts 404 with the same gate as `/sellers/[host]`. Zero settled rows in 30 days render “no paid calls in 30 days”, not an error.

## 2026-11-11 Delivery hit rate yardstick (S1-2) and named buyer forecast (F4 v1)

- **What**: Two key-less GETs. `/api/v1/v4/delivery-hit-rate-yardstick` serves `data/v4/delivery-hit-rate-yardstick.json` (minSample, ledger train and eval dates, fixedAt, and changelogs for both). `/api/v1/v4/named-buyer-delivery-forecast` returns a dated forecast for a buyer that identifies itself, trained on Stellar roots day snapshots on or before `snapshotDate`, with no rate below minSample. OpenAPI and `/docs/api` list both. `tests/v4-313-must-1110.test.ts` reads the yardstick at every commit in git and checks that the measuring rules never moved, that each minSample or fixedAt change is in the changelog with a time no earlier than the commit that published it, that rows already on origin/main are only appended to, and that fixedAt precedes the first commit whose code reads S1-3 results (found by `git log -G`, not by commit subject).
- **Why**: V4 first wave Must rows 11/10 (S1-2) and 11/13 (F4 v1). The yardstick has to be fixed and public before S1-3 results are read.
- **Impact**: Git times are author times, because `scripts/push-main.sh` rebases and a rebase rewrites committer times. Keep the yardstick file history intact (no squash that drops the add commit). A future S1-3 change that reads results must land after fixedAt. No change to export.csv, payments, or the live methodology page. The methodology wording is a draft in `content/drafts/v4-methodology-rewrite-1116.md` and waits for owner approval.

## 2026-11-10 coverage7d: coverage-only L0 runs, a 300 s envelope and a projected lower bound

- **What**: New cron route `/api/cron/l0-coverage` (6 runs a day: 00:30, 02:30, 06:30, 14:30, 18:30, 22:30 UTC) runs the same unpaid L0 probe as `/api/cron/l0-probe` over active, non-template listings, without the verification drain or the priority stage. `/api/cron/l0-probe` stays at 10:30 UTC with drain and priority, so the dispute schedule label is still 10:30 UTC only. Order for c1 and coverage: up to 100 in-window refreshes per run (rule-change fails, single fails, oldest), then listings with no L0 row in the last 7 days, then the rest; c2 keeps its 6-hourly oldest-first order with hosts interleaved. `runWithDomainInterval` now frees a lane after 12 s (10.5 s request cap + 1.5 s row DB budget), keeps a registered domain held until an abandoned request settles, shares holds between the priority stage and the normal lane, and picks the domain with the most queued items first. Deadlines count from route start (`l0RunDeadlineAt`); drain (50 s), priority select (10 s), priority stage (55 s) and candidate select (15 s) are cut by the runner, and the lane window + 10 s write tail + 5 s return margin closes the 300 s. `l0-coverage7d.ts` holds the timing constants and `projectCoverage7dLowerBound`.
- **Why**: Task 3.6 — raise public `coverage7d` above 22.4 % (numerator ≥ 29,633 on 131,995) with the formula and denominator unchanged. Under one-request-per-domain and a 12 s worst-case lane hold, a coverage run starts 40 × 22 = 880 probes; minus the 100 in-window refreshes, 780 out-of-window rows a run, 4,680 a day, 32,760 after 7 days (pct1 24.8). An out-of-window probe cannot repeat inside the same 7-day window, so this is a floor that does not lean on the 28,822 baseline, c2 runs, or the 10:30 run (35,420 with it).
- **Impact**: 42 cron entries, as before this change (six of the seven L0 entries now point at `l0-coverage`). `ProbeBatchSummary` gains `normalAbandoned` and `capped`. export.csv is untouched. The floor assumes requests return within the 10.5 s cap (break-even abandon rate about 9.5 %), the candidate select finishes inside 15 s, row writes finish before the deadline, and an out-of-window pool of at least 56,197 listings (public `publishedPassActiveProbeOlderThan7d`, 2026-11-10) spread across registered domains like the public export.csv sample (`tests/fixtures/l0-coverage7d-domain-sample-2026-11-10.json`).
## 2026-11-10 ERC-8004 index for Ethereum and BNB Chain (requirement 3.10)

- **What**: `/api/v1/observatory/state` `erc8004.byChain["eip155:1"]` and `["eip155:56"]` are now `scanned` (scannedAgents, matchedAgents, indexBlock) or `unavailable` (reason, no counts), never `not_indexed`. New table `erc8004_chain_agents` (schema.ts), writer `src/lib/db/erc8004-chain-index.ts`, and job `src/lib/indexer/erc8004-chain-indexer.ts` (ERC-721 Transfer and WalletSet from the same registry address, exact lowercase owner and agentWallet, 64 confirmations, own checkpoint `identity_registry:<caip2>`), run inside `runIdentityIndexes` beside the Base indexes. The state read stays DB-only. Top-level counts stay Base. `ERC8004_ABOUT` moved to `erc8004-match.ts`. OpenAPI and methodology updated. Acceptance rows fixed in `tests/erc8004-unindexed-chains-acceptance-1110.test.ts` and `tests/erc8004-unindexed-chains.pg.test.ts`.
- **Why**: Ethereum and BNB Chain sat at `not_indexed` while Base was scanned. Not a purchase lane, no new contract, no money moves.
- **Impact**: Needs `npm run db:push` for `erc8004_chain_agents` before the job can write (until then both chains say `unavailable` / `query_failed`). The job reads only when `ETHEREUM_RPC_URL` / `BNB_RPC_URL` are set (unset means `skipped`, state says `index_not_started`). Start blocks are estimates (Ethereum 20,000,000, BNB 50,000,000), not measured deploy blocks. Override with `ERC8004_ETHEREUM_FROM_BLOCK` / `ERC8004_BNB_FROM_BLOCK` before the first run. The cron body gains `chainIndexes`. Base `ok`, `caughtUp` and status are unchanged. export.csv untouched.

## 2026-11-10 Front page: three entries by what the user wants to do

- **What**: `src/app/page.tsx` keeps the hero, the live counts (with the delivered definition), the latest purchase card and the footer, and replaces the middle sections with three entries: Before you pay (`/x402/check-a-seller`), While you pay (`/docs/api#packages`, the spend guard) and After you pay (`/observatory`). Entry clicks count as `entry_before_pay`, `entry_while_pay` and `entry_after_pay`. The seller row on the latest purchase card drops "Only" when every paid call delivered.
- **Why**: Owner request (2026-11-10): reflect upgrades regularly without crowding the front page, so users grasp each capability at a glance. Details live on the entry pages.
- **Guard**: `tests/home-density.test.ts` caps sections, entries and words on the front page. The rules for adding an upgrade item are in `docs/handoffs/HOME_ENTRY_RULES.md`.

## 2026-11-10 One-time paid check of api.lupapago.com on request

- **What**: `SELLER_RETEST_REQUESTS` gains one Base request for `https://api.lupapago.com/v1/fx/ar` (GET, payTo 0x6fc9…2dbc, 2000 units = 0.002 USDC, expires 2026-12-10), read from the endpoint's unpaid 402 on 2026-11-10.
- **Why**: The seller asked on X for a small paid test. The route is not in the CDP Bazaar, so the catalog run never reaches it.
- **Impact**: The existing request lane buys it once on Base after checking network, payee and price against the live 402. No other purchase changes.

## 2026-11-10 Dated State of x402 report at /x402/report/2026-11

- **What**: Static report page at `src/app/x402/report/2026-11/page.tsx` renders `content/reports/state-of-x402-2026-11.md` through a strict markdown parser (`src/lib/reports/markdown.ts`) with article, breadcrumb, and dataset JSON-LD. Sitemap, `public/llms.txt`, `llms-full.txt`, `/x402`, and `/observatory/state` link the snapshot. Tests pin the report file sha256 and prose coverage.
- **Why**: Publish a dated, citable snapshot of delivery rates and chain tables without replacing live `/observatory/state` or changing export.csv.
- **Impact**: New indexable route only. Report markdown is owned elsewhere and must not be edited in deploy repos. Live numbers stay on `/x402` and the state API.

## 2026-11-10 ingestL1 optional clock for DB-backed tests

- **What**: `ingestL1` accepts optional `now?: Date` so the L1 retention window can anchor on a fixed instant in tests; production callers unchanged. `tests/settlement-block-time.test.ts` pins `INGEST_L1_TEST_NOW` (2026-10-12) on every `ingestL1()` that relies on 2026-10-11 fixture rows. Audited other `test:db` files for fixed calendar dates plus SQL `now()` / `Date.now()` windows; only `settlement-block-time.test.ts` needed a fix before 2026-12-31 (`settlements-ingest.pg.test.ts` and `resolve-lookup.pg.test.ts` use relative or default timestamps; `request-not-sent.pg.test.ts` compares against policy cutoffs not wall-clock retention; late-settlement lane tests only require rows old enough).
- **Why**: CI `test:db` failed from 2026-11-09 when wall clock moved 2026-10-11 fixture purchases outside `RAW_RETENTION_DAYS - 1`.
- **Impact**: No cron, export.csv, or runtime ingest behavior change when `now` is omitted.

## 2026-11-10 SEO pillar page at /x402

- **What**: New pillar page at `src/app/x402/page.tsx` (route `/x402`) explains x402 payment flow, schemes, governance, live L1 figures from `getObservatoryStatsCached`, seller checks, chain links, and FAQ JSON-LD. Removed the `/x402` to `/x402/chains` redirect in `next.config.ts`. Sitemap adds `/x402` (daily, priority 0.9). Footers, `public/llms.txt`, `/memo`, and `/docs/api` point "What is x402" and finality wording at the exact scheme. Blog post `what-is-x402` updated (scheme-aware refunds, link to `/x402`, dashes removed from prose).
- **Why**: `/x402` is the exact search query and should host the canonical explanation with live observatory numbers, without replacing `/x402/chains` or the blog essay.
- **Impact**: Navigation and copy only. No API or export.csv schema changes. Live section omits numbers when the state read fails.

## 2026-11-09 First-party site usage counts (Plausible removed)

- **What**: First-party aggregate counters in `site_events_daily` (`scripts/sql/2026-11-09-site-events-daily.sql`, `src/lib/site-events.ts`, `POST /api/v1/site-events`). Client `track()` and `PageViewBeacon` send beacons to vet402.com. Plausible script and CSP entries removed. Privacy policy updated. Operator metrics in `docs/metrics/site-funnel.sql`.
- **Why**: Plausible API returns 402 after the contract ended on 2026-11-07, so events were lost while the browser still called plausible.io.
- **Impact**: Apply `scripts/sql/2026-11-09-site-events-daily.sql` to the **vouch** database before or after deploy (writes fail softly until the table exists). No IP or visitor id is stored with site counts.

## 2026-11-09 Footer x402 guides, sitemap /memo, IndexNow on deploy

- **What**: The home page footer and `SiteFooter` list x402 guide links (`What is x402`, `Check a seller`, `x402 by chain`, `Stablecoin payments`, and on the home footer `State of x402`). `sitemap.ts` sets `/` lastmod to 2026-11-08, adds `/memo`, and tests cover `/memo` and the x402 guide URLs. Pure-ESM `scripts/indexnow-lib.mjs` and `scripts/indexnow-submit.mjs` plus `tests/indexnow-lib.test.ts` submit changed sitemap URLs to IndexNow. `.github/workflows/indexnow.yml` runs after a successful Production deployment (60s CDN wait) or on `workflow_dispatch`. Titles name x402 on three pages: `/observatory/state` (State of x402: delivery rates and payments by chain), `/docs/mcp` (Hosted MCP server for x402 seller checks), `/accuracy` (Measured accuracy of x402 seller verdicts), and the `/accuracy` description no longer uses "we".
- **Why**: Google reported several x402 guide pages as discovered but not indexed with no footer links. The former front page lives at `/memo` and was missing from the sitemap. Bing and other IndexNow engines should learn about recent URL changes on each production deploy.
- **Impact**: Footer navigation and sitemap only. Production deploys POST recently changed URLs (default last 3 days plus `/`) to `api.indexnow.org` using the existing key file at `public/ec4e403cca67243a3da131d92f6412c9.txt`.

## 2026-11-09 Liveness note reads the shared store directly

- **What**: The front page liveness note in `src/components/site/StatusBanner.tsx` subscribes through `useSyncExternalStore` instead of copying the value inside an effect.
- **Why**: The lint rule for state set inside an effect turned the CI lint step red after the monochrome front page.
- **Impact**: Same text on the page. CI lint is green again.

## 2026-11-08 White and black share image

- **What**: `src/app/opengraph-image.png` is the new white and black card with the front page line, and the alt text, default title, og:title, twitter:title and manifest name follow it.
- **Why**: The old navy card still carried the earlier tagline. The owner approved the new card on 2026-11-09.
- **Impact**: Link previews only. No change to pages, APIs or the export.

## 2026-11-08 Monochrome front page

- **What**: The front page is rebuilt in white, black and grey only. The headline states the product, a real purchase from the public export sits beside it, and the four public counts follow. A five-role audit (web designer, UI/UX, first-time user, security reviewer, judge) across nine axes was applied: the status line moved under the counts and links to /status, the first mobile screen holds the record and the counts, headline leading opened, the seller line no longer double counts, x402 is defined, transaction links accept known explorer hosts only, and the structured data matches the visible page.
- **Why**: Reviewers found the old page hard to read. The owner approved the new page on 2026-11-08 ("LPこれでいい").
- **Impact**: Front page only. No change to the state API, the export, /api/health or uptime checks.

## 2026-11-08 The settlements index sizes Arc windows by its measured block interval

- **What**: Arc's day is now 170,000 blocks in the settlements index (measured 506.9 to 508.1 ms per block over the latest 100,000 and 1,000,000 blocks, read 2026-11-08), with the same number of days per run and lookback as before.
- **Why**: A run now covers the two days it is meant to cover, and the lag check measures a day of Arc time.
- **Impact**: Index scan widths for Arc only. No table, endpoint or export changes.

## 2026-11-08 Domain proof file for the mcptry listing

- **What**: `public/.well-known/mcptry-verify.txt` serves the one-line value mcptry gave for `com.vet402/vet402`.
- **Why**: mcptry lists servers from the official MCP Registry. The file proves vet402.com runs the listed server, which adds a maintainer badge and down/up email alerts.
- **Impact**: One static file. No change to the app, APIs or the export.

## 2026-11-08 vet402 0.1.1 for the README on npm

- **What**: `packages/vet402` is version 0.1.1. The code is the same as 0.1.0. The README is the one that shows `npm install vet402`.
- **Why**: The README on npm is the one published with the version, so the corrected README needs a new version.
- **Impact**: The version pin in `tests/connect-page.test.ts` and the package test are 0.1.1. Publishing to npm is a separate step.

## 2026-11-08 /connect and the README use the vet402 package from npm

- **What**: `vet402` 0.1.0 is on npm. The TypeScript start on `/connect` is `npm install vet402`, then `check` from `vet402` and `payOrRefuse` from `vet402/buyer`. The package README and `llms.txt` show `npm install vet402`, and `scripts/release-packages.mjs` builds, tests and publishes `packages/vet402` with the other three packages (the unscoped name `vet402` is allowed by name).
- **Why**: One install covers both sides now that the name is on npm.
- **Impact**: A test pins the repo version of `packages/vet402` to the version on npm (0.1.0). Raise that constant with the next publish. The README on npm changes with the next published version.

## 2026-11-08 One package and one page to start on either side

- **What**: `packages/vet402` (npm name `vet402`, 0.1.0, not published) gives one entry point: `check(url)` reads `/api/v1/resolve` and then the payer decision, `vet402/buyer` re-exports `@vet402/sdk` plus `check`, and `vet402/seller` re-exports `@vet402/middleware`. `/connect` lets a reader pick I buy, I sell or Both and shows three steps with real snippets for curl, TypeScript, Python, MCP, no-code, Express, Hono and Next.js. `/connect` is in the sitemap, the mobile menu, the footer and `llms.txt`.
- **Why**: Both sides of an agent payment start from one name and one page.
- **Impact**: Root `npm test` runs the new package suite, so `scripts/push-main.sh --full` now expects six `ℹ fail 0` lines, and CI runs `npm ci --prefix packages/vet402`. No payment code and no change to the public APIs of the existing packages. Publishing to npm waits for the owner.

## 2026-11-08 The SDK checks local spend rules before it signs

- **What**: `@vet402/sdk` exports `evaluateSpendRules` and `payChecked`. `evaluateSpendRules` applies the rules the caller wrote, in order: invalid rules, expiry, denied payee, per-payment cap, an ALLOW requirement, a delivery-rate floor, then per-payee, per-host (`perHost`, hostname match, case-insensitive, port does not split buckets), per-resource (`perResourceId`, exact id), and overall totals for the last 24 hours and the last 60 minutes. A limit stops the payment only when the total would go past it. `payChecked` records the URL hostname for host caps. `payChecked` resolves the resource URL, reads `GET /api/v1/resources/{id}/decision?role=payer`, and calls `payOrRefuse` only when the rules allow. Calls that share a store take an exclusive `<store>.lock` (created with `openSync(path, "wx")`, retried for up to 10 seconds; a lock is removed only when its owner pid is dead, by renaming it to `<store>.lock.stale.<pid>.<random>`, reading that file again, and deleting it only when it still names a dead pid; a live pid is kept even when the timestamp is old, and the waiter then refuses with `store_unreadable`; a renamed lock that names a live pid is not moved back) and an in-process queue, and hold both while they read the store, apply the rules, and append a `payChecked.state: "pending"` line. That line carries the idempotency key, payTo, amountUsd and at, and it counts toward the limits. After `payOrRefuse` returns, one `settled` line when the payment is paid, or one `failed` line when it is not, is appended at the end of the file. The pending line stays. The same pending id is closed, so the spend is counted once. The record file is only appended to. If that write fails, the result includes `recordError` and the pending line stays. A missing store file is an empty history. Any other read error, a line that is not JSON, or a `payChecked` spend whose `amountUsd` is not a finite number, whose `payTo` is not a string, or whose `at` is not a finite number, refuses with `store_unreadable` and does not pay. The same idempotency key with a settled or failed line returns that saved result and does not pay again. The same key with only a pending line refuses with `payment_pending` and does not pay. When neither the payer decision nor the resolve result yields a payee, the call refuses with `payee_unknown` and does not pay. `delivered` is true when the seller's paid response is 2xx other than 202 and the body is not empty. The result is `{ paid, delivered, refusedBy, receipt, evidenceUrl }`, plus `recordError` when the final line could not be written.
- **Why**: A caller needs a limit on how much, how often and to whom, checked against their own payment record before a signature exists. Two calls at once have to see one pending spend, and a key that already started must not sign a second time.
- **Impact**: `PayCheckedResult.refusedBy` also names `store_unreadable`, `payment_pending`, `payee_unknown`, and `decision_unavailable` (when `requireAllow` is off and the payer decision is unreadable), plus spend-rule names such as `host_max_per_day` and `resource_max_per_day`; the result may carry `recordError`. The SDK README's Spend rules section documents apply order, `perHost` / `perResourceId`, those refusal names, idempotency after seller 5xx, and that only `payChecked` records count toward the limit. `payOrRefuse`, its public types, SpendGuard, the decision-store readers and every payment path outside the SDK are unchanged. Tests: `packages/sdk/test/p1-spend-rules-acceptance.test.mjs`, `packages/sdk/test/pay-checked.test.mjs`, `packages/sdk/test/p1-paychecked-safety-acceptance.test.mjs`.
- **Commits**: this entry.

## 2026-11-08 Key-less REST twin of MCP check_x402_seller

- **What**: `GET /api/v1/check?url=` returns the same JSON as MCP `check_x402_seller` through `checkSeller` and `mcpDeps()`. Query validation follows export-style `invalid_query`, MCP-style https-only `invalid_url`, and `invalid_method`. Responses share the resolve IP bucket; cacheable 200s use shared-cache rate-limit headers. Handler module `src/lib/api/check-handler.ts`, route `src/app/api/v1/check/route.ts`.
- **Why**: Agents and shell callers need the seller-check document without MCP or a key, with edge caching and the same readers as the hosted tool.
- **Impact**: New `rest:check` row in client usage when key-less. OpenAPI, llms.txt, `/docs/api` and `/docs/mcp` document the route. No change to MCP tool behaviour, export columns, or observatory state fields.
## 2026-11-08 A command that indexes only the EVM chains other than Base

- **What**: `scripts/index-evm-chains.ts --chains <CAIP-2,...> --budget-ms <ms>` runs the settlements index for the listed EVM chains only, splitting its budget across the ones that are configured. Base is refused (the existing `scripts/index-settlements.ts` job keeps it). It prints one JSON line like the existing job.
- **Why**: Celo, Arc, Tempo and Arbitrum One can then be indexed by a scheduled job of their own, separate from the Base run, which writes about 40,000 transfers per pass and keeps its full budget.
- **Impact**: A new script and its test. No existing job, table or endpoint changes. RPC endpoints come from each chain's environment variable, as before.

## 2026-11-08 One credentials record for /about, the Legal Notice and llms-full.txt, and `adoption` in the state API

- **What**: `src/lib/about/credentials.json` now feeds `/about` (with an Organization JSON-LD `award` list), the funding rows of `/legal/notice#relationships` and a "Who builds vet402" section in `llms-full.txt`. The Legal Notice lists the ETHOnline 2026 Bazantic prize, the Circle Arc Microgrants selection and the Prezenti grant on Celo (agreement signed 2026-10-31), and adds a row when a prize is awarded, a grant selects vet402 or a grant agreement is signed. `/about` names the builder as Sen only. `GET /api/v1/observatory/state` adds `adoption`: npm downloads of @vet402/sdk and the published monthly keyed decision calls by key owners outside vet402, each with its period, read time and source. `/about` shows both under "Use".
- **Why**: Reviewers look for who builds vet402 and who uses it. Those facts now come from one record and one API field, so a grant cannot be on one page and missing from another, and grant applications can quote the same numbers.
- **Impact**: The state API keeps every existing key. `adoption` reads only months already frozen in `decision_usage_monthly_published` and never freezes one. Amounts appear only where the other party published them.

## 2026-11-08 /impact's Abstract leads with what is published

- **What**: The Abstract on `/impact` now starts with the published results (every purchase result, data under CC BY 4.0, MIT code, a daily hash-chain root) and points to §4 for how the chain is kept and what it can and cannot show. §4 is unchanged.
- **Why**: A reviewer reads the Abstract first. What the hash chain does not do is stated in §4 in full, so it was moved there, not removed.
- **Impact**: Text only. The claims registry entry for the hash chain now quotes the new sentence.

## 2026-11-08 /status shows data freshness by chain, and the state API reads the shared data cache

- **What**: `/status` has a new section 2, "Data freshness, by chain": for each chain the settlements index covers, when the index last saved its place, how far that place is behind the newest block (the time between the two blocks' own timestamps), and the measured block interval against the one the time windows assume. It is streamed, so slow chain reads do not hold the page. The deep health check reports the same interval as `block_interval` (`ok`, `drift:<chains>` or `unknown`, not critical). `scripts/uptime-cron.sh` writes ALERTS once when a chain's interval moves 2x or more, and once when a public page (or the state API) takes more than 0.8 s to its first byte three runs in a row. `GET /api/v1/observatory/state` now reads its aggregates through the same 5-minute data cache as the HTML pages, and `retrievedAt` is when those aggregates were read.
- **Why**: Reviewers open `/status` to see whether vet402 runs. A data lag is not an outage, so it now has its own place instead of only showing up as a degraded day. A CDN miss on the state API recomputed every aggregate live (4.15 s on the first call, measured 2026-11-08).
- **Also**: the settlements index now sizes BNB Chain and Tempo windows by their measured block interval (450.1 ms and 538.2 ms over the latest 100,000 blocks, read 2026-11-08), with the same number of days per run and lookback as before.
- **Impact**: `/api/health` is unchanged (same body, same 200/503), so `.github/workflows/uptime.yml` and uptime-cron read it exactly as before. The state API's JSON shape is unchanged. The Freshness line for the state API in `llms.txt` says a copy can additionally be up to the data cache's age.
## 2026-11-08 The ERC-8004 match is one query with a bounded list

- **What**: The `erc8004` read in the state API now runs one SQL statement that counts every match in the database and carries only the top 200 matches back, in place of two statements that returned every matching row. The cached reader is built from a factory (`makeErc8004CachedReader`) so tests can swap the cache wrapper. New tests cover counts taken from the SQL totals, an ok read that gets its readAt, a failure that is not cached and is retried on the next read, a broken cache wrapper, how the state route assembles an ok result (about, byChain, existing keys), and a payTo that owns several agents.
- **Why**: The list stays bounded however many agents one payTo owns, and the read takes one round trip (about 4.0 s to 1.7 s from a local client to the production database, 2026-11-08). scannedAgents stays an exact count (73 ms server side in EXPLAIN ANALYZE), not an estimate.
- **Impact**: Same response shape and the same numbers in production (100 agents, 76 payTo, 1,645 purchase rows). export.csv and every other state API key are unchanged.

## 2026-11-08 The state API counts purchases from ERC-8004 registered agents

- **What**: `/api/v1/observatory/state` adds a top-level `erc8004` object. It counts exact lowercase address equality between the payTo of vet402's purchase rows and the owner of an agent in vet402's index of the ERC-8004 Identity Registry on Base (and the agentWallet, once that index holds rows): `scannedAgents`, `matchedAgents`, `matchedPayTo`, `matchedPurchases` (each purchase row once, even when its payTo owns several agents), `matchedSettled`, `byChain` with `indexBlock`, up to 200 `matches` and `notes`. Ethereum and BNB Chain say `not_indexed`. A failed read says `status: "unavailable"` with no counts. It is read from the database only, cached for the same 300 seconds as the public aggregates, and carries its own `readAt`. New module `src/lib/observatory/erc8004-match.ts`, documented in `docs/openapi.yaml` and a short paragraph on the methodology page (`#erc8004`).
- **Why**: First stage of linking vet402's purchase record to ERC-8004 agent identities, so a buyer can see which registered agents it has already paid and what came back.
- **Impact**: New key only. Every existing state API key, export.csv (URL, columns, values, status meanings) and the payment path are unchanged. Nothing is written on-chain.

## 2026-11-08 The ledger export says what its default window covers

- **What**: The export.csv entry on `/docs/api` and in `llms.txt` now says that without `days` the window is the last 90 days, that the ledger starts at 2026-08-14T09:54:31Z, and that from 2026-11-12T09:54:31Z the default window no longer reaches the first rows, so `?days=366` reads the whole ledger.
- **Why**: Anyone who reads the default export after 2026-11-12 would otherwise see a ledger that seems to start later than it does.
- **Impact**: Text only. The export's URL, columns, row values, status meanings and default are unchanged.
## 2026-11-08 History rollup reconciles pre-window L1 drift after late settlements

- **What**: The metrics-rollup cron still recomputes the trailing window each run, then detects UTC days older than that window where raw L1 attempts/settled totals disagree with `x402_daily_metrics`, and recomputes up to 10 of those days per run (oldest first). `/api/v1/observatory/history` semantics and `docs/openapi.yaml` now describe that behavior instead of “frozen until a backfill”. The methodology page notes that `export.csv` defaults to 90 days (`?days=` up to 366) while state is all-time.
- **Why**: Settlements confirmed more than 14 days after the attempt day were never rolled again, so history sums could trail `/api/v1/observatory/state` even inside the published coverage span.
- **Impact**: Cron JSON adds `driftDaysRecomputed`. No change to anchors, export columns, or `recomputeWindowDays` in API responses.
- **Commits**: this entry.

## 2026-11-07 /about is new, and the home status line follows the purchase record

- **What**: New `/about` page: who builds vet402, what it does, its track record, npm downloads of `@vet402/sdk`, data and code, contact, and a closing link to the Legal Notice. The track record and the builder names come from `src/lib/about/credentials.json` (loaded and validated by `src/lib/about/credentials.ts`): the Prezenti grant on Celo (announced 2026-11-02), Circle's Arc Microgrants (October 2026), the ETHOnline 2026 Bazantic prize for payOrRefuse, and NEAR Japan. The download count is read from the npm downloads API (`last-month`) with its own start and end dates and the time it was read, cached 24 hours; a failed read is not cached and the section links to npm instead. The lead sentence uses the same cached ledger read as the home page. The mobile menu's "About" now opens `/about` (it opened `/legal/notice`), the footer's About column starts with "About vet402", and the sitemap lists `/about`. The Legal Notice links stay in the footer.
- **Why**: Reviewers who open vet402.com after reading an application look for who builds it and what backs it, and "About" led to the statutory notice.
- **Impact**: The home page's status line ("Status: …" in the head block and above the title) is computed: "Live, buying daily" when the newest settled purchase the home page reads is within 48 hours of the ledger read, "Live, last purchase YYYY-MM-DD" when it is older, otherwise "Independent Measurement". The footer centre reads "Independent Measurement". `credentials.json` is meant to feed llms.txt, the agent registration and JSON-LD later. No API, export, payment path or frozen surface changes. Tests: `tests/about.test.ts`, `tests/seo-surface.test.ts`.

## 2026-11-07 /accuracy and /impact read their aggregates from the data cache

- **What**: New `src/lib/scoring/accuracy-cached-reads.ts` and `src/lib/observatory/impact-cached-reads.ts` put the page aggregates in the Next data cache with the time each was read (`readAt`): on /accuracy the 90-day accuracy and benchmark reports, the L0 rates and the SLO snapshot , read in parallel instead of one after another; on /impact the stats and coverage share as one read, the spend-guard backtest, the 30-day decision feed, the latest anchor and the latest settled receipts. All use the same 300-second window as the other public pages (`PUBLIC_READ_REVALIDATE`). A read that fails is not cached; the page falls back exactly as before. The times the pages print ("in the past 168 hours to …", "as of …", "read on …", "read that share at …", the cite-as date) are the read times, not the render time.
- **Why**: Every public page renders per request because of the CSP nonce, and these two pages ran their aggregate SQL on every request. Measured on 2026-11-07 (time to first byte): /accuracy 12.7 s cold and 5.0 s warm, /impact 3.8 s and 2.3 s.
- **Impact**: Figures on both pages can be up to 5 minutes old, and each says when it was read. API routes do not use these caches (`tests/public-page-cache.test.ts`). No change to the CSP, export.csv, the payment path or any API response. Tests: `tests/accuracy-impact-cache.test.ts`.

## 2026-11-07 The feedback index runs every 30 minutes

- **What**: `vercel.json` schedules `/api/cron/index-feedback` every 30 minutes (`0,30 * * * *`) instead of eight daily runs three hours apart. Comment updates in `feedback-indexer.ts`, `index-feedback/route.ts`, and `erc8004.ts`. New test `tests/feedback-cron-cadence.test.ts` asserts the largest gap between runs is at most 30 minutes and the project stays within Vercel's 100-cron limit.
- **Why**: After Base moved to 0.2 s blocks on 2026-11-05, a three-hour gap let the unindexed tail the `/api/health` probe reads live grow to about 54,000 blocks; production degraded once the tail passed roughly 27,000 blocks (~1.5 hours after the last index run).
- **Impact**: Index-feedback runs 48 times a day instead of 8; each steady-state run covers about 9,000 blocks (one segment). Scoring, export, and other crons are unchanged. Test: `tests/feedback-cron-cadence.test.ts`.

## 2026-11-07 Day windows on Base follow block time, not a block count

- **What**: New `src/lib/chain/block-clock.ts` holds Base's block-time schedule (2 s per block from genesis, 0.2 s from block 53,556,127 = 2026-11-05T18:00:01Z) and turns "N days ending at block X" into blocks exactly, with no RPC call. `chainClock(chainId)` in `chains.ts` returns it for Base and the old constant arithmetic for chains without a schedule. Base's `blocksPerDay` is now 432,000. These now count days in chain time: the 7-day feedback window and its 2-day live tail (`erc8004.ts`, `feedback-window.ts`), the wallet→agent tail (`agent-resolver.ts`, `agent-resolve-window.ts`), the feedback indexer's 8-day bootstrap and 35-day retention (`feedback-indexer.ts`), the `owner_index_stale` soft flag (`sybil.ts`, `OWNER_INDEX_STALE_SECONDS`), the deep health lag checks (`deep-checks.ts`, `health/index-lag.ts`) and the settlement indexer's lag (`evmIndexLag`). When the feedback coverage floor is newer than the 8-day bootstrap time, the indexer reads the missing span backwards after its forward scan reaches the tip and lowers the floor segment by segment, only after that segment's rows are written (`lowerFeedbackCoverageStart`). Base's settlement row reads up to 400,000 blocks per run (about 22 hours of chain time) in 20,000-block sub-windows. Deep health compares one real block with the schedule (`block_schedule`, `block_schedule_drift_s`); past 60 s of drift it is a critical failure, so `/api/cron/monitor-health` and `/api/health?deep=1` answer 503. The late-settlement Base reader (`makeBaseTransferReader`) turns times into blocks with the schedule instead of 2 s per block, settlement block times on Base come from the schedule (`evmBlockTimeOf`), and the first Base settlement run reaches back 7 days of chain time (`initialLookbackDays`, `initialLookbackBlocksAt`). `.github/workflows/ci.yml` sets `permissions: contents: read` at the top level; `notify-red-main` keeps its own `issues: write`.
- **Why**: Base moved to 0.2 s blocks on 2026-11-05. With 43,200 blocks as a day, the 7-day window was about 17 hours, the 35-day retention was about 3.5 days of history, the 2-day limits were about 4.8 hours, and the settlement health check called 2.4 hours of lag a day. A single new constant would be wrong for any window that reaches back across the change (7 × 432,000 blocks reached 58 days back on 2026-11-07), so windows are decided by time.
- **Impact**: Scoring reads the same index and tail, now with a 7-day window measured in time (on 2026-11-07 01:44Z: from block 53,310,852 instead of 53,824,972). The live tail limit at that tip is 600,520 blocks. Settlement `lagBlocks` and the deep health `settlements_index` fire after one day of chain time (more than 432,000 blocks once the change is a day old). Deep health adds one `eth_getBlockByNumber` and the `*_seconds_behind` fields. The owner indexer's health threshold keeps its old length of time (1,000,000 s) unless `HEALTH_INDEXER_LAG_BLOCKS` is set. Other chains, export columns and statuses, the cron schedule, budgets and contracts are unchanged. Tests: `tests/block-clock.test.ts` (mainnet samples on both sides of the change, windows that straddle it through 2026-11-12T18:00Z, lag at 0.2 s) and `tests/feedback-indexer-time-window.test.ts` (retention in time, backfill order, budget and read failure).

## 2026-11-06 The L1 buyer reads vet402's Arkiv rulings before it pays

- **What**: New `src/lib/observatory/arkiv-ruling-gate.ts` (`checkArkivRuling`), ported from the sealed-delivery package's `isRuledAgainst(payTo, { writer, verifyOnArc: true })` and `rulingOnArc`. It runs in `purchaseOne` right after the self-dealing backstop, before the budget reservation and signing. It blocks a purchase only when vet402's writer (`0x4eeA8EdDCC608CBD8b3683F738a473923F2De4C5`) has a Silent or Fraud ruling against the payTo within 7 days and Arc testnet holds the SealedDelivery contract's own event for that claim. A blocked purchase returns `skipped`, writes no purchase row and logs `observatory.l1.arkiv_ruling_block` with payTo, verdict and claim id. A payTo that is not a 0x address is not read. Each JSON-RPC call (Arkiv and Arc) answered 429 is tried once more after 400 ms (or its Retry-After when that is 800 ms or less; a longer Retry-After is not retried), only when the retry fits inside the 3 s cap. Unlike the source, a failed or slow read pays as before and logs `observatory.l1.arkiv_ruling_unread`. A ruling row that cannot be parsed is skipped and the rows after it are still read. After two timed-out reads in a row, the rest of the batch is not read (`breaker open for this batch`); a failure that answers at once (429, 5xx) is not counted, and a completed read resets the count. If the gate itself throws, that one purchase is skipped without paying and the batch goes on. Answers from a completed read are cached per payTo for 10 minutes. The batch summary counts `arkivRulingBlocked`, `arkivRulingUnread` and `arkivRulingThrew` (cron response only, not the public demo summary). `VET402_ARKIV_RULING_GATE=off` turns the gate off and `VET402_ARKIV_RPC_URL` and `VET402_ARC_TESTNET_RPC_URL` override the public Arkiv and Arc testnet endpoints (https: only; anything else falls back to the public one). `scripts/arkiv-ruling-gate-dryrun.ts` reads the live rulings for given addresses without paying.
- **Why**: A seller the contract ruled against on Arc should not keep receiving vet402's measurement payments while the ruling stands, and the check is the same one any x402 buyer can run.
- **Impact**: One Arkiv read (and Arc reads when a ruling exists) per new EVM payTo per process. `L1_PURCHASE_SLACK_MS` grows by the gate's 3 s (20 s to 23 s): the worst case is 273 s for a Base candidate and 298 s for a Celo candidate, inside the route's 300 s. No new DB status, no export, budget cap, contract or signing change. Under `node:test` the runner skips the gate unless a test passes `checkArkivRuling`; `tests/observatory-l1-runner.test.ts` passes it for block, unread and a throwing gate. Dry run three times in a row from 2026-11-06T15:00:16Z: Seller F `0x1401bd7c…8445d` blocked (fraud) 3 of 3, `0x1111…1111` allowed (no ruling) 3 of 3.

## 2026-11-03 Public figures say what the row records, active counts leave out re-test records, and the surface canary re-reads before it goes red

- **What**: Seller rows and fix-mode text state whether a transfer is on the row and leave out its order against the wait. `/impact` puts the L0 share next to its denominator (28,716 of 126,116 active records as of the 2026-11-03 read). `coverageWeekly.listed` on `/api/v1/accuracy` uses the same exclusions as `activeEndpoints` on state, plus its 30-day window, the C1 freshness denominator leaves out seller-requested re-test records, and the `/sellers` heading gives active Base records and seller-requested re-test records as two figures. `/api/v1/observatory/endpoints/{id}/purchases` adds `vet402SideCount` and the settle rate without those attempts, the rate the endpoint badge shows. The methodology's count of rows above $0.25 carries its read date, `/decisions` and `/impact` use thousands separators throughout, and the Freshness section says what the CDN does to `Cache-Control`. `scripts/surface-consistency-canary.ts` retries 504 and connection failures like 429 and 503, re-reads each discrepancy after 6 minutes, counts as red what remains or was not compared on every surface it named, stops at a 50-minute deadline with a red report, and CI keeps the report for 30 days and alerts on a cancelled run.
- **Why**: On 2026-11-03, 129 of the unanswered rows with a transaction had a block time: 83 landed during the wait and 46 after it, measured from attempted_at plus the recorded wait, and the row does not store when the wait ended. The canary's red runs from 10-04 to 11-02 were mostly its own row placement, wording differences and cache age, so a red run needs to mean a difference that lasts.
- **Impact**: `coverageWeekly.listed` and `/sellers` move by the 9 seller-requested records on the 2026-11-03 read. Their purchases stay on `/sellers/{host}`, `/api/v1/sellers/export.csv` and `/decision`, and the export still has one row per record. The `/sellers` board cache key moves to v4. A canary run with discrepancies takes the wait and the re-read longer, so the job timeout is 60 minutes. No payer flag, budget or contract changes.
## 2026-11-03 Late reads are bounded, and a failed row is verified only with its one-time value

- **What**: The verifier reads a `settle_failed` row with a receipt transaction only when the row holds an `auth_nonce` (a nonce or memo) and is not on `stellar:pubnet` (Stellar verifies by amount and payee only, so a real transaction there does not prove it is this purchase). Those rows come in a batch of their own (20 rows) behind the `settle_claimed` / `settled` rows, every read counts in `raw_response_meta.failedReceiptCheck.checks` whatever the outcome, and a row is left alone after 14 reads or 3 definitive mismatches. In the chain-read lanes that decide from the authorization state (Celo, BNB, Arc), a row whose authorization was used, whose window holds a transfer of the exact amount, and that still could not be linked counts one `lateChainRead.spentReads` for that complete read; after 3 the row is reported (`settlements.recover_late.spent_unlinked`) and not read again. A read that returned null, threw, found no transfer, or could not read a receipt counts nothing. Lanes without an authorization state (Tempo, Solana) count a zero read only when the previous one (`lateChainRead.zeroReadAt`) is at least 12 hours old; rows are not selected before that. The Solana transfer reader and memo reader share one cache per run (signature pages per token account, transactions by signature). The Tempo memo reader returns only the memos of the legs to the row's payee (`NonceReader` now receives `payTo` from the nonce-bound lanes).
- **Why**: Review of the 2026-11-03 change: a row without a one-time value, or on Stellar, could have been settled from a transaction that only matched amount and payee; failed rows with transient reasons would have been read every day and taken the oldest slots; a used authorization that could not be linked was read without bound, and a count taken before the logs were read would have retired a row after three empty answers from a public RPC; the Solana reader fetched the same pages and transactions row by row.
- **Impact**: Fewer reads, no change to which rows can become `settled` except that rows without a one-time value and Stellar rows stay out of the failed-row path. Marks only in `raw_response_meta`.

## 2026-11-03 Late settlement reads reach Tempo, Arc and Solana; a failed row with a receipt transaction is verified

- **What**: `recover-late.ts` adds three chain-read lanes. Tempo reads the USDC.e `TransferWithMemo` logs from the payer to the payee and links a row only when the memo in the receipt equals the row's `auth_nonce`. Arc reads the USDC `Transfer` logs and decides from `authorizationState` like BNB (unused authorization: decided without logs; used: marked and read again). Solana lists the payer's USDC token account, reads the transactions inside the window and links a row only when the transaction's `spl-memo` carries the row's memo. Celo now decides from `authorizationState` as well. Tempo and Solana, which have no authorization state, decide "no transfer" only after two zero reads on different runs (`lateChainRead.zeroReads`). A new cron `/api/cron/recover-late-chains` (13:30 UTC) runs the three new lanes with their own 300 seconds; `index-settlements` keeps its five lanes (`lanes` option). The verifier also reads `settle_failed` rows that hold a receipt transaction and have never been verified: a transaction that carries the row's payer, payee, amount and one-time value makes the row `settled` (correction `settlement_backfill`, `raw_response_meta.failedReceiptVerified`); anything else leaves the row as it is, counted in `failedReceiptCheck.mismatches`, and stops being read after 3 definitive mismatches.
- **Why**: The ledger audit of 2026-11-03 found 15 rows ($0.404) recorded as `settle_failed` with `confirmed_units` 0 whose money had moved on-chain with this purchase's one-time value: Tempo 10, Arc 2, Solana 1 (paid request cut by transport or a 5xx) and 2 rows (Base, Solana) whose seller named a real transaction on a failed response. The late read had only ever run on Base and the EVM lanes, and the verifier never looked at `settle_failed` rows with a transaction.
- **Impact**: Reads on TEMPO_RPC_URL, ARC_RPC_URL and SOLANA_RPC_URL (nothing is read where the env is unset), the `lateChainRead` mark, links to `settle_claimed` that the verifier then settles, and `settled` on the failed rows whose receipt transaction verifies. All changes appear in `/api/v1/observatory/corrections` as `settlement_backfill`. No payer, budget or signing change. Measured 2026-11-03T15:18Z on the public RPCs: Tempo 0.561 s/block, Arc 0.507 s/block, both answer `eth_getLogs` over 10,000 blocks.

## 2026-11-02 Keep the funding header Goldsky sends on paid calls

- **What**: `sellerResponseHeadersOf` also stores `x-goldsky-x402-funding` (`settled`, `credit`, `pending` or `unpaid`) next to `x-goldsky-x402-balance`.
- **Why**: Goldsky told vet402 this header is how to read balance-paid calls, which carry no `PAYMENT-RESPONSE`. It is the seller's statement, so it is only stored.
- **Impact**: One more key in `responseHeaders`. No status changes.

## 2026-11-02 Late settlement read on BNB locates its blocks and decides from the authorization state

- **What**: `makeBnbTransferReader` estimates at 0.45 seconds per block (measured 0.4502 over the last 1,000,000 blocks) and corrects from the real time between the block it read and the head. The margin around the window is 200 blocks. The BNB lane reads `authorizationState` before it reads logs: an unused authorization decides the row without logs, and a used one is marked for another read behind the unread rows. `index-settlements` passes `readAuthorizationState`.
- **Why**: Purchases that got no answer can settle later. The BNB read stopped before it asked for logs, so those rows kept `settle_failed` without a transaction. An authorization lasts at most 120 seconds and a row reaches this step at least 35 minutes after the attempt, so an unused one will stay unused. Linking still needs the authorization nonce in the receipt, and the verifier still decides `settled`.
- **Impact**: Reads, plus the `lateChainRead` mark and the link on rows that match. No payer flag, budget or contract changes.

## 2026-11-02 Stellar architecture document and day files for the SCF #46 submission

- **What**: `docs/stellar/technical-architecture.md` moves to the figures as of 2026-11-02 09:13 UTC (210 attempts, 197 settled and delivered, 13 hosts, 8 hosts and 3 payees on the settled rows, Tranche 1 D2 count 197, roots for the 14 days from 2026-10-18 through 2026-10-31). It adds the testnet reset of 2026-12-16 with the recovery steps, makes T1 D3 a public page, adds a lost writer key and an expired root to the threat list and the failure modes, and aligns the T1 D1 check with the submission text. The 12 day files for 2026-10-20 through 2026-10-31 are copied byte for byte from the job's state directory into `docs/stellar/days/`.
- **Why**: The SCF #46 submission links this document. The recommit after the reset needs the day files in the repository, and only 2026-10-18 and 2026-10-19 were there. The document said 53 attempts and 46 settled as of 2026-10-21.
- **Impact**: Documentation and published data only. No code path, payer flag, budget or contract changes. All 14 day files rebuild to the root and count `get_root` returns on testnet (read 2026-11-02), their rows equal the public export field by field, and a secret scan found nothing. The job's day files after 2026-10-31 still reach the repository by hand until T1 D3. Recovery after the reset is manual today: `commit-day.sh` with the old state directory exits 0 without a commit, and with a new state directory and no pending file it rebuilds from the live export, so step 3 of the new section places each published file as `<date>.json.pending`.
- **Commits**: this entry.

---

## 2026-11-02 Decision rules 2026-11-02.3: role=payee stops reading short payment gaps as retries

- **What**: `decidePayee` no longer reads the gap share, and `retry_burst` is no longer returned. `facts.short_interval_payment_rate` carries the number under a name that says what it measures. `retry_burst_rate` stays beside it with the same value, marked deprecated in the OpenAPI file and the SDK type. `retry_burst` stays in `REASON_CODES` and the OpenAPI enum as a retired row (`retired: true`, effect none), so an older response or log can still be looked up. Text follows in `/docs/api`, `llms.txt`, `/corrections` and the generated rules text.
- **Why**: `settlements` holds payments that moved money. A refused try signed again leaves no row, so the rows cannot show a retry. `x402_payments` also holds verified transactions only. Read on 2026-11-02T09:01Z over the 30-day window: 9,455 of the 11,819 payers with a measured gap were over 0.3, 9,304 of the 11,086 on Base. The median gap on Base is 14 s. With `> now() - interval '30 days'`, `wash_flag = 'none'`, Base and at least 100 rows the count is 1,413 of 1,696, the figure that opened this work. The `erc8004_unavailable` BLOCK hid this until the index-owners fix earlier today.
- **Impact**: The real old and new `decidePayee` over all 15,392 payers with a resource-linked raw row in the window (facts read by SQL with the definitions in `buyer-facts.ts`, read 2026-11-02T09:01Z): 9,455 move off BLOCK, 5,361 to WARN (`new_payer` 5,267, `thin_history` 68, both 26) and 4,094 to ALLOW. 0 of them have `shared_funder`, so `sybil_high` cannot hold any of them whatever the live agent lookup returns. A caller's own block list and a read failure are outside this count. Response field added, none removed, so existing callers keep working. The SDK source and dist have the new type field; the npm package needs a publish for outside users to see it. `role=payer`, `pay_if_trusted` and `/sellers` do not read this code or number. Calls by role are not recorded: `client_usage_daily` has no role column and `decision_usage_daily` has 0 rows, so how many callers read `role=payee` is unknown. `retry_burst_rate` still counts wash-flagged rows, as it did. Not changed: the rate's definition, the sybil, block list and `<input>_unavailable` rules.
- **Commits**: this entry.

---

## 2026-11-02 Avalanche C-Chain joins the chain list and gets its guide page

- **What**: `SUPPORTED_CHAINS` has an Avalanche lane row (USDC over x402, join key `Avalanche`). `x402-guides.ts` has its lead and its EIP-3009 tie, so `/x402/chains/avalanche-c-chain` exists and the sitemap, the `/x402/chains` hub, the home chain table and the stablecoin asset sentence pick it up from that row. `public/llms.txt` carries the rebuilt Which chains sentence and the new URL. Tests pin the row, the join key, the slug and the sentence.
- **Why**: `/api/v1/observatory/state` shows settled purchases in the `l1.byChain` row for `eip155:43114`, all bound to the signed nonce, and the rule was that a lane stays off this list only until its first settled purchase.
- **Impact**: One new public page. Counts come from the ledger read and no number is written in the source. Payer flags, budgets and the lane itself do not change.
- **Commits**: this entry.

---

## 2026-11-02 Declared query on Arbitrum and Avalanche is on

- **What**: `eip155:42161` and `eip155:43114` are in `OBSERVATORY_L1_DECLARED_QUERY_NETWORKS`. The Production redeploy that reads it was ready by 2026-11-02 04:55:29 UTC, so `OTHER_CHAIN_QUERY_UNSENT_UNTIL` gets a row with that time and `QUERY_UNSENT_CHAIN_NAMES` the two names. The other networks in the allow list were read from the ledger (every row in the last 10 days carries `requestQuery`), so the list kept them.
- **Why**: A third of Arbitrum tries were refused with 400 or 422, mostly because the query the listing declares was not sent.
- **Impact**: A refused row before that time with no query recorded is now on vet402's side instead of unsorted. Signed amounts and payees do not change.
- **Commits**: this entry.

---

## 2026-11-02 L1: re-buy a listing whose latest delivery missed declared keys and whose last try is over 30 days old

- **What**: `RETEST_L2_STALE_SQL` in `retest-sellers-sql.ts` finds active listings whose latest delivery is a mismatch and whose last attempt of any kind is older than 30 days. `l2StaleListingIds` in `l1-runner.ts` keeps those that still read as a mismatch with named keys, using the same `legacyL2SchemaOf` as the decision. `planCensusAndRetest` puts up to `RETEST_L2_STALE_PER_RUN` (3) of them first, inside `CENSUS_PER_RUN`, with `selection = retest`. The candidate query gets the listing ids only, so a listing that cannot be bought never falls through to another listing of the seller. Methodology gets one paragraph, `docs/claims.yaml` one entry, and the `/sellers` note on rows marked census or retest names this reason too.
- **Why**: A listing like this is a BLOCK now that the decision reads the latest delivery at any age (rules 2026-11-02.2). These listings have had no attempt in over 30 days, so a seller who fixed the response would stay in the BLOCK.
- **Impact**: Every cap is unchanged: per purchase, daily, per chain, per seller, the two pools in `reserveSpend`, cooldown, sweep window. It works only with `OBSERVATORY_L1_CENSUS=on`. A new row takes the listing out of the set, so it comes back at most once per 30 days while it stays broken. Production today (read only): 184 stale mismatch rows read, 5 listings picked, 4 pass the candidate WHERE, the first batch buys 3 of them, and the fifth shares a host, prices total $0.061. EXPLAIN ANALYZE, 3 runs: read 144, 53, 52 ms, candidates 605, 448, 452 ms; the candidate query runs only when the set is not empty.
- **Commits**: this entry.

## 2026-11-02 Declared query on Arbitrum and Avalanche: env only, and the table row waits for the measured time

- **What**: No runtime code changes. `tests/l1-declared-query-lanes.pg.test.ts` pins that the allow list alone turns the declared query on for `eip155:42161` and `eip155:43114`, on a lane-first listing and on a Base-first listing (every production row on these lanes is Base-first): not listed sends none, the other lane listed sends none, Base listed sends none on the lane, listed sends it and records `declared`, and what is signed does not change. The comments in `request-query.ts` and `.env.example` now say the table row is added after the Production redeploy that reads the list is ready, with that ready time.
- **Why**: Read on 2026-11-02 from production (SELECT only): Arbitrum 76 of 227 signed rows got 400 or 422, Avalanche 16 of 33, and Base with the query sent got a 4xx other than 402 on 139 of 2,570 (400 or 422 on 103) over 30 days. No row on either lane records `requestQuery`. 88 of the 92 refused rows are at listings that declare a query. On Base with the query sent, 70 of those 88 rows are at hosts with no 400/422, 2 are at one host that has one, and 16 are at hosts with no such Base row.
- **Impact**: Needs one env change, not made here: add `eip155:42161,eip155:43114` to `OBSERVATORY_L1_DECLARED_QUERY_NETWORKS` and redeploy. Then add one row to `OTHER_CHAIN_QUERY_UNSENT_UNTIL` with the ready time, the two names in `QUERY_UNSENT_CHAIN_NAMES`, and move the two null assertions in `tests/x402-avalanche-lane.test.ts`. Until that row exists, an old refused row on these lanes stays unsorted. Estimate after the env change, if these listings behave like Base with the query sent: Arbitrum from 33% to about 2%, Avalanche from 48% to about 11%. A Base-first listing already refused on a lane is not picked for that lane again, so the estimate is for rows from new listings. More purchases will settle inside the same lane caps.
- **Commits**: this entry.

## 2026-11-02 Decision rules 2026-11-02.2: L2 reads the latest delivery at any age, role=payee stops reading BLOCK for everyone

- **What**: From the machine surfaces audit (`output/1102/audit/machine_surfaces.md`). H1: `loadSellerFacts` reads the last delivered row once when the 30-day window holds no delivery, and L2 and its evidence read that row. M2: with an older delivery the words are `l1_stale` (plus `l1_latest_failed` when the window holds a counted failure), never `l1_never_delivered`. M1: `retry_burst_rate` is counted in SQL over each raw row. H3: `index-owners` runs every 3 hours (`vercel.json`) and the catches log the cause chain (`logServerErrorChainSafe`). M10: facts `observed_at` and `freshness` read as ISO 8601 UTC. M11: `window_fully_covered` reads from `all_chains_since` when no chain is given. L7: the three CSV 200s send `RateLimit-Limit` only. H2 and the other MEDIUM and LOW items are text: OpenAPI, `llms.txt`, MCP text, the README.
- **Why**: A checked mismatch lost its BLOCK with no new purchase. `role=payee` answered BLOCK to Base payers because the unindexed tail outgrew the 3-second live read: locally, 34,000 blocks hit `deadline_exceeded:getLogsChunked:3000ms` and 5,400 blocks took 1.1 s. The Vercel env was not read; production logs show the same refusal and failover (`log-scan-failover: primary refused eth_getLogs`, code -32011), so the local setup matches on that point. `verified_terms.amount` was called base units, and it is not on BNB Chain or Stellar.
- **Impact**: Read on 2026-11-02T02:14Z, the new code on all 2,358 listings with their last delivery outside the window, against the L2 word each had before: 7 go WARN to BLOCK (`l2_mismatch`, 5 listed, 2 delisted), 57 gain `l1_stale`, 2 lose `l1_never_delivered`, and no other recommendation changes. With `allow_without_l1`, 441 listings whose latest delivery conformed go WARN to ALLOW, and none loses an ALLOW. An older row with no recorded reason and no named key (2026-09-29 or before; 185 with no output schema on the listing now, 29 with one) cannot show whether the body was cut at 16,000 bytes or broken, so `legacyL2SchemaOf` reads it `no_declaration` or `not_checked`, and L2 reads `undeclared` or `not_checked`. The record pages and `l2_reading` in `export.csv` follow the same function: read 2026-11-02T03:38Z, 592 rows in the 90-day export move off `mismatch`, 432 to `no_declaration` and 160 to `not_checked`; `l2_schema` and the columns do not change. `retry_burst`: 116 payers over 2,000 rows, 3 flip, 2 gain it and 1 loses it (read 2026-11-02T01:28Z). Replay of the real `compareListing` over those 2,358 and 300 listings with a delivery in the window, against the public 90-day export: 0 reds today. At +28 days 0 reds in L0, L2 and reason codes; the count rules are not comparable there, because the replay cannot age `facts.l1`. After the first deploy, check that the `identity_registry` checkpoint stays within about 10,000 blocks of the tip and that `role=payee` on a Base payer stops carrying `erc8004_unavailable`; the log line is `decision.buyer_facts.erc8004`. `window_fully_covered` now reads false on the census with no chain, while Avalanche started 2026-10-26. A cron change needs a look at the deploy result. `facts.l1.observed_at` and the other times now end in `.123Z`, not `+00`. The `verified_terms` value does not change. The surface canary (`lib/surface-canary/compare.ts`) follows L2 past the window, skips deliveries older than 85 days, reads `undeclared` beside a `not_checked` row as agreement, skips a listing with no declaration, and reads `fail` beside `withdrawn` as agreement. Not done: the npm READMEs need a publish; `llms.txt` Which chains stays built from `SUPPORTED_CHAINS`, which has no Avalanche row until its first settled purchase there is listed; `l1-runner.ts` does not re-buy the 5 listed listings newly at BLOCK, which had no attempt in 30 days, so a seller who fixed the output has no way out yet. That file is held by the payment fixes.
- **Commits**: this entry and the commits before it on `fix/decision-facts-audit-1102`.

---

## 2026-11-02 L1 spend pools: rollout order, and what a missing table looks like

- **What**: `runL1Batch` checks for `x402_l1_spend_pool_daily` before any request goes out. If the table is missing it returns with `disabledReason: "spend_pool_table_missing"` and logs `observatory.l1.spend_pool_table_missing`, so it still does not buy, and the cron response says why.
- **Why**: Independent review of the cap changes. Without this check a missing table showed up only as one logged failure per candidate.
- **Impact**: **Order: run `scripts/sql/2026-11-02-l1-spend-pool-daily.sql` on production first, check the table in `information_schema`, then push.** To roll back, revert the code first; the table can be dropped afterwards. A row on the table for the current UTC day starts at the first purchase after deploy, so spending earlier that day is not counted in the pools.
- **Commits**: this entry.

---

## 2026-11-02 L1 daily pool for purchases above $0.10

- **What**: Purchases above $0.10 share $15 per UTC day (`OVER_DIME_DAILY_CAP_USD_DEFAULT`, `L1_OVER_DIME_DAILY_CAP_USD`), with or without a track record. Exactly $0.10 is outside it. It is counted on one row in the reservation statement, in the same way as the shared total for sellers without a track record. The table is `x402_l1_spend_pool_daily`, one row per pool and UTC day. Candidates above $0.10 are left out once the pool is reached, and refused candidates write no row. The cron response gains `overDimeCapped` and `overDimePoolClosed`; `publicL1Summary` leaves them out. The methodology page describes the pool.
- **Why**: Independent review of the cap changes: the caps for sellers without a track record do not bind once a seller has one.
- **Impact**: Read from production on 2026-11-02 at 01:17Z, last 30 days: spend above $0.10 from sellers with a track record peaked at $12.72 in one day, so $15 would have stopped no such row. Existing caps and values are unchanged.
- **Commits**: this entry.

---

## 2026-11-02 Shared suffixes earn no domain track record

- **What**: `NO_DOMAIN_TRACK_RECORD` in `registered-domain.ts` lists suffixes where different owners count as one unit: `POOLED_SUFFIXES` and five more seen in the production ledger. Delivered rows there no longer give a track record as a domain, in the candidate read and in the reservation. A payee track record still counts. New tests lower the caps after the candidate query, so the reservation statement alone has to refuse, and they were checked by breaking each condition in turn.
- **Why**: Independent review of the cap changes.
- **Impact**: Read from production on 2026-11-02 at 01:17Z: 10 of those suffixes had a domain track record, which no longer counts. 769 payees and 704 domains still have one.
- **Commits**: this entry.

---

## 2026-11-02 Gateway balance gate subtracts unsettled authorizations

- **What**: The Gateway balance read in `runL1Batch` subtracts Gateway rows that are not `settled` and are inside the 7 days + 100 seconds authorization window. An unreadable sum counts as an unreadable balance, so the rail does not buy. `docs/INCIDENT_RUNBOOK.md` states that the spending halt cannot cancel these authorizations and gives the query for the amount. The `reserveSpend` comment now states the measured overrun without the cron lease.
- **Why**: Audit findings L-4 and L-3 of 2026-11-02.
- **Impact**: The gate only gets stricter. Read from production on 2026-11-02 at 01:17Z, $0.30 was in that state (3 `settle_failed` rows). No new payment path. L-3 itself stays open: the lease is what prevents it, and the audit read of 2026-11-02 found 0 days over $25 in 90 days.
- **Commits**: this entry.

---

## 2026-11-02 Gateway price ceiling converts the declared price to ledger digits

- **What**: `selectArcGatewayAccept` converts the catalog price to 6 digits by declared network (`declaredLedgerUnits`): BNB from 18, Stellar from 7. A price that does not divide evenly, or a network whose digits are not known, closes the other-chain exemption, so the accept must equal the declared price.
- **Why**: Audit finding L-2 of 2026-11-02. The ceiling compared the raw declared number to a 6-digit amount.
- **Impact**: On 2026-11-02 all 48 Gateway rows in production were declared on Arc itself, which takes the exact-match path, so none would have changed. The $1 ceiling and seller caps are unchanged.
- **Commits**: this entry.

---

## 2026-11-02 Deeply nested 402 documents are unreadable and always leave a row

- **What**: New `src/lib/observatory/json-depth.ts` with a limit of 64 levels. `parseChallenge`, the MPP challenge decode and the purchase evidence read seller JSON through it, so a document over the limit is an unreadable 402 (`no_eligible_accept`, the same as bad JSON). `pgSafeJson` and the evidence cleaner stop at the limit and put a mark in place of the rest; `pgSafeJsonChanged` tracks changes while walking instead of comparing `JSON.stringify` output. `record` now goes through `insertRecordOrMinimal`: if the write fails, it writes a row with the status alone. A second failure still throws.
- **Why**: Audit findings M-1 and L-1 of 2026-11-02. Deep nesting could stop a row from being written, so the same listing kept being chosen, and could leave the two evidence columns with only a marker.
- **Impact**: On 2026-11-02 the deepest stored 402 in production was 22 levels including our envelope (1,343 rows in `challenge_402`), so no seller reached the limit at that read. No change to budgets, caps, signing or decision rules.
- **Commits**: this entry.

---

## 2026-11-02 L1 caps for sellers without a track record

- **What**: A seller has a track record once its payee or registered domain has delivered purchases (`deliveredPredicate`) on 3 or more different UTC days and the first is 14 or more days old (`PROVEN_MIN_DELIVERED_DAYS`, `PROVEN_MIN_AGE_DAYS`). Without one, a purchase is limited to $0.10 (`L1_UNPROVEN_PURCHASE_CAP_USD`) and such sellers share $3 per UTC day (`L1_UNPROVEN_DAILY_CAP_USD`). Both are checked in the one reservation statement. The shared total is one row per day, because a conflicting update re-reads the row after the lock, which summing ledger rows does not. Candidate SQL leaves out listings over the cap or with an unreadable price, and all unproven sellers once the shared total is reached. Refused candidates write no row. The cron response gains `unprovenCapped`, `unprovenPriceExcluded` and `unprovenPoolClosed`; `publicL1Summary` leaves them out. The methodology page describes the caps.
- **Why**: The security audit of 2026-11-02 (H-1) found that the existing per-owner caps do not bound one person who can create many free subdomains. Existing caps and values are unchanged ($1, $25, $2, $2, $3).
- **Impact**: See the rollout entry above for the order of SQL and push. Read from production on 2026-11-02 at 01:17Z, last 30 days, 7,944 spend rows, each judged by the track record it had at that time: 2,628 rows were from sellers without one, and 58 of those were above $0.10 (census 25, retest 14, primary 19). At or under $0.10, the most any one day spent on such sellers was $2.50; a $2 shared total would have stopped 38 rows and $3 stopped 0. At that read, 735 of 117,473 active listings were left out (633 by price, 102 by unreadable price), and 121 seller domains had no listing the cap allows (66 priced above $0.10 up to $1, 19 above $1, 36 with no readable price), so they are not bought until the cap is changed for them. `DECISION_RULES_VERSION` does not move: no rule changed, and a listing not bought stays `l1_not_attempted`. A released reservation does not give back its share of the row for that UTC day; the same read found 0 released reservations with an amount in those 30 days.
- **Commits**: this entry.

---

## 2026-11-02 Public wording matches what is measured: delivered, active, settled through Gateway, chain lists

- **What**: Fixes the public-page wording audit (`output/1102/audit/public_pages.md`, HIGH 7, MEDIUM 22 of 23, LOW 8). (1) `/`, `/faq`, `/blog`, methodology and the vocabulary stop saying a response "arrived" or that delivered is about "the goods": delivered is settled plus a non-empty 2xx other than 202, and the content is not checked. "Paid is on chain. Delivered is not." is unchanged. (2) The site description in `src/app/layout.tsx`, `manifest.ts` and `package.json` is now "vet402 pays x402 APIs itself and publishes which paid requests came back with a non-empty 2xx, so you can check a seller before your agent pays it." The home, Abstract, README and `public/llms.txt` summaries drop "verifies fulfillment against the seller's own declaration" as well. `layout.tsx` is off the frozen list in `tests/seo-audit-1026.test.ts`: the `/rwa` and Tokyo freezes ended on 2026-10-23, so `/rwa`'s inherited OG card now carries the new sentence too. (3) `active` is defined as "not closed" and gets its own vocabulary term. `/`, `/observatory`, `/observatory/state`, `/impact`, `/playground`, `/sellers` and `/accuracy` stop saying "currently listed", and the first four also print `latestSnapshot.fetchedCount`, the count seen in the latest full read of the Bazaar. The unrendered `LedgerSection` is removed. (4) New `src/lib/observatory/settlement-assets.ts`: chain, asset and binding lists are built from one table, which adds Arbitrum One and Avalanche C-Chain, and a test compares the table with `EVM_PAY_CHAINS`. (5) Circle Gateway rows: the record page and `GET .../purchases` show the batch transaction (new `gatewayBatchTx`, from `raw_response_meta.circleGateway.batchTx`), and the definitions say how Gateway settles. (6) `l1.settledCircleGateway` is new in `/api/v1/observatory/state`, for the `/impact` split. (7) `BenchmarkReport` gains `lastScanAddresses` and `lastBroadScan`, so `/accuracy` no longer shows a one-address scan as the latest pass. (8) `/docs/api`, `/legal/terms` (Last updated moved to November 2), `/partners`, `/live`, `/demo`, `/decisions`, `/operations`, `/observatory/state` header (branches on `complete`) and the home chain table (settled, not delivered, with held 4xx beside it).
- **Why**: The numbers were right and the words next to them said more than the code measures. 117,114 read as "currently listed" while the latest Bazaar read saw 51,833. The asset list missed two chains with settled rows. The same wording had been fixed on three surfaces on 11/02 and stayed on the others, so `tests/public-wording-definitions.test.ts` now stops the phrases that were actually wrong.
- **Impact**: Payment decisions, the budget, `export.csv` columns and `contracts/` are unchanged. Four additive API fields (`gatewayBatchTx`, `l1.settledCircleGateway`, `lastScanAddresses`, `lastBroadScan`) are in `docs/openapi.yaml`. The methodology ceiling now gives its history (337 signed rows above $0.25, read from the production ledger 2026-11-02). Machine-read surfaces (`public/llms.txt`, `src/app/llms-full.txt`, `docs/openapi.yaml`, `package.json`) carry the same corrections, and the new test scans them. Still open: M22 (`/legal/notice`) waits for the owner. `lib/surface-canary/parse.ts` learned the new "Circle Gateway batch" mark.
- **Commits**: this entry.
## 2026-11-02 Security audit fixes on key-less routes (M1, M2, L1, L2, L6, L7, L9)

- **What**:
  - **M1** Every read client under `src/app/api/tokyo` sets `ccipRead: false`, so a read for a caller-chosen name only talks to the configured RPCs. `tests/fixtures/tokyo/seller-a-sepolia-replay.json` replays recorded Sepolia answers and pins seller-a.eth at seven passing steps.
  - **M2** `/api/frame/endpoint/:id/image` uses `publicRateLimit` and answers 404 for a malformed or unknown id before it renders. `/api/tokyo` verify, state, reset and paid seller requests get a per-IP limit through the new `src/app/api/tokyo/_lib/rate-limit.ts`, which counts in `ip_rate_limits` with the same rule. It does not use `publicRateLimit`, because the Tokyo env-list test keeps that path on four env names.
  - **L1** The confirm and unsubscribe pages move the link fragment out of the URL before the analytics script loads (`src/lib/observatory/token-page.ts`), and their CSP drops plausible.io from `connect-src`. Links already sent keep working. The old comment saying the fragment never reaches analytics is corrected. `src/app/layout.tsx` is unchanged.
  - **L2** `GET /api/tokyo/state` no longer inserts a row, takes the lease or signs. It answers `revertDue` (the `revert` key is gone), and `judge-panel.tsx` calls `POST /api/tokyo/reset?check=0` once before it draws. `check=0` skips the seven-step reread after the write. `tests/seo-audit-1026.test.ts` excludes that one file from its frozen list.
  - **L6** The MCP usage counts are marked as self-reported in a comment. No counting change.
  - **L7** New x402_l0_probes rows store bodyHead with URLs, connection strings and Stellar seeds masked. Existing rows are not touched.
  - **L9** The `l1_busy` branch of `/api/v1/demo/verify` returns the daily demo budget and the caller's daily try, like the other branch that starts no purchase. The daily demo budget now goes back at most once per attempt, and only when the batch reports no spend or throws (`src/lib/demo/l1-budget.ts`).
- **Why**: Findings from the 2026-11-02 security audit.
- **Impact**: Key-less callers can now get 429 from the routes above (per minute per IP: verify 30, state 60, reset 30, paid seller 30, frame image 60). The frame image now has a 60-second cache header (the Next.js default was max-age=0). Plausible records no pageviews on the two token pages. A direct `GET /api/tokyo/state` no longer puts a stale change back; opening `/tokyo` still does. No change to payment decisions, budget caps, `export.csv` columns or the contracts. Other audit items stay in the private audit record. Found while doing this: `/tokyo` has answered `ens_evidence_unavailable` for every name since 2026-10-01 11:59 UTC, because the two ROOT_REGISTRY values the SDK compares on ENSv2 Sepolia differ from block 11821680. That is independent of these fixes and is not changed here.
- **Commits**: this commit.

---

## 2026-11-02 Microsoft Clarity goes live

- **What**: The commits under "2026-10-31 Microsoft Clarity behind a consent banner" reach main, and `NEXT_PUBLIC_CLARITY_PROJECT_ID` is set in Vercel production (project `z72dc0haxk`, a public value). This build is the first with the tag, the banner, the CSP hosts and the footer link.
- **Why**: Owner sent the project ID on 11/02 with Masking set to Strict and confirmed saved in the Clarity settings.
- **Impact**: Consent first in the EEA, UK, Switzerland and for an unknown country; never with Global Privacy Control; not on `/rwa`, `/tokyo`, `/ethonline`, `/observatory/confirm` or `/observatory/unsubscribe`. The tag reads the value at build, so turning it off takes a changed value and a new build.
- **Commits**: this entry.

---

## 2026-11-02 L1 cron response names the chains with an unfunded payer

- **What**: `L1BatchSummary` gains `payerUnfundedChains: string[]` (no duplicates), filled in `onPayerUnfunded`. It lists every chain counted in `payerUnfunded`, both too low and unreadable. `payerFundsUnreadable` stays as the unreadable subset.
- **Why**: `payerUnfunded` is only a count, so the cron response could not say which chain's payer ran out.
- **Impact**: One new key on `/api/cron/l1-purchase`. It is left out of `publicL1Summary`, so the key-less `POST /api/v1/demo/verify` does not show it. No change to payment decisions or their order.
- **Commits**: this entry.

---

## 2026-11-02 Settlement index errors keep error.cause

- **What**: `indexErrorSkipped` and the last catch in `scripts/index-settlements.ts` (`indexFatalErrorText`) append ` | cause: <message>` from `error.cause`, walking up to five levels (also through Neon's `sourceError`, where the root such as ENOTFOUND sits) and stopping at a cause that is neither an Error nor a string. Message and cause are each scrubbed by `redactedError`: urls, Stellar secrets, and the `params:` tail. The script cuts message and cause at 500 characters each, so a long statement cannot push the cause out.
- **Why**: Drizzle's "Failed query" has only the statement in `error.message`. The real cause sits in `error.cause`, so a failed index run could not be read.
- **Impact**: Longer `skipped: "error:..."` strings in the cron response and script output, with the same `error:` prefix. The `params:` tail is now dropped here too, because `redact.ts` records that values can hold signed payment payloads. No indexing or money-path change.
- **Commits**: this entry.

---

## 2026-11-02 /decision counts the L0 fail streak past the 30-day probe window

- **What**: `loadSellerFacts` still reads probes in its 30-day window. When a listing has at least one probe in the window, every one of them failed and there are fewer than `MIN_CONSECUTIVE_FAILS_TO_PUBLISH`, it now reads the verdicts of the newest older probes, only as many as are missing (`l0VerdictsNeededBeforeWindow`). Those verdicts feed `l0.status` and `l0UnverifiedCauseOf` only: the input carries bare verdict words, so `offer_stability`, `availability_*`, `observed_at`, `dialect` and `fail_reason` still read window rows. The extra read is one indexed query, and only for listings in that state. A listing with no probe in the window keeps its recommendation. `DECISION_RULES_VERSION` moves to `2026-11-02.1`. The published rule (two measured failures in a row) did not change, but about 1,200 answers move to BLOCK, the same reason as 2026-09-17.1. /corrections has an entry dated 2026-11-02. A listing with no probe in the window but an older one now gets the cause `no_recent_probe` instead of `not_probed` (`l0_unverified_no_recent_probe`), from one extra read made only when the window is empty. Status stays `unverified` and the recommendation does not change.
- **Why**: A failing listing is probed less often, so its second fail can leave the window. /decision then saw one fail and answered `unverified` (`l0_unverified_single_fail`, a WARN), while the L0 export and the record page read the same probes with no window and said `fail`. Example: api.locus.report/api/locus-homeowners-insurance-context (endpoint bfb577a8-3b94-48ad-baba-fa684052378c) has fails on 10-21 and 10-01, and the 10-01 probe left the window on 10-31 at 10:30Z. Surface canary Issue #87 went red on it.
- **Impact**: /decision, /facts and everything else on `loadSellerFacts` can move from WARN to BLOCK (`l0_unverified_single_fail` becomes `l0_fail`) for about 1,200 listings, on any listing not already held at BLOCK by another reason. Counts from production, 2026-11-02: 1,209 in the count that ordered this fix, and 1,203 re-read at 07:42 JST (2026-11-01T22:42Z) with the newest two probes failed, the newest inside the window and the second outside it: 118 listed and 1,085 delisted, operator endpoints not excluded. Delisted routes block too, as the 2026-10-24 withdrawal note already says for /decision. Cause word only, no recommendation change: 12,697 listings with no probe in the window and an older one (read at 2026-11-01T23:12Z). 2,633 of them have both newest probes failed and show `fail` or `withdrawn` on the export, and 6,708 have a newest probe of pass and show `pass` there, while /decision stays `unverified` for all of them. `public/llms.txt`, `docs/openapi.yaml` and the MCP rules text are regenerated and `packages/mcp-server/dist` is rebuilt (not published to npm). No money-path change.
- **Commits**: this entry.

---

## 2026-11-02 Home and methodology: settled minus delivered is "did not count as delivered", not "no 2xx"

- **What**: The home ledger line now reads "N of M settled purchases did not count as delivered" (was "got no 2xx answer"). The methodology sentence on `l1.settled` and `l1.delivered` now says the difference is money that moved without a delivered response: a 4xx or 5xx, a 202, an empty body, or no recorded answer (was "without the response arriving"). The same fix goes to `inconclusiveSettled` in `docs/openapi.yaml` (was "no 2xx and no 4xx"), the record page and the receipt badge aria text (both were "delivered is the response arriving"). One code comment and one variable name follow.
- **Why**: The number is settled minus delivered, and about 100 of those rows answered 202, which is a 2xx, and a 4xx is a response that arrived. In the export read on 2026-11-01, up to Oct 31 UTC: 706 4xx, 231 no status, 110 5xx, 101 202, 1 3xx. A CognitionWire guide repeated the idea as "no successful answer at all"; the correction to them says this page has the same slip.
- **Impact**: Wording only. No number, API response field or money-path change. The row-level "no 2xx" in `deliveredLine` stays: it only shows for a row that is not held, not delivered, not a 202 and not an empty 2xx.
- **Commits**: this entry.

## 2026-11-01 Dependabot #109 and #110: follow-redirects 1.16.2 and minimatch 11 through root overrides

- **What**: Root `package.json` overrides gain `"follow-redirects": "^1.16.2"` and `"minimatch": "^11.0.1"`; `package-lock.json` follows. The only production entry that moves is `node_modules/follow-redirects` 1.16.1 → 1.16.2 (under `@stellar/stellar-sdk` 16.3.1 → axios 1.21.0). The rest is dev only: minimatch 3.1.5 and the typescript-estree copy 10.2.5 become one minimatch 11.0.3, with brace-expansion 1.1.21 → 5.0.12, balanced-match 1.0.2 → 4.0.4, concat-map removed and `@isaacs/nonrecursive-glob-match` 1.0.3 added. No source change.
- **Why**: Owner approved the follow-redirects bump on 10/31 for 11/2; on 11/01 the owner asked through the executive session to do it the same afternoon, with minimatch (#110, eslint only) in the same push. #109: cross-realm `sensitiveHeaders` arrays were dropped so custom credential headers could follow a redirect; the upstream code change is `value instanceof Array` → `Array.isArray`. #110: denial of service via globparts amplification, dev tooling only.
- **Impact**: Payment path: vet402 imports only the default `@stellar/stellar-sdk` entry (`stellar402-payer.ts`, `settlement-verify-stellar.ts`), which in 16.3.1 uses feaxios (fetch); follow-redirects loads only through the unused `@stellar/stellar-sdk/axios` subpath, so no payment code path loads it (traced with a read-only pubnet Horizon call on both entries, both fine on 1.16.2). Stellar tests (`stellar402-payer`, `settlement-verify-stellar`, `payer-funds-stellar`, `stellar-ledger-network`, `stellar-roots-writer-call`, `safe-fetch-redirect-headers`) 57 pass / 0 fail. `npm test`: root 3057 pass / 0 fail, sdk 1791 / 0, middleware 64 / 0, mcp-server 844 / 0, rwa 244 / 0; typecheck passes. eslint on 11.0.3 lints the same 1418 files with the same 0 errors / 151 warnings as on 3.1.5, no message differs. Known risk: some eslint-plugin rules still call minimatch in the 3.x style and throw on 11 (loudly, lint stops): `react/no-unstable-nested-components` and `jsx-a11y/label-has-associated-control` even with default options, and with glob options `react/forbid-component-props`, `react/no-danger`, `react/jsx-pascal-case`, `react/jsx-handler-names`, `import/order`, `import/no-extraneous-dependencies`, `import/extensions`, `import/no-import-module-exports`, `import/no-namespace`, `import/no-unassigned-import`, `import/no-internal-modules`. None is enabled in this repo's flat config today (checked with `eslint --print-config`); an eslint-config-next update or adding jsx-a11y recommended would hit it. zod #95/#100 stay for 11/9.
- **Commits**: this entry.

## 2026-11-01 Surface canary: a seller page that read the ledger before the latest row is left out of the latest-row comparison

- **What**: `parseSellerHostPage` reads the page header "Read from the database YYYY-MM-DD HH:MM UTC" into `ledgerReadAt` on each listing. When the seller page names no row (not tried) and that read is before the minute of the latest row in `/api/v1/sellers/export.csv`, the seller page alone is dropped from `side/latest_row_side` and `money_moved/latest_row_status`, with a `side/seller_page_stale` skip recorded; export, ledger and record page are still compared. A page read in the same minute as the row or later, or with no readable header, is compared as before. The seller page value in `side/latest_row_side` now carries "(page read …)" so the next red run shows the read time. Four tests: stale page left out with the other surfaces still compared; stale page plus a record page that disagrees with export → FAIL; same-minute read → FAIL; later read → FAIL.
- **Why**: The scheduled run on 2026-10-31 (run 41189613720, Issue #84) failed on one listing, 402.com.tr/api/x402/base-tx: export said pending, the record page said "awaiting on-chain verification", the seller page said "not tried on Base yet". The purchase was at 09:32:16Z and the run read that listing at 09:45Z. The seller page serves a cached read ("the first view after a quiet period can show an older read"), and on 11/01 the same page shows 2026-10-31 09:32 delivered; the board counts settle_claimed as pending. The run did not record the page's read time, so "the page read the ledger before 09:32" is inferred, not measured.
- **Impact**: Canary only; no page, API or money-path change. Known gap: the canary reads each page once, so a listing bought since the page was last viewed is compared without its seller page on that run.
- **Commits**: this entry.

## 2026-10-31 Dependabot: 43 of 47 open alerts fixed in the lockfiles, 4 left with a reason

- **What**: Lockfile and override changes in six places, no source change. Root: `overrides.jayson ^5.0.0` (drops stream-json 1.9.1 and uuid 8.3.2 from under `@solana/web3.js`), `overrides["@esbuild-kit/core-utils"].esbuild ^0.25.12`, brace-expansion 5.0.12 / 1.1.21. `packages/mcp-server`: proxy-addr 2.0.8 (the critical one), body-parser 2.4.0, qs 6.16.1, fast-uri 3.1.9, ip-address 10.7.4, hono 4.13.13 inside the existing ranges, `@modelcontextprotocol/sdk` ^1.32.1 (from 1.29.0) with `@hono/node-server` 2.1.5, plus the jayson override for the dev copy of web3.js. `packages/sdk`: the jayson override (dev only). `examples/langchain-tool`: `@langchain/core` ^1.3.0 (langsmith 0.11.1, no uuid) and zod ^4.6.7. `examples/solana-agent-kit-plugin`: zod ^4.6.7. `docs/tokyo-2026/prework/rehearsal`: `overrides.ws ^8.21.0` (8.22.0). New versions resolved with `npm install --before 2026-10-24`.
- **Why**: Owner instruction 10/31 to fix the dependency advisories. The Tokyo freeze on `docs/tokyo-2026/**` and `packages/sdk/**` no longer holds (no prize pending, and `packages/sdk` has had commits on main since 10/14).
- **Impact**: web3.js loads only `jayson/lib/client/browser`, which in 5.0.0 differs only in taking request ids from `crypto.randomUUID`; a local-stub run of getBalance, getLatestBlockhash, getSignatureStatuses, getSlot and an RPC error is byte-identical before and after. The stdio MCP server snapshot (initialize, tools/list, 18 tool calls against four stub API modes) keeps initialize, tools/list and the 12 ordinary calls byte-identical on SDK 1.32.1 (npm users of `@vet402/mcp-server` 0.3.0 already resolve 1.32 from `^1.25.3`).
- **MCP reply wording (SDK 1.30+)**: the six invalid-input replies went from the zod issue array as JSON (`Invalid arguments for tool check_agent_trust: [ { "code": "invalid_type", ... "message": "Required" } ]`) to one line per issue (`Invalid arguments for tool check_agent_trust: Required at agentId`; several issues are joined with newlines), same `-32602` and `isError`; the stdio transport now closes the connection on a message over 10 MiB; a `tools/call` that omits `arguments` is now read as `{}` (an all-optional tool answers as for `{}` instead of `invalid_type`; `pay_if_trusted` still requires `resourceId`). No test pinned the old wording.
- **Left open on purpose**: zod 3.25.76 in `packages/mcp-server` (zod 4 changes the tools/list input schemas; separate change after 11/8), zod 3.25.76 under `@x402/core` 2.28.0 in root (the fix is `@x402/core` 2.29 on zod 4, inside the Stellar and Arc payers; owner decision), and bigint-buffer in root and `packages/sdk` (no fix exists; dev-only test oracle `@solana/spl-token`, absent from the `.next` output). Also not taken (advisories of 10/30, outside the 47): follow-redirects 1.16.2 under the Stellar SDK's axios (payment path, owner decision) and minimatch 11 under eslint. Nothing was published to npm; the overrides do not travel with the published SDK or MCP packages. Root `npm test` 3054 pass / 0 fail (after the SDK move), `npm run test:db` on a fresh local database 993 pass / 0 fail, typecheck and `next build` pass; sdk 1791 / 0, mcp-server 844 / 0; both examples build and their dry runs print the same output as before.
- **Commits**: `80dafa20` (rehearsal), `b32e1f61` (langchain-tool), `1c4b0ddb` (solana-agent-kit-plugin), `0b72bc48` (sdk), `a6df0e95` and `430e1c03` (mcp-server), `b883a3e0` (root), and this entry.

## 2026-10-31 Blockscout pacing test runs on a fake clock, so machine load cannot fail it

- **What**: `tests/blockscout-resilience.test.ts` "v1 request starts are paced…" now enables `t.mock.timers` (`setTimeout` and `Date`), advances the clock 1 ms at a time, and asserts each of the 4 concurrent request starts is at least the full 60 ms interval after the previous one (was ≥ 50 ms on the real clock). It checks that all 4 started within 1,000 fake ms before awaiting them, and has a 10 s timeout, so a gate that waits far too long fails instead of hanging the run. Product code is unchanged.
- **Why**: On 2026-10-31 15:2x JST the test failed inside push-main's full `npm test` while other worktrees ran heavy suites ("request 2 started only 23ms after the previous one"); alone it passed. The gate stamps a start and releases the caller, a CPU-starved caller reaches `fetch` late, and the next correctly paced start lands closer to that late timestamp than the interval. The test was measuring the scheduler, not the gate.
- **Impact**: Tests only. The test still fails when pacing is removed (`if (minInterval <= 0 || true) return;` → "started only 0ms"), when the interval is halved ("started only 30ms"), and when a 2,500 ms floor is forced on the interval ("only 1 of 4 requests started within 1000 fake ms", in under 3 s), checked locally and reverted. Not touched: `src/lib/chain/blockscout.ts`, the payment path, `packages/`, `contracts/`, `log.ts`.
- **Commits**: this entry.

## 2026-10-31 SEO, AEO and LLMO: metadata in <head> for every reader, an opening answer on /docs/api, structured data on three more pages

- **What**: (1) `next.config.ts` sets `htmlLimitedBots: /.*/`, so every request that sends a User-Agent gets title, description, canonical and OG in `<head>` instead of streamed into `<body>`. (2) `/blog/rss.xml` left the page sitemap (it is a feed; `<link rel="alternate" type="application/rss+xml">` on every page and the footer still link it). (3) `/docs/api` opens with a two-sentence answer under the title (`API_DOCS_ANSWER` in `src/lib/docs/api-page-text.ts`), and the key-prefix sentence says "keep the old name (the product was called Vouch until August 2026)" instead of "keep vet402's former name (Vouch)". (4) The home page's Visa/Artemis note says "returned HTTP 500 on earlier checks and answered HTTP 200 again when rechecked on 2026-09-29" instead of "for part of September 2026". (5) JSON-LD: `/docs/mcp` gets a WebAPI node (`webApiJsonLd` takes an optional `path` and `documentation`; the /docs/api defaults are unchanged), `/decisions` and `/operations` get BreadcrumbList and WebPage. (6) The 9 chain guide descriptions are the page's two lead sentences plus CAIP-2 (101 to 148 characters, was 45 to 100). (7) `public/llms.txt` Primary lists `/docs/mcp`. (8) sitemap lastmod 2026-10-31 for `/` and `/docs/api`.
- **Why**: Measured on production on 2026-10-31 with `curl -sL`: all 39 URLs of `/sitemap.xml` had the four tags except `/blog/rss.xml`; in 40-page samples of `/sitemap-observatory.xml`, 6 to 9 pages (intermittent) had none of them in `<head>`, because Next.js streams `generateMetadata` into `<body>` for user agents outside its HTML-limited list, and that list does not name curl, GPTBot, ClaudeBot or PerplexityBot (one Googlebot fetch also came back streamed). The judge-face check flagged "September 2026" on `/` as a past month, and the outward-name scan flagged "former name (Vouch)" on `/docs/api` (the allowed context words are "was called" and "until August 2026", not "former name"). `/docs/api` began with a table of contents and the auth sentence. `/docs/mcp`, `/decisions`, `/operations` had no WebAPI or WebPage node.
- **Impact**: No new claim: the `/docs/api` answer rephrases the home page's opening sentence (`src/components/site/home/HomeIntro.tsx`) and that page's Quickstart (resolve, then decision, no key). No design change (existing classes only). Pages already answered `Cache-Control: private, no-store` because of the per-request CSP nonce, so blocking metadata changes no caching; a page whose `generateMetadata` is slow now waits for it before the first byte. Not touched: `/ethonline`, `/rwa` and `/tokyo` (submission surfaces), the export CSVs, MCP tool behavior, the payment path, `packages/`, `contracts/`, `log.ts`. Tests: `tests/seo-aeo-llmo-1031.test.ts` (9 of 10 red before the change; the robots one pins the current allow-list), and `tests/seo-surface.test.ts` no longer expects `/blog/rss.xml` in the sitemap.
- **Follow-up (2026-10-31, independent review)**: The metadata test calls Next.js's own `shouldServeStreamingMetadata(ua, htmlLimitedBots.source)`; a request with no User-Agent still gets streaming metadata whatever the config says, so the empty UA is no longer asserted. `next.config.ts` notes that turning on `cacheComponents` would make `/.*/` bypass the static shell on every request, and a test turns red if it is on. The `/decisions` and `/operations` test calls `webPageJsonLd` and `breadcrumbJsonLd` and checks `@type` and `url`. The `/docs/mcp` WebAPI has no `documentation` (it repeated `url`; `webApiJsonLd` omits it on `null`). `/decisions` drops `revalidate = 600`, which never applied (the root layout reads `headers()`, so the route was already dynamic), for `dynamic = "force-dynamic"`, the same cleanup as `/observatory/e/[id]`; `next build` lists `/decisions` as dynamic before and after. Copy: the `/docs/api` answer's second sentence, the home page's HTTP 500 sentence, the key-prefix sentence, the chain guide descriptions (`<lead without its period>, settled in <asset> (CAIP-2 <id>).`, XRPL keeps the t54 facilitator), and the em-dash-free Primary lines of `llms.txt` now use the `URL: description` form (`/docs/mcp`, `/observatory`, `/x402/stablecoin-payments`, `/x402/check-a-seller`, `/x402/chains`; `tests/review-84-public-text.test.ts` follows).
- **Commits**: this entry.

## 2026-10-31 Surface canary reads a no_declaration row under a not_checked decision as the same state

- **What**: `src/lib/surface-canary/compare.ts` `L2_EQUIV.not_checked` is now `["not_checked", "no_declaration", ""]`, the same mapping `seller-facts.ts` uses (a listing that declares output and whose latest delivery is neither match nor mismatch is `not_checked`). A re-read row (`l2_reading`, else `l2_schema`) of match or mismatch under a `not_checked` decision is still a discrepancy, and the record page is held to the same table.
- **Why**: GitHub Issue #83 (red on 10/30, run 41037711402, the first run to flag it): `pool.linkrra.com/api/billing/x402/chat/completions` was bought on 10/18 before the seller added an output declaration, so the row says `no_declaration` (the declaration it was read against, hash 3197fd12… in the row's metadata, had no output) while the decision reads today's declaration (72fbbbec…) and says `not_checked`. Both surfaces were right; the canary's table was narrower than the decision's.
- **Impact**: No public surface changes. The canary stops flagging this case; a listing that declares output only by example properties and answers non-JSON also lands here (its rows are `no_declaration` by design, `l2-check.ts` `checkL2Detailed`). Open question for the decision owner (not changed here): such a listing stays `l2_not_checked` (WARN) for as long as it answers non-JSON.
## 2026-10-31 Microsoft Clarity behind a consent banner (waiting for the project ID, not live in production)

- **What**: Microsoft Clarity (owner approval 10/31) can run on HTML pages, switched by `NEXT_PUBLIC_CLARITY_PROJECT_ID` (build-time). Unset (today) = no tag, no banner, no CSP change, no footer link: production behaves as before, except that the form fields, the API key displays (sign-up and /dashboard/keys), the key and list tables, the lookup results and the sign-up curl example carry a `data-clarity-mask="true"` attribute (no visible or behavioral change). Entry point is one call in a new root `src/app/template.tsx` → `src/components/site/ClarityTag.tsx` (server: `x-vercel-ip-country`, the `vet402_analytics_consent` cookie, `Sec-GPC`) → `src/components/site/ClarityConsent.tsx` (client: banner + loader); rules in `src/lib/clarity.ts`.
  - Consent: EEA (EU 27 with RE, GP, MQ, GF, YT, MF, AX, plus IS, LI, NO), UK with GI, JE, GG, IM, Switzerland, and unknown country get no tag until Accept. Elsewhere it loads by default. With Global Privacy Control it never loads, in any region. Every load sends `consentv2 {ad_Storage: denied, analytics_Storage: granted}` before the tag. A Decline after the tag loaded does not call `consentv2`: it writes `denied` to the cookie and reloads the page at once (after a denial clarity-js restarts without cookies about 250 ms later and sends on page hide, so a slow reload could still upload from the old page). The reloaded page does not insert the tag and expires `_clck` and `_clsk` host-only and on every parent domain of the host with two or more labels (`.vet402.com` in production, `.b.x.vercel.app`, `.x.vercel.app`, `.vercel.app` … on a preview), since clarity-js writes them to the highest domain it can. `stop` and `consent false` are not used. Accept again later loads it normally.
  - The template remounts on every navigation while its server props stay at the first load's values, so the client reads `document.cookie` and a module variable before the server prop: the banner does not come back after a choice. The banner is drawn only after mount, so the server HTML never contains it and hydration cannot disagree when only the browser knows GPC or the cookie.
  - Not on `/observatory/confirm` and `/observatory/unsubscribe` (the email links carry a token in `#`) or on the frozen `/rwa`, `/tokyo`, `/ethonline`: no banner, no tag, no CSP hosts. Only the token pages reload the page when Clarity was already running on arrival (also for navigations inside the same segment, such as `/observatory` → `/observatory/confirm`); the frozen pages just show nothing (the home page links to `/ethonline`). A document that started on any of these pages has no Clarity hosts in its CSP, so it never inserts the tag until the next full load; the banner and "Change privacy choices" still work there, and Accept reloads the page so the choice takes effect. No other page carries a token or secret in `?` or `#` (grep of `src/app`, `src/components`, emailed URLs in `src/lib`; the Stripe return URLs carry only `checkout=success|cancelled`).
  - Banner wording differs by region (consent-required vs default-on). While the banner is up, the body gets the same bottom padding so the footer is not covered. "Privacy choices" in the footer (only when the ID is set, and never on the excluded pages above, so the frozen pages look exactly as before) points to `/legal/privacy#privacy-choices`, which reopens it.
  - CSP (`src/proxy.ts`): only when the ID is set and only on pages Clarity may run on, `https://*.clarity.ms` is added to script-src and `https://*.clarity.ms https://c.bing.com` to connect-src and img-src. `/api/*`, `/mcp`, `/.well-known/*` and files with a known extension (csv, json, xml, txt, yaml, png, svg, ico, webmanifest, js, css, map …) keep today's CSP; `/sellers/<host>` is always a page, whatever the host's TLD (`.md`, `.zip` …).
  - Masking: `data-clarity-mask="true"` on the root of `DashboardShell` (login and the app, so keys, wallets, logs, settlements and billing email; only when the ID is set), on every non-hidden input/textarea/select in `src/` outside the frozen pages, and on the API key and curl example shown at sign-up.
  - Privacy policy revised 2026-10-31: section `#session-analytics` (data, masking with page address and title unmasked, cookies with lifetimes, EEA/UK/CH consent incl. Swiss law, GPC, retention incl. heatmaps, no per-visitor deletion, Microsoft as independent controller), a "Session analytics" line in "Data we collect", Microsoft Clarity in subprocessors, consent basis, cookies, storage countries and the external-transmission paragraph. `.env.example` names the variable; `docs/claims.yaml` updates the "only third parties" quote and registers the input-masking quote.
- **Why**: Plausible counts pages but cannot show where a page is hard to use. Clarity has enforced a consent signal for EEA/UK/CH since 2025-10-31, and its no-consent mode still records without cookies, so "no recording before consent" needs the tag itself held back. Later commits fix an independent review (BLOCK: banner returning on navigation, beacon after withdrawal, tokens in recorded URLs, tag on frozen pages, CSP gap on dotted page paths, region list, wording) and its re-review (SHIP_WITH_NITS: upload after withdrawal on a slow reload, reloads on frozen pages, CSP-less documents, same-segment navigation, hydration with client-only GPC, unconditional dashboard mask, wording).
- **Impact**: Not live until the ID is set in Vercel and a new build ships (NEXT_PUBLIC values are inlined at build). Before setting the ID, confirm Settings > Masking > Strict on the Clarity project (the default is Balanced). `src/app/layout.tsx` is untouched because `tests/seo-audit-1026.test.ts` keeps it equal to origin/main; the root template has no DOM of its own. Tests: `tests/clarity-consent.test.ts` (28), `tests/clarity-consent-dom.test.ts` (22, jsdom: effect wiring, remount, same-segment navigation, withdrawal and reload, cookie expiry on both domains, excluded paths, CSP-less documents, hydration, GPC, padding), date pins in `tests/legal-r4-disclosures.test.ts`.
- **Commits**: this entry.

## 2026-10-31 index-owners works in time-budgeted segments and writes in batches

- **What**: `/api/cron/index-owners` now runs the owner index and the WalletSet index side by side on one clock (`src/lib/indexer/identity-index-run.ts`). Each reads, writes and checkpoints per segment of up to 20,000 blocks (`src/lib/indexer/segmented-scan.ts`, the same idea as `index-feedback` on 10/13): no new segment after 180 s, a segment still being read at 230 s is dropped unwritten, and the checkpoint is the last block of the last segment that was read **and** written. The owner index reads a segment in 4,000-block windows and closes it early once it holds 100,000 events. Its writes are folded per agentId (`ownerChangesForSegment`) and written 1,000 rows per statement, 4 statements at a time (`applyOwnerAgentChanges`: rows to keep first, deletes after), and ownerOf is checked 1,000 ids per eth_call, 4 at a time. The response adds `blocksAdvanced: {owner, wallet}`, `stoppedByBudget`, and per index `partial` / `stoppedBy` / `segments`. Production `maxBlocks` is now a fixed 1,000,000 (the time budget is the real limit). `scripts/catch-up-owner-index.sh` defaults to `https://vet402.com`, reads the top-level `caughtUp` as JSON and stops after 3 failed calls in a row; `scripts/index-owners.ts` runs the same runner as the cron.
- **Why**: Since 10/8 every run hit `FUNCTION_INVOCATION_TIMEOUT` and the checkpoints stayed at 52,323,145 / 52,323,164 (about 980,000 blocks behind on 10/31), so the resolver answered `unavailable` and `benchmark-scan` recorded nothing. Measured 10/31 from a local machine against the production read path (mainnet.base.org → Tenderly fallback, 1,000-block getLogs): reading 20,000 blocks takes 2–25 s per event type, but the backlog holds about 2.08 million Transfer and about 1 million Registered events (up to 437,807 Transfers in one 20,000-block segment), and the old code wrote each Transfer with 2–3 sequential statements and checkpointed only at the end, so a 250,000-block run could never finish and kept nothing. WalletSet: 0 events in the same range.
- **Impact**: The checkpoint now means "last block read" (the resolver already reads it that way: its tail starts at checkpoint + 1); the next run rereads that one block, which is idempotent. A write that fails midway throws (500) and leaves the checkpoint before that segment; the next run rereads it. No SQL. Local dry run against a local Postgres (same RPCs, default budget): 4 runs from 52,323,145 to the tip (owner +440,000 / +200,000 / +248,000 / +94,000 blocks; wallet caught up in run 1). On production the writes go over Neon HTTP, so expect more runs (see the order report). Tests: `tests/owner-index-budget.pg.test.ts` (fake JSON-RPC + real Postgres), `tests/owner-changes-fold.test.ts` (folded writes equal the old one-by-one writes on 2,000 random histories).
- **Follow-up (2026-10-31, independent review)**: (M-1) the owner writes are two stages: every upsert batch finishes before any delete starts, so a failed upsert can no longer leave an agent with zero rows (reproduced on a real DB with a trigger that refuses one owner's INSERT). (M-2) a run takes the `index-owners` lease in `job_leases` (`acquireLeaseFailClosed`, 330 s, the same one-statement lease as index-settlements); a second run at the same time answers `{"ok":true,"skipped":"lease_held"}` and reads and writes nothing, and a lease that cannot be verified answers 503 `lease_unverified`. Overlapping runs could write an older WalletSet back while the checkpoint stayed ahead (GREATEST). No new table. (L-1) budgets are now 170 s (no new segment) / 200 s (drop a segment still being read) / 270 s (no new write statement; the segment is not checkpointed and the run answers with `stoppedBy: "write_deadline"`). The heaviest segment's writes take 5.7–8.0 s on a local Postgres (185,000 agentIds, 370 statements); 70 s is 8.7 times that. (L-2) the catch-up script waits 320 s per call and treats `lease_held` as a wait, not a failure.
- **Follow-up 2 (2026-10-31, re-review)**: a write deadline on the **first** segment now throws (the cron answers 500 `ok:false`) instead of `ok:true` with nothing advanced, so an index stuck on one segment does not look green; `write_deadline` counts as `stoppedByBudget`. The catch-up script's `--local` mode also waits on `lease_held`.
- **Commits**: this entry.

## 2026-10-31 Seller-request POST body check compares JSON, not key order

- **What**: The seller-request lane compares the request-list POST body with the 402's declared body by normalised JSON equality when both parse (`sellerRequestBodiesEqual` in `src/lib/observatory/seller-retest.ts`: object key order ignored, array order and number/string kept distinct). If either side is not JSON, the bytes must match as before. The paid request still sends the request-list body unchanged.
- **Why**: On production the Goldsky `POST https://edge.goldsky.com/standard/evm/8453` request was refused as `seller_request_body_mismatch`: the 402 declared `{"id":1,"jsonrpc":"2.0","method":"eth_blockNumber","params":[]}` and the list holds `{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}` (same content, different key order).
- **Impact**: No SQL. The request is retried on the next UTC day by the existing once-per-day rule. Tests: `tests/l1-seller-retest.pg.test.ts` ("body key order only", "body value differs"), `scripts/dev/mutation-check-seller-retest.sh` (byte-comparison patch).
- **Commits**: this entry.

## 2026-10-30 CDP Bazaar catalog sync reads with a resumable cursor (design v5, phase 1)

- **What**: `/api/cron/catalog-sync` now calls `runCatalogCursorCall` (`src/lib/observatory/catalog-cursor.ts`) instead of `syncCatalog()`. Each run takes a lease on the cursor row (`x402_catalog_cursors`, one UPDATE, 290s), reads from `next_offset` for up to 200s with 3 pages in flight, upserts each page as it arrives (`last_seen_at`, `last_seen_pass`), saves the cursor after each page, and closes the pass when it passes the catalog total (`x402_catalog_passes`; a pass with more than 5% unreadable pages is marked weak). A closed pass writes that day's cdp snapshot so `latestSnapshot` and Circle's sibling view stay current. vercel.json: catalog-sync is 12 once-a-day crons, 00:05 to 22:05 UTC every 2 hours (35 crons in total). A 36h watchdog (`observatory.catalog-cursor.pass_stale`) and the public `cdpBazaarIngestStale` field judge freshness from the last strong pass, not from `max(last_seen_at)`. L1 skips cdp_bazaar rows not seen for 36h.
- **Why**: The catalog is ~100,800 listings (1,008 pages, +6–7k a day, not sorted by update) and one 300s call read at most 80,000, so listings past that point (including Goldsky's Feeds routes) were never ingested.
- **Impact**: **No CDP Bazaar listing is marked delisted in phase 1**, by any path (the snapshot diff, the sibling flip and the daily reconcile all skip rows on the Bazaar: owned by cdp, seen by the cursor, or carrying a cdp accepts slice). Circle-only and MPP rows close as before. The close rule (3 strong passes, 48h, 2% cap) is phase 2. Public copy (llms.txt Freshness, methodology §4, observatory, LP, playground, operations, FAQ, ARCHITECTURE.md) now says the Bazaar is read in runs roughly two hours apart and is not delisted at present. Tests whose expectations changed because cdp rows no longer close: observatory-sync (5 subtests), observatory-notify (now uses the Circle catalog), observatory-l1-runner Stellar (filters to its own rows); listing-sources, llms-txt-current and review-84 pins moved to the new times. Production SQL: `scripts/sql/2026-10-30-catalog-staleness.sql` (additive, safe under the old code). Contract: `docs/catalog-staleness-contract.md`.
- **Deploy order**: apply `scripts/sql/2026-10-30-catalog-staleness.sql` to production **before** pushing. In the other order the new code reads `x402_endpoints.last_seen_pass`, which does not exist yet, and the Circle sync (catalog-sync-aux) fails along with the cursor.
- **Follow-up (2026-10-30, review X1)**: the Circle sync no longer treats the cdp sibling's absence as proven (a strong pass may skip up to 5% of pages, so its snapshot cannot prove a listing left the Bazaar). It does not move a cdp-owned row to Circle and does not drop a row's cdp accepts slice. Before this, a pre-cursor shared row whose page failed once could move to Circle, lose every cdp mark and be delisted the next day Circle dropped it. Circle-only rows still close as before. New test T15 phase1. /observatory now says the Bazaar `fetched` is listings seen in the latest full read (deduplicated, can sit below the total), and /observatory/state labels the Bazaar snapshot as a strong or weak pass instead of comparing fetched with total. `observatory.catalog-sync.incomplete` is still emitted, now by the Circle and MPP syncs only. The cursor's alert is `observatory.catalog-cursor.pass_stale`.
- **Follow-up 2 (2026-10-30, re-review)**: the daily reconcile in the Circle sync closed no Circle-only row: `CDP_LISTED_ROW_SQL` evaluated to NULL on a row with no cdp key in `accepts_by_source`, and `AND NOT NULL` dropped it. The slice test is now `coalesce(CASE WHEN … END, false)`. The reconcile starts under the same condition as origin/main again (the loaded cdp sibling's absence is provable), so with no complete cdp snapshot it does not run, as before. The X1 guard (no owner move to Circle, keep the cdp slice) stays. New test T16 phase1. /observatory/state shows "first pass in progress" for the Bazaar until the cursor closes its first pass, and the /observatory note says a strong pass can still leave up to 5% of its pages unread.
- **Commits**: on fix/catalog-sync-staleness, rebased onto origin/main 65efa97a (not pushed): the phase 1 cursor, its mutation patches, the X1 follow-up and the re-review follow-up.

## 2026-10-30 Seller-requested one-shot L1 retests (Goldsky feeds, fix round)

- **What**: Seller-request rows (`source = seller_retest_request`) are excluded from ordinary L1 candidate SQL, census/retest, and L0 tier walks via `notSellerRetestRequestSourceSql()`. The lane fixes Base signing when other rails are preferred, enforces request POST bodies against 402 declarations, caps 10/run with DB one-shot guard (`claimSellerRequestAuthSlot` + partial unique index on `sellerRequestId` where `auth_nonce IS NOT NULL`), retries failed 402 fetches at most once per UTC day until expiry, and omits those endpoints from observatory public listing counts (purchases still publish normally).
- **Why**: After the first fix, seller-request endpoints stayed in the primary L1 walk and were repurchased every sweep window; they must only be bought through the versioned request list.
- **Impact**: Apply `scripts/sql/2026-10-30-seller-retest-request-id-unique.sql` once on production (additive index only). `OBSERVATORY_SELLER_RETEST_ENABLED` accepts `false`/`0`/`off`/`no` (case-insensitive). Tests: `OBSERVATORY_SELLER_RETEST_TEST_LIST=1`, `tests/l1-seller-retest.pg.test.ts`, `scripts/dev/mutation-check-seller-retest.sh`.
- **Fix round 2**: the pre-sign claim marker (`auth_nonce = presign:<rowId>`) now counts as unsigned in `releaseUnsignedReservation`, `sweepOrphanedInFlight` and `resolveReservationAsFailed` (shared `unsignedAuthNonceSql()`): the row ends halted/request_error with spent 0, `auth_nonce` NULL and `credentialSent: false`, and the request is buyable on the next run. The seller-request reservation's window check counts only rows with an `auth_nonce`, so a failed 402 fetch no longer blocks the next UTC day; the same UTC day is still not refetched. The shared exclusion also covers the L0 priority / rule-change reprobes, the observatory overview list/count and `getChainScope`.
- **Commits**: this entry.

## 2026-10-30 Gateway lane buys GET (and catalog-declared POST) only

- **What**: `gatewayCandidateRequestShapeWhere()` in `src/lib/observatory/arc-gateway.ts` now admits a listing only when its method is GET (null or empty method counts as GET, any case) or POST with `declared_input.body = 'declared'`. Before, any method other than POST passed, so DELETE, PUT and HEAD listings stayed selectable.
- **Why**: Two api.aisa.one DELETE listings were still in the Gateway candidate set on 2026-10-29. A paid DELETE with an empty request is not a fair test of delivery, and the 10/29 Gateway recount (9 of 10 delivered, all GET) is the shape the Arc give-back report uses.
- **Impact**: Gateway candidates shrink by the non-GET, non-POST rows. Other lanes are untouched (the clause is only in the Gateway inclusion SQL). `tests/l1-gateway-post-body.pg.test.ts` now lists PUT, DELETE and HEAD as non-candidates and lowercase `get` as a candidate.
- **Commits**: 09e54340 (rebased on push), plus the follow-up: a Gateway pre-sign skip for any method other than GET or POST (a second guard if the SQL ever breaks), and an empty `method` now counts as GET in `l1-runner.ts`, `l0-probe.ts` and `safe-fetch.ts` (it used to throw `'' is not a valid HTTP method` after selection, before paying). This also applies to non-Gateway lanes, whose candidate SQL has no method condition, so an empty-method listing would now be bought as GET. Active listings with `method = ''` in production: 0 (2026-10-30 07:1x JST, read-only); 40 have NULL, which was already GET.

## 2026-10-30 Surface canary asks the MCP by id for HEAD and other non-GET/POST listings

- **What**: `scripts/surface-consistency-canary.ts` passes the MCP surface a `resourceId` instead of the canonical URL when the decision subject's method is not GET or POST.
- **Why**: The 2026-10-30 manual re-run (run 40953780542) went red with 6 `mcp_*` discrepancies on one listing, `storage.mpp.tempo.xyz/:key+` (HEAD). The MCP url lookup calls `/resolve` without a method, which tries GET then POST only (`src/lib/resolve/lookup.ts`), so a HEAD-only listing comes back `resource_uncatalogued`. The surfaces agree. The probe was asking the wrong question. The earlier red (run 40853877621, `x402-apis.pages.dev/v1/inflation` latest_row_side) did not repeat on the re-run, which points to cache age.
- **Impact**: No public surface changes. Open question for after 11/5 (MCP freeze): whether `check_resource_decision` with a url should fall back to a single non-GET/POST listing at that exact URL instead of answering uncatalogued.
- **Commits**: this commit.

## 2026-10-29 Delivered definition parity (202, empty 2xx, public copy)

- **What**: The SQL `deliveredPredicate()` now matches `isDelivered()`: settled, 2xx other than 202 Accepted, and `payload_non_empty` not false. It returns `coalesce((...), false)` so `NOT(predicate)` keeps settled rows with a NULL HTTP status on the not-delivered side. The hand-copied predicates in seller-facts, MCP reads and the sellers reader now call it. Public copy (`/observatory/state`, state and purchases API text, methodology, llms.txt, llms-full.txt, FAQ, openapi, home chain table headers "Delivered" and "Paid, not delivered", claims.yaml) says delivered is 2xx other than 202 Accepted, with a non-empty body. The state-page row for settled, not delivered and not 4xx now names 202 and empty 2xx. Arc Gateway daily records use `isDeliveryHttp` for the `delivered` flag (leaf hashes unchanged). `tests/l1-held-rows.pg.test.ts` covers settled rows at 202, empty 200 and null payload.
- **Why**: On 2026-10-29 an outside reader cross-checked the delivery feed against record pages and found a record page counting a settled 202 as delivered while the feed did not. `isDelivered` has excluded 202 since 2026-09-29, the SQL count did not. Production read, 30 days, settled: 36 Base rows with HTTP 202 and 1 empty 2xx. Other networks 0.
- **Impact**: Public `l1.delivered` and the matching endpoint and chain counts drop by those rows. The legal terms page still defines delivered as 2xx and is left for the owner. The executive scanner `scripts/vet402_surface_scan.py` accepts both wordings since Takeshi_Automation ce898b35.
- **Commits**: 424eeae9, f1b9a9a4, f8225bde and the copy follow-up after round 2 review.

## 2026-10-29 Gateway lane skips POST listings with no catalog body shape

- **What**: The Arc Gateway lane (`arc_gateway`) no longer selects POST listings whose catalog `declared_input.body` is not the string `declared` (GET and undeclared method still qualify). The same rule is in `gatewayCandidateInclusionSql` and `laneNetworkPrefilterSql`. Active rows matching Gateway-only + POST + unknown catalog body are counted in `summary.gatewayPostBodyUnknownActive` (`number | null`; null when the count query fails or the lane is not run). After a live 402 is read, Gateway + POST without a declared body in the challenge is skipped before signing (`gatewayPostBodyUnknownSignSkipped`; no ledger row). Count SQL uses `coalesce(..., false)` on `declared_input.body` and the Gateway `@>` prefilter; it runs only when `!onlyEndpointId && laneSelectable arc_gateway`.
- **Why**: On 2026-10-28, Gateway buys against api.aisa.one POST listings with catalog `{"body":"empty"}` paid with `{}` and returned empty payloads.
- **Impact**: Gateway lane only. Other lanes unchanged. Public demo summary still omits the new counters. Tests: `tests/l1-gateway-post-body.pg.test.ts`, `tests/l1-gateway-post-body-count.test.ts`.
- **Commits**: 328f92eb, d0a6f885, 8c1cd6a5. Independent review: SHIP (round 2).

## 2026-10-28 Delivery feed, /docs/mcp, and MCP registry auth file

- **What**: `GET /api/v1/delivery/sellers.json` (`src/lib/delivery/sellers-feed.ts`, cached 300 s) lists active listings with at least one paid attempt in the last 30 days, with filters `network`, `min_delivered`, and `listed_in`. English page `src/app/docs/mcp/page.tsx` documents the hosted MCP server, the three tools, the feed, limits, methodology link, privacy, and contact. `public/.well-known/mcp-registry-auth` publishes the MCP registry ed25519 public key. `docs/openapi.yaml`, `docs/claims.yaml`, `LICENSE-DATA`, sitemap, and `packages/mcp-server/README.md` (link to `/docs/mcp`) are updated.
- **Why**: Owner order 2026-10-28: public delivery feed and MCP docs for agents and registry ownership proof, without changing payment paths.
- **Impact**: Key-less read only. Rate limit 30/min per IP on the feed. Reads only the 30-day window: a 6,700-listing, 134,000-purchase fixture builds the snapshot in about 2 s locally, first read included. Against production from a laptop it took about 9 s, behind a 300 s cache with one read in flight and a stale snapshot while busy. Independent review: SHIP (round 4).
- **Commits**: f208a2c9, 96bf8dc3, c0f8fd7c, e8bee08f, 909b7635, f0271758, f8884d47, 97eb3fcd

## 2026-10-28 Hosted MCP entry at https://vet402.com/mcp (P1, waiting for deploy)

- **What**: A read-only, free, key-less MCP server over Streamable HTTP at `src/app/api/mcp/route.ts`, with `/mcp` rewritten to it in `next.config.ts`. It uses `mcp-handler@2.3.0` and `@modelcontextprotocol/server@2.3.1` (exact versions). It serves protocol 2025-06-18 (with `initialize`) and 2026-07-28 (`server/discover`), keeps no session and builds a new server and transport for every request. Three tools, each with all five annotations, a strict `outputSchema`, and `structuredContent` plus the same JSON as text: `check_x402_seller` (resolve, then `decide()` with `skipScore: true`, `callerMaterial: null` and `operatorBlacklist: false`, the five latest L1 purchases with explorer links, `verified_terms`, and for a URL with no record `not_in_catalog`, up to five same-host listings and `listing_sources`), `check_my_x402_endpoint` (the same `resolveSellerPage()` and cached readers as `/sellers/[host]`, plus the host's listings, sources and latest purchases) and `find_x402_sellers` (listings that vet402 paid and received content from in the last 30 days, ordered by that count, plus up to three untested). `decide()` gains `skipScore`, which skips the payee score engine and is part of the cache key. `client_usage_daily` gains the routes `mcp:initialize`, `mcp:check_x402_seller`, `mcp:check_my_x402_endpoint` and `mcp:find_x402_sellers` and the client names `grok-bot`, `cursor`, `claude`, `chatgpt` and `paybox`. For the `mcp:*` routes the client is picked as self-monitor first, then the MCP names, then the existing `clientUsageLabel`, so a Grok Bot UA such as `grok-bot/1.0` is counted as `grok-bot` and not as `crawler`. `resolve` and `decision` count as before. New env: `MCP_ENABLED` (default true), `MCP_RATE_PER_MIN` (default 120), `MCP_FIND_RATE_PER_MIN` (default 30) and `MCP_SELLER_RATE_PER_MIN` (default 30, a second limit for `check_my_x402_endpoint`, which scans the listings of each host it is given).
- **Why**: Owner approval 2026-10-27 14:42 of requirements v3 (the MCP entry and what comes after it). Agents about to pay and sellers fixing their own endpoint can read what happened when vet402 paid, with the transaction for each attempt.
- **Impact**: Nothing is deployed yet: the branch `feat/mcp-entry` waits for review, and vet402.com ships it with `bash scripts/push-main.sh --full`. The route reads only the database (outbound calls 0, checked in `tests/mcp.pg.test.ts` by trapping fetch, undici and non-local TCP). It calls no payment path, and no tool or input covers spending caps, approvals, purchase records, refunds or holds (no `amount_usd`). Guards: `MCP_ENABLED=false` gives 503 `mcp_disabled`, a foreign `Origin` gives 403, GET and DELETE give 405, bodies over 64 KB give 413 and JSON-RPC batches give 400 (the SDK default cap is 4 MB and `mcp-handler` does not expose it), rate limits (`mcp` 120/min, plus `mcp_find` 30/min and `mcp_seller` 30/min per IP) give HTTP 429 with JSON-RPC code -32029, and a database failure gives 503 with `Retry-After: 30`. The existing HTTP routes are unchanged (`/decision` still reads the score when asked). `find_x402_sellers` measured p95 160.9 ms on a local fixture of production size (121,299 endpoints, 19,420 purchases). GitHub advisories on 2026-10-28 list no known flaw in either library version (the server fixes landed in 2.1.0 and 2.3.0). openapi, `.env.example`, `/docs/api`, the `packages/mcp-server` README (hosted endpoint section, `pay_if_trusted` stays in the stdio package) and `LICENSE-DATA` are updated. The `/legal/privacy` paragraph on `client_usage_daily` names the four `mcp:*` routes and the five MCP client names.
- **Commits**: 7d01ec92 (the entry), b0bea26c (client order and the seller limit), 9fc31fb9 (tool wording and where the IP is held), a1329213 (the privacy paragraph counts the MCP entry), e5e129e1, 4ad06339, 2a6185d4 and this entry (changelog).

## 2026-10-28 surface-canary places ledger rows on the listing the way the decision does (other-chain purchases included)

- **What**: `scripts/surface-consistency-canary.ts` takes each listing's ledger rows from `src/lib/surface-canary/ledger.ts`. When the L0 export has one endpoint for the resource_key, every ledger row of that resource_key is the listing's row, whatever its network. When it has several, a row goes to the endpoint on its network, and a row on a network no endpoint lists is "unplaced". `compare.ts` skips the decision-vs-ledger counts when an unplaced row sits in the 30-day window, and searches unplaced rows for the evidence tx. It skips the L1 and L2 comparisons when `/decision` answers for another endpoint of the same resource (`subject.observatory_id` differs; the script prints those). The L2 row choice drops HTTP 202, as `isDelivered` does. A purchase id's tx is read after its last `:`, so Stellar and XRPL hex hashes without `0x` are found. `not_tried_vs_rows` counts ledger rows on the listing's own network, because `/sellers` counts Base purchases only (94fcff3b).
- **Why**: The daily canary has been red since 10/25 with one listing each run. The decision, `/purchases` and the record page read purchases by `endpoint_id`. Base listings bought on Stellar, Celo, Solana, XRPL or BSC have those rows on the Base endpoint. The export has no endpoint_id column, and the canary matched `resource_key|network`, so it dropped them (agent402.tools/api/skill/contact-verify: decision n_settled=2 from Celo 10-13 and Stellar 10-21, while the canary counted 0 Base rows in 30 days). The export is not capped: `x-vet402-truncated: false`, with 9431 rows for 30 days and 19537 for 90 (MAX_ROWS 50000).
- **Impact**: Only the canary changed. No public surface, schema or cache changed. One public behaviour is left as it is, for the owner to decide: `/api/v1/resolve` maps the Base listing 7be28df1 (stableenrich.dev/api/firecrawl/scrape) to resource ab6147…, and `/decision` for that resource answers for the Tempo endpoint b55129d8 (`l1_not_attempted`). The Base endpoint has two signed settle_failed attempts.

## 2026-10-28 Install scripts off on every install, undici 8.12.2

- **What**: (1) `.npmrc` at the repo root sets `ignore-scripts=true`. `ci.yml`, `skill-live.yml` and `surface-canary.yml` set `NPM_CONFIG_IGNORE_SCRIPTS=true` for every job, because npm reads `.npmrc` only from the project it runs in and `npm ci --prefix packages/*` / `examples/*` and `scripts/judge-check.sh` would not see it. The Dockerfile copies `.npmrc`. `db:push` and `db:generate` now run `scripts/db-preflight.ts && drizzle-kit ...` in one script, because ignore-scripts also skips `pre*` hooks of `npm run`. (2) `undici` goes from 8.10.0 to 8.12.2 (`^8.12.2` in package.json). The lock diff is the undici entry only.
- **Why**: Security audit 2026-10-28 #3 and #11a. A hijacked dependency's postinstall would run on CI and on the Vercel build machine. undici is the transport of `pinned-fetch.ts` / `safe-fetch.ts`, so it carries the payment header. 8.12.2 fixes GHSA-xjj6-f33q-929c (a seller's response with too many `Content-Encoding` values crashes the process) and 13 more advisories. GHSA-2m5v-pch6-74hx (Agent drops function-valued `tls` options) does not reach us: our pin is `connect.lookup`, which the advisory says is not affected.
- **Impact**: No dependency needs its install script. esbuild and unrs-resolver only check or re-download the platform binary npm already installs as an optionalDependency. bufferutil, utf-8-validate, bigint-buffer and fsevents use bundled prebuilds or a JS fallback. Next's swc and sharp have no script. So there is no `npm rebuild` step. Vercel uses its default `npm install` at the root (no installCommand in vercel.json or the project, no `NPM_*` env var), so it reads `.npmrc`. If a dependency added later needs its script, run `npm rebuild <name> --ignore-scripts=false` by name in CI and in Vercel's install command. A `postinstall` in package.json will not run. Signing code, budgets, caps and reservations are unchanged.
- **Commits**: 20a07fa3 (ignore-scripts), and this entry (undici).

## 2026-10-28 Celo and Avalanche lane candidates put untried payTo first, and a prezenti_grantee relation for /usage/monthly

- **What**: (1) In `l1-runner.ts`, the Celo and Avalanche lane wrappers (`celoDiversifiedCandidatesSql`, `avalancheDiversifiedCandidatesSql`) get a new first order key, the payTo tier (`lanePayToTierSql`). Celo has three tiers: a payTo with no `eip155:42220` row that has `auth_nonce IS NOT NULL`, then a payTo with such rows but none with `payment_payload IS NOT NULL`, then a payTo with a `payment_payload` row. Avalanche has two tiers (any `auth_nonce` row on `eip155:43114`). payTo is compared in lower case, from `x402_l1_purchases.pay_to` and from the listing's accepts on that network, plus `e.pay_to` when the primary network is that network. A payTo that `LANE_SHARED_PAYTO_MIN_HOSTS` (10) or more active hosts declare on that network is treated as a shared receiver: for it, only rows of the same host count as tried. Inside a tier the old order is unchanged (host attempts, unpaid in 7 days, demand and the rest). (2) `api_keys.owner_relation` accepts `prezenti_grantee`. `decision_usage_monthly_published` freezes five buckets for months published from now on. The `<3` rule is the same as for the other labeled relations. A key marked `prezenti_grantee` is counted in its own row. Relations are counted per key, so an account whose keys carry different relations is counted once in each of those rows. The operator steps say to give every key of one account the same relation. The evidence (three public URLs) and the steps are in `docs/operations/api-key-owner-relation.md`. The usage page, the privacy page and `openapi.yaml` name the new value.
- **Why**: Prezenti M3 and the Avalanche Team1 grant count independent sellers by operator, and one operator is one payTo. On 2026-10-28 the public CDP Bazaar list shows 9 SiteCheck hosts on Celo and Avalanche sharing payTo `0xb8491f95…` (each `/.well-known/x402` names SiteCheck), so buying one of those hosts is buying that operator. The largest payTo on either chain covers 9 hosts, and none covers 10 or more. A `payment_payload` that holds only the build failure mark (`{error: "evidence_build_failed"}`) stays in the middle tier. Celo uses `payment_payload` as "tried" so that each operator bought before 2026-10-27 is bought once more with the evidence columns.
- **Impact**: Order only. Which rows are candidates, budgets, chain, seller and domain caps, reservations and signing order are unchanged. `tests/l1-payto-first.pg.test.ts` seeds both lanes and checks the tier order, mixed case payTo, rows without `auth_nonce`, other networks and the shared payTo. It fails on the previous SQL. **Apply `scripts/sql/2026-10-28-owner-relation-prezenti-grantee.sql` to production before this deploy.** If the app goes first, the first read of a newly closed month fails on the published table CHECK, returns 503 and writes nothing (`tests/decision-usage.pg.test.ts` checks this). The SQL only widens three CHECK constraints and is safe to re-run. Months already published keep their four rows. This change labels no key in production.

## 2026-10-28 Arc Gateway lane returns the seller's 402 `resource` as is

- **What**: On the Gateway lane only, the v2 PAYMENT-SIGNATURE `resource` is now the `resource` of the 402 document the accepts were read from (PAYMENT-REQUIRED header first, then the body, the same order as `parseChallenge`). `gatewaySellerResource` in `arc-gateway.ts` copies the JSON value as is and does not rewrite a relative url. It falls back to the old `{ url: resourceUrl }` when the document has no resource object or the resource JSON is over 4 KB (`GATEWAY_RESOURCE_MAX_BYTES`). `l1-runner.ts` passes it to the Gateway signer only. `encodePaymentHeader` takes an optional `resource`; no other lane passes it, so their headers are unchanged.
- **Why**: Gateway buys can be tried only a few times a day. Circle's `GatewayClient.pay` (`@circle-fin/x402-batching` `dist/client/index.js`) and the x402 reference client (`@x402/core` `dist/cjs/client/index.js`) both send `paymentRequired.resource` unchanged, so the next try matches what Circle's own client sends.
- **Impact**: The api.aisa.one header now carries `{"url":"/apis/v2/apollo/emailer_campaigns/search","mimeType":"application/json","description":"Paid resource"}`. `payment_payload` on the row holds that copy (at most 4 KB, inside the 32 KB cap). The leaf `resourceHash` and the ledger still use the absolute resource URL. Tests: `tests/arc-gateway.test.ts` (the 10/27 production resource, missing, non-object, the 4 KB edge, header before body) and `tests/l1-arc-gateway-lane.pg.test.ts` (through the runner: Gateway sends the document's resource, Base still sends `{ url }`, no resource falls back).
- **Commits**: this entry.

## 2026-10-28 Arc Gateway lane returns the seller's verifyingContract spelling in `accepted`

- **What**: `arcGatewayAcceptOf` in `src/lib/observatory/arc-gateway.ts` now keeps the seller's `extra.verifyingContract` string, but only after it matches the pinned `ARC_GATEWAY_WALLET` with case ignored (`gatewayEchoedVerifyingContract`). `signArcGatewayPayment` checks the match again before it signs and throws `gateway_verifying_contract_mismatch` otherwise (released as `request_error`, no money moves). The PAYMENT-SIGNATURE `accepted.extra.verifyingContract` is that seller string. The EIP-712 domain still signs the pinned wallet, and `ArcGatewaySigned.verifyingContract` (written to the row meta) is still the pin.
- **Why**: On 10/27 all three Gateway buys from api.aisa.one were refused with HTTP 402 `payment_requirements_mismatch`. The seller sent `0x77777777dcc4d5a8b6e418fd04d8997ef11000ee` and we returned the checksum form. The seller's `@circle-fin/x402-batching` middleware forwards our `accepted` and its own requirements to Circle Gateway `/v1/x402/verify`. The x402 reference server (`@x402/core` `paymentRequirementsMatchAccepted`) compares them with a JSON-string deepEqual, which is case-sensitive. Circle's own `GatewayClient.pay` sends the seller's accept object unchanged.
- **Impact**: Gateway lane only. Other lanes are unchanged. The `resource` change is the entry above. New test in `tests/arc-gateway.test.ts` uses the 10/27 production accept and checks `accepted` deep-equals it, the signature recovers against the pin, and a different or missing contract is refused.
- **Commits**: this entry.

## 2026-10-27 L1 purchases keep the 402 challenge and the signed payment payload (internal only)

- **What**: `x402_l1_purchases` gets two nullable jsonb columns, `challenge_402` and `payment_payload` (`scripts/sql/2026-10-27-l1-purchase-evidence.sql`, add only, and `schema.ts`). `challenge_402` is written in the same INSERT as the spend reservation. It holds the HTTP status, the source (`body` or the decoded `PAYMENT-REQUIRED` header), the full decoded 402 document (`x402Version`, all `accepts`, as the seller sent it) and the accept we picked. For Tempo it holds the `WWW-Authenticate` value and the parsed MPP challenges. `payment_payload` is written in the same UPDATE as `auth_nonce`, before the paid request goes out. It holds the decoded value of the one payment header (`X-PAYMENT`, `PAYMENT-SIGNATURE` or the MPP `Payment` credential). Every rail goes through these two statements: Base and the other EVM exact rails (Celo, Arc, BNB, Arbitrum, Avalanche), Arc Gateway, Solana, XRPL, Stellar and Tempo. Each column is capped at 32 KB of JSON. A larger value keeps its small fields and gets a `truncated` mark. The builder is `src/lib/observatory/purchase-evidence.ts`.
- **Why**: The Celo Prezenti milestone asks for each seller's 402 challenge, our signed payload and the result. The result (tx hash, error, timeout) was already on the row.
- **Impact**: Nothing public reads the two columns. A signed payload can be settled by anyone until it expires. `tests/l1-purchase-evidence.pg.test.ts` checks that export.csv, sellers/export.csv, the purchases API and the endpoint page reader do not carry them. It also checks that only the three writer files name the columns, and that no query reads the purchases table without a column list. Nothing secret goes in: no key, RPC URL or request header other than the payment header. A failed write stops the purchase in the same way a failed reservation or `auth_nonce` write does. Order of signing, budgets, caps and reservations are unchanged. **Apply the SQL to production before this deploy.** If it is deployed first, every L1 purchase row INSERT fails and L1 stops on every chain (no money moves). Apply `scripts/sql/2026-10-27-l1-purchase-evidence.sql` to production, check both columns in `information_schema.columns`, then push. A failed write of the two columns (the auth_nonce UPDATE included) is rethrown with only the SQLSTATE and the Postgres message. `redact.ts` and `log-safe.ts` also drop drizzle's `params:` text on every path, so a signed payload never reaches the logs or `raw_response_meta.error`.
- **Commits**: this entry.

## 2026-10-27 L1 primary candidates run the heavy checks only on the rows they reach

- **What**: The primary candidate SQL (no lane, no census) is now `lazyPrimaryTargetsSql` in `l1-runner.ts`. It folds `x402_l1_purchases` once per endpoint and skips the sweep window, cooldown and first purchase checks on endpoints with no purchase row, because their answer is fixed there. It sorts the rows that pass the cheap filters once, by every order key after C2. It walks that order twice, once for C2 rows and once for the rest, and stops each walk at the LIMIT. So the L0 latest verdict, the Gateway exclusion (`raw_accepts`) and the C2 check (`settlements`) run only on the rows a walk reaches. The two walks are merged and sorted again by the original keys. Lane and census SQL are unchanged. `primaryLazyWalk: false` (a test seam only) builds the old single statement.
- **Why**: The 10/27 08:32 JST run spent 49.85 s in the primary fetch (`primaryFetchMs`). The old statement ran those checks on all of the roughly 73k rows that passed the cheap filters before it kept 100. Production read (EXPLAIN ANALYZE, SELECT only, read-only transaction), server execution time: warm 1.93 to 1.97 s before, 0.59 to 0.61 s after. Buffer accesses dropped from 1.18M to 0.12M. Disk reads on the first run after a 1.5 h quiet gap were 11,891 after and 32,235 before (0.75 s and 2.54 s; the after query ran first). The C2 check read 386 settlements pages instead of about 6,500, and L0 was checked for 263 rows instead of 73,502. `withDailyFallback` reruns only on a missing table or column, and `settlement_daily` exists, so it did not run the primary twice. The 02:00 UTC run before this change took 11.9 s.
- **Impact**: Picked candidates are unchanged. `tests/l1-primary-lazy.pg.test.ts` compares the new and old SQL on 426 seeded endpoints and checks that they return the same ids in the same order. It covers daily and raw-only, the first purchase quota open and closed, three extraWhere forms, the lane exclusions, `onlyEndpointId` and six LIMITs. The production read matched at LIMIT 1, 7, 100, 400 and 3000. The LIMIT, the L0 pass rule, the cooldown, the signing gates, budgets, caps and reservations are unchanged. No index or migration.
- **Commits**: 7d0afb2a, and this entry.

## 2026-10-27 L1 setup runs the lane fetches in parallel, lighter lane SQL, interleaved lane head

- **What**: In `runL1Batch`, `laneFloorCandidates` now starts every lane fetch at once (`Promise.all`) and then builds the head in the old lane order (dedupe, host cap, counts), so the same candidates are picked. The head is interleaved: the first candidate of each lane in lane order, then the second of each lane, and so on. The order inside a lane and the place of priority hosts, retest, census and the Base candidates are unchanged. A lane whose fetch fails is still logged and gives 0 candidates. The lane SQL gets one extra filter before the lane condition (`laneNetworkPrefilterSql`): the primary network matches, or `raw_accepts @> [{"network": X}]`. The Gateway lane gets `raw_accepts @> [{"scheme":"exact","network":"eip155:5042","extra":{"name":"GatewayWalletBatched"}}]`. Both follow from the existing conditions, which stay as they were. Solana (`solana:%`) and Tempo get nothing. The candidate SQL builders moved out of `runL1Batch` into `l1TargetsSqlBuilders` with the text unchanged, so a read-only script and the DB tests can build the same SQL. The summary gains `primaryFetchMs` and `laneFetchMs` (per lane, only lanes that were queried). The public demo summary does not carry them.
- **Why**: Since the 10/26 12:35Z deploy, the first purchase starts about 60 s into a run instead of 19 to 20 s. Production read (EXPLAIN ANALYZE, SELECT only, 2026-10-27, median of 5): the lanes with a secondary accept branch expanded `raw_accepts` with `jsonb_array_elements` on all 77,868 active rows. Arc 1,197 ms to 450 ms, Gateway 815 to 273, XRPL 666 to 393, Celo 600 to 328, BNB 534 to 255, Arbitrum 932 to 726, Avalanche 547 to 275, Stellar 582 to 283. Solana and Tempo stay at 80 and 65 ms. The ten lane fetches took 16.6 to 17.4 s one after another, measured from a laptop with about 0.7 s of round trips per query. Run in parallel with the new SQL they took 4.5 to 6.0 s. The Avalanche and Celo host-spread wrappers were not the slow part: their two aggregates take a few ms. Primary (about 2.0 s), retest (1.2 s) and census (0.4 s) are unchanged.
- **Impact**: Picked candidates are unchanged. `tests/l1-lane-prefilter.pg.test.ts` checks that every lane, with daily and raw-only SQL, returns the same ids in the same order with and without the filter. The production read of all ten lanes also matched. Lane candidates now reach slow lanes (Avalanche, Stellar) before `L1_LANE_TIME_SHARE` cuts the tail. Signing gates, budgets, caps, reservations, the Base primary LIMIT and the L0 pass rule are unchanged. No index or migration.
- **Commits**: this entry.

## 2026-10-27 Lane candidates get at most half of an L1 run, so Base candidates are reached again

- **What**: In `runL1Batch`, a lane candidate (`candidate.laneChain !== null`, including the pinned Gateway candidate) is skipped once the run has used more than `L1_LANE_TIME_SHARE` of its 210 s budget. The default is 0.5. A value outside 0 to 1, or one that is not a plain decimal, falls back to 0.5. A skipped candidate gets no 402 request and no row. The summary gains `laneSkippedForTime` (also counted in `skipped`), `setupMs` (run start to the candidate loop, null when the run returns before it) and `attemptsByNetwork` (attempted purchases per signed network). The public demo summary does not carry the three new fields.
- **Why**: Lane floor candidates sit at the head of every run. They grew from 27 on 2026-10-20 to 45 (Arbitrum, Celo host spread, Avalanche), and the slow lanes (Stellar 10 to 12 s each, BNB, XRPL and Avalanche about 12 s each) used the whole budget. Base attempts fell from 170 to 250 a day to 90 on 10/24 and 55 on 10/26. The 10/26 02:00 and 17:30 UTC runs made 0 Base attempts. Since the 10/26 12:35Z deploy, the first purchase starts about 60 s into a run instead of 19 to 20 s. `setupMs` is there to find where that time goes.
- **Impact**: The order (lane floor, priority hosts, retest and census, then Base) is unchanged, and so are the signing gates, budgets, caps and reservations. Candidates whose primary network is a lane chain (`laneChain` null) are not affected. Lanes may buy fewer listings per run on slow days. Set `L1_LANE_TIME_SHARE=1` to turn the limit off in practice.
- **Commits**: this entry.

## 2026-10-27 Unprobed Circle discovery rows are probed before unprobed CDP rows

- **What**: In the C1 L0 order, unprobed `circle_discovery` rows within the cap (`floor(restLimit / 3)`) now come before other unprobed rows (CDP Bazaar, MPP directory, operator benchmark). Rows over the cap still sit behind probed rows. The cap is unchanged.
- **Why**: The Gateway lane had made 0 purchases. Purchase candidates need a latest L0 verdict of pass. The 1,902 Circle rows that only accept Circle Gateway were added on 2026-10-26 01:30 UTC and queued behind 18,660 older unprobed CDP rows, so none had ever been probed (production read, 2026-10-26).
- **Impact**: At most about 1,000 Circle rows a day get their first L0 probe (fewer when the reprobe and single-fail groups use the day's slots) until the backlog clears. Other unprobed rows wait one group longer. Purchases and the L0 pass gate are unchanged.
- **Commits**: this entry.

## 2026-10-26 Avalanche C-Chain purchase lane, off by default

- **What**: Avalanche C-Chain (`eip155:43114`) is a sixth pinned EVM purchase row, copied from the Arbitrum lane. Native USDC `0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E`, EIP-712 name "USD Coin" / version "2", `DOMAIN_SEPARATOR` `0xbbea200329a938bc3438984a49cb0732e66d66d7bd59c127abacc1710e77f7b3`, measured 2026-10-26T10:42:23.389Z on `https://api.avax.network/ext/bc/C/rpc` (`eth_chainId` `0xa86a`). The lane stays off unless `OBSERVATORY_AVALANCHE_L1_ENABLED` is exactly `true` and `AVALANCHE_RPC_URL` is set. Daily cap `L1_AVALANCHE_DAILY_CAP_USD` defaults to 2 inside the shared $25. Bridged USDC.e and `extra.name` `GatewayWalletBatched` are refused. One run takes at most two listings from the same host, and a host with no paid Avalanche attempt yet is tried first. The privacy page lists the public RPC `api.avax.network` and its revision date is October 26, 2026.
- **Why**: The Avalanche Team1 Mini Grant asks for a public purchase record on Avalanche. Production on 2026-10-26 had 902 active listings on 23 hosts that accept this native USDC as a secondary accept, and zero listings whose primary network is Avalanche.
- **Impact**: Flag stays off. No purchase runs until `OBSERVATORY_AVALANCHE_L1_ENABLED` and `AVALANCHE_RPC_URL` are set. The payer is the same Base EOA and needs Avalanche USDC. The settlement index and the on-chain re-read skip Avalanche until `AVALANCHE_RPC_URL` is set. Other lanes keep their order and caps.
- **Commits**: this entry.

## 2026-10-26 Keyed decision counts by chain, with no chain on keyless rows

- **What**: `scripts/sql/2026-10-26-decision-usage-chain.sql` is the only production script for this change. Run it on the production vouch database immediately before push. It is safe to re-run. It adds `decision_usage_daily`, `decision_usage_monthly_published`, and `api_keys.owner_relation`. A CHECK that already exists is left in place, so a re-run does not drop and re-add the check on `api_keys`. It does not alter `client_usage_daily`. Keyless calls stay a count per UTC day, client name, and route, with no chain. Keyed decision 200s increment `decision_usage_daily` per key, UTC day, and chain, apart from `api_usage`. `usageChainOf` uses `canonicalNetworkId` and lowercases an `eip155:` prefix, so `celo` and `EIP155:42220` both count as `eip155:42220`. `/api/v1/usage/monthly` and `/usage/monthly` publish owner counts by relation (`self`, `related`, `external`, unclassified) for chains in `PUBLIC_USAGE_CHAINS` (`eip155:42220`). `month` is `YYYY-MM` from 2026 through 2100. The current UTC month and a later month return 400 `month_not_closed`. A closed month returns 400 `month_not_published_yet` until 00:00 UTC on the 3rd day of the next month. The first read after that stores one row per relation in `decision_usage_monthly_published` with `INSERT … ON CONFLICT DO NOTHING`. Later reads use that table. A labeled relation with fewer than 3 owners shows `<3` and omits the call count. An unclassified relation omits the call count. Owners are `count(DISTINCT COALESCE(user_id, owner_snapshot, key id, replaced id))`. The response has no per-key row and no keyless section. The page states that calls made without a key are not counted per chain. Deleting an account or a key copies `owner_relation` onto `relation_snapshot` and replaces `api_key_id` with a new uuid that is not in `api_keys`. Deleting an account also sets `owner_snapshot` on all of its rows to one new random uuid, so the account still counts as one owner. Deleting one key keeps `owner_snapshot` as the account id (`docs/operations/account-deletion.md`). External labels need evidence beyond the sign-up email, because an owner with two extra accounts could otherwise difference one other owner out of the 3-owner floor. Published rows are never deleted or rebuilt. `/usage/monthly` is noindex.
- **Why**: Storing a chain on a keyless count would keep the network of a listing the caller looked up. The existing promise is that looked-up URLs and queries are not stored with those counts. A per-key public row can name one caller's volume. Counting keys lets one person cross the floor of 3 by holding three keys. An unclassified relation accepts every new key, so its call total would move when someone creates a key. Reading the current month again would show whether a call landed between the two reads. Changing a label after publication would move a closed month. A chain outside the published list does not belong on that table. `celo` and `eip155:42220` would otherwise split one chain. Dropping a key without a snapshot would move that month's calls out of `external`.
- **Impact**: Decision responses stay the same when the usage write fails. The write stays in `after()`. Billing in `api_usage` is unchanged. Old code keeps working after the script. It does not read the new tables, and `owner_relation` allows NULL, so an insert that omits the column still runs. `client_usage_daily` still upserts on `(day, client, route)`. Operator queries that show a key id stay in `docs/operations/` and are not on a public URL. A label change during the two days after a month closes still affects the first publication. A label change after that publication does not.
- **Commits**: `ea430957`, `7c663338`, `2e3c0b61`, `1af5c766`, and this entry.

## 2026-10-26 Idempotent decision save binds expires_at as an ISO timestamp

- **What**: An idempotent decision save binds `expires_at` as an ISO timestamp. Keyed decision counts, the public monthly table, and the production SQL are in the entry above. The Celo lane host spread is already on origin/main in `34dfea05` and `76554259`. origin/main has no handoff section for that spread. This entry does not restate it.
- **Why**: A Date bound for `expires_at` made the local driver throw. The save is swallowed, so the replay ran the decision again and the counter incremented twice.
- **Impact**: A replay of the same Idempotency-Key is not counted again. This entry does not change Celo lane order. Production DDL timing, the public table, and the privacy policy text are in the entry above. Operator steps for relation labels are in `docs/operations/api-key-owner-relation.md`.
- **Commits**: `ea430957`.

## 2026-10-26 schema.ts declares x402_discovery_payees_chain_seen_idx

- **What**: `x402DiscoveryPayees` in `src/lib/db/schema.ts` now declares `index("x402_discovery_payees_chain_seen_idx").on(t.chain, t.lastSeenAt)`, matching production (`btree (chain, last_seen_at)`, no WHERE) and `scripts/sql/2026-09-17-discovery-payees.sql`.
- **Why**: `npm run db:drift` against production showed one line, `DROP INDEX x402_discovery_payees_chain_seen_idx`. A `drizzle-kit push` would have dropped the index.
- **Impact**: Schema declaration only. No DDL was run on production; the index already exists there. `db:drift` should report no drift.
- **Commits**: this entry.

## 2026-10-26 Buyer check for a Circle Gateway batch, on the methodology page

- **What**: The methodology page has a section, Checking a Circle Gateway batch as the buyer (`#gateway-batch`). It states the three buyer steps (signed nonce, the Circle Gateway API, the negative debit in `submitBatch` calldata), the settle / refute / defer rule, and the signature time rule (`validAfter` plus 600 seconds, 60 seconds of clock margin). Two public Arc transactions are the examples (50 rows, 4.119 USDC and 40 rows, 3.214 USDC). The arc-delivery-receipts README points at the same section. Seller names and per-seller delivery rates stay out of both.
- **Why**: Other Arc developers can run the check vet402 already ran on real batch transactions. Batch settlement has no separate transaction for each payment. The page calls that a tradeoff of the design.
- **Impact**: Docs and the claims registry. No payment, no flag change, no schema change.
- **Commits**: this entry.

## 2026-10-26 Incomplete fetches do not delist, and PATCH stays measured with GET

- **What**: Two sentences in the entry below are withdrawn. An incomplete fetch of the CDP Bazaar or of Circle x402 discovery does not run the delist reconcile. The other catalog lists a key when its latest snapshot is complete and contains the key. When that snapshot is incomplete and an earlier complete snapshot exists, the listed set is every snapshot from that complete day forward. A key added by a partial fetch after the last complete snapshot stays listed when a later partial fetch does not read its page. When ownership of a shared row moves and the method changes, the previous `resource_id` is written to `x402_resource_aliases`, and `getResource` resolves the old id to the new row. `quality_calls_30d`, `quality_payers_30d`, `quality_last_called_at`, and `declared_input` stay when the incoming catalog has no value. A Circle item with no bazaar declaration counts as no `declared_input` value. PATCH and PUT are stored with method null and measured with GET, as they were before this lane. Measuring a declared PATCH or PUT without changing the published `resource_id` is left for later. The FAQ payable clause also says the service serves the resource when paid, matching Circle's get-listed page read on 2026-10-26.
- **Why**: A listed set of today's partial keys plus only the latest complete snapshot dropped a key that a later partial fetch had added. The next complete fetch then recorded it as relisted. Skipping PATCH and PUT rewrote published `resource_id` values. An owner move across methods did the same with no alias.
- **Impact**: A day whose own fetch is incomplete records no delist. A later complete fetch still delists a key that both catalogs lack on the reading above. Public `resource_id` values stay on the GET basis when the catalog declares PATCH or PUT. An id from before an owner move still opens the row.
- **Commits**: uncommitted.

## 2026-10-26 Circle x402 discovery is a listing source

- **What**: `circle_discovery` is a listing source (`https://api.circle.com/v2/x402/discovery/resources`, name "Circle x402 discovery"). The existing `/api/cron/catalog-sync-aux` run at 01:30 UTC fetches it after the MPP directory. No cron was added. `parseCatalogItem` reads `metadata.method` and `metadata.description` only when `extensions.bazaar` is absent, and does not treat `metadata.input.body` as a body to send. The client caps `limit` at 200. A resource present in both the CDP Bazaar and this catalog is one row, owned by whichever source wrote it first. Accepts are stored per source in `accepts_by_source`, and `raw_accepts` is the union of those slices. When the owner's latest complete fetch lacks the key and the other catalog still lists it, `source` moves and the scalars and accepts are replaced with that catalog's values. A delist of a shared row requires the other catalog's absence to be proven. See the entry above for the incomplete-fetch rule that replaced the union of one incomplete snapshot with the previous complete snapshot. Snapshots store `complete`. MPP rows stay separate. A partial unique index keeps one `resource_key` across the CDP and Circle pair. Circle items with no Bazaar extension store a signable mainnet exact as `network`, then an Arc Gateway accept, then the first accept. CDP Bazaar items still store `accepts[0]`. The native Arc lane ignores `GatewayWalletBatched`. Circle rows with a stored Base network are Base purchase candidates and share the first-purchase quota and the UTC-day budget with CDP rows. In the C1 run, unprobed `circle_discovery` rows take at most one third of the remaining places. PayAI's fetch in the aux cron stops after 90 seconds. PATCH and PUT stay stored as an undeclared method and are measured with GET. See the entry above.
- **Why**: The Gateway lane was on in production on 2026-10-25, and the 21:00 UTC+9 purchase found 0 Gateway candidates. vet402 ingested only the CDP Bazaar and the MPP directory. Gateway sellers are on Circle's own catalog. Review before merge: a shared row could stay active after both catalogs dropped it, a same-day rerun could record two delists, the owner never moved so stale price and payee stayed public, Gateway-first accepts were counted as Ethereum, and Gateway rows filled the native Arc lane.
- **Impact**: Aux `maxDuration` stays 300. Circle's own fetch deadline is 60 seconds. PayAI stops at 90 seconds and upserts the payees it read. A run that stops early upserts the pages it read and does not delist from that fetch. Overlapping rows keep both catalogs' accepts across the 01:30 and 13:00 runs. CDP-only rows still replace `raw_accepts`. A CDP delist is withheld while Circle still lists the key, or while Circle's absence is not proven. Gateway-only Circle rows are stored as Arc, so `byChain` does not count them as Ethereum. They are not native Arc purchase candidates. Circle rows that store Base share the first-purchase quota (120) and the day's budget with CDP. C1 still probes CDP unprobed rows in the same group as before. PATCH and PUT are still probed with GET. Public copy names the source "Circle x402 discovery" and states the Circle listing rules, the delist rule, the network rule, and the C1 cap.
- **Commits**: `10fdd491` (source, public copy, tests). Review fixes are uncommitted.

## 2026-10-25 Arc Gateway lane is on in production, DeliveryLedger deployed

- **What**: Production env now has `OBSERVATORY_ARC_GATEWAY_L1_ENABLED=true` and `L1_ARC_GATEWAY_DAILY_CAP_USD=0.3` (redeployed 19:55 JST). The payer `0xc9c7…1670` holds 10 USDC in Circle Gateway on Arc (owner deposit with depositFor). DeliveryLedger is at `0x1c9c78007d66c62c23db6795b4ebdee248c63c1b` on Arc mainnet (tx `0xcd51164f…6171`, block 27783460). The recorder is `0xC07FbE308913e51a88A51Ab4315d1EcE3B883284`, a key used only for day roots. The record is `ops/arc-gateway/deployment.json`.
- **Why**: Circle Grants Milestone 1 (Gateway settlements matched by the Gateway API, and a day root on Arc for 30 days in a row).
- **Impact**: The first Gateway purchase is the 12:00 UTC l1-purchase run, and the first match is the 14:00 UTC verify run. At 0.3 USD a day the 10 USDC deposit lasts about 30 days. Day roots are not sent yet. The anchor script still refuses to send, and a day root is final 8 days and 100 seconds after its UTC day.
- **Commits**: this entry and `ops/arc-gateway/deployment.json`.

## 2026-10-25 Gateway reconcile reads 2000 rows, flag still off

- **What**: One Gateway pass loads 2000 rows. The native verifier still loads 200. One fifth of the Gateway rows is reserved for purchases already looked up (absent, pending, failed, or a charge still open). An HTTP error or an incomplete transfer page does not add the buyer to buyersBlocked. The failed row stays without nonceLookup. The signature time rule remains the block on a batch that could still contain that authorization. The verify cron stays at `0 14 * * *`.
- **Why**: The shared limit of 200 filled up before the 75 second read budget. A price under one cent can buy more than 200 rows inside the 2 USD daily cap. Rows already looked up then waited until every unread row was done, so a charge that landed later did not settle. One HTTP 500 from Circle also stopped every batch for the single buyer, including a batch signed earlier than the failed lookup.
- **Impact**: The lane flag stays off until `OBSERVATORY_ARC_GATEWAY_L1_ENABLED` is the exact string `true`. A batch signed after an unread failed lookup still waits. Pending rows still do not expire. A debit below the row sum still refutes.
- **Commits**: `7eb007f2` (fix), `931f5f13` (tests).

## 2026-10-25 Gateway reconcile writes a judged batch, flag still off

- **What**: One Gateway pass may read for 75 seconds inside the verify cron. Writes of rows already judged sit outside that clock. A budget stop ends the pass and does not block the buyer. The next pass continues from the oldest row whose nonce is still unread. An unread authorization blocks a batch only when its signature time, validAfter plus 600 seconds, is at or before the batch block time minus 60 seconds, and a later unread signature does not stop the batch. A debit smaller than the vet402 rows in that batch refutes. A larger debit stays deferred and is counted on the summary. Pending stays deferred after the grace window. Only an absent or failed lookup expires. Two Arc mainnet batch transactions pin the submitBatch decode, and the buyer debit matches the published round total. Stellar counts as signable only for the USDC assets this service pays. Day record bounds are UTC. The anchor script stops when either public address is unset.
- **Why**: With the flag on, a full day of rows could pass the old 8 second read and leave every judged row unwritten. A mixed debit larger than the vet402 rows could refute a good batch. A pending lookup could expire a charge that might still land. The inner submitBatch layout was not pinned to a real transaction.
- **Impact**: The flag stays off until `OBSERVATORY_ARC_GATEWAY_L1_ENABLED` is the exact string `true`. Native verification keeps an 8 second floor inside the same cron budget. A pending row can hold that UTC day's root open. The root is final 8 days and 100 seconds after the UTC day ends, once every row from that day is verified. `gateway_not_charged_expired` stays out of the public decision statuses.
- **Commits**: `dad89dfc` and `2d79809c` (fix), `222a1b2f` and `d15202f5` (tests), `8f2390c8` (Stellar USDC and UTC days), `8c1d30f7` (sellers r6 test clock).

## 2026-10-25 Arc Gateway review fixes, flag still off

- **What**: The verifier sums the vet402 rows that share one batch transaction, after each nonce lookup stores `circleGateway.batchTxSeen`. A sibling whose nonce is still unread defers the batch. An accept with `maxTimeoutSeconds` above 604900 is refused, and a returned signature whose remaining window exceeds that cap is dropped before a row or a payment header is written. No seller response, HTTP 402, and HTTP 500 stay `settle_failed`. HTTP 200 with no receipt stays `delivered_no_receipt`. The verifier can promote those signed rows to `settled` once the Gateway API shows the charge. An uncharged row past `validBefore` plus 24 hours becomes `gateway_not_charged_expired`. A refute reads the buyer debit from the batch calldata and defers when that debit cannot be isolated from other movement. Each Gateway API call times out after 2 seconds, inside an 8 second budget, and native verification continues after that budget. The rail pays a listing when no other enabled chain has an accept vet402 can sign. With the flag off, the candidate SQL matches the selection from before this rail. The balance read uses the Gateway balance API. A failed balance read is logged. `over_cap` is returned for an amount above the per-purchase cap. `DeliveryLedger` rejects a zero recorder and a delivered count above purchases. `scripts/arc-gateway-anchor.mjs` stops when the public recorder address equals the public payer address. `scripts/arc-gateway-records.ts` writes one UTC day of records json and does not send a transaction. A Gateway refusal falls through when another rail can sign. With the flag on, `onlyEndpointId` can buy the named Gateway listing. `docs/openapi.yaml` and `public/llms.txt` say `circle_gateway` is absent while the flag is off.
- **Why**: Independent review of the Gateway rail. The tree with the flag off was safe to merge. These gates are required before the flag turns on. A buyer with 100 transfers would defer each later group. A large `maxTimeoutSeconds` would sign an open-ended authorization. Seller responses were ignored. Uncharged rows could fill the verifier queue. A shared block could refute the wrong batch. A stuck Gateway API could stop native verification.
- **Impact**: The flag stays off until `OBSERVATORY_ARC_GATEWAY_L1_ENABLED` is the exact string `true`. A Gateway row that reaches `settled` keeps `tx_hash` empty, so `ingestL1` (which requires `status = settled` and `tx_hash IS NOT NULL`) does not take it, and the registry hook does not run for that row. The batch transaction stays on `raw_response_meta.circleGateway.batchTx`. `gateway_not_charged_expired` is not a seller refutation and is left out of the public decision statuses and the cooldown list.
- **Commits**: a7ba47eb (fix), c33954de (tests).

## 2026-10-25 Circle Gateway rail on Arc, off by default

- **What**: A second rail on eip155:5042 pays a listing only when the live challenge has a pinned GatewayWalletBatched accept and no signable native Arc USDC accept. `OBSERVATORY_ARC_GATEWAY_L1_ENABLED` must be the exact string `true`. Default off. The daily cap is `L1_ARC_GATEWAY_DAILY_CAP_USD` (default 2 USD, 0 stops the rail) and does not consume the native Arc cap. A signed row stays `settle_claimed` until the Circle Gateway API names a batch transaction and the buyer's GatewayWallet debit in that transaction matches the charged authorizations. `settlement_source` can be `circle_gateway`. The batch transaction is stored beside the row, not in `tx_hash`. `ops/arc-gateway/DeliveryLedger.sol` and `scripts/arc-gateway-anchor.mjs` prepare a daily Merkle root. The script prints the deploy and anchor commands and refuses `--send` and `--broadcast`.
- **Why**: Circle Grants milestone 1. Many Arc x402 sellers accept only through Gateway. The native Arc lane still refuses that signing domain.
- **Impact**: Nothing is paid on this rail until the flag is exactly `true` and `ARC_RPC_URL` is set. Native Arc purchases are unchanged. Gateway rows do not raise the public score and do not appear on the home receipt, because `tx_hash` stays empty. A deposit into Circle Gateway and the DeliveryLedger deploy stay manual.
- **Commits**: `2ae33830` feat(l1): pay Gateway-only Arc listings through Circle Gateway, off by default. `7ce483e3` docs(l1): the Arc day-root recorder is its own key, not the payer. `6425a6c3` test(l1): Gateway DB tests compare plain rows, the lane floor lists arc_gateway, G28 breaks the zero cap at its source.

## 2026-10-24 Other measurement services leave settlement_30d_real

- **What**: Payers whose own public page describes measurement or inspection are stored as wash_flag `measurement` and published as `settlement_30d_measurement`. The list is Crosspeel `0x8d2a47cbd262e1bc5ee0645c81899f9896957d37` and Mizan `0xe3badbd4f38214b9eae528a1a5398f6678f63fb3` on Base, each with that page, at `/observatory/methodology#measurement-payers`. `settlement_30d_test` stays the wallets vet402 pays from. `scripts/backfill-measurement-payers.ts` is dry-run unless `--apply` is passed. A 33 minute burst was measured on the local mirror `vet402_mirror_r7a` (settlements from 2026-08-30 through 2026-09-29) and was not implemented. Outside the list, 1,314 payers with wash_flag none also reached 23 payments in some 33 minute window on one route (2,244 payer-route pairs). 470 of those payers also appeared on 3 or more UTC days.
- **Why**: Public issue kzmttkc/vet402#43. Those payments were sitting in `settlement_30d_real`.
- **Impact**: After `npx tsx scripts/backfill-measurement-payers.ts --apply` against the production database, `settlement_30d_real` drops by the rows that move and `settlement_30d_measurement` rises by the same payments. This session did not run that command. Clients that recompute real as raw minus self_deal minus circular minus test need to subtract measurement as well. The published `settlement_30d_real` is wash_flag none. The two generic node payers from the issue stay in the real count.

- **Backfill run**: Production backfill applied 2026-10-24 by vet402.com: 840 daily rows, 1,632 payments moved to measurement. A second dry run reported 0.
## 2026-10-24 Public names, withdrawn routes, API catalog, dispute path

- **What**: `l1.byChain` and the L0 chain table keep the join key in `chain` and add `label` (Base, Solana, Tempo, XRPL, Celo, Arc, Stellar, BNB Chain, Arbitrum One) plus `network` (CAIP-2). Screens read `label`. FAQ Q3 names the three measurements. The footer links to /sellers. The blog subtitle and the 2026-07-21 note separate a purchase record from the score. The SDK package description matches that. A catalog status of `delisted` with a fail streak is `withdrawn`, left out of `publishedFail`, and counted as `withdrawnFail`. The record page, the register, /sellers, the state page, and the L0 CSV use that word. One corrections entry dated 2026-10-24 records the counting change. /docs/api lists every path in `docs/openapi.yaml`. `GET /api/v1/guarantee/quote` stays out of both, because the route is off. The endpoint record's dispute section names support@vet402.com, links to /corrections, and states the next L0 run from the cron in vercel.json. The observatory band now counts withdrawn in the same four-word denominator as /observatory/state, and the withdrawn sentence names only the public L0 fail count.
- **Why**: The public surface was still joining screens on raw ids (`stellar:pubnet`, `BSC`), describing vet402 as a score company, counting a seller-withdrawn route as a failure, omitting public routes from the human API page, and leaving a dispute without an address or a re-probe time.
- **Impact**: JSON `chain` is unchanged, so a caller joining on `BSC` still matches. `publishedFail` no longer includes a delisted fail streak. Probe rows are not rewritten. The pay-or-refuse decision still treats a two-fail streak as fail, including a delisted one. npm is not published from this change.

## 2026-10-23 README lists the nine chains vet402 buys on

- **What**: README gets a "Chains vet402 buys on" section near the top: one row per chain with the network id, the asset paid and the whole-ledger counts read from /api/v1/observatory/state at 2026-10-23 09:10 UTC, and a BNB Chain paragraph (USD1 by EIP-3009, every settled row nonce-bound, a grep of the public export for eip155:56).
- **Why**: The grant session asked for BNB Chain in the README that the BNB Chain Builder Grant links to. It had no chain list at all, so every chain is listed the same way.
- **Impact**: Docs only. The counts are dated and the section points to the live state page.

## 2026-10-22 Arbitrum One lane turned on

- **What**: Production now has `OBSERVATORY_ARBITRUM_L1_ENABLED=true` and `ARBITRUM_RPC_URL` set to the Offchain Labs public RPC (`arb1.arbitrum.io`). The privacy page lists that RPC and its revision date is October 22, 2026.
- **Why**: The first Arbitrum One purchase is due by 2026-10-31. The payer `0xc9c7b38C0942914fC8EA12063BC92dcd3b581670` holds 10.0 native USDC on Arbitrum One and 0 USDC.e (balanceOf read 2026-10-22 23:46 JST). The public RPC returned a receipt about one million blocks old with status 1, so the daily re-read can use it.
- **Impact**: Arbitrum purchases stay inside the 2 USD daily cap. The declared query is not sent on Arbitrum yet, and request-query.ts has no Arbitrum row until it is.

## 2026-10-22 — Arbitrum One (eip155:42161) purchase lane, off by default (OBSERVATORY_ARBITRUM_L1_ENABLED)

- **What**: Fifth row of the pinned EVM payer table: chain id 42161, native Circle USDC `0xaf88d065e77c8cC2239327C5EDb3A432268e5831`, EIP-712 domain "USD Coin"/"2". Measured by RPC against https://arb1.arbitrum.io/rpc on 2026-10-22T11:16:31Z. The domain hash computed from the pinned row equals the token's own `DOMAIN_SEPARATOR()` (`0x08d11903…112c78`), and a test recomputes it. Bridged USDC.e is never signed for. Same places the Celo lane touches: own daily cap `L1_ARBITRUM_DAILY_CAP_USD` (default $2, 0 stops the lane), runner flag and lane floor, catalog-declared Arbitrum payees, ledger asset, payer balance read as "arbitrum", settlement re-read and index requiring `ARBITRUM_RPC_URL` (no silent public-RPC fallback), late recovery by a nonce-bound chain read, arbiscan receipt links, `.env.example`. Public copy does not name Arbitrum as a supported purchase chain while the lane is off.
- **Why**: A production Arbitrum One purchase is due by 2026-10-31 (Arbitrum Open House Dubai). CDP Bazaar measurement on 2026-10-21: 5,890 of 28,000 listings / 331 hosts accept `eip155:42161`.
- **Impact**: Nothing is paid on Arbitrum until the env flag is exactly `"true"`. The payer is the existing Base EOA (`OBSERVATORY_WALLET_PRIVATE_KEY`). Index `eth_getLogs` windows: 2,000-block chunks (public RPC answered a 2,000-block native USDC Transfer query with 7,313 logs and refused 5,000), 310,500 blocks/day (278.25 ms/block measured), 2-day max per run, 3-day initial lookback, 256 confirmations (~71 s). Paid request wait stays at 20 s.

## 2026-10-22 Public type scale, tap size, and a richer first page

- **What**: Public type now steps at 12, 13.5, 15, 17, 20, 28, 44 and 64 px. Body stays 15px on a small screen. Table headers are 12px. Section headings share one size and a 64px gap. Focus is a 2px navy outline offset 2px. The same outline is paper white on a navy surface. Figure 1 draws lines 1 to 5 in 1.6 seconds. Reduced motion shows the finished figure. The ledger sentence and each chain row carry a thin share rule. Answered 2xx is solid. The rest is a hatch in the same navy. The receipt gains a perforation and a SETTLED mark. Up to five newest settled purchases from the same one day export window sit under the receipt.
- **Why**: The owner asked for type, tap size, overflow, and a richer first page inside the RFC paper world.
- **Impact**: Inputs on a small screen are 17px, so iOS still does not zoom. `/ethonline`, `/tokyo`, `/rwa`, and `AI_USAGE.md` are untouched. Receipt words and the delivered judgment are unchanged. On a narrow screen the bibliographic lines above the title collapse to the page kind, one line of links, and the read time, and from 1024px up the data pages use the same 1200px sheet as the front page.
- **Review fixes**: The narrow-screen collapse applies only to pages marked doc-head-compact, so endpoint records, agent pages, `/decisions`, and the submission pages keep every bibliographic line and the stacked layout from before. The header and footer hold 1200px from 1024px so the nav stays put between pages. Code panels keep a navy outline and only their copy button turns white. The latest purchases table bolds only yes.

## 2026-10-22 Home: direction C is the front page

- **What**: `/` now opens on the direction C screen. A bibliographic line, the heading, Figure 1, and the seller-domain check sit above a ledger sentence whose numbers come from the cached observatory read. When the last day of the public export has a settled row, that purchase is printed once as a paper receipt. The chain table adds a Paid, no 2xx column (settled minus delivered on that chain). The three definition rows, the two entries, the memo from the RFC header down, the three JSON-LD blocks, and the existing click names stay.
- **Why**: The owner selected that prototype as the production front page. The receipt uses the same window as `export.csv?days=1`, read in process. The page does not call itself over HTTP and does not set `force-dynamic`.
- **Impact**: The two-count ledger block is no longer drawn on `/`. `LedgerSection` stays in its file so its tests still render it. `#gap` had no figure, so none was removed, and the sections from `#gap` down keep their copy and order. The contrast gate allows a white field border when the field text is white, because that field sits on navy (white at 40% over `#233456` is 3.34:1). `/ethonline`, `/tokyo`, `/rwa`, and `AI_USAGE.md` are untouched. The receipt now uses isDelivered, a held 4xx row reads held, inconclusive, the example decision is loaded from that purchase endpoint id, and the lowest chain share uses the deliveryRatePct denominator (l1.byChain now includes inconclusiveSettled).

## 2026-10-22 — Stellar technical architecture document for SCF #46
- **何を**: `docs/stellar/technical-architecture.md` を足し、`contracts/README.md` から1行でリンクした。Stellar の payer、行と digest、day file、Merkle と proof、root 契約、日次ジョブ、escrow、決定 API、信頼モデル、T1〜T3 の計画と確認方法、テスト計画を一か所にまとめた。
- **なぜ**: SCF #46 の Build Award 本提出の必須欄 "Technical Architecture Document"（Stellar に特化した公開文書）。
- **影響**: 文書だけ。独立レビュー 90（高1）→ 96 で合格。

## 2026-10-22 — Stellar roots: the daily commit job passed --source and --network after "--"
- **何を**: `contracts/stellar-roots/tools/commit-day.sh` の `writer_call` が `--source` と `--network` を `--` の後ろに付けていた。stellar-cli はそれを契約の関数の引数として読み、使い方のエラーで終わる。`writer_call` は、最初の `--` の前にその2つを入れる（`--` の無い `contract extend` は末尾）。
- **なぜ**: 2026-10-21 15:11 UTC から毎時の実行が "could not read the chain" で止まり、2026-10-20 の root が入らなかった（10/18・10/19 は手で流した実行で入っていた）。グラントの T1「testnet に30日続けて毎日 commit」の起点に関わる。
- **影響**: 直した版を launchd の置き場（~/.local/share/vet402-stellar-roots/）に入れ、2026-10-20（day 20746・15 行）を commit した（tx 05b1c7af883eb9f234394acb1a5a91d32ea439ff9edc8448d39ad20d3c9b779a）。`tests/stellar-roots-writer-call.test.ts` は、`--` の後ろの `--source` を拒む偽の stellar で3通りの呼び方を固定する（直す前の版では落ちる）。

## 2026-10-21 — L0 puts drifted published fails and fresh disputes at the front of every tier

- **何を**: Every L0 batch (`c1`, `c2`, `all`) now measures up to 50 priority listings before the ordinary queue. Priority listings are active and not path templates, and their latest probe is older than 60 minutes. They come in three classes, in this order: (0) a published fail whose newest compared probe recorded a catalog declaration (`price_amount`, `price_asset`, `pay_to`, `network`, `method`) that no longer matches the current row. The compared probe is the newest of the two publishing rows that is not a reach failure (`dns`, `timeout`, `network` with no `declared`), so one timeout on a priority re-probe does not drop the listing. When both publishing rows are reach failures, the fail is about reach and the listing is not in class 0, (1) a published fail that rests on a probe recorded under the earlier rules (`needsRuleChangeReprobeSql`, also when the latest row has no `declared`) and is outside the c1 listing window (`last_seen_at` older than 30 days, since c1 already puts the in-window ones first), at most `RULE_CHANGE_PRIORITY_PER_HOST` (25) per host, (2) a dispute from the last 7 days that is newer than the latest probe. Disputes only take the places the two fail classes leave, so a flood of form disputes cannot push a drifted fail out. Signed disputes are read from `disputes`. Form disputes are read from `record_subscriptions` (`kind = dispute`), which is where the record-page form already stores them. A dispute is waiting while its `created_at` is after the latest `probed_at` (equal counts as probed), and the queue key is the oldest waiting dispute. Re-sending the form with the same address keeps `created_at` while that dispute is inside 7 days and no probe has landed since, so a re-send cannot move it. The priority part runs under the `l0-priority` lease in `job_leases` (330 s), taken with `acquireLeaseFailClosed`, so overlapping `c1` and `c2` runs do not both measure it. A run whose lease is held, or whose lease upsert throws, skips the priority part and runs the ordinary queue. A run has two stages. The priority stage runs first, with one request in flight per registered domain and at least 1 second between starts on that domain. The lease is released when that stage ends, and then the ordinary queue runs in the usual worker pool. The priority set holds at most 5 listings per registered domain across the three classes, and 50 in total. SQL caps 5 per host and reads pages of 200 rows (`OFFSET`, up to 10 pages), and `fillPriorityByDomain` caps 5 per registered domain and reads the next page until 50 are filled, so one domain at the head of the order cannot crowd out drifted fails on other domains. In the priority stage each request has a total limit of 10.5 s including the body read (`withTotalLimit`, `PRIORITY_REQUEST_TOTAL_MS`: the probe's own 10 s timer plus 0.5 s for the abort to land). A request over that limit is dropped without a probe row (`priorityAbandoned`), and its endpoint lease is left to expire. The ordinary queue keeps its current behaviour, since dropping the row there would change what an ordinary run records. Just before each request (priority and ordinary), `makeRequestGuard` skips a listing this run already started, then takes a per endpoint lease `l0:endpoint:<id>` in `job_leases` (30 s, `acquireLeaseFailClosed`, skipped as `skippedBusy` when held or when the upsert throws), and then, in `c1` and `c2`, skips a listing that has a probe row in the past 60 minutes (`skippedRecent`). The endpoint lease is released after the row is written. The recent probe SELECT, the request, and the row write sit in one try/finally after the lease, so an exception in any of them releases the lease and skips only that listing (`itemErrors`, logged), and the priority stage and the ordinary queue go on. Two overlapping runs therefore never have requests in flight to the same endpoint, even before either has written its row. The `c1` and `c2` ordinary queues also skip a listing probed in the past 60 minutes at selection (`all` does neither 60 minute check, since it is the manual and test tier). Round 2 had put the priority and ordinary items in one shared pool. Round 3 review found that ordinary items on the same domain then started alongside a running priority item with no spacing, so this change goes back to the two stage shape. Catalog sync does not store a declaration-changed timestamp (`last_seen_at` moves on every upsert, and `catalog-diff` only records delist, relist, and settle_drop), so class 0 compares the values stored on the latest probe. Public text: the record page, the post-submit line, and the subscribe API `note` choose their sentence from the listing (`formDisputeReprobeOf`). An active non-template listing gets the priority list facts (probed before the ordinary queue of that run, one run at a time, up to 50 a run and 5 from one site, fails first, 60 minutes, 7 days, the `vercel.json` `l0-probe` time, and that another L0 run can come first), and says a new probe is added to the history when a run measures it. A delisted or path-template listing gets one sentence saying the form does not put it on the re-probe list, and why. Terms §8 uses the same sentence. The front page uses a short version that still names the path template rule, the 60 minute wait, and the 7 day drop. The operator mail repeats the public sentence for that listing and has no semicolon. The front page no longer says one probe cannot produce a pass: one failing probe does not publish a fail, and one passing probe becomes the published verdict until the next probe (`publishedVerdict`).
- **なぜ**: A published `price_mismatch` stayed up for 16 days after the catalog price matched the live 402, because the listing had left the c1 window and the oldest-first pass over the rest of the catalog had not reached it. A seller who filed the record-page form only received a mail to the operator and was not told whether a re-probe would come. The first version of this change (review NO-SHIP 86) promised the next run for every listing, put disputes ahead of drifted fails, let a re-send jump the queue, and had no test that ran `runL0ProbeBatch` without a database.
- **影響**: No schema change. L0 is still an unpaid request. A signed dispute that already remeasured is not probed again by this queue. Form disputes are not measured at submit time. A dispute that no run reaches within 7 days leaves the list (the text says so). A request dropped at the priority total limit can still be sending its body in the background for a while. Its endpoint lease expires after 30 s.
- **検証**: `npx eslint src --quiet` (exit 0), `npx tsc --noEmit` (exit 0), `npx tsx --test tests/reprobe-priority.test.ts` (pass 18, fail 0, includes a source test that `runL0ProbeBatch` takes the fail-closed lease, selects the priority set, finishes the priority stage and releases the lease before the ordinary pool, and calls the guard before `probeEndpoint`, plus tests for the guard, the 5 per domain cap, and a timeout row keeping a listing in class 0), `TEST_DATABASE_URL=postgres:///vet402_observatory_test npx tsx --test --test-force-exit --test-concurrency=1 tests/reprobe-priority.pg.test.ts` (local test DB, pass 16, fail 0: a recent probe SELECT that throws leaves no lease row and the rest of the batch runs, two overlapping runs where the second sends nothing to the endpoint the first is still waiting on, a slow body priority request dropped at the total limit while the stage moves on, the domain cap filled from the next page, drift before dispute, the legacy class before dispute, delisted, path template and 60 minute skip, lease held, re-send keeps `created_at`, a timeout row keeps the drifted fail first, the c1 ordinary queue skips a listing probed 30 minutes ago, an ordinary item on the same registered domain does not start until the priority item ends, and a row written after selection makes the next request skip). The other DB tests that run `runL0ProbeBatch` or `submitSubscription` (`coverage-rollup-window`, `l0-accuracy`, `l0-mpp-request-shape`, `l0-rule-change`, `record-subscriptions-optin`) also pass on the local test DB (44 tests with this file, fail 0), `npx tsx --test tests/claims-registry.test.ts` (fail 0), `npx tsx --test 'tests/**/*.test.ts'` (`ℹ fail 0`). Removing the `selectReprobePriority` call, reversing the class order, letting a re-send set `now()`, comparing against a reach-failure row, turning off the pre-request guard, ignoring the endpoint lease, removing the priority total limit, or letting the priority stage overlap the ordinary queue each turns these tests red.
- **既知・後回し**: Round 5 review medium (the 10.5 s priority limit stops the wait but not the body transfer, so a later request to the same registered domain, or a second run after the 30 s endpoint lease expires, can overlap a slow body) and low 2 (the signed dispute route and the verification request drain probe without taking the `l0:endpoint:<id>` lease) are known and deferred to a follow-up.

## 2026-10-21 — Seller cards open with three plain sentences, and the list and the sellers CSV say attribution is under review (audit A-16, A-17)

- **何を**: Each `/sellers/[host]` card whose latest Base row is not delivered now opens with three sentences from `cardLead()` in `SellersViews.tsx`: what happened (the recorded HTTP code), whose side and why, and what the seller can do plus the earliest next purchase from `next-buy.ts` ("with no booked time"). A signed row inside the 90 minute late-link wait shows Result "HTTP 503 on the paid request, payment still being checked" and no longer says "neither delivered nor failed". The marker word changed from "under re-check" to "attribution under review" (`ATTRIBUTION_UNDER_REVIEW` in `fix-modes.ts`). The page banner no longer uses "we" and says the review has no set date, that each card gives the earliest next purchase, and that a wrong attribution is corrected on `/corrections`. "After a fix" and the record page Dispute section say "A dispute does not start a purchase. The signed dispute route runs one fresh L0 check, an unpaid request." The record page no longer says the signed route "re-measures". The seller summary adds that the first view after a quiet period can show an older read. `/sellers` (above the table and above search results), the Seller's side column head and card label, and `/sellers/fix-first` section 1 carry `ATTRIBUTION_REVIEW_NOTE`. The sellers CSV `x-vet402-column-notes` starts with the same sentence, and a new last column `attribution_review` is `under_review` on `outcome=seller` rows and blank otherwise. OpenAPI, `/docs/api` and `public/llms.txt` list the column. `tests/sellers-a16-a17.test.ts` fails if the old wording comes back. After the independent review (NO-SHIP 84, one high), the second sentence says "such a failure (a failure vet402 can show was not its own)" on two or more different UTC days and lists only the days whose row has the same kind as the latest row, because the two-day rule counts seller-side candidates of any kind (a confirmed 429 day and a 503 day both count). The third sentence says "not before {time}, with no booked time. After that it depends on the daily budget and the order of demand." for open and closed windows alike. During the late-link wait, "Last result about the seller" says "The latest purchase answered HTTP {code}. vet402 is still checking the chain." and Whose side says "not sorted yet: HTTP {code}, vet402 is still checking the chain" (the surface canary reads that as pending). "awaiting on-chain verification" stays for `settle_claimed` and a 2xx naming a transaction. "What we saw:" is "What vet402 saw:". Semicolons are gone from the card strings (L0 line, Recorded label, maxTimeoutSeconds line, "Last result" tail), and a test renders four cards and fails on we/our/us, semicolons or dashes. The review note reads "Seller-side counts and vet402-side counts are a working classification". The card lead sentence about the daily budget is registered in `docs/claims.yaml` as `sellers_card_lead_next_buy_depends_on_daily_budget`. Round 2 (NO-SHIP 92, no high): `BUCKET_DOCS.seller` says "such a failure, of any kind, was seen at the listing on 2 or more different UTC days", and `npx tsx scripts/gen-rules-text.ts` rewrote the copies in `public/llms.txt`, `docs/openapi.yaml` and `packages/mcp-server/src/rules-text.generated.ts`. `packages/mcp-server/dist/rules-text.generated.{js,d.ts}` were rebuilt with the package tsc into a scratch directory and only those two files were copied (every other dist file compared equal). `rules_version` stays 2026-09-29.4 because the rule did not change, only its wording. The banner no longer says rows may move. It says "A card with a computed time gives the earliest time vet402 can buy that listing again."
- **なぜ**: Grok audit A-16 and A-17, checked against the code and the live site with GET on 2026-10-21 13:55 UTC. The live banner had "We are re-checking" and no date. The live `/sellers` HTML had no "under review". The live CSV notes had no review sentence. The live terms still say "does not trigger a new purchase". The A-16 claim that the 2026-10-20 12:02 row showed "awaiting on-chain verification" applied only inside the 90 minute window. At 13:55 UTC the row read "Server error on the paid request", but the code path was still there.
- **影響**: The CSV license is unchanged (`x-vet402-license: CC-BY-4.0` and the `Link` rel=license). Removing CC BY is a license change for the owner. Classification, counts, the decision API and `classifySellerRow` are unchanged. The sellers CSV gains one column at the end. The fix-first split of settled and no-tx seller-side rows (A-17 proposal) is not done, because the three settled pages were not opened. No schema change, no new dependency, no spend. Not committed and not pushed.
- **実測**: `npx eslint src --quiet` exit 0. `npx tsc --noEmit` exit 0. `npx tsx --test tests/claims-registry.test.ts tests/sellers-a16-a17.test.ts tests/sellers-views.test.ts tests/sellers-attribution-r4.test.ts tests/audit-r5-data-journalist.test.ts tests/surface-consistency-canary.test.ts tests/sellers-r6.test.ts tests/sellers-fix-modes.test.ts tests/rules-text-canon.test.ts tests/llms-txt-current.test.ts` → `ℹ tests 161` / `ℹ pass 161` / `ℹ fail 0`. `npx tsx scripts/gen-rules-text.ts --check` exit 0. `npx tsx --test 'tests/**/*.test.ts'` → `ℹ tests 2814` / `ℹ pass 2705` / `ℹ fail 0` / `ℹ skipped 109`, exit 0. Not opened in a browser and not rendered against a database.
## 2026-10-21 — The resolver's not_in_catalog says where vet402 reads listings, and /faq answers "Why is my endpoint not listed?"

- **何を**: `GET /api/v1/resolve` keeps `not_found.reason`, `note` and `next` with the same types, and adds `listing_sources` (each source with `source`, `name`, `url`, `protocol`, `sync_times_utc`) and `documentation` (`https://vet402.com/faq#not-listed`). The note is rewritten without a dash and says there is no application or fee. The values come from the new `src/lib/observatory/listing-sources.ts`: the CDP Bazaar discovery catalog (`CATALOG_URL` from `catalog-source.ts`, 01:00 and 13:00 UTC) and the MPP directory for Tempo (01:30 UTC). `mpp-directory.ts` now reads its default URL from that file. `tests/listing-sources.test.ts` checks the sync times against `vercel.json` crons (and fails on a non-daily cron), that each cron route calls `syncCatalog` / `syncMppDirectory`, that `REQUEST_SHAPE_HTTP` is {400, 422}, and runs `probeEndpoint` (POST 400/422 unverified, GET 400/422 fail, a POST 400 with a payment header not unverified) and `declaredRequestBody` (header document wins, 16 KB edge, scalar gives `{}`). `/faq` gains "Why is my endpoint not listed?" (anchor `not-listed`, built from the same constants): one source of x402 listings, syncs that start at 01:00 and 13:00 UTC and read the catalog page by page (a sync that stops early adds the pages it read and not the rest), no application or fee, CDP's index decides entry (CDP's docs: Bazaar extension, 402, a payment settled through the CDP facilitator, and CDP can still leave a route out), vet402 does not read the PayAI discovery list as listings, the unpaid POST sends `{}` and a 400/422 to it with neither WWW-Authenticate nor PAYMENT-REQUIRED is L0 unverified while a GET 400/422 is an L0 fail (Tempo MPP routes are the exception), L1 buys from routes whose latest L0 passed and records `no_402` when its unpaid request is not a 402, and the paid POST reads `extensions.bazaar.info.input.body` from the same document as the payment terms (the PAYMENT-REQUIRED header when it parses as a challenge, otherwise the body), sends it when it is a JSON object or array of at most 16 KB encoded, and otherwise sends `{}`. `docs/openapi.yaml` and the resolve note on `/docs/api` describe the new fields.
- **なぜ**: Independent review NO-SHIP 88 (no high, four mediums on FAQ wording that claimed more than the code, one low on test strength) was addressed in the same entry. On 2026-10-21 the seller CedarProof received `not_in_catalog` and nothing told them where vet402 reads listings or how to get in. Each fact was checked against the code (`catalog-source.ts`, `vercel.json`, `catalog-sync-aux`, `l0-probe.ts` `REQUEST_SHAPE_HTTP`, `declared-input-rules.ts`) and against CDP's "Get discovered" page on 2026-10-21.
- **影響**: Additive response fields only. MCP and SDK read `reason`, which is unchanged. No schema change, no new dependency, no spend. Not committed and not pushed.
- **実測**: `npx eslint src --quiet` exit 0. `npx tsc --noEmit` exit 0. `npx tsx --test tests/listing-sources.test.ts tests/resolve-classify.test.ts tests/faq-answers-directly.test.ts tests/claims-registry.test.ts` (with `tests/l1-declared-input-body.test.ts`) is `ℹ tests 75` / `ℹ pass 75` / `ℹ fail 0`. `npx tsx --test 'tests/**/*.test.ts'` is `ℹ tests 2814` / `ℹ pass 2705` / `ℹ fail 0` / `ℹ skipped 109`, exit 0. Not opened in a browser.

## 2026-10-21 — Public text: decision L2 words follow the seller-facts map, and each state clock names its own read

- **何を**: Methodology, the API reference (decision note, facts note, quickstart), the home §2 paragraph, and the OpenAPI `L2Status` description now say `conform` is written when the `l2_schema` of the latest delivery is match, `mismatch` is written when that delivery is mismatch, and in the other cases the decision word is `not_checked` when the current declaration names output (a required key or an example property) and `undeclared` when it does not. `https://api.exa.ai/search` is an example of where to read that resource's decision and its purchase rows. The same sentence follows the L2 output line in `public/llms.txt` and `/llms-full.txt`. The blog "Two data points" paragraph uses the same two sentences as the home references (PDF raw $135.7M across 178.3M, article adjusted $15.0M across 109.6M, gap 38.5% of transactions and 88.9% of volume). The home sentence that said the article states the raw totals appear in the report is gone. The State of x402 citation names the state aggregate read at `stats.readAt` (headline totals, L1 purchase counts, listing-change counts). The chain table states `chainReadAt`. The history graph states `lastRollupAt`. Coverage states `coverage.readAt`. JSON-LD `creditText` on that page passes `retrievedAt: stats.readAt`. The `llms.txt` Cite as line stays the `YYYY-MM-DD` type. The canary `method_every_number_moves_cite_with_retrieval_date` asserts that `cite` has a digit after `retrieved` and no `{`. The SDK README says getDecision and resolve are read-only, and restores the 1-unit and `idempotencyKey` sentences without saying a key is required. The signup paragraph names a resource decision next to the observatory and payee lookup. Claims means for `audit_e_l2_vocabulary_has_one_canon`, `method_l2_canon_is_what_every_api_returns`, and `method_l2_undeclared_is_no_declaration` match this map.
- **なぜ**: Independent review, NO-SHIP 80, no high findings. The correspondence table said the decision's four words are the same row as the ledger's four, and that `undeclared` is `no_declaration`. `assembleSellerFacts` writes `conform` only from match and `mismatch` only from mismatch, and otherwise leaves the initial `not_checked` or `undeclared`. The blog still assigned 38.5% and 88.9% to the Visa and Artemis reports. The machine entry points still listed ledger words as the decision output. The state citation used the stats cache clock for a drawing whose graph, chain table, and coverage are other reads. The home references claimed the article states that the raw totals appear in the report.
- **影響**: Public copy, the state page clocks, `citeAs` / `datasetJsonLd` (a third argument fills `creditText`. Omitting it keeps the type), and one canary expression. `L2Status` stays `conform, mismatch, undeclared, not_checked`. `seller-facts.ts` is unchanged. The census frame stays "Example of the shape only" with `<count>`. The state page does not hardcode a timestamp. No schema change, no new dependency, no spend, no npm publish. Hackathon surfaces are untouched. No commit and no push.
- **実測**: `npx eslint src --quiet` exit 0. `npx tsc --noEmit` exit 0. `npx tsx --test tests/audit-text-batch2.test.ts tests/dataset-json-ld.test.ts tests/claims-registry.test.ts tests/journey-stage2.test.ts tests/llms-txt-current.test.ts tests/rules-text-canon.test.ts` is `ℹ tests 66` / `ℹ pass 66` / `ℹ fail 0` / `ℹ duration_ms 4466.612542`. `npx tsx --test 'tests/**/*.test.ts'` is `ℹ tests 2757` / `ℹ suites 1` / `ℹ pass 2648` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 109` / `ℹ todo 0` / `ℹ duration_ms 303047.716833`, exit 0. After the means line for `audit_e_l2_vocabulary_has_one_canon`, `npx tsx --test tests/claims-registry.test.ts tests/audit-text-batch2.test.ts tests/dataset-json-ld.test.ts` is `ℹ tests 45` / `ℹ pass 45` / `ℹ fail 0` / `ℹ duration_ms 978.972208`. Skips include an unset database and localhost:4800 not running. Not opened in a browser.

## 2026-10-21 — The front page shows the ledger and the settled chains under the first screen (option A)

- **何を**: `src/app/page.tsx` keeps its first screen as it was (title, one line description, seller search, two buttons, three row table). Under the seller field there is one helper line, "Results are Base purchases. A host with purchases on another chain, or one missing here, can still be listed in the observatory." (audit A-05), tied to the input with `aria-describedby`. The form action is still `/sellers`. Directly under the first screen, `src/components/site/HomeLedger.tsx` draws two sections. "The public ledger" prints l1.settled of l1.attempts with l1.delivered, and publishedPassActive of activeEndpoints with the count of active listings whose latest probe is not pass (a published fail, unverified, or not yet probed). The read date is the only cyan text. It also prints "Customer count and revenue: not published.", the source `/api/v1/observatory/state` (CC BY 4.0), and the buttons "Open the observatory" and "See both counts" (`lp_cta_click`, positions `ledger_observatory` and `ledger_state`). "Where purchases settled" is one row per `l1.byChain` chain with settled above 0 (Chain, Asset, Settled purchases, Delivered). Names go through `paymentChainLabel`. Assets come from `supported-chains-data.ts`, and for Stellar and BSC from the methodology sentence in `vocabulary.ts`. A chain in neither shows "not named". The heading `#chains` and the Robinhood Chain sentence render even when no chain has a settled count. The memo's former section 5 "Chains" is removed, its anchor `#chains` moved to the new table, and the Robinhood Chain row's agreed sentence and `/rwa` link are printed under the table unchanged. "Status of this work" is section 5 now, and `public/llms.txt` says "§5 of https://vet402.com/#status". `getObservatoryStatsCached()` in `src/lib/observatory/cached-reads.ts` now adds `readAt`, the time the cache entry read the database. `DESIGN.md` records the decision.
- **なぜ**: Owner decision 2026-10-21 21:44 JST ("推奨で", option A). The same numbers were already on the page only further down, and the chain counts were printed twice once the new table existed.
- **影響**: The numbers come from the cached reader the page already called, not from HTTP. When the read is null, the reader's empty shape, an unread L1 ledger, or a cache entry without `readAt` (up to 5 minutes after deploy), neither section is drawn, and then `#chains` and the `/rwa` link are not on the page either. `src/components/site/SupportedChains.tsx` is no longer rendered anywhere (its tests still run). The API route is unchanged. No schema change, no new dependency, no spend. Not committed and not pushed.
- **実測**: `npx eslint src --quiet` exit 0. `npx tsc --noEmit` exit 0. `npx tsx --test tests/claims-registry.test.ts tests/home-ledger.test.ts` → `ℹ pass 48` / `ℹ fail 0`. `npx tsx --test 'tests/**/*.test.ts'` → `ℹ tests 2796` / `ℹ pass 2687` / `ℹ fail 0` / `ℹ skipped 109`, exit 0. Not opened in a browser and not rendered against a database.

## 2026-10-21 — Malformed payee URLs answer 404 in HTML, and the mobile menu is a details element

- **何を**: `src/proxy.ts` answers `GET /payee/<segment>` with status 404 and a full HTML document when the segment is not `0x` plus 40 hexadecimal characters. The h1 is "That is not a valid wallet address". The next sentence is "A payee profile URL is 0x followed by 40 hexadecimal characters." The document has no script tag. `src/app/payee/[address]/loading.tsx` is deleted, so a well-formed address is not placed in a hidden streaming slot. `generateMetadata` calls `notFound()` before `pageMetadata` when the address fails `isValidAddress`. The route `not-found.tsx` uses the same two sentences. The mobile header list is a `details` element. The summary text is Menu, and Close when open. There is no `aria-label` on that control. Observatory, Sellers, and Docs are in the first HTML. JavaScript sets `aria-current` only. Below 640px, `.doc-input` is `font-size: 1rem`. The observatory text field, verdict select, and network field also carry `max-sm:text-base`.
- **なぜ**: Live `GET /payee/not-an-address` on 2026-10-20 was HTTP 200. Outside script tags the body said Loading, and the wallet sentence lived in the flight payload. A valid payee `main` sat inside `<div hidden id="S:1">` until `$RS` moved it. `notFound()` from the page sets the status and still leaves that sentence out of the first HTML (same shape as live `/agent/not-a-number`). The home menu was a button with `aria-expanded="false"`, and the list used `hidden`, so a narrow screen without JavaScript could not open Observatory. Inputs under 16px are the zoom case the home page already avoids.
- **影響**: A malformed payee path no longer renders the app shell. The 404 document uses the monospace fallback and the existing sheet colors, with no site header. A valid address still renders inside the shell, and the finished `main` is not `hidden` and not `aria-busy`. The closed menu stays `display: none` from CSS. The open list is `position: absolute` under the header. Escape-to-close is gone. Desktop nav is unchanged. The rest of audit item B-08 (playground copy, demo, search, captions, CSV label, observatory definition list) is unchanged. No schema change, no new dependency, no spend. Not committed and not pushed. Production is not redeployed, so `https://vet402.com/payee/not-an-address` is still the old 200 until the next deploy.
- **実測**: Local `GET /payee/not-an-address` on the dev server was status 404, title `That is not a valid wallet address | vet402`, with the h1 and the 0x sentence outside script tags and no script tag. Local `GET /payee/0xd8da6bf26964af9d7eed9e03e53415d37aa96045` was status 200. The script-stripped body had one h1 and the word Hold, and it had no `id="S:1"`, no `$RS`, and no `aria-busy`. It did not show Caution or a `/ 100` score (local scoring, not the hidden slot). `npx eslint src --quiet` exit 0. `npx tsc --noEmit` exit 0. `npx tsx --test 'tests/**/*.test.ts'` → `ℹ tests 2759` / `ℹ pass 2650` / `ℹ fail 0` / `ℹ skipped 109` / `ℹ duration_ms 313745.433375`. Skips include localhost:4800 not running. Not opened in a browser.

## 2026-10-21 — next 16.4.2 for the Server Actions advisory

- **何を**: `next` is `16.4.2` in `package.json` and `package-lock.json` (was `16.3.4`). The lockfile also moves `@next/env` and the `@next/swc-*` packages to `16.4.2`, and `sharp` to `0.35.5`, because `next@16.4.2` depends on those. `eslint-config-next` stays `16.3.0`. `tests/security-headers.test.ts` checks HSTS from `next.config.ts` and the per request CSP from `src/proxy.ts`.
- **なぜ**: GitHub advisory GHSA-p3m5-59mp-jv5r (published 2026-10-14, High) lists npm `next` `>= 16.0.0 <= 16.4.0` as affected and `16.4.1` as the patched version. npm `latest` is `16.4.2` (published 2026-10-15). The v16.4.2 release notes are fixes on top of v16.4.1. Signup and dashboard login use Server Actions. The advisory says upgrading is the workaround.
- **影響**: No new direct dependency. No schema change. CSP stays in `src/proxy.ts`. HSTS stays in `next.config.ts`. This worktree was not deployed.
- **実測**: `npx eslint src --quiet` exit 0. `npx tsc --noEmit` exit 0. `npm run build` exit 0 (`Next.js 16.4.2`). `npx tsx --test 'tests/**/*.test.ts'` is `ℹ tests 2755` / `ℹ suites 1` / `ℹ pass 2646` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 109` / `ℹ todo 0` / `ℹ duration_ms 287648.438834`, exit 0. No commit and no push.

## 2026-10-21 — A newer other chain stays out of the Base attempt label, and the pass rate names its filters (working tree, not committed)
- **何を**: When another chain is newer, the card label is Latest Base attempt and the signal says the latest Base attempt failed on vet402's side. The heading still names that newer chain. The dispute link still fills in the Base row, and the page says so. Whose side says "not tried on Base yet" when the listing has no Base purchase. Other chains adds "body empty" when the paid body was empty. The observatory pass rate says it is the L0 probe of the rows in this filter, then names the search, the network, or the settled filter when that filter is on. Choosing a verdict does not change the rate. A cut search sends qCut=1 from the form. The sellers search page keeps the redirect of a purchased host through sellerPath.
- **なぜ**: The heading and the card both said latest attempt and showed two different times. The pass rate sentence listed search, network, and the settled filter even when one of them was off. Whose side was a dash while Result said the listing was not tried on Base. An empty body on another chain was left out of that card. Apply dropped the cut-search note. A test accepted the search page without the redirect line.
- **影響**: Counts and Result still follow Base purchase rows. No schema change. Seller detail cache key stays sellers:detail:v6. Not committed.

## 2026-10-21 — Seller lead counts and card results stay on Base rows (working tree, not committed)
- **何を**: The four numbers at the top of a seller page, and each card's Result and Whose side, follow Base purchase rows. A listing with no Base purchase says "not tried on Base yet" in those fields. Other-chain purchases are one line under the counts, for example "Also bought on other chains: N listings (BSC 2, Stellar 1). Each card lists them under Other chains." Each card lists the latest other-chain purchase (chain, time, status, HTTP status, transaction link) under Other chains. Observatory pass, fail, and unverified counts are taken after search, network, and the settled filter. The verdict filter applies to the table. A Network cell whose catalog network is outside the filter shows the filter chain's public name, and the title keeps the catalog id. Seller detail cache key is `sellers:detail:v6`.
- **なぜ**: Counting a newer Stellar row in the card and an older Base row in the lead made the same listing delivered and not delivered. Saying "not tried yet" hid a purchase on another chain. A verdict filter made the pass rate 100% of the already chosen rows. A Stellar filter still printed Base in the Network cell.
- **影響**: Base board totals are unchanged. The pass rate no longer shrinks to the verdict slice. No schema change. Not committed.

## 2026-10-21 — Seller lead counts each listing once, and a newer other-chain purchase leads the card (working tree, not committed)
- **何を**: The four numbers in the seller-page lead sum to the listing count. A listing counted as delivered or as no such result from an other-chain purchase is left out of that sentence's "with no Base purchase". The next line stays the Base-only breakdown. When an other-chain purchase is newer, Result, Whose side, What we saw, the page banner, and the dispute link follow that purchase. The Base row's text sits under Latest Base attempt. A card with that newer purchase does not say there has been no attempt since. An other-chain row with `payload_non_empty` false is not delivered. Seller detail cache key is `sellers:detail:v5`. A search cut at 80 characters keeps `qCut=1` on later links, and the page still says the search was cut. The seller meta description names the chain when the latest purchase is not on Base. "How to read this" says vet402 re-checks those rows.
- **なぜ**: The lead counted one other-chain listing as both delivered and with no Base purchase. A newer Stellar settled purchase left Result, Whose side, What we saw, the banner, and the dispute time on an older Base row that failed on vet402's side. An empty other-chain body was counted as delivered. The cut-search note disappeared on the next page. The description still said the latest purchase was on Base.
- **影響**: Base board totals are unchanged. The filtered observatory pass rate still uses `overview.verdictCounts`. No schema change. Not committed.

## 2026-10-21 — Seller cards count the other-chain purchase, and a network filter says the pass rate is L0 (working tree, not committed)
- **何を**: A listing with no Base row shows that purchase's status and HTTP status in Result. A settled 2xx purchase counts as delivered in the seller summary. The summary names the chain, status, and HTTP status. When the other chain is newer, Latest attempt uses that time and the Base row is labeled Latest Base attempt. The heading and dateModified use the newer of the Base time and the other-chain time, and name the chain when it is not Base. Listing order uses that same newer time. The seller list says "with no Base purchase" where the counts line used to say "not tried yet". A host with no Base listing names the chain with paymentChainLabel and keeps the ledger id in the column. A failed read of purchased hosts is a ledger error, distinct from an empty match. Observatory filter text says the pass rate is the L0 probe of the filtered rows, not the purchase result. A Network cell whose catalog network is outside the filter says the row is in the filter because a purchase network matched. How to read this points other-chain rows at the record's Payment chain column, and limits Basescan links to Base transactions.
- **なぜ**: A BSC settled HTTP 200 row and a Stellar settle_failed HTTP 402 row were counted as no result, while the card body named the purchase. A newer Stellar purchase sat next to an older Latest attempt on Base. The heading date ignored other chains. A network filter's pass rate read as the purchase result. Search treated a failed purchased-host read as no match.
- **影響**: Base board totals are unchanged. chainLabel, isMainnet, and l1.byChain keys are unchanged. Seller detail cache stays v4. No schema change. Not committed.

## 2026-10-21 — Seller pages name the other-chain purchase, and observatory search keeps underscores (working tree, not committed)
- **何を**: A listing with no Base purchase no longer says "not tried yet". The card names the latest signed purchase on another chain (public name, ledger network id, time, status, HTTP status) and links that endpoint's record. A signed purchase on another chain that is newer than the Base row is named beside the Base row. Search for a host that has purchase rows and no Base listing opens that host's record page. Observatory search keeps `%`, `_`, and `\`, and says when the query was cut at 80 characters. A network filter treats a chain name, a short id, and a CAIP id as one chain. The filter matches the catalog network or a signed purchase on that chain. The L1 cell and the pass-rate bar count the rows in that filter.
- **なぜ**: A BSC settled row (eip155:56, 2026-10-19 03:31 UTC) and a Stellar settle_failed row (stellar:pubnet, 2026-10-18 21:30 UTC) were shown as unmeasured, because the seller board kept Base rows and the next-buy date still came from any chain. Pasting a resource id that contains `_` (for example `ltr_`) returned no rows. `?network=Solana` and `?network=stellar:pubnet` did not match the purchase network, and an empty filter still showed the unfiltered pass rate.
- **影響**: Base board counts and the next-buy window are unchanged. `chainLabel` is unchanged, so `isMainnet` and `l1.byChain` keys do not move. The seller card uses `paymentChainLabel` (BSC, Stellar) and also prints the ledger id. `?network=Solana` can include Base-listed endpoints that were bought on Solana, so the count can be higher than the old catalog-only count. The seller detail cache key is `sellers:detail:v4`. No schema change. Not committed.
## 2026-10-21 — Public text: unverified's fourth item is the remainder, not a reach failure

- **何を**: The shared unverified sentence (vocabulary, methodology §2, the observatory abstract, the observatory table note, terms, and the playground note) now calls the fourth item the remainder after the three above. That remainder names `rate_limited`, `tls`, `request_shape`, and `unsafe_target`, plus `method_undeclared` (no request was sent before 2026-09-02) and `body_over_cap` (a 402 came back and the body was not read to the end). `docs/claims.yaml` means for that sentence match it. `audit_e_method_undeclared_is_not_the_main_cause` again checks `methodUndeclared < 100` on `GET /api/v1/observatory/state`. The observatory abstract splits `settled / paid attempts; the transaction named` into two sentences. Methodology §4 says a later incomplete run does not replace a complete snapshot of that day. `UNVERIFIED_REACH_REASONS` no longer lists `body_over_cap`. The Freshness test requires each cron path's time in that path's clause.
- **なぜ**: Round 5 of the independent review (NO-SHIP 94). A machine quoting the canon called a `body_over_cap` row, and a delisted `method_undeclared` row, a reach failure, while the same methodology page said otherwise. The ledger check for "undeclared method is not the main cause" accepted `methodUndeclared` of 100000. A later incomplete Bazaar fetch does not overwrite that day's complete snapshot, but §4 said a short day shows up in `latestSnapshot`. The reach-reason array still contained `body_over_cap`. The Freshness test passed when a cron's time appeared on a different path's line.
- **影響**: `src/lib/db/schema.ts` is unchanged. Its comments still say an undeclared method stays unverified and that the method sent is always the catalog declaration. The probe still uses `target.method ?? "GET"`, and two consecutive fails can publish fail. This round does not edit that file. Classification of unverified rows does not read `UNVERIFIED_REACH_REASONS`, so the four counts do not move. `body_over_cap` and `method_undeclared` still fall in `otherNotReached`.
- **実測**: `npx eslint src --quiet` exit 0. `npx tsc --noEmit` exit 0. `npx tsx --test 'tests/**/*.test.ts'` → `ℹ tests 2744` / `ℹ pass 2635` / `ℹ fail 0` / `ℹ skipped 109` / `ℹ duration_ms 276270.709083`.

## 2026-10-21 — Public text: the unverified remainder is not a reach failure, probe rows stay newest first, MPP delist waits for a complete fetch

- **何を**: The methodology breakdown calls `otherNotReached` the remainder after the three counts above (not yet probed, one failing probe that has not met the gate, `path_template`). That sentence names `rate_limited`, `tls`, `request_shape`, and `unsafe_target`. It names `method_undeclared` (no request was sent before 2026-09-02) and `body_over_cap` (a 402 came back and the body was not read to the end) outside that list. `getUnverifiedBreakdown` selects `probed_at` and uses `array_agg(v.verdict ORDER BY v.probed_at DESC)` and `array_agg(v.fail_reason ORDER BY v.probed_at DESC)`. `public/llms.txt` says a listing that leaves the MPP directory is not judged delisted until the next complete 01:30 UTC fetch. Methodology §4 says vet402's own fetch and vet402 data, and splits the dash after "judgements are made" into a period. The observatory abstract splits "measurement alone;" and "not opinions" into two sentences. `timesFor` checks the Catalog sync line for `/api/cron/catalog-sync` and `/api/cron/catalog-sync-aux`.
- **なぜ**: Review round 4 (NO-SHIP, 93). The remainder counted a latest `method_undeclared` row and a latest `body_over_cap` row as "could not reach". `array_agg` without `ORDER BY` does not keep the inner `ORDER BY probed_at DESC`, so `reasons[1]` can be the older reason. `llms.txt` omitted "complete", so a machine could quote an incomplete 01:30 fetch as a delist judgement. The abstract and §4 still had "our", a semicolon, and a dash.
- **影響**: Public copy and the order of rows inside the breakdown query. The four counts still sum to `publishedUnverified`. The comment on undeclared methods in `src/lib/db/schema.ts` is unchanged. This round does not edit that file. No schema change, no new dependency, no spend.
- **実測**: `npx tsc --noEmit` exit 0. `npx tsx --test tests/review-84-public-text.test.ts tests/llms-txt-current.test.ts tests/claims-registry.test.ts tests/journey-surface.test.ts` is `ℹ tests 83` / `ℹ pass 83` / `ℹ fail 0`. `npx tsx --test 'tests/**/*.test.ts'` is `ℹ tests 2743` / `ℹ suites 1` / `ℹ pass 2634` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 109` / `ℹ todo 0` / `ℹ duration_ms 296456.918042`, exit 0. Skips include an unset database and localhost:4800 not running. No commit and no push. Not opened in a browser.

## 2026-10-21 — Public text: unverified breakdown no longer counts a missing method, MPP delist waits for 01:30 UTC

- **何を**: `getUnverifiedBreakdown` no longer peels `method IS NULL` into its own count. A probed row whose latest reason is `rate_limited`, `tls`, `request_shape`, `body_over_cap`, or `unsafe_target` stays in the reach-failure count, including when `method` is null. Leftover unverified rows stay in that same count, so the four counts still sum to `publishedUnverified`. The methodology page drops the line that counted listings declaring no HTTP method. The observatory pass glossary uses the same method rule as the abstract (GET, POST, HEAD, or DELETE when declared, otherwise GET) and splits the semicolon and dash in that glossary into periods. State of x402 names the null-method row as no method, or a method other than those four, with the probe using GET. Methodology §4 says the 01:00 UTC and 13:00 UTC runs are the Bazaar catalog, and the MPP directory is fetched once at 01:30 UTC. A listing that leaves the MPP directory is not judged delisted until the next complete 01:30 UTC fetch. The playground running line states that method rule. The result note says, in the same paragraph, that this demo is not written into the public register. `timesFor` in `tests/llms-txt-current.test.ts` now includes `/api/cron/catalog-sync-aux`. The `export.csv` test checks that `days` of 1, 90, and 366 answer 503 `observatory_unavailable` when `DATABASE_URL` is unset.
- **なぜ**: Review round 3 (NO-SHIP, 90) still put a null method inside `publishedUnverified` as "declares no HTTP method", including when the latest probe was `rate_limited`. That disagreed with the definition that a null method is probed with GET. The pass glossary, the state row, §4, and the playground still described a declared method, a Bazaar-only clock, or one demo run as a publication.
- **影響**: Public copy and the breakdown query. Moving those rows does not change the sum. Probe behavior, ingest, and the stats `methodUndeclared` count (every null method, including pass) are unchanged. The comment beside `method` in `src/lib/db/schema.ts` is unchanged. No schema change, no new dependency, no spend.
- **実測**: `npx tsc --noEmit` exit 0. `npx tsx --test tests/review-84-public-text.test.ts tests/llms-txt-current.test.ts tests/claims-registry.test.ts` is `ℹ tests 58` / `ℹ pass 58` / `ℹ fail 0`. `npx tsx --test 'tests/**/*.test.ts'` is `ℹ tests 2742` / `ℹ suites 1` / `ℹ pass 2633` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 109` / `ℹ todo 0` / `ℹ duration_ms 292680.217792`, exit 0. Skips include an unset database and localhost:4800 not running. No commit and no push. Not opened in a browser.

## 2026-10-21 — Public text: unverified is not a missing method, a 10-digit days query is 400, MPP directory at 01:30 UTC

- **何を**: The public definition of unverified no longer says a listing is unverified because it declares too little. The same sentence is in `src/lib/observatory/vocabulary.ts` (methodology §10, the JSON-LD, and `/llms-full.txt` render that file), methodology §2, the observatory abstract, the L0 glossary, the playground result note, and the terms page. unverified is an entry not yet reached by the rolling schedule, an entry whose failing probe has not met the publication gate, an entry recorded as `path_template`, or an entry vet402 could not reach for a reason on vet402's side. A listing that declares no HTTP method, or a method other than GET, POST, HEAD, or DELETE, is measured with GET, and two consecutive failures of that probe can be published as fail. Methodology §9 now says a digit string of 1 to 9 digits that is not a leading-zero-free count from 1 to 366 answers 308 and points at the count inside that range. A longer digit string, and a value that is not a digit string, answers 400. The playground note places the publication sentence on the Observatory measurement and says in the next sentence that demo probes are not written into the public register. An index change from `delivered_no_receipt` to `settle_claimed` is described as a ledger status change (`settlement_backfill`) on `/corrections`, and that row is not counted in the correction count. The observatory line "re-fetched daily; endpoints" is now two sentences. The methodology freshness line no longer uses a dash after "13:00 UTC)". `public/llms.txt` Freshness still lists Bazaar at 01:00 UTC and 13:00 UTC, and adds that the MPP directory is fetched once a day at 01:30 UTC. A listing that leaves the MPP directory is not judged delisted until the next 01:30 UTC fetch. The catalog ingest comment now says a null method is measured with GET. `tests/review-84-public-text.test.ts` locks the sentence and the `export.csv` status codes. `docs/claims.yaml` quotes follow the new sentence.
- **なぜ**: Review round 2 (NO-SHIP, 87) compared the old sentence with the probe. Ingest stores a method outside GET, POST, HEAD, and DELETE as null. The probe uses `target.method ?? "GET"`. Two consecutive failures are published as fail. `export.csv` returns 400 `invalid_days` unless `days` matches `^[0-9]{1,9}$`, then 308 when the parameter is not the clamped canonical string, so `?days=1000000000` is 400. `updateWithCorrection` writes one row with reason `settlement_backfill`, and `/corrections` keeps that reason out of the correction count. `catalog-sync` at 13:00 UTC calls `syncCatalog()` and does not fetch the MPP directory. `catalog-sync-aux` at 01:30 UTC does.
- **影響**: Probe behavior, the CSV clamp, and the correction write are unchanged. This round changes public wording, one code comment, the claims registry, and `tests/review-84-public-text.test.ts`. That test file stays in the worktree and is not staged. No schema change, no new dependency, no spend.
- **実測**: `npx tsc --noEmit` exit 0。`npx tsx --test 'tests/**/*.test.ts'` は `ℹ tests 2738` / `ℹ suites 1` / `ℹ pass 2629` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 109` / `ℹ todo 0` / `ℹ duration_ms 293009.790958`、exit 0。DB 未設定と localhost:4800 未起動の skip を含む。commit も push も git add もしていない。ブラウザでは開いていない。

## 2026-10-21 — Public text: undeclared L0 method is GET, catalog sync at 13:00 UTC, purchase rows can enter and leave the CSV

- **何を**: `public/llms.txt` says an L0 probe uses the declared method when that method is GET, POST, HEAD, or DELETE, and GET when the listing declares no method or a method outside that set. Two failures in a row on that probe can be published as fail. `coverage7d.pct` is null when `activeEndpoints` is 0. A row that has not been probed shows no probe time, and the L1 column sits between the verdict and Last probed. Catalog sync in the Freshness section is 01:00 UTC and 13:00 UTC. Methodology §1, §2, §4, the observatory table note, the State of x402 measurement technique, and the playground note say the same method rule. Methodology §9 says the settlements index can set `settle_claimed` before the re-read, that a return to `request_error` leaves the CSV, and that `?days=` accepts a day count from 1 to 366 written without a leading zero. Any other digit string answers 308 and points at the count inside that range. A value that is not a digit string answers 400. `/corrections` adds one entry that withdraws the 2026-09-05 sentence calling a named purchase the harder test. The 2026-09-05 wording stays in that entry.
- **なぜ**: The probe uses `target.method ?? "GET"` and publishes fail after two consecutive fails. Both catalog crons call `syncCatalog()`. The index promotes `delivered_no_receipt`, `settle_failed`, `settle_claimed_unverifiable`, and a signed `request_error` to `settle_claimed` before the re-read, and a withdrawal back to `request_error` drops the row from `export.csv`. A digit string that is not the canonical 1..366 form answers 308 and points at the count inside that range. A value that is not a digit string answers 400. `pct1` returns null when the denominator is 0. The harder-test sentence is no longer the methodology, so the log withdraws it without rewriting the earlier entry.
- **影響**: A machine that reads `llms.txt` alone no longer cites a single 01:00 UTC catalog fetch, a declared-method-only probe, a ratio when the denominator is 0, or a probe time on an unprobed row. A CSV reader can no longer treat a window row as frozen except for confirm and withdraw. `l1.attempts` still will not match the file when the ledger is older than 366 days, and the page now says so. No schema change, no new dependency, no spend.
- **実測**: `npx tsc --noEmit` exit 0。`npx tsx --test 'tests/**/*.test.ts'` は `ℹ tests 2734` / `ℹ suites 1` / `ℹ pass 2625` / `ℹ fail 0` / `ℹ cancelled 0` / `ℹ skipped 109` / `ℹ todo 0` / `ℹ duration_ms 347336.536917`、exit 0。DB 未設定と localhost:4800 未起動の skip を含む。commit も push もしていない。ブラウザでは開いていない。

## 2026-10-21 — Public text: rolling L0 probes, purchase rows that change, a vet402 purchase does not stand for other buyers
- **何を**: `public/llms.txt` no longer says catalog endpoints are probed daily. It says the catalog refetch follows the Freshness schedule, probes run on a rolling schedule, and the share with a probe in the last 7 days is `coverage7d` (`activeEndpoints`, `measuredLast7d`, `pct`). The "Content current as of" line in `public/llms.txt` and `src/app/llms-full.txt/route.ts` is 2026-10-21. Methodology section 9 no longer says a published purchase row does not change afterwards. It says a settlement re-read can change `status`, that the status change and the correction row are one database statement, and that `l1.attempts` is the CSV rows whose status is `settled`, `settle_failed`, `delivered_no_receipt`, `settle_claimed_unverifiable`, `settle_claimed`, or `settle_claim_refuted`, when the download is not truncated, the window reaches the oldest such row, and no purchase in that count is missing its endpoint row. The methodology sentence that called a vet402 purchase the harder test now says a successful vet402 purchase does not stand for another buyer, while a seller can still return a different answer to a request without this User-Agent. `public/llms.txt` had no "harder test" sentence. Its machine-facing limit, that a seller could answer vet402 differently, is unchanged. `tests/claims-registry.test.ts` now scans `public/llms.txt`.
- **なぜ**: The 2026-09-02 correction, the landing page, and live `coverage7d` already said probes are a rolling schedule over 7 days. Settlement re-read updates purchase status and writes `/corrections` in the same statement (`updateWithCorrection`). A purchase under the published User-Agent is one buyer.
- **影響**: Probe, purchase, and decision code are unchanged. This is public wording plus the claims scan. Assertions the extractor already reports on `public/llms.txt` are registered so the registry test stays green.
## 2026-10-21 — Settled gloss follows the chain asset, and the touched public sentences drop banned marks (working tree, not committed)
- **何を**: `STATUS_GLOSS.settled` now says vet402 re-read the transfer in that chain's pinned settlement asset. The seller page and the claims quote use the same sentence. Methodology section 6 says a signed spend stays on the record, and names EIP-3009 as the authorization on Base, Arc, Celo and BNB Chain. The state disclaimer, the touched `llms.txt` lines, and the methodology sentences that still said we, our, or us, or used a semicolon or a dash, no longer do. The corrections entry uses `name`, and keeps 30 as the repository's remaining source for `stellar:pubnet.settled` at 2026-10-20T22:55:08Z. The settled-tier header lists the same assets as the public sentence. Tests require `Solana and Stellar` in the methodology, USD1 and Stellar in the FAQ and vocabulary, and the record page to pass `network` into `settledTier`.
- **なぜ**: Independent review scored the working tree NO-SHIP at 84. The settled gloss still said USDC after USD1 and Stellar were named. The sentence after the asset edit still treated every signature as EIP-3009. A record page that forgot `network` would put a Stellar row back in nonce-bound while the state counts stayed put.
- **影響**: Settled totals do not move. No schema change. Not committed. The seller page and the endpoint record render the new settled gloss.

## 2026-10-21 — Stellar settlements leave the nonce-bound count (working tree, not committed)
- **何を**: `settledTier` and `settledTierPredicate` publish `stellar:pubnet` settled rows as `amount_payee_only` even when `auth_nonce` is set. The Stellar verifier still ignores `expectedAuthNonce`. `auth_nonce` is still written. The public asset list now names USDC on Stellar and USD1 on BNB Chain (vocabulary, FAQ, methodology, state page, state disclaimer, OpenAPI). BNB Chain stays nonce-bound. `/corrections` records the reclassification.
- **なぜ**: Stellar stores `sha256(payload.transaction)` in `auth_nonce` right after signing, and the re-read does not compare it, because a fee sponsor changes the hash. Those rows were counted in `l1.settledNonceBound`. The published settled definition also omitted two assets vet402 pays.
- **影響**: Settled totals do not move. The tier sum still equals `l1.settled`. Each `stellar:pubnet` settled row moves from nonce-bound to amount and payee, one for one. At the 2026-10-20T22:55:08Z reading that was 30 rows. `l1.byChain` keeps the key `stellar:pubnet`. Null `network` stays on the old rule. No schema change. Not committed.

## 2026-10-21 — Receipt links follow the chain a purchase paid on (working tree, not committed)
- **何を**: The endpoint record builds each purchase tx link from that row's `x402_l1_purchases.network`, and falls back to the catalog network when the row's network is null (`receiptNetwork`). The purchase table gains a Payment chain column (`chainLabel`). The catalog row is labeled Catalog network. `explorerTxUrl` sends BSC (`eip155:56`, label BSC) to bscscan, and Stellar pubnet (64 hex digits, no `0x`) to `stellar.expert`. Testnets and malformed hashes stay unlinked. `/decisions` uses `coalesce(pu.network, e.network)`, the same fallback `/impact` already used. The purchases API row gains `network`.
- **なぜ**: A BSC payment on a Base-listed endpoint (api.nansen.ai perp-screener, tx `0x36e0fe70…`) was linked to basescan, which reports the hash as not found. Celo and Stellar rows had the same mix-up. `EVM_EXPLORERS` had no BSC entry and no Stellar branch.
- **影響**: Old rows with a null purchase network still link from the catalog network. `chainLabel("stellar:pubnet")` stays the raw id, so L0 mainnet totals and `l1.byChain` keys do not move. No schema change.

## 2026-10-20 — L2: the 402 output example is recorded in the shadow, and the no_declaration wording says what vet402 checks
- **何を**: `liveOutputExampleOf` reads `extensions.bazaar.info.output.example` from the unpaid 402 (the PAYMENT-REQUIRED header first, then the JSON body). On the x402 path, `l1-runner.ts` keeps `l2_schema` from the catalog declaration as before and adds `raw_response_meta.l2.liveOutputExample` (`exampleHash`, `shadowStatus`, `shadowReason`, `shadowSource`): what L2 would read if that example were the declaration. `checkL2Detailed` takes an optional `liveOutputExample` and returns `declarationSource`. The example applies only to a non-empty response whose content type names JSON and is not a stream. The endpoint gloss, the methodology `no_declaration` paragraph and the vocabulary now say the listing declares no output schema with required keys or example properties, and that an output example in the 402 is not checked yet. The `match` and `mismatch` glosses now say what the check does (parses as JSON, required keys).
- **なぜ**: On 2026-10-20 a sample of 40 hosts whose rows read `no_declaration` had 30 that put an output example in `extensions.bazaar.info.output.example`. The old gloss said the listing declares no output schema, which was false for them. Making the example change `l2_schema` was tried and rejected in review (round 2, 84): the row would read `match` or `mismatch` while the decision facts keep the catalog `declaration_hash` and the conform wording, so the surfaces would disagree.
- **影響**: No change to `l2_schema`, delivery, the decision, Tempo, or callers that omit the argument. New x402 rows carry the shadow. Reading the example in the catalog (so L2 can use it everywhere with one hash) is the follow-up. `l2_undeclared` in `src/lib/decision/rules-text.ts` (copied into `docs/openapi.yaml` and the generated MCP text) still says only "declares no output schema". `reason-codes.ts` now names the no-required-keys case, and the rules text is the follow-up. Independent review: 90, 84 (design changed), 90, 90, then the wording fixes here. No new column.

## 2026-10-20 — Stellar: testnet の escrow の見本（contracts/stellar-escrow）
- **何を**: deposit（buyer の署名・purchase_id は [0-9a-z-] の 1〜64 バイト・同じ purchase_id は 1 回）、release（誰でも呼べる。期限内・roots 契約の verify(day, sha256(row), proof) が true・row に `"purchase_id":"<id>"`・`"status":"settled"`・`"http_status_paid":"200"`・`"l2_reading":"match"` があるときだけ seller へ）、refund（期限後に buyer へ）、get、roots。作ったのは Grok Build、点検は独立の2人（88 NO-SHIP → 95 SHIP）。点検の残りの低（テストの穴3つ・.gitignore・writer 鍵を信頼する旨）はこちらで直し、ロジックを壊して新しいテストが落ちることを確かめた。stellar-roots の crate-type に rlib を足した（テスト用。wasm は 4ff8e335…0c07 のまま）。
- **testnet**: 契約 `CBWZJ6IF25ZCPBSEP4YGZOJL4MS43Q2QDWN7PWRDP6AQKOXEXURUS7BG`（wasm 48417bb9…74b5）。10/20 に 1 XLM を預け、10/19 の実際の行（agent402.tools・settled・200・match）で release して seller に渡った。settle_failed の行では Error(Contract, #10) NotDelivered で止まった。
- **なぜ**: SCF #46 の出し直し（WORK_ORDERS の発注の 3）。
- **影響**: 本番の支払い・公開面は変えていない。testnet の XLM だけ。

## 2026-10-20 — Stellar: Soroban の日次 root 契約を testnet に（contracts/stellar-roots・作業ツリー）
- **何を**: `contracts/stellar-roots`（Rust・soroban-sdk 29.0.1・MIT）。`commit_root(day, root, count)` は配備時に決めた writer だけ・1 日 1 回・上書き不可、`get_root(day)`、`verify(day, digest, proof)`。資金は持たない。木は Celo DeliveryRoots と同じ形で sha256（leaf = sha256(0x00||digest)、node = sha256(0x01||min||max)、余りは持ち上げ）。`tools/roots.mjs`（別実装の Node・テストの期待値もここから）、`tools/day.mjs`（公開 export の stellar:pubnet の 1 日分を写して root を作る）、`tools/commit-day.sh`（毎日の書き込み。launchd が毎時起動し、UTC 14:30 以降に、直近 14 日のうち committed でも empty でもない日を毎回全部試す。送信前に写しを .pending で残し、送信後に chain の root と照合、違えば止めて ALERTS に1行。UTC の 1 日に 1 回、契約の instance・wasm code・書いた全日の TTL を延ばす）。`days/` は root が覆う行の写し（export は後で変わるので写しが記録）。
- **testnet**: 契約 `CCWWBZ2GBKDPRSUMT32CPB7LBUGHHKL37R5YNQC6RAWRV6PVIEKOBKRB`、writer `GDAUF55VCANOEOLIT547GRH2FEIALYIOWNUHSSGWSWWHVNO53V5DCJIW`（testnet 専用・Claude が 10/20 に作った）。10/18（3 行）・10/19（17 行）を書いた。
- **なぜ**: SCF #46 の出し直し（グラント戦略の発注・WORK_ORDERS 先頭）。Interest Form が「Stellar をデータ置き場に使うだけ」「該当の道具の経験」に当てる実物が無く 10/20 に不採用。
- **影響**: vet402.com の公開面・判定・支払いは変えていない。本番の鍵は使わない。
- **実測**: `cargo test` 7 件緑（1 行の木を含む）。testnet で、公開 export の実際の行の verify=true、digest を 1 文字変えると false、writer 以外の commit_root は署名不足で拒否。配備した wasm と手元の build の sha256 が一致（4ff8e335…0c07）。

## 2026-10-20 — BNB: 照合のレシート読みを BNB_VERIFY_RPC_URL（BNB Chain の公開 dataseed）へ（作業ツリー）
- **何を**: `src/lib/chain/bnb.ts` に `bnbVerifyRpcUrl()`（BNB_VERIFY_RPC_URL → BNB_RPC_URL → null）と `getBnbVerifyClient()` を足し、`settlement-verify.ts` の `clientFor` の BNB をこれに替えた（`verifyL1Settlement` と `readAuthorizationNonces` が使う）。`readAuthorizationState`（最新の状態を読む）、索引（index-evm）、遅延回収の直読み（recover-late）は BNB_RPC_URL のまま。本番の BNB_VERIFY_RPC_URL は https://bsc-dataseed.bnbchain.org。プライバシーの頁に BNB Chain の公開 dataseed を足し、改訂日を 10/20 にした。
- **なぜ**: 10/19 の BNB の settle_claimed 13 行が 14:00 UTC の照合の後も動かなかった。BNB_RPC_URL（PublicNode）は直近 1〜2 時間より前のレシートを "Archive requests require a personal token" で断り、照合は 1 日 1 回なので毎回 rpc_unavailable で素通りしていた（実測 10/19 14:3x UTC: PublicNode はレシートを拒否。10/20 の独立点検の実測: dataseed は約 2〜90 日前の実在の tx のレシートを返し、117 回続けて読んでエラー 0。1rpc.io/bnb は約 4 日より古い tx に null を返し 429 も出るので不採用）。
- **残す課題**: 遅延回収（harvestpulse の 10/19 03:31 の行・お金は動いたが tx が行に無い）と索引は eth_getLogs で古い範囲を読むので、PublicNode では読めず、dataseed は getLogs を断り、1rpc は 50 ブロックまで（BNB は約 0.45 秒/ブロック・30 分の窓で約 80 回）。別の段で設計する。
- **実測**: 下の commit の本文を見る。

## 2026-10-19 — 公開文: 境目の時刻を定数から秒まで組み、他チェーンの文を表から作る（作業ツリー）
- **何を**: `request-query.ts` に `utcSecondsLabel`（"YYYY-MM-DD HH:MM:SS UTC"・形が違えば落ちる）、`BASE_DECLARED_QUERY_SINCE_LABEL`、`QUERY_UNSENT_CHAIN_NAMES`、`queryUnsentUntilSentence()` を足した。文は `OTHER_CHAIN_QUERY_UNSENT_UNTIL` の各グループから組む（XRPL・Solana・Arc/Celo/Stellar/BNB）。方法論の頁と `fix-modes.ts` の body_not_sent・query_not_sent・charged_unsent_input・unsettled_4xx・bodyNote・optionalQueryNote の手書きの時刻（`2026-09-16 23:25 UTC`・`2026-09-27 23:27 UTC`・Celo 1 つで 4 チェーンを代表させた文）をこれに置き換えた。`tests/cutoff-labels.test.ts` を足した（表の全 network に名前があること・各グループの名前と時刻が同じ節に並ぶこと・2 つの公開ファイルに手書きの境目の時刻が無いこと）。
- **なぜ**: 帰属の段（2899e1b1）の独立点検の中1・中2。表の分け方が変わると文が黙って誤る。分で丸めると境目の分の中の行（23:25:00〜23:25:55 など）を文が言い違える。
- **影響**: 判定・分類・SQL は変えていない。公開文の時刻が秒までになる（例 `2026-09-27 23:27:16 UTC`）。点検の中3（他チェーンの `settle_claimed_unverifiable` の行が vet402 の側になる）はコードを変えない: 公開 export（10/19 12:3x UTC）で、他チェーン（Tempo を除く）の 400/422・クエリの記録なし・上限前の行に `settle_claimed_unverifiable` は 0 行。お金が分からない行は BNB の `settle_claimed` 1 行だけで、照合が settled にすれば charged_unsent_input、否定すれば not_moved に動く。上限（04:05:17Z）の後は新しく入らない。
- **実測**: 下の commit の本文を見る。

## 2026-10-19 — L1: 影の仕分けで、クエリを送っていない行を売り手にしない（段S1c・作業ツリー・未 commit）
- **何を**: `declaredRealInput` は `requestQuery === null`（許可リスト外・Tempo でクエリを送っていない）のとき、`declaredInput.query === "empty"`（宣言にクエリが無いと分かっている）の場合を除いて false。`l1-runner.ts` は許可リストとは別に `declaredRequestUrl` の source を計算し、仕分けの `declaredInput.query` だけに渡す。送る URL・支払い・行の `requestQuery` は変えない。Tempo は x402 の文書を読まないので source を付けない（empty と読むと、クエリが無いと分かったことになり seller_suspect が開く）。"0" と任意項目の空文字は見本から外した（page=0・offset=0 は普通の値。必須項目の空文字は見本のまま）。宣言の例そのものを送り本文が invalid と言うときは unknown。項目名は語の境界で、2文字以下は引用・`_`・`:`・`=` で項目として書かれたときだけ（「upstream request id missing」の id には当てない）。
- **なぜ**: 段S1b（commit 32f50027）の独立点検 NO-SHIP 84。schema が無く `requestQuery` が null の「Please provide a symbol」や「q must be provided」、queryParams の properties が空の「symbol not supported」を seller_suspect にしていた。vet402 の誤りと示せない限り売り手にしない。迷ったら unknown。
- **影響**: 公開の面（/sellers・export・判定 API・方法論・L1 の status・L2）は変えていない。`answerShapeSort` は `raw_response_meta` の中だけ。68 件との一致は 52／68（段S1b は 56／68）。人の seller_suspect 4 が unknown に移った（`requestQuery` が null で、宣言にクエリが無いとは分かっていない）。関数が 68 件で seller_suspect にしたのは 0。人の vet402_input と valid_answer は seller_suspect に入っていない。内訳は vet402_input 30、valid_answer 17、unknown 21。宣言にクエリが無いと分かっている行（`declaredInput.query === "empty"`）は、入力の落ち度を名指さない error を seller_suspect にできる。
- **実測（10/19・手元。本番の RPC には出していない）**: `npx tsc --noEmit -p .` exit 0。全体の `npm test` を `TEST_DATABASE_URL` 未設定で 1 回（exit 0）。ゲートは `TEST_DATABASE_URL is NOT set — 108 DB-backed suites will SKIP locally.`。要約は 5 スイートとも `ℹ fail 0`。ルート `tsx --test tests/*.test.ts` は `ℹ tests 2704` / `ℹ pass 2595` / `ℹ fail 0` / `ℹ skipped 109` / `ℹ duration_ms 275841.692542`。sdk は `ℹ tests 1791` / `ℹ pass 1791` / `ℹ fail 0` / `ℹ duration_ms 596.344041`。middleware は `ℹ tests 64` / `ℹ pass 64` / `ℹ fail 0` / `ℹ duration_ms 106.126875`。mcp は `ℹ tests 844` / `ℹ pass 844` / `ℹ fail 0` / `ℹ duration_ms 1663.692291`。rwa は `ℹ tests 244` / `ℹ pass 244` / `ℹ fail 0` / `ℹ duration_ms 3637.239917`。`tests/observatory-l1-runner.test.ts` は、この回では DB 未設定のため skip。commit も push もしていない。

## 2026-10-19 — L1: 影の仕分けを、売り手を責めない側に倒す（段S1b・作業ツリー・未 commit）
- **何を**: `sortAnswerShape` の2つ目の確かめ。`requestQuery === "refused"` はそれだけで `vet402_input`。本文が欠けていると名指す項目が schema の fields にあり、送っていなければ `vet402_input`。型の名前・空文字・"0"・example などの見本を送ったとき、および例と同じ値を送って本文が入力の落ち度を名指すときは `vet402_input`（例との一致は売り手が悪い根拠にしない）。落ち度の語（missing・required・invalid・validation）があって vet402 の誤りと示せないときは `unknown`。`wrong_`・`"actual":""`・`/_next/`・`__next`・`__variable_` は見ない。サイト枠は script src があり本文の文字がほぼ無いこと。`success:false` に Internal server error・502・503・timeout があるもの、title が 5xx の HTML は `valid_answer` にしない。`l1-runner.ts` は仕分けを try/catch し、落ちたら `answerShapeSort` は `"unknown"`。
- **なぜ**: 段S1（commit 831934fc）の独立点検 NO-SHIP。vet402 の誤りと示せないのに `seller_suspect` へ倒すと、売り手を誤って責める。公開する前の影の記録は、迷ったら unknown。
- **影響**: 公開の面（/sellers・export・判定 API・方法論・L1 の status・L2）は変えていない。`answerShapeSort` は `raw_response_meta` の中だけ。68 件との一致は 56／68（段S1 は 67／68）。人の vet402_input 42 のうち 12 が unknown に移った（宣言どおり型に合う値を送った 3、validation の語だけで必須も型の落ち度も無い 3、一社の空の書式 2、型に合う url 2、送った値が行に無い validation 2）。登録を先に求める 1 件は人と同じ unknown。関数が `seller_suspect` にしたのは 4 件（見本でない値を宣言どおり送り、入力の落ち度を名指さない error）。
- **実測（10/19・手元。本番の RPC には出していない）**: `npx tsc --noEmit -p .` exit 0。全体の `npm test` を `TEST_DATABASE_URL` 未設定で 1 回（exit 0）。ゲートは `TEST_DATABASE_URL is NOT set — 108 DB-backed suites will SKIP locally.`。要約は 5 スイートとも `ℹ fail 0`。ルート `tsx --test tests/*.test.ts` は `ℹ tests 2694` / `ℹ pass 2585` / `ℹ fail 0` / `ℹ skipped 109` / `ℹ duration_ms 291591.167208`。sdk は `ℹ tests 1791` / `ℹ pass 1791` / `ℹ fail 0` / `ℹ duration_ms 1323.617667`。middleware は `ℹ tests 64` / `ℹ pass 64` / `ℹ fail 0` / `ℹ duration_ms 170.484292`。mcp は `ℹ tests 844` / `ℹ pass 844` / `ℹ fail 0` / `ℹ duration_ms 2759.428542`。rwa は `ℹ tests 244` / `ℹ pass 244` / `ℹ fail 0` / `ℹ duration_ms 4951.748209`。`tests/observatory-l1-runner.test.ts` は、この回では DB 未設定のため skip。commit も push もしていない。

## 2026-10-19 — L1: 答えの形をしていない有料の 2xx を影の記録の中で仕分ける（段S1・作業ツリー・未 commit）
- **何を**: `src/lib/observatory/answer-shape-sort.ts` の純関数 `sortAnswerShape`。`answerShape`・本文の頭・その行の requestQuery／requestBody・出品の declared_input・宣言の必須項目から、`vet402_input`／`valid_answer`／`seller_suspect`／`unknown` を返す。キーワード（missing・required・invalid・validation、値の違い、サイト枠）は定数 `ANSWER_SHAPE_SORT_WORDS` だけ。`l1-runner.ts` は answerShape を書くとき、同じ `raw_response_meta` に `answerShapeSort` を足す。`tests/answer-shape-sort.test.ts`。
- **なぜ**: 2026-09-15〜10-15 の 68 件を人が仕分けると vet402 の入力 42・正当な答え 17・判断できない 5・売り手 4 だった。件数が増えると人では回らない。公開する前の 2 つ目の確かめを、影の記録として残す。
- **影響**: 記録の欄が 1 つ増えるだけ。status・L2・/sellers・export・判定 API・方法論の頁は変えていない。68 件との一致は 67／68。ずれる 1 件は、宣言した本文を送ったあとの「未登録。先に POST /register」で、人は unknown、関数は seller_suspect（登録が宣言に無いことは入力に無い。合わせない）。
- **実測（10/19・手元。本番の RPC には出していない）**: `npx tsc --noEmit -p .` exit 0。`tests/answer-shape-sort.test.ts` と `tests/answer-shape.test.ts` は `ℹ tests 10` / `ℹ pass 10` / `ℹ fail 0`。全体の `npm test` を `TEST_DATABASE_URL` 未設定で 1 回（exit 0）。ゲートは `TEST_DATABASE_URL is NOT set — 108 DB-backed suites will SKIP locally.`。要約は 5 スイートとも `ℹ fail 0`。ルート `tsx --test tests/*.test.ts` は `ℹ tests 2687` / `ℹ pass 2578` / `ℹ fail 0` / `ℹ skipped 109` / `ℹ duration_ms 289261.348417`。sdk は `ℹ tests 1791` / `ℹ pass 1791` / `ℹ fail 0` / `ℹ duration_ms 1202.811333`。middleware は `ℹ tests 64` / `ℹ pass 64` / `ℹ fail 0` / `ℹ duration_ms 172.730083`。mcp は `ℹ tests 844` / `ℹ pass 844` / `ℹ fail 0` / `ℹ duration_ms 2753.8805`。rwa は `ℹ tests 244` / `ℹ pass 244` / `ℹ fail 0` / `ℹ duration_ms 5005.65525`。`tests/observatory-l1-runner.test.ts` は、この回では DB 未設定のため skip。commit も push もしていない。

## 2026-10-19 — 宣言クエリの帰属: 決済済みは全チェーンで charged_unsent_input、他チェーンは上限の時刻まで（作業ツリー・未 commit）
- **何を**: 決済済み（settled）で `query_not_sent` の行は、チェーンを問わず `classifySellerRow` が `charged_unsent_input` にする（`isBaseNetwork` を外した。`classifyRow` は `query_not_sent` のまま）。`queryNotSentOnOtherChain` と対の SQL は、`request-query.ts` の `OTHER_CHAIN_QUERY_UNSENT_UNTIL` より前の行だけを vet402 の側にする。上限は xrpl:0 が 2026-09-21T06:00:30Z、solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp が 2026-10-01T12:00:20Z、eip155:5042・eip155:42220・stellar:pubnet・eip155:56 が 2026-10-19T04:05:17Z。表に無い network は対象外。`raw_response_meta.outcomeWriteFailed` がある行は除く。Base の `BASE_DECLARED_QUERY_SINCE` より前の条は変えていない。retest の (c) は Base の条のまま。方法論と `query_not_sent` / `charged_unsent_input` の英文、`docs/claims.yaml` を合わせた。
- **なぜ**: 独立点検。決済済みを vet402 の側にまとめると、売り手が代金を取った事実が消える（2026-09-29 の判断、方法論の both facts stand）。2026-09-20 以降の「記録が無い」を全チェーンで送っていないと読むと、記録が付き始めた時刻より後の欠けまで vet402 の側になる。小さい記録（outcomeWriteFailed）は requestQuery を落とす。
- **影響**: 上限より前の未決済の該当行は今までどおり vet402 / `query_not_sent`。上限の時刻以降で記録が無い行は `input_unrecorded`（tx が無く 4xx なら `refused_no_charge`）。決済済みの非 Base の該当行は /sellers・export・判定が `charged_unsent_input`（unsorted）。retest は Celo の該当行を買い直さない。新しい外部の読み先は無い。
- **実測（10/19・手元。本番の RPC には出していない）**: `npx tsc --noEmit -p .` exit 0。全体の `npm test` を `TEST_DATABASE_URL` 未設定で 1 回（exit 0）。ゲートは `TEST_DATABASE_URL is NOT set — 108 DB-backed suites will SKIP locally.`。要約は 5 スイートとも `ℹ fail 0`。ルート `tsx --test tests/*.test.ts` は `ℹ tests 2681` / `ℹ pass 2572` / `ℹ fail 0` / `ℹ skipped 109` / `ℹ duration_ms 313422.24075`。sdk は `ℹ tests 1791` / `ℹ pass 1791` / `ℹ fail 0` / `ℹ duration_ms 1765.957708`。middleware は `ℹ tests 64` / `ℹ pass 64` / `ℹ fail 0` / `ℹ duration_ms 308.877208`。mcp は `ℹ tests 844` / `ℹ pass 844` / `ℹ fail 0` / `ℹ duration_ms 4962.068917`。rwa は `ℹ tests 244` / `ℹ pass 244` / `ℹ fail 0` / `ℹ duration_ms 6379.676667`。`tests/l1-retest.pg.test.ts` の Celo の買い直しテストと `tests/request-not-sent.pg.test.ts` の SQL 一致は、この回では DB 未設定のため skip（JS の述語は同じファイルの先頭で pass）。commit も push もしていない。

## 2026-10-19 — 宣言クエリを送らずに払った行を vet402 の側にする（作業ツリー・未 commit）
- **何を**: `queryNotSentOnOurSide` と対の SQL を、Base の境目より前の条に加えて他チェーンへ広げた。全部揃った行だけ: 署名済み、支払い付きの要求が 400 か 422、`attempted_at` が `2026-09-20T00:00:00Z` 以降、`requestQuery` の記録が無い（`empty` は記録）、network が空でも Tempo でも Base でもない、出品がクエリを宣言している（`declaresQueryForSending`）。Base は従来の条だけ（`BASE_DECLARED_QUERY_SINCE` より前、未決済、記録が無いか `empty`）。公開の `query_not_sent` に "vet402 did not send the query the listing declares" を足した。決済済みの他チェーンは `charged_unsent_input` に移さず `query_not_sent`（vet402 の側）のまま。決済済みの Base は今までどおり `charged_unsent_input`。
- **なぜ**: 2026-10-19 13:05 JST まで Arc・Celo・Stellar・BNB は許可リストに無く、宣言クエリを付けずに払っていた。記録が無いので `input_unrecorded`（どちらのせいとも数えない）になっていた。2026-09-20 以降、許可リストに載ったチェーンで払った行には `requestQuery` が付く。記録が無い署名済みの 400/422 は、vet402 がクエリを送っていない。
- **retest の (c) には入れない**: 買い直しは次の census が on の実行で実額を使い、失敗したチェーンではなく、主ネットワークが Base で $1 未満の出品を買う。Base の (c) は、既知のデプロイより前の閉じた窓で同じネットワークを買い直す。これらのチェーンが許可リストに入ったのは 2026-10-19 で、この支出の承認は無い。`RETEST_QUERY_COND` は `queryNotSentOnBaseBeforeCutoffSql` だけ。
- **影響**: 条件を満たす行は判定 API・`/sellers`・export で vet402 / `query_not_sent`。2026-09-20 以降で記録が無く宣言がある XRPL・Solana の 400/422 も同じ側に移る。Base の境目より前、`requestQuery` がある行、宣言が無い 400、Tempo、2026-09-20 より前は今までどおり。retest の支出は変えない。新しい外部の読み先は無い（プライバシーポリシーの委託先の追記は要らない）。
- **実測（10/19・手元。本番の RPC には出していない）**: `npx tsc --noEmit -p .` exit 0。全体の `npm test` を `TEST_DATABASE_URL` 未設定で 1 回（exit 0）。ゲートは `TEST_DATABASE_URL is NOT set — 108 DB-backed suites will SKIP locally.`。要約は 5 スイートとも `ℹ fail 0`。ルート `tsx --test tests/*.test.ts` は `ℹ tests 2678` / `ℹ pass 2569` / `ℹ fail 0` / `ℹ skipped 109` / `ℹ duration_ms 321994.368084`。sdk は `ℹ tests 1791` / `ℹ pass 1791` / `ℹ fail 0` / `ℹ duration_ms 1449.907875`。middleware は `ℹ tests 64` / `ℹ pass 64` / `ℹ fail 0` / `ℹ duration_ms 265.861542`。mcp は `ℹ tests 844` / `ℹ pass 844` / `ℹ fail 0` / `ℹ duration_ms 3952.982875`。rwa は `ℹ tests 244` / `ℹ pass 244` / `ℹ fail 0` / `ℹ duration_ms 6353.915666`。`tests/request-not-sent.pg.test.ts` の SQL 一致と `tests/l1-retest.pg.test.ts` は、この回では DB 未設定のため skip（JS の述語は同じファイルの先頭で pass）。commit も push もしていない。

## 2026-10-19 — L1: 宣言クエリの許可リストを Arc・Celo・Stellar・BNB に広げた（env だけ・コードは変えない）
- **何を**: 本番の env `OBSERVATORY_L1_DECLARED_QUERY_NETWORKS` を `eip155:8453,base,solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp,xrpl:0,eip155:5042,eip155:42220,stellar:pubnet,eip155:56` にした（Tempo は l1-runner の !isTempo で除外のまま）。同時に BNB のレーンを戻した（12:5x JST に一時 OFF にしていた）。
- **なぜ**: 10/15 以降の公開 export で、支払い付きの要求に宣言クエリが付いていたのは Base 647/647・Solana 111/111・XRPL 20/20 だけで、Arc 19・Celo 44・Stellar 7・BNB 5 は 0 件だった。後から足したレーンの network が許可リストに入っていなかった。例: BNB の最初の購入で citepulse.theaslangroupllc.com/api/paper（declared_input の query は declared）にクエリを送らず、$0.02 払って missing_identifier の 400 を受けた。
- **影響**: 4 つのチェーンの支払い付きの行に requestQuery の記録が付くようになる。過去の行は記録が無いので input_unrecorded のまま（売り手のせいにも vet402 のせいにも数えない）。独立点検（読み取りのみ）で、クエリは無払いの 402 の本文から全チェーン同じ1か所で作られ、売り手の帰属は行の requestQuery の有無だけで決まることを確かめた。
- **境目の実測（後から取り直せない数字）**: env を書いた時刻 2026-10-19T04:03:50Z、それを読む Production の再デプロイが ready になった時刻 2026-10-19T04:05:17Z（agent-trust-aubjgb762）。
- **残り**: 「署名済み・支払い付きの要求に 400/422・2026-09-20 以降・requestQuery の記録なし・Tempo でない」行を vet402 のせいと判定する直しは、判定 API・/sellers・export が同じ判定を読むので、独立レビューを通してから入れる。

## 2026-10-19 — L1: BNB レーンの段B3（独立点検 NO-SHIP 78・旗は既定 OFF・作業ツリー・未 commit）
- **何を**: 6 桁の宣言額を BNB の 18 桁と比べるのは、主ネットワークが eip155:56 のときだけにした。比べられない額は `price_mismatch` にしない。BNB が主の行では、相対上限を作る前に宣言額を `bnbLedgerUnits` で 6 桁へ直し、直せなければ相対上限の免除を開かない。`EXPIRY_NETWORKS` に eip155:56 を足し、`sellerNamedTxExpiryChain` と揃えた。`preferNetworks` の関門は `laneOpen(candidate.laneChain)` に戻した。`.env.example` に `OBSERVATORY_BNB_L1_ENABLED`・`L1_BNB_DAILY_CAP_USD`・`BNB_RPC_URL` を足した。`laneFloor` の期待に `bnb: 0` を足した。変異 X14（旗 OFF の eip155:56 主ネットワークを候補に残す）・X15（`ready` は `BNB_RPC_URL` を要する）・X18（照合は BNB の払い手を見る）をテストと `scripts/test-mutations-bnb-lane.mjs` に足した。ランナーのコメントは、レーン外で BNB が選ばれたら残高を公開 RPC で読む（規則では可）と書いた。
- **なぜ**: カタログの $0.10（100000）と USD1 の 1e17 を文字列で比べると、正直な売り手を `price_mismatch` として公開する。BNB 主の宣言額は 18 桁なので、相対上限を生のまま作ると $0.10 の出品が $1 まで免除される。期限の SELECT に eip155:56 が無く、旗 OFF の主ネットワークと `BNB_RPC_URL` と照合の払い手が検査されていなかった。
- **影響**: 旗 OFF のとき、Base・Solana・Arc・Tempo・XRPL・Celo・Stellar の選択は origin/main と同じ。eip155:56 が主の行は候補に残り、無払いの要求のあと `no_eligible_accept` を書く。旗 ON で `BNB_RPC_URL` が無いときだけ、その行を候補から外す。レーン枠の `ready` は旗と `BNB_RPC_URL` のまま。残高読みは、レーン外で BNB が選ばれたとき公開 RPC に倒れる（索引と遅延回収は倒さない）。新しい外部の読み先は無い（プライバシーポリシーの委託先の追記は、旗を立てて買う段で要る）。
- **実測（10/19・手元。本番の RPC には出していない）**: `npx tsc --noEmit -p .` exit 0。全体の `npm test` を `TEST_DATABASE_URL` 未設定で 1 回（exit 0、壁時計 280s）。ゲートは `TEST_DATABASE_URL is NOT set — 108 DB-backed suites will SKIP locally.`。要約は 5 スイートとも `ℹ fail 0`。ルート `tsx --test tests/*.test.ts` は `ℹ tests 2670` / `ℹ pass 2561` / `ℹ fail 0` / `ℹ skipped 109` / `ℹ duration_ms 271003.8795`。sdk は `ℹ tests 1791` / `ℹ pass 1791` / `ℹ fail 0` / `ℹ duration_ms 586.212958`。middleware は `ℹ tests 64` / `ℹ pass 64` / `ℹ fail 0` / `ℹ duration_ms 95.003834`。mcp は `ℹ tests 844` / `ℹ pass 844` / `ℹ fail 0` / `ℹ duration_ms 1345.206`。rwa は `ℹ tests 244` / `ℹ pass 244` / `ℹ fail 0` / `ℹ duration_ms 3363.157458`。同じ回で `.env.example` の名指し、`preferNetworks` の C2、USD1 の 1e17 を 6 桁宣言と比べないこと、BNB 主の相対上限、払い手違いの Transfer は pass。DB が要る `tests/l1-lane-floor.pg.test.ts` と `tests/observatory-l1-runner.test.ts`（旗 OFF で候補に残す・旗 ON で `BNB_RPC_URL` 無しなら触らない）は、この `npm test` では skip。別ラン `TEST_DATABASE_URL=postgres://localhost/vet402_observatory_test npx tsx --test --test-force-exit --test-concurrency=1` の 2 ファイルは `ℹ tests 47` / `ℹ pass 47` / `ℹ fail 0` / `ℹ skipped 0` / `ℹ duration_ms 4371.270208`。対象ユニット（docs-surface-parity・l1-lane-preference-gate・x402-bnb-lane・settlement-verify-bnb）は `ℹ tests 43` / `ℹ pass 43` / `ℹ fail 0` / `ℹ duration_ms 1380.1455`。`scripts/test-mutations-bnb-lane.mjs` はこの段では回していない。commit も push もしていない。

## 2026-10-19 — L1: BNB Chain の USD1 を索引と遅延回収に足す（段B2b・旗は既定 OFF・作業ツリー・未 commit）
- **何を**: 決済索引（`index-evm.ts`）に eip155:56 の行を足した。トークンは USD1 `0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d`。`BNB_RPC_URL` が無いときは skipped で、公開 RPC には倒れない。ログの額は 18 桁を 10^12 で割った 6 桁だけを書く。割り切れない額は行にしない。受取先は主ネットワークが eip155:56 の出品の pay_to だけ（Celo と同じ）。遅延回収（`recover-late.ts`）に BNB のレーンを足した。Celo と同じく、形の正しい `auth_nonce` の行だけを、nonce がレシートにある tx に貼る。読み手は USD1 の Transfer を窓の中で読み、返す額は 6 桁。割り切れない額は候補にしない。`BNB_RPC_URL` が無ければ読まない。ブロック間隔は 2026-10-19 に測っていないので、窓の見積もりは Celo と同じ 1 秒で、ブロックの実時刻で直す。ランナーの段B2a（`efc05024`）はそのまま。テストは Base 先頭・BNB 2 番目の 5 本（買う・payTo・未入金・旗 OFF・permit2/USDT）と、別枠 0、索引 1 本、遅延回収の読み手 1 本。変異 B19〜B22。
- **なぜ**: 段B1 は署名と照合まで、段B2a はランナーの配線までだった。索引が 18 桁のままだと台帳の 6 桁（`amount_units`）と突き合わない。遅延回収が無いと、Base 先頭の出品を BNB で買って応答が落ちた行は、お金が動いても tx が付かない。
- **影響**: 旗 OFF のとき、購入の選択は origin/main と同じ（secondary の枠に bnb は出ない）。Base・Solana・Arc・Tempo・XRPL・Celo・Stellar の索引と直読みの選び方は変えていない。cron `index-settlements` の名目の持ち時間は Celo 30 秒のあとに BNB 30 秒が足され、合計 305 秒になる。Celo と BNB は開始から 285 秒の締切で止まる。`BNB_RPC_URL` が無ければ BNB の段は行を選ばない。新しい外部の読み先は、`BNB_RPC_URL` を置いたときのその URL だけ（公開 RPC は索引にも遅延回収にも使わない。プライバシーポリシーの委託先の追記は、旗を立てて買う段で要る）。
- **実測**: このエントリを書いた時点では未測定。測定後に下へ追記する。

## 2026-10-19 — L1: BNB Chain（eip155:56）の USD1 レーンを足す（段B1・旗は既定 OFF・作業ツリー・未 commit）
- **何を**: 払い手の表に BNB Chain を 4 行目として足した。chain id 56、USD1 `0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d`、decimals 18、EIP-712 name "World Liberty Financial USD" / version "1"。署名するのはこの USD1 の eip3009 だけ。`OBSERVATORY_BNB_L1_ENABLED` が正確に `"true"` のときだけ選ぶ（既定 OFF）。1 日の別枠 `L1_BNB_DAILY_CAP_USD` の既定は $0.5。台帳は 6 桁のまま、18 桁との倍率は 10^12。1 件の上限は 6 桁を 18 桁に直して比べる。申告額は 18 桁どうしの完全一致。10^12 で割り切れない額は予約の前に unbuildable。台帳に書く額は割り切れた 6 桁（`selectAccept` の `amountUnits`。Base・Arc・Celo の返り値にはこの鍵を付けない）。残高は同じ EOA の USD1 を 6 桁へ切り捨てる。ガスの BNB は見ない。照合は Transfer の 18 桁が台帳 × 10^12 と一致するときだけ。`BNB_RPC_URL` が無い再読は未確認のまま（公開 RPC に倒れない）。残高読みだけ、未設定なら `https://bsc-dataseed.bnbchain.org`。
- **なぜ**: カタログに eip155:56 の accept が 1,106 件ある。ほとんどは Base が主ネットワークなので、段B2で secondary として買う。USD1 は 18 桁で、今の EVM の 6 桁の関門のままでは $0.10（1e17）が上限超えになる。
- **影響**: 旗 OFF のとき、Base・Solana・Arc・Tempo・XRPL・Celo・Stellar の選択は変わらない。BNB の accept は今までどおり選ばれない。`l1-runner.ts` の `lanes` には入れていない（段B2）。`LANE_SECONDARY_ACCEPTS` に `bnb: true` を足したのは型のためで、`lanes` が無いので読まれない。旗を先に `"true"` にすると、主ネットワークが eip155:56 の行は `selectAccept` が USD1 を選びうるが、ランナーはまだ残高を `"base"` として見る。段B2の前に旗を立てない。決済索引（index-evm）と遅延回収（recover-late）と explorer のリンクはまだ足していない。`sellerNamedTxExpiryChain` は表に従うので eip155:56 を true と言うが、期限の SELECT（`EXPIRY_NETWORKS`）には入っていない。新しい外部の読み先は、残高用の公開 RPC を既定に足しただけ（プライバシーポリシーの委託先の追記は、旗を立てて買う段で要る）。
- **実測（10/19・手元。本番の RPC には出していない。TEST_DATABASE_URL は未設定）**: `npx tsc --noEmit -p .` exit 0。`npx tsx --test` で x402-bnb-lane・x402-celo-lane・x402-evm-chains・x402-accept-preference・x402-accept-declared-payto・x402-settlement・payer-funds・payer-funds-stellar・l1-chain-daily-cap・l1-budget-burn・observatory-budget・observatory-requests-budget・demo-l1-budget-refund・settlement-verify-{bnb,arc,celo,solana,solana-memo,stellar,tempo,xrpl} は `ℹ tests 222` / `ℹ pass 222` / `ℹ fail 0` / `ℹ skipped 0` / `ℹ duration_ms 2202.780292`。`node scripts/test-mutations-bnb-lane.mjs` は B01–B18 の 18 本すべて KILLED。復元後は unit fail 0、src の MUTANT は 0（30.6s）。全体の `npm test` はこの段では回していない。commit も push もしていない。

## 2026-10-19 — 公開の block_time を台帳の時刻にする（作業ツリー・未 commit）
- **何を**: 照合が成功したとき（`settlement-verifier.ts` の `status = settled`）、照合器が返した `blockTimestamp` を `x402_l1_purchases.raw_response_meta.settlementBlockTime`（ISO）へ jsonb で結合する。null や読めない Date ではキーを足さない。既存のキーは消さない。列は増やしていない。`ingestL1` の `block_time` はその文字列を優先し、無いか読めなければ `attempted_at`。照合が終わった時刻（`settlement_verified_at`）は使わない。`raw.blockTimeSource` は `chain` か `attempted_at`。`upsertSettlement` は `l1_purchase` の再取込だけ `raw` を結合する（`payments_api` と `chain_index` の raw は更新しない）。`block_time` は従来どおり新しい非 NULL が勝つ。`/api/v1/resolve` の settlement に `block_time_source`（`chain` / `attempted_at` / `verified_at` / null）を足した。古い `settlement_verified_at` は `verified_at` として返す。OpenAPI の `SettlementRef`、SDK の同じ型、`/docs/api` の resolve の説明に 1 文。
- **なぜ**: `ingest-l1.ts` が `settlement_verified_at ?? attempted_at` を `block_time` に入れていた。公開の `settlement.block_time` は台帳のブロック時刻ではなく、照合した時刻だった。Celo の tx `0x3797be…524e` は台帳上 2026-10-11T02:30:47Z（block 79785089）なのに、表示は 05:45:07Z。L1 由来の行は全チェーンで同じ。
- **影響**: 次の `ingestL1`（cron は既定で直近 45 日・2000 件）が、その窓の L1 行の `block_time` を上書きする。`settlementBlockTime` が無い既存行は `attempted_at` になる。当初は、台帳時刻が入るのはこの変更の後に照合が成功した行だけ、と書いた（照合済みの行は `settlement_verified IS NULL` ではないので、照合器は読み直さない）。同日の追記で、`observed_purchases` に時刻がある照合済みの行も `chain` にする。45 日より古い行と、2000 件に入らなかった行は `block_time` も `raw.blockTimeSource = settlement_verified_at` も残る。resolve はそれを `verified_at` と返す。upsert は窓の中の行を上書きするので、揃え直しの SQL は書いていない。他 source の raw は変えていない。新しい外部の読み先は無い（プライバシーポリシーの委託先の追記は要らない）。
- **実測（10/19・手元。本番の RPC には出していない）**: `npx tsc --noEmit -p .` exit 0。`TEST_DATABASE_URL` を手元の複製 DB に向けた `npx tsx --test --test-force-exit --test-concurrency=1 tests/settlement-block-time.test.ts tests/settlements-ingest.pg.test.ts tests/resolve-lookup.pg.test.ts tests/settlement-verifier-registry.test.ts tests/openapi-schema-parity.test.ts tests/claims-registry.test.ts` は `ℹ tests 149` / `ℹ pass 149` / `ℹ fail 0` / `ℹ skipped 0` / `ℹ duration_ms 3679.457375`。全体の `npm test` はこの段では回していない。commit も push もしていない。
- **追記（独立点検の中 3 件・同じ日）**: 照合済みで `settlementBlockTime` が無い行も、`observed_purchases.block_timestamp`（`observed_by = observatory-l1-verified:<購入 id>`）を台帳時刻にする。`ingestL1` は読める `settlementBlockTime` を先に、無ければその時刻を使い、どちらも `raw.blockTimeSource = chain`。読めない `settlementBlockTime` は無いものとして、observed の時刻に落ちる。`observed_by` に一意制約は無いので、あるときは `block_timestamp` の新しい 1 件だけ採る。OpenAPI の `block_time_source` の enum に `null` を足した（`enum: [chain, attempted_at, verified_at, null]`）。`upsertSettlement` は、l1 の予備値（`attempted_at`）では他 source の非 NULL の時刻も、既に `chain` など予備値でない印が付いた l1 行の時刻も上書きしない。他 source が l1 行の `block_time` を書き換えたときは、raw の他の鍵を残して `blockTimeSource` だけ合わせる。incoming に印が無ければ source 名（`payments_api` など）を置く。公開値は未知の印を `null` にする。`upsertSettlementsBatch` は変えていない（索引は既知の purchase_id を先に飛ばす。競合の ON CONFLICT は従来の COALESCE のまま）。
- **なぜ（追記）**: 照合器は `settlement_verified IS NULL` の行しか読み直さないので、この変更より前に照合が済んだ行へ `settlementBlockTime` は入らない。台帳時刻は照合のときに `observed_purchases` へ既に書いてある。raw の結合が l1 の再取込だけだったので、予備値が chain_index の時刻を `attempted_at` に潰し、逆に chain_index が l1 の時刻を書き換えても公開の `block_time_source` が古い印のまま残った。
- **影響（追記）**: 次の `ingestL1`（直近 45 日・2000 件）は、その窓で `observed_purchases` に時刻がある照合済みの行も `block_time` を台帳時刻にし、`blockTimeSource` を `chain` にする。`settlementBlockTime` も observed の時刻も無い行は、これまでどおり `attempted_at`（ただし既存の `chain` 印は予備値で戻さない）。45 日より古い行と窓に入らなかった行は、`settlement_verified_at` のまま残る。束ね upsert の競合経路は raw を合わせない。新しい外部の読み先は無い（プライバシーポリシーの委託先の追記は要らない）。
- **実測（追記・10/19・手元。本番の RPC には出していない）**: `npx tsc --noEmit -p .` exit 0。`TEST_DATABASE_URL=postgres://localhost/vet402_observatory_test npx tsx --test --test-force-exit --test-concurrency=1 tests/settlement-block-time.test.ts tests/openapi-schema-parity.test.ts tests/claims-registry.test.ts` は `ℹ tests 131` / `ℹ pass 131` / `ℹ fail 0` / `ℹ skipped 0` / `ℹ duration_ms 2338.30375`。全体の `npm test` はこの段では回していない。commit も push もしていない。

## 2026-10-19 — L1: 支払い付きの待ちは行の paidTimeoutMs。署名後の Stellar は使った額を残す（作業ツリー・未 commit）
- **何を**: 段 7（独立点検 NO-SHIP 80）。支払い付き要求で張ったミリ秒を `raw_response_meta.paidTimeoutMs` に書く。`fix-modes` の (e) と行ごとの公開文（待ちをやめた注記・402 の行・証拠の文）はその値を読む。記録が無い行は 20,000 ミリ秒とみなす。`l1PaidTimeoutMs(network)` で行を判定しない。方法論の「since …」は `L1_CELO_PAID_TIMEOUT_SINCE`（`2026-10-19`）から描く。Celo の予算判定（締切の近くで Celo を始めない）を、Celo の分を外すと落ちる DB テストで固定した。Stellar は署名の後（`stellar_sign_failed_post`）に `releaseUnsignedReservation` を呼ばず、`spent_units` を予約のまま残す。署名前は従来どおり消すか 0 に戻す。
- **なぜ**: 45 秒の基準を、20 秒しか待っていない過去の Celo の行にも当てると、売り手を待ち足りたと誤って非難する。署名した Stellar の故障で額を 0 に戻すと、「署名したら使ったと数える」に反して同じ日にもう一度署名できる。
- **影響**: 過去の行（`paidTimeoutMs` が無い行）は、Celo でも待ち 20 秒として分類する。`maxTimeoutSeconds` が 21 以上で応答も tx も無い行は `stopped_waiting` のまま、別の日が続いても売り手の側にしない。2026-10-19 以降に書いた行だけ、記録した待ちと比べる。公開 export の列（network・status・held_reason・settlement_source）に新しい値は足していない。`paidTimeoutMs` は `raw_response_meta` の中だけ。新しい外部の読み先は無い（プライバシーポリシーの委託先の追記は要らない）。他レーンの署名前の予約の戻しは変えていない。署名後の Stellar で `request_error` の UPDATE 自体が落ちた行は `in_flight` かつ `auth_nonce` NULL のまま残る。30 分後の `sweepOrphanedInFlight` は NULL の nonce を「外へ出ていない」とみて `spent_units` を 0 に戻す。その経路のテストは無い。
- **実測（10/19・手元。本番の RPC には出していない）**: `npx tsc --noEmit -p .` exit 0。`TEST_DATABASE_URL=postgres://localhost/vet402_observatory_test npx tsx --test --test-force-exit --test-concurrency=1 tests/sellers-fix-modes.test.ts tests/observatory-l1-runner.test.ts tests/l1-celo-paid-timeout.test.ts tests/*stellar*.test.ts tests/claims-registry.test.ts` は `ℹ tests 142` / `ℹ pass 142` / `ℹ fail 0` / `ℹ skipped 0` / `ℹ duration_ms 5503.991375`。同じ URL の `tests/sellers-reader.pg.test.ts` は `ℹ tests 4` / `ℹ pass 4` / `ℹ fail 0` / `ℹ duration_ms 652.66375`。同じ URL の `tests/l1-celo-paid-timeout.pg.test.ts` は `ℹ tests 4` / `ℹ pass 4` / `ℹ fail 0` / `ℹ duration_ms 989.310458`。全体の `npm test` はこの段では回していない。commit も push もしていない。

## 2026-10-18 — L1: Celo の支払い付き要求の待ちを 45 秒に（作業ツリー・未 commit）
- **何を**: 段 6。`L1_CELO_PAID_TIMEOUT_MS = 45_000`（`l1-timing.ts`）。Celo（`eip155:42220`）の支払い付きの要求だけ 45 秒待つ。無払いの要求と、ほかのチェーンの支払い付き要求は `L1_REQUEST_TIMEOUT_MS`（20 秒）のまま。テストの差し込みは `options.timeoutMs` に加えて `options.celoPaidTimeoutMs`。予算は Celo レーンの候補（`laneChain === "celo"` か主ネットワークが Celo）だけ、無払い 20 秒 + 支払い付き 45 秒 + 余裕 20 秒 = 85 秒を見込む。`L1_BATCH_BUDGET_MS` 210 秒との和は 295 秒で、`/api/cron/l1-purchase` の `maxDuration` 300 秒の内側。`vercel.json` はこの cron の maxDuration を持たない。`fix-modes` の (e) は、Celo の行では出品の `maxTimeoutSeconds` を 45 秒と比べる。方法論の頁にその 1 文を 2 か所足した。`recover-late.ts` の 20 秒で切れた事実のコメントはそのまま。
- **なぜ**: 本番の Celo 5 件は、送金が要求から 16〜24 秒でブロックに入っていた。x402-rs の facilitator は receipt の後に成功を返すので、20 秒で切ると届いた呼び出しが応答なしになる。公開 export では Celo の `settled` かつ `http_status_paid` 空が 5 行（zachsplat の分析、x402-rs issue 136 のコメント。本文は検索していない）。
- **影響**: Base・Solana・Arc・Tempo・XRPL・Stellar の支払い付きの待ちと、Celo の無払いの待ちは 20 秒のまま。Celo の 1 件が最悪 85 秒になり、同じバッチで始められる件数が減ることがある。公開 export の列に新しい値は足していない。新しい外部の読み先は無い（プライバシーポリシーの委託先の追記は要らない）。
- **実測（10/18・手元。本番の RPC には出していない）**: `npx tsc --noEmit -p .` exit 0。`npx tsx --test --test-force-exit tests/l1-celo-paid-timeout.test.ts tests/observatory-l1-deadline.test.ts tests/sellers-fix-modes.test.ts tests/claims-registry.test.ts` は `ℹ tests 71` / `ℹ pass 71` / `ℹ fail 0`。`TEST_DATABASE_URL=postgres://localhost/vet402_observatory_test npx tsx --test --test-force-exit --test-concurrency=1 tests/l1-celo-paid-timeout.pg.test.ts` は `ℹ tests 3` / `ℹ pass 3` / `ℹ fail 0`。`npx tsx --test tests/claims-registry.test.ts` は `ℹ tests 37` / `ℹ pass 37` / `ℹ fail 0`。全体の `npm test` はこの段では回していない。

## 2026-10-18 — L1 Stellar: 署名後の故障では Base を買い直さない（作業ツリー・未 commit）
- **何を**: 段 5。`createStellarPaymentPayload` の誤りに `stellar_sign_failed_pre:`（auth entry に署名が返る前）と `stellar_sign_failed_post:`（署名が返ったあとの再シミュレーション・空の payload）を付ける。秘密と URL は今までどおり伏せる。ランナーは secondary で **署名前**に落ちたときだけ未署名の予約を消して Base で 1 回買い直す。**署名後**は予約を消さず `request_error`（spent 0）を残し、Base では買わない。主ネットワークが pubnet の行は署名前でも `request_error` のまま（買い直す経路が無い）。別枠が尽きた日の `laneOpen("stellar")`、免除が壁の宣言と合うときだけであること、免除が無いときの 6 桁の完全一致、宣言額が 1 件の上限を超える secondary は払わない、をテストで固定した。
- **なぜ**: 署名後も予約を消して Base で買い直すと、auth entry に署名した支払いと Base の支払いが重なる。独立点検で残った変異（免除の緩め・6 桁の一致・secondary の 1 件上限・予約の削除・Base の買い直し・`laneOpen("stellar")`）が緑のままだった。
- **影響**: 公開 export の status / held_reason / settlement_source に新しい値は足していない。`request_error` は既存。他レーンの関門は変えていない。新しい RPC の読み先は無い。
- **実測（10/18・手元。本番の RPC には出していない。TEST_DATABASE_URL は未設定）**: `npx tsc --noEmit -p .` exit 0。`npx tsx --test tests/*stellar*.test.ts tests/observatory-l1-runner.test.ts` は `ℹ tests 43` / `ℹ pass 42` / `ℹ fail 0` / `ℹ skipped 1`（l1-runner は DB 未設定でファイルごと SKIP）/ `ℹ duration_ms 1617.63`。`node scripts/test-mutations-stellar-lane.mjs` は exit 1。走った 14 本はすべて KILLED（S16 fail 2、S17 fail 2、S18 fail 1）。S19–S22 を含む DB 要の 8 本は `NOT RUN ← needs TEST_DATABASE_URL`。復元後は unit fail 0、src の MUTANT は 0（16.3s）。全体の `npm test` はこの段では回していない。

## 2026-10-18 — L1 Stellar: Base 先頭の出品でも、2 番目以降の stellar:pubnet を買う（作業ツリー・未 commit）
- **何を**: 段 4。`LANE_SECONDARY_ACCEPTS.stellar` を true。枠の条件は classic `USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN` か SAC `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`。候補 SQL がカタログの `stellar:pubnet` USDC accept の payTo を集め、`stellarDeclaredPayTos` にする。レーン由来で `laneChain === "stellar"` かつ主ネットワークが pubnet でない行だけ `stellarLanePreferred`。`purchaseOne` は壁から `selectStellarAccept`（`declaredPayTos`）で選び、通れば既存の isStellar（署名・台帳 network・payerChain・照合）に乗る。通らなければ Base の通常経路。payTo は集合と完全一致（大文字小文字を区別。空集合は払わない）。未入金か署名器の故障では以後の stellar の優先を閉じ、その Base 先頭の候補は Base で 1 回だけ買い直す。主ネットワークが pubnet の行は買い直さない。secondary の署名失敗は、未署名の in_flight 行を消してから買い直す（掃引窓の dup が Base を拒むため）。主ネットワークの失敗は従来どおり `request_error`。値段はカタログ先頭（Base・6 桁）と壁（7 桁）を台帳単位で比べる。宣言側の accept が払えるときは、台帳単位が `min(宣言額, 1 件上限)` 以下なら安い方を許す。それを超える高い方は `over_cap`。宣言側が払えないときは台帳単位の完全一致だけ。拒否は `raw_response_meta.stellarLane`（公開 export の列ではない）。
- **なぜ**: 10/18 の本番 DB の実測で、`stellar:pubnet` を accept に含む出品は 692 件・7 ホスト、全部が Base（`eip155:8453`）を主ネットワークにしていた。主ネットワークが pubnet の行は 0 件。主ネットワークだけのレーンは 1 件も買えない。
- **影響**: 旗 OFF は secondary の枠に stellar を出さない（laneFloor.stellar は 0）。旗 ON で準備が揃うと、次の実行からレーン枠でその 692 件側を買い始める（1 日の別枠は既定 $0.5、1 件は既存の $0.25）。他レーンの関門・公開 export の status / held_reason / settlement_source に新しい値は足していない。新しい環境変数も、新しい RPC の読み先も無い（`STELLAR_RPC_URL` / `STELLAR_HORIZON_URL` のまま。プライバシーポリシーの委託先の追記は今回は要らない）。
- **実測（10/18・手元。本番の RPC には出していない）**: `npx tsc --noEmit -p .` exit 0。`npx tsx --test --test-force-exit --test-concurrency=1 tests/*stellar*.test.ts tests/observatory-l1-runner.test.ts` は `ℹ tests 66` / `ℹ pass 66` / `ℹ fail 0` / `ℹ skipped 0` / `ℹ duration_ms 5435.829833`。`node scripts/test-mutations-stellar-lane.mjs` は 15 本すべて KILLED（S15 は secondary の payTo 照合を外す変異。unit fail 1）。復元後は unit fail 0、db fail 0、src に MUTANT は残っていない（25.8s）。全体の `npm test` はこの段では回していない。

## 2026-10-18 — L1 Stellar: 独立点検 NO-SHIP の直し（77ac58a3・再点検 SHIP 93）
- **何を**: 段 3。`declaredMatches` は壁の額と申告額を 7 桁（stroops）同士の `===` だけにする（6 桁へ丸めた比較は残さない。`amount "1000000"` と `declaredAmount "100000"` は `price_mismatch`）。壁の額が 10 stroops の倍数でないときは予約の前に `no_eligible_accept` / `unbuildable`（1234567 は買わない）。`maxTimeoutSeconds` は `stellarAuthorizationWindow` が `Math.min(Math.max(requested, 60), MAX_AUTHORIZATION_WINDOW_SECONDS)`（120）。0・負・非整数は予約の前に unbuildable。旗 OFF の `stellar:pubnet` は候補 SQL から外さない（origin/main と同じく無払いの要求のあと EVM の `selectAccept` が `no_eligible_accept` を書く。払い手の表記は EVM）。旗 ON で秘密・Horizon・RPC のどれかが無いときだけ SQL で外す。行の network は `purchaseLedgerNetwork` が `stellar:pubnet` に固定する。`@stellar/stellar-sdk` は lock に入っている 16.3.1 を直接依存にした。
- **なぜ**: 独立点検が NO-SHIP（62）。申告額の桁がずれても通り、端数が 6 桁の台帳とずれ、認可の窓に頭が無く、旗 OFF が main と違い、変異が金の経路（`payerFunds.check`・`reserveSpend`・v1・RPC・payTo・値段・別枠）を見ていなかった。
- **影響**: 旗 OFF の pubnet 出品は、未知の network と同じく 1 回聞いて行を書く（署名はしない）。laneFloor の鍵 `stellar` は旗 OFF でも 0 のまま。他レーンの関門は変えていない。公開 export の status / held_reason に新しい値は足していない。`@x402/stellar` 2.28.0 の `ExactStellarScheme` は RpcConfig に Soroban の `url`（`STELLAR_RPC_URL`）しか受け取らない。`getHorizonClient` は pubnet で `https://horizon.stellar.org` を固定で読む。`STELLAR_HORIZON_URL` は残高・trustline と決済の再読だけに効き、署名時のその読み先には向けられない。axios は上げていない（`@stellar/stellar-sdk@16.3.1` が `axios@1.18.0` を固定）。
- **実測（10/18・独立点検の再点検）**: DB テスト 714 件 fail 0、Stellar 関連のユニット 63 件 fail 0、`scripts/test-mutations-stellar-lane.mjs` 14 本すべて落ちる（DB 要の 5 本を含む）。旗 OFF の挙動は origin/main と同じ。ON の前に足すもの: 署名器へ渡す有効期限（120 秒の頭打ち）の配線のテスト、プライバシーポリシーの委託先に SDF（horizon.stellar.org）を足す案、入金と trustline。

## 2026-10-18 — L1: Stellar pubnet のレーン（既定 OFF・6e8d233c〜ab60aab6）
- **何を**: `stellar:pubnet` の USDC（classic `USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN` と SAC `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`）を、旗 `OBSERVATORY_STELLAR_L1_ENABLED` が正確に `true` のときだけ買う。署名は改造していない `@x402/stellar` の exact client（`createStellarPaymentPayload`）。秘密は `STELLAR_PAYER_SECRET`（S...）。1 件の上限は既存の `OBSERVATORY_L1_MAX_PURCHASE_UNITS`（6 桁）を 10 倍して 7 桁と比べる。1 日の別枠は `L1_STELLAR_DAILY_CAP_USD`（既定 $0.5・`stellar:pubnet` の完全一致）。未入金は署名せず行を書かず、そのバッチの残り pubnet を閉じる。購入バッチの行は従来どおり `settle_claimed`（形式の通った申告で summary.settled）。チェーン照合は段 2a の `verifyStellarSettlement`。RPC / Horizon の URL は記録に残さない。段 2a は `98b9f891`。配線（budget・redact・log-safe・settlement-tx・l1-runner・x402-payer・stellar402-payer）は作業ツリー。
- **なぜ**: Stellar メインネットの売り手からも、既存レーンと同じ関門（旗・上限・未入金・資産・照合してから settled）で買えるようにするため。既定 OFF なので、入金と環境変数が揃うまで金は動かない。
- **影響（訂正・同日の点検）**: 当初は旗 OFF の候補 SQL が `stellar:pubnet` を外していた。点検で origin/main に戻した。旗 OFF は候補に残し、無払いの要求のあと EVM の `selectAccept` が `no_eligible_accept` を書く。旗 ON で準備が足りないときだけ SQL で外す。summary.laneFloor に鍵 `stellar` が増える（旗 OFF なら 0）。他レーンの件数・関門は変えていない。公開 export の status / held_reason に新しい値は足していない。
- **実測（10/18・手元。本番の RPC には出していない）**: `npx tsc --noEmit -p .` exit 0。`TEST_DATABASE_URL` を手元の複製 DB に向けた `npx tsx --test --test-concurrency=1 tests/observatory-l1-runner.test.ts tests/*stellar*.test.ts` は `ℹ tests 51` / `ℹ fail 0`。budget・redact・log-safe・settlement-tx の既存テストは `ℹ tests 34` / `ℹ fail 0`。`tests/l1-lane-floor.pg.test.ts` は `ℹ tests 7` / `ℹ fail 0`。全体の `npm test` は同じ日の報告に書く。

## 2026-10-17 — L1 ordinary candidates: equal demand goes to the endpoint that has waited longest, then id
- **何を**: `src/lib/observatory/l1-runner.ts` の `targetsSql`（通常候補とチェーンのレーン枠が使う方）の `ORDER BY` の末尾に、決め手を 3 つ足した。その出品の購入行の `max(attempted_at)` ASC NULLS FIRST → `e.first_seen_at` ASC NULLS LAST → `e.id` ASC。並びの頭（C2 階層 → 購入行の無い出品が先 → 優先ホスト → 需要 `quality_payers_30d`・`quality_calls_30d`）は変えていない。WHERE（候補になれる行）・census / retest の並び（`censusTargetsSql`）・上限・予約も変えていない。/observatory/methodology §6 に同点の扱いを 1 文足した。テスト: `tests/l1-ordinary-tiebreak.pg.test.ts`（DB）。
- **なぜ**: 10/10 の l1-retest のフレーク調査の所見。それまで並びは需要の値で尽きていて、同点のどれを買うかは実行計画しだいだった。本番の実測（10/17・読み取りのみ）: 候補になれる出品は約 39,000 件。通常候補の 18〜53 位が需要の値（payers 4・calls 4）の同じ 36 件だった。直近 7 日の 35 回の実行で、通常候補の購入は 1 回あたり中央値 33 件（最小 17・最大 64）。ほぼ毎回、同点の途中で止まっていた。
- **影響**: 1 回の実行で買う相手の順番だけが変わる（同じ需要の中では、未購入はカタログに早く載った出品から、買い直しは最後に試してから長い出品から）。払う額・件数・関門は同じ。本番の候補 SQL の近似で比べると、上位 100 件を取る時間は約 1.19 秒 → 約 1.25 秒（+5% 前後）で、相関サブクエリは索引 `x402_l1_purchases_endpoint_idx` で引かれる。テストは修正前に 4/4 落ち（並びの不一致）、修正後は統計なしの新しい DB で 20/20、`npm run test:db` 全体 708 件 fail 0。独立レビューは BLOCK なし。WARN 2 件（方法論の文が組をまたいで比べられるように読める・「bought from」は言い過ぎで、支払いの無い行も数える）は文面を直して取り込んだ。同じ同期で入った出品は `first_seen_at` が同じなので、その中は id の順になる。
- **訂正（同日 21:30 JST・デプロイ後の計測）**: 上の「なぜ」の「通常候補の購入は 1 回あたり中央値 33 件・ほぼ毎回、同点の途中で止まっていた」は誤り。33 件は `selection` の無い行の数で、チェーン別のレーン枠（Solana・Arc・Tempo・XRPL・Celo と、その Base への落ち）と優先ホストの行を含んでいた。需要順の主候補はほとんど試されていない。毎回 `stoppedForDeadline: true` で候補の約 150 件中 80〜130 件が未着手（Takeshi_Automation の `logs/vet402_l1_extra.log` の summary）。並びの先頭（レーン枠 22 件・優先ホスト・census と retest の最大 40 件）で約 135 秒を使い切る。主候補らしい購入（Base で買った・主ネットワーク Base・他チェーンの accept なし・優先ホスト以外）は、10/8〜10/12 が 1 日 84〜153 件、10/13 以降は 1 日 0〜16 件。デプロイ後の最初の実行（10/17 12:00 UTC・34 行）では 0 件で、主候補の並びの変化は購入ではまだ確かめられていない。今回の決め手が毎回効いているのは、同じ `ORDER BY` を通るレーン枠の選び方の方。実行の回数は 10/13 から 1 日 7〜8 回 → 3〜4 回（期限つきの launchd `l1-census-boost` が切れた・Takeshi_Automation 333d9530 で外した）。その結果、需要の最も高い C2 の未購入の出品（例: 予測の 1 位 blockrun.ai・2 位 glassnode）は、カタログに載ってから 11〜64 日買われていない。直すなら、1 回の実行で主候補に最低枠を残すか、実行の回数を戻すか。どちらも未対応。

## 2026-10-16 — sdk 0.7.2: SpendGuard counts the day's total in whole micro-dollars
- **何を**: `packages/sdk/src/spend-guard.ts` の1日の合計を、ドルの浮動小数の足し算から整数のマイクロドル（1e-6 USD）に変えた。金額は切り上げ、上限は切り捨て（整数との差が浮動小数の誤差 4ulp 以内ならその整数）。テスト4件（1.00 の予算に 0.01 がちょうど100回、0.1+0.2 が 0.3 に入る、1マイクロドル未満の値は厳しくなる側だけ、66367.290827 の同額が通る）。README の 0.7.2。版 0.7.2（package.json・lock・SDK_VERSION）。
- **なぜ**: 0.01 を99回足すと 0.99000000000000007 になり、1.00 の予算で100回目を断っていた（RWA の BLI のエージェントが実測で報告）。断る側の誤りで、余分なお金は通っていない。
- **影響**: 公開 API の型と意味は同じ（spentTodayUsd・remainingDailyBudgetUsd は number）。独立レビュー 93→88（直した版が $32,768 以上の同額を断る回帰）→誤差を金額比例に直して 95 SHIP。6桁の乱択と、セント単位 $10k〜$1M の全件で通しすぎ・断りすぎ 0。

## 2026-10-15 — LP: Celo lane row, ETHOnline result label, vet402's own Celo identity in §4
- **何を**: `supported-chains-data.ts` に Celo のレーン行（USDC over x402・件数は台帳から）。冒頭の /ethonline への導線の文字を「ETHOnline 2026 judges →」から「ETHOnline 2026: payOrRefuse won Bazantic →」へ（リンク先はそのまま）。§4 に「vet402's own agent identity」の行（Celo の ERC-8004 #9907・Self Agent ID registry の #194、/.well-known/agent-registration.json へのリンク）。`tests/lp-supported-chains.test.ts` を 7 行に。
- **なぜ**: Celo は 10/11 から買っていて /api/v1/observatory/state は数えている（10/15 に settled 42）のに、§5 の一覧が手書きで行が無かった。ETHOnline は審査が終わり賞金も入金済みなのに、審査中の言い方のままだった。10/14 の身元がサイトのどこにも無かった。
- **影響**: 表示だけ。金の経路・数え方は変えていない。第三者点検 88→直して 96 SHIP。/ethonline の本文「For judges.」が審査中の言い方のまま（範囲外・未修正）。

## 2026-10-15 — L1: record when a paid 2xx answer is not shaped like an answer (shadow only: answerShape)
- **何を**: `src/lib/observatory/answer-shape.ts`（新規・純関数）と `l1-runner.ts` の有料の記録（`raw_response_meta.answerShape`）。2xx で最後まで読めた空でない本文が、答えの形をしていないときに型を残す: `error_object`（最上位がエラーの鍵とその添え物だけ）・`error_flag`（ok:false／success:false／status:"error"|"fail"|"failed"）・`html_page`・`empty_structure`（{}・[]・{"data":[]} 等）。文の中の言葉だけで決める規則は入れない。`tests/answer-shape.test.ts`（実際の台帳に出た形と、誤って拾わない例）。
- **なぜ**: 「届いた」（決済済み・2xx・空でない）の中に 200 の中のエラー等が混ざる。10/15 に直近 30 日の 5,729 行を保存済みの本文の頭で数えると約 1.2%（この 4 型で 68 行・延べ 24 ホスト。Takeshi_Automation/output/1015/junk_census_result.txt）。外の作り手も「一番よく見るのは 200 の中のエラー文」と言った（X・@ziggydakid・10/15）。
- **影響**: 記録の欄が 1 つ増えるだけ。status・L2・公開の判定（BLOCK 等）・export・数え方は変えない。200 の中のエラーの多くは vet402 が宣言された入力を送らなかったせいで起きる（missing agentId 等）ので、誰の側の失敗かの切り分けを独立レビューに通すまで公開には使わない。
- **公開に使う前に直すこと（独立レビュー 10/15・中）**: 正当な答えを error_* と記録する型がある。`{"status":"error"|"failed"}` を返す監視・ジョブの API、`{"ok":false,"available":false}` のような業務上の否の答え（台帳の 21millionpixels の ok:false,changed:false も同型）、`{"errors":0}`・リンターの `{"errors":[...]}`、`{"results":[]}` のような「該当なし」の正当な答え。

## 2026-10-14 — /.well-known/agent-registration.json: vet402's ERC-8004 (9907) and Self Agent ID (194) identities on Celo
- **何を**: `public/.well-known/agent-registration.json` を新設（ERC-8004 の registration-v1 形式）。registrations に Celo の ERC-8004 Identity Registry の agentId 9907 と Self Agent ID registry の agentId 194。services に web と、Celo で売り手へ払っている番地（eip155:42220:0xc9c7…1670・自己申告の紐づけ）。x402Support は false（vet402 は買い手で、自分の API を x402 で売っていない）。
- **なぜ**: Celo の助成（Prezenti Frontier）の申請フォームが ERC-8004 と Self Agent ID を求める。ERC-8004 の tokenURI(9907) はすでにこの URL を指している（10/14 登録 tx 0x3b3503961a86b28c73d319246dbe0bd4c0db3de3aad731f1fa6be0d4bfa450ce・登録者 0x970b…0435 は Claude が 10/14 に作った身元専用の鍵。購入用の鍵は使っていない）。
- **影響**: 静的ファイル 1 本。コードと金の経路は変えていない。第三者点検 92→直して公開（description を「宣言された出力の形がある場合に照合」までに弱めた）。

## 2026-10-14 — @vet402/sdk 0.7.1: no payment on an unreadable verdict word under a waiver, a retry receipt, the sent Solana transaction is kept, and the SDK and MCP server name themselves to vet402's API (branch `sdk-071`, not pushed, not published)
- **何を**（`packages/sdk` 0.7.0 → 0.7.1。`packages/mcp-server` は未公開の 0.3.1 のまま）:
  1. **判定語が読めないときは、免除の下でも払わない**（`packages/sdk/src/pay-or-refuse.ts`・`verdict-shape.ts`）。0.7.0 までは、名前（ENS）経路だけが「判定語が ALLOW・WARN・BLOCK のどれかか」を見ていた。名前を使わない呼び手が `requireVet402Allow:false` と床を宣言していると、`recommendation` が欠けている・知らない語（`"MAYBE"`・`null`・`""`・数・object）の 200 を WARN と同じに読み、床だけで署名していた（コメントが 2026-09-25 に既知の穴として書いていたもの。手元で再現: 判定語なし＋床 3 件で `status: "paid"`・`signTypedData` 1 回）。直し: 語の読み方を `verdict-shape.ts` の `isUnknownVerdict` に 1 本で置き、`/decision` の経路（0x・Solana）と、404 → 受取人スコアの経路の両方で、免除を宣言した呼び手に当てる。拒否の語は名前経路と同じ既存の **`evidence_unavailable`**（新しい語は作っていない）。文字列でない値（配列など）は「知らない語」と読む。**既定（`requireVet402Allow` を書かない・`true`）の拒否理由は変えていない**（判定語なしは今までどおり `payee_recommendation_not_allow`。テスト K3・K6 が固定）。`"warn"`・`" ALLOW "` のような綴り違いの既知の語の扱いも 0.7.0 と同じ（ALLOW とは読まず、免除があれば通す）。
  2. **再試行の前に確かめるための控え `receipt`**（`PayOrRefuseResult.receipt`・型は任意の追加）。paid / failed は売り手の申告（PAYMENT-RESPONSE）で決まり、失敗と返っても署名済みの支払いがチェーンに載り得る。挙動は変えず、SDK が既に持っていた値を結果に載せた: `endpoint`・`method`・402 から選んだ `network`/`asset`/`payTo`/`amount`・`maxPerTxUsd`・`payer`（署名した後だけ。拒否経路では署名者の `address` も読まない）・`reason_codes`・売り手の申告そのままの `settlement`（success・transaction・network・payer・errorReason）と `responseStatus`・`retry.signed`・`retry.authorization`（EVM の EIP-3009 の認可の全体＝from・to・value・validAfter・**validBefore**・nonce。署名そのものは載せない）・`retry.svm`（Solana の memo・**recentBlockhash**・送った取引）。0.7.0 の結果に無かったのは validBefore を含む認可・blockhash・payer・売り手の申告と HTTP ステータス。`svm-pay.ts` の `onSigned` に `recentBlockhash` と `payer` を足し、`onSending` を新設（どちらも内部の口）。README に「`signed: true` で failed のときは、同じ支払いが載っていないかを確かめてから再試行する」と確かめ方（EVM は USDC の `authorizationState(from, nonce)` と validBefore、Solana は `getSignaturesForAddress` の memo と `isBlockhashValid`）を書いた。**自動の再試行・チェーンの読み取り・新しい判定は入れていない。** 決定行の JSONL（`decisionStore`）には `receipt` を足していない（行の形は 0.7.0 のまま）。
  3. **送った Solana の取引は必ず結果に残す**。0.7.0 は、送信後に fetch が `undefined` を返す・応答の `headers` を読むと throw する場合、`svmPaid` が null になり `svmTransaction` が null で返っていた（手元で再現: 売り手へ 1 回送ったのに `svmTransaction: null`）。`svm-pay.ts` が送る直前に取引を `onSending` で外へ出し、`pay-or-refuse.ts` がそれを結果に使う。
  4. **vet402 の API へ名乗る**。SDK は `User-Agent: vet402-sdk/0.7.1`（`src/user-agent.ts`。`VouchClient` の全リクエストと、`payOrRefuse` の `/decision`・受取人スコア・attest）。MCP サーバは `vet402-mcp/0.3.1`（`src/version.ts`。`vouch-client.ts` の全リクエストと、`pay-if-trusted.ts` の `/resolve`・`/decision`。`McpServer` が名乗る version は今までどおり `index.ts` の直書きで、次に版を上げるときは package.json・`index.ts`・`version.ts` の 3 か所）。**売り手への要求（402 の取得・支払いつきの再送）・Solana の RPC・The Graph への要求は 1 バイトも変えていない**（テスト U5・U8 と変異 M50 が固定）。ブラウザ（`navigator.userAgent` が `Mozilla/` で始まる）では付けない: ブラウザは上書きを無視するか、CORS の事前確認を増やすので、鍵なしの呼び出しが落ち得る。版の定数は package.json と一致することをテストが見る。
  5. README と package.json: `network:"base-sepolia"`・`minChainReceipts`・`payeeName`・`./ens`（viem が要る）の説明、再試行の前の確かめ方、変更点（0.7.1 と、0.7.0 の型の上の破壊的変更＝`PayOrRefuseResult` に必須の `rail`・`svmTransaction`、`PayRefuseReason` の拡大）。description から「on Base」を外し Solana を書いた。keywords に `solana`。変異の本数と所要時間の行を実測に合わせた。
  6. **独立の点検の指摘で直した文言（10/14）**: README と `PayReceipt.retry.svm` の説明は「署名そのものは載せない」と書いていたが、Solana の `retry.svm.transaction`（＝結果の `svmTransaction`・0.7.0 から同じ値）には払い手の署名が入っている。「EVM の署名は載せない。Solana の取引は払い手の署名入りで、fee payer の署名欄は空なので、載せられるのは 402 が指名した fee payer で、blockhash が有効な間だけ（載るのは 1 回）。他人が読めるログへ書かない」に直した。値と挙動は変えていない。
  6. **ETHOnline のデモの写しを SDK に追随させた**（`examples/ethonline-2026-demo/src/assess.ts`・`judge.ts`・`test/gate-parity.test.mjs`）。デモの関門 A・B は SDK（C）の写しで、`gate-parity` が世界ごとに A=B=C を固定している（CI の `examples` ジョブが毎回走らせる）。1 を入れると、既存の世界「decision body / recommendation 欄が無い」で C だけが拒否に変わり赤くなる（実測: 写しを元に戻すと、その既存の 1 世界と今回足した 5 世界の計 6 件が fail）。写しは語の読み方を持たず、SDK の `isUnknownVerdict` を引く。世界を 5 つ足した（判定語 `"MAYBE"`・`null`・`""`、受取人スコアの判定語なし・`"MAYBE"`）。空撃ちの画に出る文言が 1 つ増えた（`— not a verdict word, never waived`）。
- **なぜ**: 1 は 0.7.0 の独立点検（SHIP・高なし）で中として残っていた既知の穴。利用者の財布で払う SDK なので、「読めない判定」を床だけで通す経路を閉じる。2 は、売り手の申告だけで failed になった支払いを呼び手がそのまま再試行すると二重払いになり得るため（外部から「再試行のための受領証」の提案もあった）。3 は「何を送ったか」が結果から消えると照合できないため。4 は、10/11 にサーバへ入れた受け皿（`client-usage.ts` の `DISTRIBUTED_CLIENTS`）に、配布物の側が名乗り始めるため（今は SDK も MCP サーバも `other` に入る）。
- **影響**:
  (1) **公開 API の互換性**: 実行時に変わるのは 1（免除＋読めない判定語 → 払わずに `evidence_unavailable`）だけ。型は追加だけ（`PayOrRefuseResult.receipt?`・`PayReceipt`）。既存の欄の意味は変えていない。3 は `svmTransaction` が null だった場合に値が入るようになる（欄の意味「売り手へ送った取引」に合う方向）。
  (2) **公開の順**: SDK 0.7.1 → MCP サーバ 0.3.1。MCP サーバの依存は `^0.7.0` のまま（0.7.1 を解決する）。`^0.7.1` へ上げるかは公開時に決める（上げれば 1 の直しが必ず入る）。**npm publish も push もしていない。**
  (3) **数え始め**: `client_usage_daily` に `vet402-sdk/0.7.1`・`vet402-mcp/0.3.1` の行が出るのは、利用者が新しい版を入れてから。`pay_if_trusted` 1 回につき、MCP の名前で `/resolve` と `/decision` が 1 回ずつ、SDK の名前で `/decision` が 1 回（判定は 2 回引く設計）。鍵つきの呼び出しは今までどおり数に入らない。
  (4) `vendor/vet402-sdk-0.7.0.tgz`（Tokyo のデモとルートの依存が読む凍結版）は触っていない。ルートのアプリ・`examples/tokyo-2026-demo` の挙動は変わらない。
  (5) **触っていない同じ型の箇所**: `SpendGuard` の `trustPolicy: "evidence"` と `"block-only"` も、判定語が欠けている・知らない語のスコアを WARN と同じに扱う（`spend-guard.ts` の `recommendation !== "ALLOW"` と BLOCK だけの検査）。SpendGuard は allow/deny を返すだけで署名はしないが、同じ読み方の穴。今回の範囲外として残した。`GRAPH_USER_AGENT`（The Graph へ送る `vet402-sdk/0.5.0 (+https://vet402.com)`）も古い版のまま触っていない（売り手・第三者への要求は変えない方針）。Python SDK（`packages/python-sdk`）は触っていない。
  (6) 変異の表: `test-mutations.mjs` に M46〜M50 を足し、M27 の当て所を 1 行に絞った（`onSigned` が認可も控えるようになり、元の当て所が無くなったため。壊す規則は同じ）。`test-mutations-svm.mjs` に V19〜V21。
- **実測（10/14・手元。ネットワークに出るテストは無い。本番・鍵・.env は読んでいない）**: `packages/sdk` の `npm test` 1,787 件 fail 0（0.7.0 は 1,736 件。足した 51 件 = `test/verdict-word-all-paths.test.mjs` 29・`test/retry-receipt.test.mjs` 13・`test/user-agent.test.mjs` 9）。`npm run mutations` 50 本すべて KILLED、`npm run mutations:svm` 21 本すべて KILLED（STALE・SURVIVED・型で落ちたもの 0）。`test/tokyo/*.test.mjs` は変更前と同じ（旗なし 56 pass・17 skip、`TOKYO_OPT_UNREACHABLE=1` で 66 pass・7 skip。T41b を含む）。`packages/mcp-server` の `npm test` 844 件 fail 0（足した 3 件）。ルートの `npx tsc --noEmit -p .` exit 0、`npm test` は 5 スイートとも fail 0（ルート 2,585 件のうち DB が要る 106 件は skip・sdk 1,787・middleware 64・mcp 844・rwa 244）。`examples/ethonline-2026-demo` 189 件 fail 0（足した 5 世界）、`examples/ethonline-2026-ab` 532 件 fail 0。`npm pack --dry-run`（sdk）は 32 ファイル（`README.md`・`package.json`・`dist/` の 30）。dist は `npm run build` で作り直したものを commit した。DB が要るテスト（`npm run test:db`）は回していない（サーバのコードは変えていない）。

## 2026-10-13 — index-feedback: eth_getLogs can fail over to a second RPC, and the feedback index keeps what it managed to read (branch `fix-feedback-index`, not pushed)
- **何が起きていたか（10/13 実測）**: `/api/health` が 10/8 の途中から 5 日間 503 `degraded`（`feedback_stats_unavailable:index_behind_tip`）。本番ログでは `/api/cron/index-feedback` が 10/8 14:00 UTC の回まで 200（その回のログに `provider limit 500 blocks`）、10/8 20:00 UTC の回から毎回 500 で、毎回同じ `fromBlock` 52339334。`chunked-logs: non-range failure on 52339334-52347333, not bisecting code=-32011 details="request limit reached"`。同じ行が `/api/cron/index-owners`（52323145 で停止）と `/api/cron/index-settlements` の Base（52337537 で停止）にも出ている。
- **原因**: 索引の読み先（`getIndexerPublicClient` = `INDEXER_RPC_URL` → `BASE_RPC_URL` → `https://mainnet.base.org`）が、10/8 14:00〜20:00 UTC の間に `eth_getLogs` だけを断るようになった。`https://mainnet.base.org` へ curl で確かめた: `eth_getLogs` は 1 ブロックの範囲でも、6 秒空けても、1.5 秒おきに 20 回打っても全部 HTTP 429 `{"code":-32011,"message":"request limit reached"}`（ヘッダ `x-ratelimit-limit: 5, 5;w=1`・`x-ratelimit-remaining: 0`）。同じ読み先の `eth_blockNumber`・`eth_getCode`・`eth_getBlockByNumber`・`eth_getBlockReceipts` は 200。Base Sepolia の公開 RPC の `eth_getLogs` は 200。つまり範囲の広さでもログの量でもなく、その読み先の getLogs の扱い。こちらのコード・依存（viem 2.55.1）・cron は 10/6〜10/9 に変わっていない（`git log` で確認）。範囲を縮めても待っても直らない断り方なので、`chunked-logs` の bisect（範囲エラーだけ）にも rate-limit の再試行（429・-32016・"rate limit" の文字だけ。viem 2.55.1 は JSON-RPC の error つきの HTTP 429 を RpcRequestError にするので status は残らない）にも掛からず、1 回で落ちていた。読み先が 1 つしか無く、索引は「全範囲を読めたときだけ進む」形だったので、checkpoint は 1 ブロックも進まなかった。**【未確認】** 本番の `INDEXER_RPC_URL` の実際の値（本番の env は読んでいない。エラー文・コード・500 ブロックの上限の出方が mainnet.base.org と一致することからの推定）／Base 側の告知（探したが見つからなかった）／月間や秒間の割り当て切れなのか、getLogs を閉じる方針なのか（外からは区別できない。どちらでも、待っても縮めても通らないことは同じ）／同じ日の Alchemy の「10% 超がレート制限」の通知がどの鍵か（このエラーは Alchemy の文言ではないので、この障害の原因ではない）。
- **何を**:
  1. `src/lib/chain/log-scan-failover.ts`（新規）と `src/lib/chain/client.ts`: `getIndexerPublicClient()` は、env `LOG_SCAN_FALLBACK_RPC_URLS`（カンマ区切り・順に試す）があるとき、**`getLogs` だけ**を「主 → 予備」の順に試す client を返す。次へ回すのは「この読み先がいま getLogs に答えない」失敗だけ。「範囲が広すぎる」は回さずに呼び手へ返す（`fetchRange` が割って聞き直す）。期限切れも回さない。断った読み先は 5 分だけ後回し（毎回の無駄な往復を払わない。5 分後にまた先頭で試すので、主が戻れば自動で戻る）。全部が断ったら何も返さず投げる（rate-limit の失敗が 1 つでもあればそれを投げ、既存の backoff に乗せる）。**env が無ければ 10/13 より前と 1 行も変わらない**（既定の予備はコードに置いていない。理由は下の「影響 (2)」）。
  2. `src/lib/chain/chunked-logs.ts`: 範囲の上限を JSON-RPC の `error.data` に書く読み先（Tenderly の公開 gateway: `-32602 invalid params`・data に `Block range too large for public access: maximum 1000 blocks`）を「範囲が広すぎる」と読み、言われた幅で割る。`providerStatedRangeLimit` に `maximum N blocks`・`maximum allowed is N blocks`・`up to a N block range` の言い方を足した（どれも 10/13 に実際に返ってきた文）。`isRateLimitError` を export。
  3. `src/lib/indexer/feedback-indexer.ts`: 1 回の run を 20,000 ブロックの区切りに分け、区切りごとに「読む → 行を書く → checkpoint を進める」。途中で読み先が落ちたら、手前の区切りまでは残して `partial: true`・`stoppedBy` つきで返す（cron は 200。warn ログ `feedback-indexer.partial`）。**最初の区切りで落ちたら以前と同じく throw（cron は 500・checkpoint は動かない）**。行を書けなかった区切りの先へは進まない。開始から 240 秒を過ぎたら新しい区切りを始めない（cron の上限は 300 秒）。全部読めた回の結果・checkpoint の値・floor と prune の順序は以前と同じ。平常（6 時間ごと・10,800 ブロック）は 1 区切り・checkpoint の書き込み 1 回で、以前と同じ。
  4. `src/lib/config/production-env.ts`: `LOG_SCAN_FALLBACK_RPC_URLS` に URL として読めない項目があれば warn（error にはしない: 予備の書き損じで本番を止めない）。`.env.example` に説明。
  5. `scripts/uptime-cron.sh`: 失敗の知らせに「何時間続いているか（始まりの時刻）」と「落ちている検査の名前」（`/api/cron/monitor-health` の `checks` から。値は ok / lagging などの語と遅れのブロック数だけ）を足した。マーカーの 3 行目に始まりの epoch を持つ（古い 2 行のマーカーは、最後に知らせた時刻から数える）。
- **なぜこの形か**: 範囲を半分にして再試行する案は採っていない——1 ブロックでも断られるので効かない（実測）。`-32011` を rate-limit として待つ案も採っていない——20 回とも断られた。`planFeedbackSources` の「indexer の遅れは走査幅を広げて隠さない」は触っていない（スコアの式・閾値・tail の上限・degrade の条件はどれも同じ）。
- **実測（本番には触れていない。公開 RPC への読み取りと、checkpoint と書き込みを手元の差し替えにした `indexFeedbackEvents`）**: 主 = mainnet.base.org だけ → 本番と同じ行（`non-range failure on 52339334-52347333 … -32011`）で throw・書き込み 0。主 = mainnet.base.org ＋ 予備 = `https://base.gateway.tenderly.co` → 52339334 から tip までの 218,297 ブロック・10,654 件を 25.3 秒で読み、checkpoint は 11 回進んで caughtUp。Tenderly の答えは、本番が 10/8 14:00 UTC に記録した範囲（52328550-52339334 で 2 件）と、bloXroute の公開 RPC の 3 つの範囲（4 件・66 件・2 件）で件数とブロックが一致。
- **影響**:
  (1) **本番を直すには env が要る**: `LOG_SCAN_FALLBACK_RPC_URLS` に、getLogs に答える Base の読み先を入れて再デプロイ。値の案は `log-scan-failover.ts` の `logScanFallbackRpcUrls` のコメント（実測つき）。鍵なしで今すぐ使えるのは `https://base.gateway.tenderly.co`（1 回 1,000 ブロックまで・数並列で時々 rate limit → backoff で通る）。getLogs の範囲に上限の無いプランの Alchemy の鍵があるなら `https://base-mainnet.g.alchemy.com/v2/<鍵>` を先頭に（本番の鍵のプランと getLogs の上限は未確認。上限が 10 ブロックのような狭い読み先だと、tail 走査が持ち時間に収まらない）。この変更を出さずに今すぐ戻すなら `INDEXER_RPC_URL=https://base.gateway.tenderly.co` と `GET_LOGS_CHUNK_BLOCKS=1000` の 2 つでも動く見込み（今のコードは data の上限を読めないので、幅を env で合わせる。getLogs 以外の読み取りも全部そちらへ行く。未実測）。
  (2) **予備の読み先は、プライバシーポリシーの委託先に載っている相手にする**。getLogs の filter には、照会された agent の ID（feedback の tail 走査の `args.agentId`）と、売り手の受取アドレス（決済の索引の `args.to`）が入る（最初の commit の本文とコメントは「照会された wallet のアドレス（agent-resolver）」と書いていたが誤り。agent-resolver の tail 走査は filter にアドレスを入れない。追加の commit で直した）。`/legal/privacy` の一覧にあったのは Alchemy・Blockscout・Solana の公開 RPC で、Tenderly は無かった（Base の公開 RPC も無い。本番の読み先がそこなら、既にある抜け）。だから既定の予備をコードに置かなかった。Tenderly は追加の commit で一覧に載せた（下の「点検の後の追加」）。
  (3) 追いつく見込み: env を入れた後の最初の `/api/cron/index-feedback`（02・08・14・20 UTC）で追いつく。滞留は約 22 万ブロック（1 日 43,200 ずつ増える）、1 回の上限は 400,000 ブロック、Tenderly 経由で 25 秒。追いついた後は tail が 6 時間ぶん以内に戻り、`/api/health` は ok に戻る見込み（tail の走査も同じ client を通る。1,000 ブロック幅だと 6 時間ぶんで 11 往復・並列 2・持ち時間 2.5 秒。Tenderly の 1 往復は手元から 0.35〜0.6 秒なので、cron の直前の時間帯は際どい。**本番からの所要は未実測**。収まらない時間帯は `feedback_stats_unavailable` が出る）。`index-owners`（1 日 1 回・1 回 150,000 ブロック・滞留約 23 万）は 3 回＝3 日。`index-settlements` の Base（1 回 40,000 ブロック）は、本番の cron（1 日 1 回）だけでは 1 日 43,200 の増加に負けるが、Takeshi_Automation の launchd（`com.kizuna.vet402-index-settlements`・約 2 時間ごと）が同じ索引を回しているので、**運用 checkout の env にも同じ値を入れれば** 6 回ほどで追いつく。
  (4) 早める安全な方法（どれも今回はやっていない）: `index-feedback` は 1 回で追いつくので不要。`index-owners` は cron を手で 2 回多く叩く（`curl -H "Authorization: Bearer $CRON_SECRET" https://vet402.com/api/cron/index-owners`。冪等・checkpoint は巻き戻らない）。
  (5) cron の応答に `partial`（常に）と `stoppedBy`（partial のときだけ）が増えた。`toBlock` は「実際に読み終えた最後のブロック」（全部読めた回は以前と同じ値）。
  (6) **同じ穴が残っている所**（今回は触っていない）: `src/lib/settlements/recover-late.ts` の `boundedBaseClient`（遅延回収の Base の直読み。自前の client で読み先 1 つ。お金の記録に触る経路なので別の変更で）／`src/lib/chain/registry-inbox.ts`（自前の client）／`owner-indexer`・`agent-wallet-indexer`（読み先の切り替えは今回の client で効くが、「全部読めたときだけ進む」形のまま）／Celo・Arc・Tempo の索引（読み先 1 つ。Celo は 10/13 時点で 259,202 ブロック遅れ・`Invalid parameters` を範囲エラーとして bisect し続けている——別の原因で、未調査）。
  (7) なぜ 5 日気づかなかったか: 検知はしていた。`scripts/uptime-cron.sh` は 10/9 から 30 分ごとに FAIL（`logs/uptime-cron.log` で 10/9 43 回・10/10〜12 各 48 回）、ALERTS.md へは 6 時間ごとに書いていた。`vet402 決済索引失敗`（launchd の索引）も 28 回出ている。届かなかった理由は 3 つ: 知らせの本文が毎回 `FAIL: health http 503 (body: {"status":"degraded"})` の 1 行で、何が・いつから落ちているかが無い／ALERTS.md は 1,644 行あり、同じ見出しは 1 節に畳まれて日付が最新に置き換わる（10/13 の節に「直近 25 回検知」）ので、5 日続いていることが見えない／ALERTS.md を毎日読んで vet402 の行を拾う持ち場が無い（`uptime_hourly.py` は vet402 のトップページしか見ない。Vercel の cron の 500 はどこにも知らせない）。今回 ~/vouch 側で直したのは 1 つ目だけ（上の 5）。残りは Takeshi_Automation 側の案として発注元へ報告した。
- **点検の後の追加（別の commit・独立した点検は SHIP-WITH-FIXES・高 0）**:
  ①【中】**途中で止まった回の後、1 ブロックが索引にも tail にも入らなかった**のを直した。checkpoint に「次に読むブロック」を書いていたが、読み手（`src/lib/chain/erc8004.ts` の `fetchRecentFeedbackStats`）は `checkpoint + 1n` から tail を読む（点検役の再現: 3 区切り目で落とすと checkpoint=980000・書いた最大=979999・tail の開始=980001）。checkpoint は途中も最後も「最後に読み終えたブロック」（`cursor - 1n`）にそろえた。追いついた回が chainTip を書くのと同じ意味。**`maxBlocks` で切れた回も同じ値になった（以前は `toBlock + 1` を書いていて、同じ 1 ブロックの穴が元からあった）**。次の回は checkpoint のブロックをもう 1 度読むが、行は一意索引で重複しない。
  ②【中】`LOG_SCAN_FALLBACK_RPC_URLS` は `https:` だけ（`http:` は localhost・127.0.0.1・[::1] だけ）。`production-env.ts` の warn も同じ規則。ログに出すのは読み先の順番の名前（primary / fallback-1）だけで、URL は出さない（テストで固定）。
  ③【中】`/legal/privacy` の委託先に Tenderly の公開 Base gateway（`base.gateway.tenderly.co`）を 1 行足し、改訂日を October 14, 2026 に（`tests/legal-r4-disclosures.test.ts` の日付と文、`docs/claims.yaml` に `privacy_tenderly_log_fallback_is_a_subprocessor`）。書いたのは「主の RPC が答えないときの予備で、サーバーからの読み取りを受け取り、照会された agent の ID と売り手の受取アドレスが含まれうる。どちらもそのチェーンで公開」。**改訂日は push する日に合わせる**（10/14 より後に出すなら、頁の 2 箇所とテストの 1 箇所を同じ日に）。
  ④【中の緩和】`vercel.json`: `/api/cron/index-feedback` を 1 日 4 回 → 8 回（02・05・08・11・14・17・20・23 UTC。1 日 1 回の式を 4 行足した。1 つの式で高頻度にはしていない）。tail の幅が最大 10,800 → 5,400 ブロックになる。手元からの実測（cold・主 = mainnet.base.org・予備 = Tenderly・並列 2・期限 2.5 秒）: `GET_LOGS_CHUNK_BLOCKS=8000` だと 5,400 ブロックで 2.6〜2.7 秒・10,800 ブロックは期限切れ。`GET_LOGS_CHUNK_BLOCKS=1000` だと 5,400 ブロックで 1.4 秒・10,800 ブロックで 2.3 秒。**cron を増やすだけでは cold の回が際どいまま**なので、env の幅も予備の上限に合わせる（下の「本番で要る操作」②）。
  ⑤ cron の所要: 新しい区切りを始めるのは開始から 200 秒まで（`DEFAULT_TIME_BUDGET_MS`）、読んでいる途中の区切りも 250 秒で待つのをやめる（`DEFAULT_HARD_STOP_MS`・`withDeadline`。出してしまった 1 要求は transport の 20 秒 × 最大 4 回で約 81 秒返らないことがあるので、壁時計で切る）。250 秒の後は DB の 3 文（行の insert・checkpoint・prune）だけで、上限 300 秒まで 50 秒。平常は 1 回 5,400 ブロック＝1 区切り・6 要求で数秒。1 回の上限 400,000 ブロック＝20 区切りは、実測の 1 区切り 2.3 秒（218,297 ブロック・11 区切りで 25.3 秒）で約 46 秒。
  ⑥【低・未対応】予備が言った範囲の上限は、主の読み先の鍵で覚える（`chunked-logs.ts` の `learnedRangeCaps`）。読み先ごとに覚える形にすると、後回しの 5 分が切れるたびに、主が断る → 予備が広い範囲を断る、の 2 往復を tail 走査（期限 2.5 秒）が払う。今の形は「狭いほうの幅が残る」ので遅くはならない。害は、主が戻った後も instance が生きている間は狭い幅で聞き続けること（要求の数が増えるだけ）。触っていない。
- **本番で要る操作（順番どおり）**:
  ① 先にコードだけ出す。env が無ければ読み先は 1 つのまま（`getIndexerPublicClient` は主の client をそのまま返す。`tests/log-scan-failover.test.ts` が固定）。出した後の確かめ: 次の `/api/cron/index-feedback` が今までと同じ 500（`request limit reached`）で、ログに `log-scan-failover:` の行が無いこと。応答が 200 に変わるのは ② の後。プライバシーポリシーの Tenderly の行はこの時点で公開される（使い始める前に載る順）。
  ② Vercel の Production に 2 つ足して再デプロイ: `LOG_SCAN_FALLBACK_RPC_URLS=https://base.gateway.tenderly.co` と `GET_LOGS_CHUNK_BLOCKS=1000`（今の本番は 8000 幅で聞いている＝ログの `52339334-52347333`。予備の上限 1,000 に合わせないと、cold の instance の tail 走査が期限に収まらない）。
  ③ Mac の launchd の索引にも要る。`com.kizuna.vet402-index-settlements`（2 時間ごと）= `~/Takeshi_Automation/scripts/vet402_index_settlements.sh` は、`~/vouch-ops`（毎回 origin/main）の `scripts/index-settlements.ts` を、`~/vouch/.env.production.local` から **`DATABASE_URL` だけ**を取り出して渡して走らせる（43 行目）。RPC の env は渡していないので、読み先は既定の `https://mainnet.base.org` で、10/9 から毎回失敗している。同じ 43 行目の `DATABASE_URL="$DB_URL"` の後ろに `LOG_SCAN_FALLBACK_RPC_URLS="https://base.gateway.tenderly.co" GET_LOGS_CHUNK_BLOCKS=1000` を足す（Takeshi_Automation 側の変更。今回は触っていない）。
  ④ 入れた後に確かめる: 次の `/api/cron/index-feedback` が 200 で `caughtUp:true`・`partial:false`（ログに `log-scan-failover: primary refused eth_getLogs` が 1 行）／`/api/health` が 200 `{"status":"ok"}`（cold の instance でも。数回たたく）／`/api/cron/index-owners`（05:00 UTC）が 200 で `toBlock` が進む（3 回で `caughtUp:true`）／`/api/cron/index-settlements`（13:00 UTC）と launchd の索引で Base の `non-range failure … -32011` が出ない・ALERTS.md の「vet402 決済索引失敗」が止まる／`npm run check:env` に `LOG_SCAN_FALLBACK_RPC_URLS` の warn が無い／`scripts/uptime-cron.sh` が OK に戻り、ALERTS.md に「vet402 本番監視が復旧」が出る。
- **テスト**: `tests/log-scan-failover.test.ts`（16 件: 実際に取れたエラーの形での分類・切り替え・後回しと復帰・範囲エラーは回さない・全滅は投げる・10/8 の形の再現・env の読み方・https だけ・URL をログに出さない・config の warn）、`tests/feedback-indexer-progress.test.ts`（12 件: 全部読めた回・3 区切り目で落ちた回・**途中で止まった後に索引と tail の間に穴が無い**・次の回の再開位置・最初で落ちたら何も進めない・書けなかった区切りの先へ進まない・持ち時間・返ってこない読み取りを壁時計で切る・maxBlocks・平常時）。手で 12 の壊し方を入れて、どれも落ちることを確かめた。

## 2026-10-11 — client_usage_daily: every key-less call to /resolve and /decision that answers 200 is counted under a fixed client name (branch `keyless-usage`, not pushed)
- **何を**: `src/lib/api/client-usage.ts` の `clientUsageLabel` を、User-Agent を少数の決まった名前に寄せる形に変えた。上から順に: 配布物 `vet402-hermes/<版>`・`vet402-sdk/<版>`・`vet402-mcp/<版>`（`DISTRIBUTED_CLIENTS`。版は数字 3 組の semver、それ以外は `<名前>/other`・10-07 と同じ規則。sdk と mcp は受け皿だけで、パッケージが UA を名乗るのは次の版）／`self-monitor`（UA の先頭の名前が `SELF_MONITOR_NAMES` の 12 個のどれかに完全一致するもの＝vet402 リポと Takeshi_Automation の自社の道具が実際に名乗る名前、または `kizuna-` で始まるもの）／`crawler`（UA に bot・crawl・spider・slurp を含む）／`site`（`Mozilla/` で始まる UA で、`Sec-Fetch-Site: same-origin` か Referer が vet402.com＝自サイトの頁が呼んだもの。売り手頁は判定を自動で引く）／`browser`（それ以外の `Mozilla/`）／`other`（UA 無し・curl・node・python・表に無い `vet402-<何か>` など）。数えるのは **Authorization ヘッダが空で、200 を返した呼び出しだけ**（`/api/v1/resolve` も `/api/v1/resources/{id}/decision` も同じ意味。10-07 は鍵つきの Hermes も、resolve の 400 も数えていた）。1 日の種類の上限（16）は版つきの client だけを数える（決まった 5 つの名前と `<名前>/other` は呼び手が増やせないので数に入れない。1 日の行はおおむね (16+3+5)×2 まで）。表・列・DDL は変えていない（`client` の値が増えるだけ）。プライバシーポリシーの「Data we collect」と「Retention」を数える範囲に合わせて書き直し、改訂日を October 11, 2026 に（`tests/legal-r4-disclosures.test.ts` の日付も）。足した断定の文は `docs/claims.yaml` に登録。`OWN_ORIGINS` を `src/lib/decision/lookup-caller.ts` から export（値は同じ）。テスト: `tests/client-usage.test.ts`（14 件）・`tests/client-usage.pg.test.ts`（11 節）。
- **なぜ**: グラントの申請書（Celo Frontier）に「鍵なしの呼び出しが直近で何回あったか」の実数が要る。10-07 の表は UA が `vet402-hermes/` の呼び出ししか数えず、それ以外の鍵なしの呼び出しはどこにも残っていなかった。自社の監視（`vet402-surface-consistency-canary` は毎日、鍵なしで resolve と decision を最大 60 出品ぶん引く）を同じ数に混ぜると利用の数字にならないので、名前で分ける。
- **独立した点検（SHIP-WITH-FIXES・高 1 件・追加の commit で反映済み）**: 【高】resolve は Authorization を読まないので、鍵つきの呼び出し（SDK と MCP サーバは鍵が設定されていれば resolve にも `Authorization: Bearer` を付ける）が「鍵なし」の数に入っていた → ルートと `recordClientUsage` の両方で、ヘッダが空のときだけ数える。【中】resolve の記録を検証の前から 200 を返す直前へ／`vet402-` で始まる UA を全部 self-monitor にしていたのを、実際に名乗っている名前の表に絞り、`vet402-sdk`・`vet402-mcp` を配布物へ（vet402 リポに `vet402-` の UA を足して表に足し忘れると `tests/client-usage.test.ts` が落ちる）／上限の数から決まった名前を外した。
- **影響**: (1) 保存するのは day / client / route / count だけ。IP・URL・クエリ・鍵・resource_id・UA の生の文字列・Referer は保存しない（ヘッダは名前を選ぶためだけに読む）。応答の形・status・レート枠・キャッシュは変わらない。記録は応答の後で、失敗はログ（`client_usage.record`）へ出して捨てる。(2) **数え始めるのはこの変更が本番に出た日から**。それより前の日には `vet402-hermes/` の行しか無い。(3) 鍵なしで 200 を返す呼び出し 1 回につき、応答の後の upsert が 1 文増える（10-07 までは Hermes の UA のときだけ）。書き込みは枠の内側に収まる（resolve の 429/400/503、decision の 400/404/503・replay は数えない）。(4) resolve は CDN が 60 秒キャッシュするので、数は下限。(5) 名前は呼び手の自己申告（UA は偽れる）。(6) **`other` には自社の skill-live（`.github/workflows/skill-live.yml`・SKILL.md の curl と MCP サーバをそのまま走らせる・1 日数本）と、UA を名乗らない今の版の SDK・MCP サーバ（Node の fetch の既定 `node`）が混ざる。`other` を外部の呼び出しとして出すときは、その旨を添える。** skill-live は今回は触っていない（SKILL.md の `# live:` のブロックは利用者が手で打つ形を検査しているため）。`@vet402/check`（vet402-delivery）はこの 2 つの口を呼ばない。(7) 本番の DDL は無い。本番に表 `client_usage_daily` があることは 10/11 に確認済み（発注側が本番で `SELECT … FROM client_usage_daily` を打ち、1 行返った）。週の数え方（自社の監視を除く・UTC の直近 7 日）: `SELECT client, route, sum(count) AS calls FROM client_usage_daily WHERE day >= current_date - 7 AND day < current_date AND client <> 'self-monitor' GROUP BY 1, 2 ORDER BY 1, 2;` 外の呼び手だけを言うなら、結果から `site`（自サイトの頁）と `crawler` の行も外し、`other` には (6) の但し書きを添える。

## 2026-10-11 — Celo: a purchase that got no answer but was settled afterwards is now recovered by a direct chain read
- **何を**: 遅延回収（`src/lib/settlements/recover-late.ts`）のチェーン直読みを Celo（eip155:42220）にも通した。直読みをレーンの表（`CHAIN_READ_LANES`）にし、Base のレーンはそのまま、Celo のレーンを足した。Celo のレーンは、形の正しい `auth_nonce` を持つ回収対象の行（settle_failed・delivered_no_receipt・settle_claimed_unverifiable・nonce のある request_error で tx の無い行）について、購入元 → その行の `pay_to` への額ちょうどの Celo USDC の Transfer を、試行の 2 分前〜30 分後の窓で読む（`makeCeloTransferReader`）。候補の tx のレシートの `AuthorizationUsed(購入元, nonce)` に**その行の nonce があるときだけ** `settle_claimed`（照合前）にして tx を貼る。settled にするのは従来どおり照合器（verify-settlements・確定数と Transfer と nonce を読み直す）。cron（`/api/cron/index-settlements`）は読み手を `makeChainTransferReader()` に替えた。テスト: `tests/late-settlement-celo.pg.test.ts`（8 節）・`tests/late-settlement-celo-reader.test.ts`（11 件）。`scripts/test-mutations-celo-lane.mjs` に C14〜C23 を足し、23 件すべて KILLED。
- **なぜ**: 10/11 02:30:53 UTC の `agent402.tools/api/skill/ssl-audit`（0.006 USDC）は、支払い付きの要求が 20 秒の上限で切れて応答なしになり、台帳は `settle_failed`・tx なしになった。売り手は 17 秒後に決済していた（Celo の tx `0x23421d63dd6932fd7ea4710409a6ec7a8be0d9c59ac339a7bb35bb78ae2cd07a`・ブロック 79785112・`AuthorizationUsed` と `Transfer` 6000 単位）。お金は動いたのに台帳は「決済に失敗」のままで、直す経路が無かった: (a) 索引（`index-evm.ts` の受取先の SELECT）は「その chain を主ネットワークにする出品の pay_to」だけを読むので、Base が先頭の出品の Celo の受取先は入らない。(b) 直読みは Base の行だけを選び、読み手も Base 以外には null を返していた。10/10 の点検の所見（中2）がそのまま起きた。
- **影響**: (1) **本番の ssl-audit の行には手を入れていない**（DB への書き込みも cron の手動実行もしていない）。この変更が本番に出た後、最初の `/api/cron/index-settlements`（毎日 13:00 UTC）が tx を貼り、続く `/api/cron/verify-settlements`（14:00 UTC）が settled にする見込み。その行は `settlement_source=vet402_index`・`http_status_paid` 空のまま（応答を受け取っていないので、届いたとは記録しない。Base の遅延回収と同じ）。貼られる条件は、行の `auth_nonce` がレシートの nonce（`0xbc6832…37781888`）と一致すること。`auth_nonce` は公開していないので手元では確かめていない。(2) Celo の RPC は `CELO_RPC_URL` 必須。無ければ読まず、行は 1 文字も変わらない。RPC が chainId 42220 を名乗らない・先端が窓の終わりに届いていない・レシートが読めないときも同じ（「着金なし」の印も付けない）。本番の RPC が `eth_getLogs` を 2,000 ブロックの範囲で答えることが前提（forno は 5,000 まで答える・10/11 実測）。(3) 行の上限と持ち時間はレーンごと: Celo は Base とは別に 1 回 20 行・15 秒（`CELO_CHAIN_READ_BUDGET_MS`）。cron の最悪の所要時間が 15 秒延びる。Base の未読の行に Celo の行が埋もれないようにするため（公開台帳では Base の tx の無い回収対象が 5,339 行・直近 2 週間は 1 日 19〜90 行増えた・読むのは 1 回 20 行で新しい順。うち何行が既読かは公開面からは分からない）。**この Base の滞留は今回触っていない既存の状態**。(4) cron の応答の `lateSettlements` に `recoveredFromChainCelo`・`chainRowsReadCelo` が増えた。`recoveredFromChain`・`chainRowsRead` は Base と Celo の合計になった。(5) **Arc は変えていない**。同じ形の穴（索引は Arc が主の出品の受取先だけ・直読みは Base だけ）は残る。公開台帳の Arc の tx の無い settle_failed 33 行は全部 HTTP 4xx/5xx の応答つきで、応答なしの行は無い。Arc の Transfer の読み方（ブロック間隔・RPC の範囲の上限）を実測していないので足さなかった。足すときは `CHAIN_READ_LANES` に 1 行と、Arc の読み手。(6) Base のレーンの選び方・貼り方・印は変えていない（`tests/late-settlement-celo.pg.test.ts` の 7 節が固定）。公開の語彙・status・訂正ログの reason は増やしていない。
- **公開面（別の commit）**: 回収の修正は commit `4c7758a2`。それとは別の commit で、`31de09d3` が取り下げた Celo の文言を 5 ファイルに戻した（方法ページ `src/app/observatory/methodology/page.tsx` の 3 箇所・FAQ `src/components/site/faq-data.ts` の 2 問・語彙 `src/lib/observatory/vocabulary.ts` の settled・`public/llms.txt`・state API の説明 `src/app/api/v1/observatory/state/route.ts`）。足したのは「EIP-3009 の nonce で束縛するチェーン」と「USDC で決済するチェーン」の並びへの Celo だけで、件数は書いていない（実際に買ったチェーンは `l1.byChain` を読む、という既存の併記のまま）。理由: 10/11 に Celo で実際の購入が成立し、公開台帳（export.csv の network=eip155:42220）に settled の行がある（10/11 09:00 UTC ごろの取得で 3 行）。`31de09d3` の「最初の settled の後に別の commit で載せる」の条件を満たした。この 5 つの文を個別に固定するテストは無く、FAQ と語彙の突合（`tests/faq-answers-directly.test.ts` など）は両方を同じ並びにしたので通る。
- **点検の後の追加（別の commit・中 2 件）**: 上の (3) の数字はここで置き換わる。①Celo のレーンの読む順を「未読が先 → 応答なしの行（`http_status_paid` が NULL）→ 2xx・結果を失った行 → ほかの応答 → 402 の行（最後）→ 新しい順」にした。点検役が公開台帳の 10/11 の Celo の未回収 6 行を forno で回すと、新しい 402 の 5 行で 12.8 秒かかり、いちばん古い応答なしの行（ssl-audit）に届かなかったため。持ち時間は 15 秒 → 30 秒（`CELO_CHAIN_READ_BUDGET_MS`）。cron の各段の持ち時間の合計は EVM の索引 120 + Solana 60 + XRPL 20 + Base の直読み 45 + Celo の直読み 30 = 275 秒（上限 300 秒）。持ち時間の無い段（取り込み・貼り付けの SQL・曖昧な tx のレシート読み）が長引いた回のために、cron は締切（開始から 285 秒）を渡し、Celo の段はその手前で止まる（読まなかった行は変えず、次回）。②同じ払い元・宛先・額の行でも、窓（2 分前〜30 分後）が重ならない行は別の組として読む。以前は 1 日離れた 2 行を端から端まで（24 時間ぶん）読みに行き、時間で切れて次回も同じ組から始まっていた。読めなかった組は行を変えず、理由ごとに 1 行ログに出す（`settlements.recover_late.chain_read_unread celo`・URL は伏字）。cron の応答に `chainRowsUnreadCelo` が増えた。読み手は chainId と先端・窓の両端のブロックを同時に問い、1 行の窓を 1 回の `eth_getLogs`（1,991 ブロック）で読む（forno で 6 つの窓が 8.2 秒・10/11 実測）。**Base の並び・読む範囲・持ち時間（45 秒）は変えていない**（`tests/late-settlement-r4.pg.test.ts` の 2b と `tests/late-settlement-celo.pg.test.ts` の 10 節が固定）。テストは pg が 10 節・読み手が 12 件、mutation は C24〜C28 を足して 28 件すべて KILLED。

## 2026-10-11 — the public site links X @vet402_com (the renamed Sen account) instead of the suspended handle
- **何を**: 10/10 に外した X のリンク（385c2c05）を戻し、ハンドルを @vet402_com に替えた。LP の「Progress is posted as it lands」の段落、フッタ、`ORG_SAME_AS`、`twitter:site`、`public/llms.txt`。tests/seo-surface.test.ts は新しいハンドルを期待し、旧ハンドルが公開面に戻らないことを固定する1件を足した。
- **なぜ**: 旧アカウントは 10/10 に X に凍結された（異議申し立て中）。Takeshi の 10/11 の決定で、Sen の X アカウント（旧 @sen_buidl）を @vet402_com に改名し、vet402 のアカウントとして本人が手で運用する。Colosseum のプロジェクトの X の欄も同じハンドルに替わっている。
- **影響**: 運用は Takeshi 本人で、セッションからは投稿しない（state/x_ceo_sen_queue.json と x_ceo_vouch_queue.json は停止中）。旧アカウントが復旧しても、どちらを載せるかは Takeshi が決める。

## 2026-10-10 — Public site: the X account link and handle are off while the account is suspended (temporary)
- **何を**: 公開サイトから X アカウント @vet_402 へのリンクと表記を外した（commit `385c2c05`）。外した箇所（行番号は外す前の origin/main `cf6dd605`）: (1) `src/app/page.tsx:914-934` LP §6 を閉じる 1 文。「Progress is posted as it lands, on X @vet_402 and GitHub.」を「Progress is posted as it lands on GitHub.」にした。GitHub 側の `follow_click`（channel `github`）はそのまま。(2) `src/components/site/SiteFooter.tsx:66` フッタ About 列の「X @vet_402」。(3) `src/lib/seo.ts:27` の定数 `TWITTER_SITE`、`:35` の `ORG_SAME_AS` の X の 1 本（Organization と WebSite の JSON-LD の sameAs に出ていた）、`:132` の `twitter.site`。(4) `src/app/layout.tsx:115` の `twitter.site`。(5) `public/llms.txt:184` の「- X: …」の行。テストは `tests/seo-surface.test.ts` の 2 件（twitter:site がハンドルであること・sameAs に X があること）の期待を外し、「src/ と public/ のどこにも `vet_402` が出ない」「twitter:site が出力されない」「sameAs が X を指さない」を固定する 1 件と、「twitter:site が無くてもカードの種類と画像は残る」1 件を足した。
- **なぜ**: @vet_402 が 2026-10-10 に X に凍結され、リンクを開くと「アカウントは凍結されています」と出る。グラントとハッカソンの審査員が今週サイトを見る。異議申し立て中。
- **影響**: **戻すときは `git revert 385c2c05` の 1 回**（足したテストも一緒に消え、元の期待に戻る）。その間に `src/app/page.tsx` の同じ段落か `src/lib/seo.ts` の先頭を別の変更が触っていると衝突するので、上の 5 箇所を手で戻す。`twitter:site` は任意のメタで、外してもカード（summary_large_image・画像）は出る（`npm run build` の成果物 `.next/server`・`.next/static` に `vet_402` が 0 件であることを確認済み）。`TWITTER_SITE` を import している箇所は `seo.ts` の中だけだったので、定数ごと外した。**触っていない参照**（公開サイトには出ないが、公開リポの docs で読める）: `docs/ip-inventory.md:18`（「運用中」「サイト側フッターに逆リンクがあること」と書いてあり、いまは事実と違う）、`docs/marketing/README.md:12`、`docs/marketing/OUTBOUND_READY.md:5`、`docs/hackathons/DISTRIBUTION.md:14,140,160`、`docs/hackathons/OWNER_NOW.md:38`、`docs/hackathons/GRANTS.md:72` と `docs/applications/base-builder-grant-nomination.md:26`（提出済みの記録なので書き換えない）。`README.md`・`packages/`（npm に出るもの）・`docs/claims.yaml`・`SKILL.md` に参照は無い（`git grep -i vet_402` で 0 件）。X のプロフィール・npm のページ・GitHub のリポの About など、サイトの外の面は見ていない。push・デプロイはしていない。

## 2026-10-10 — SKILL.md: the /decision live block no longer pins the example seller's verdict to ALLOW (issue #58)
- **何を**: SKILL.md「Your own policy on `/decision`」の `# live:` の期待を、`.[0] == "ALLOW"` から `(.[0] | IN("ALLOW", "WARN", "BLOCK"))` に変えた。`caller_policy` の期待（REFUSE・`price_above_ceiling`・無指定なら鍵なし）はそのまま。
- **なぜ**: skill-live が 10/9 02:40 UTC から赤（Issue #58）。例に使っている kronossignals.com/api/v1/price/btc の判定が ALLOW から WARN に変わったため（最後の購入は 9/15 で、30 日の窓の中に届いた購入が無くなった）。本番は説明どおりに答えている。この節が示したいのは caller_policy で、外部の売り手の判定を固定する理由が無い。
- **影響**: 手元の `node scripts/skill-live-check.mjs` は 4 ok・0 fail・8 skip。次の緑の回で Issue #58 は自動で閉じる。

## 2026-10-10 — tests/l1-retest.pg.test.ts: the two listing-level subtests assert on the retest lane only (CI flake since 10-06)
- **何を**: `tests/l1-retest.pg.test.ts` の最後の 2 段（「出品単位の旗が on」「出品単位の 2 回目」）の主張を変えた。`lx/ly/lz.example/ok` を「どの経路でも払っていない」と見ていた 2 行をやめ、retest の印（`raw_response_meta.selection = "retest"`）がついた行で見る（1 段目は既存の `fresh`、2 段目は「印つきの行が増えない」を追加）。どの経路でも払わないと言えるものだけ `paid` で見る（`ly/fail` は $1 超、`lx/fail`・`lz/post` は直前に買い直した＝掃引窓の内側）。変えたのはテストだけで、本番コード・seed は同じ。
- **なぜ**: CI の「db-backed integration tests」が 10/6 21:31Z・10/8・10/10 に同じ段で落ちた（この 2 段が入った 10/3 から 10/6 03:00Z までの 4 run は通っている）。原因は 2 つの重なり。(1) seed の `/ok` の行は `LATER_OK = 2026-09-30T03:00Z` の固定日付で、`SWEEP_WINDOW_DAYS = 6` を 10/6 03:00Z に抜け、通常の掃引の候補に戻った。(2) 通常の候補の `ORDER BY`（階層 → 未購入 → 優先 → `quality_payers_30d` → `quality_calls_30d`）は全順序ではなく、需要の低い 20 行が同点。`LIMIT 10` がどの 10 行を取るかは実行計画しだいで、統計の無い DB では回ごとに変わり（id 順でも物理順でもない）、自動 ANALYZE の後は物理順で固定になる。ローカル実測: 修正前は統計なしの新しい DB で 10/10 失敗・ANALYZE 済みの DB で 12/12 成功。CI は毎回新しい Postgres なので、自動 ANALYZE（1 分間隔）がこのファイルより先に走ったかどうかで合否が分かれていた。`ri` の同額 3 件（id 順）は直接の原因ではない。
- **影響**: 修正後は統計なしの新しい DB で 20/20・使い回しの DB で 20/20・`npm run test:db` 全体 688 件 fail 0。統計なしの 20 回のうち 18 回は通常の掃引が実際に `/ok` を買っていて、それでも通る。seed の日付を now 基準にする案は採らなかった: `/ok` が掃引窓の内側に入ると、「出品単位では同じ売り手の別の出品へ落ちない」を壊す変異（`readRetestSellers` の `sellerHostsJson` を全ホストにする）を検出できなくなる（3/3 通ってしまう。今回の版は 3/3 落とす）。**本番の所見（未対応・決済経路なので触っていない）**: 通常の候補の並びに最後の決め手（例 `e.id`）が無いので、需要の値が同じ出品のどれを 1 バッチで買うかは実行計画しだい。買う相手が変わるだけで、上限・関門は変わらない。

## 2026-10-10 — Celo mainnet (eip155:42220) purchase lane, off by default (OBSERVATORY_CELO_L1_ENABLED)
- **何を**: L1 の EVM の払い手の表（`src/lib/observatory/x402-payer.ts` の `EVM_PAY_CHAINS`）に Celo の行を足した（chainId 42220・USDC `0xcebA9300f2b948710d2653dD7B07f33A8B32118C`・EIP-712 の name "USDC"・version "2"）。Arc のレーンと同じ箇所を全部そろえた: 別枠 `L1_CELO_DAILY_CAP_USD`（既定 $2・共有 $25 の内側・`budget.ts`）、候補選び・レーン枠・カタログが宣言した Celo の payTo との照合・残高のチェーン分け（`l1-runner.ts`）、残高の読み手（`payer-funds.ts`・新しい `src/lib/chain/celo.ts`）、決済の再読と売り手の名指した tx の期限（`settlement-verify.ts`・`settlement-verifier.ts`）、決済索引の行（`index-evm.ts`）、受領証のリンク `https://celoscan.io/tx/…`（`chains.ts`）。公開文言（/observatory/methodology・FAQ・語彙・llms.txt・state API の説明・LP の対応チェーンの表）は origin/main のまま変えていない。テスト: `tests/x402-celo-lane.test.ts`・`tests/settlement-verify-celo.test.ts`・`tests/l1-celo-lane.pg.test.ts`（DB）と、`tests/l1-chain-daily-cap.test.ts`・`tests/payer-funds.test.ts` への追記。変異の検査は `node scripts/test-mutations-celo-lane.mjs`（Celo の関門 13 件。うち DB を通す 3 件は TEST_DATABASE_URL が要る）。
- **追加（同日・独立した点検の所見 3 件）**: (1) Celo の購入元残高が足りない／読めないと分かったら、そのバッチの Celo レーンの優先を閉じ、Base が先頭で Celo の accept も持つ出品はその出品を含めて Base の通常経路で買う（`l1-runner.ts` の `celoLaneUnavailable`・XRPL の `xrplLaneUnavailable` と同じ型）。閉じないと、Celo に入金する前にフラグを on にした日は、その出品が Base でも買えなかった。行は書かない（売り手の失敗として記録しない）まま。**Arc のレーンには同じ穴が残っている（今回は Arc の挙動を変えていない・未対応）。** (2) 決済索引の 1 チェーンの失敗の文字列（cron の応答の `skipped: error:…`）から RPC の URL を伏せる（`index-evm.ts` の `indexErrorSkipped`・全チェーン共通）。(3) 公開面に足していた「Celo」の記述を全部取り下げた。**公開面の対応チェーンの記述は、Celo で最初の settled が付いた後に別のコミットで足す。** `chains.ts` のラベルと celoscan のリンク（台帳の行に Celo が出たときの表示）は残してある。
- **未対応（点検の中 2）**: 遅延回収（`recover-late.ts`）は Celo の決済を拾えない場合がある。決済索引が読む受取先は「そのチェーンを主ネットワークにする出品の pay_to」だけで、Base が先頭の出品を Celo で買ったときの受取先は索引に入らず、チェーンを直接読む経路は Base だけ。売り手が受領証を返さずに後から決済した Celo の購入は delivered_no_receipt / settle_failed のまま残りうる。Arc と同じ既存の穴で、今回は直していない。
- **なぜ**: Celo Prezenti Frontier と Stellar SCF の申請に、そのチェーンの売り手から実際に買った記録が要る（グラント戦略の 10/9 の依頼4）。10/10 に払わずに読んだ 402 では、agent402.tools（Base が先頭・Celo は 9 番目）・api.describe.net（6 番目）・api.blockscout.com（Celo が先頭・Base とは別の payTo）が Celo の USDC の accept を出している。
- **影響**: **このコミットを出しても Celo では 1 件も払わない。** 動き出すのは Vercel の本番 env に `OBSERVATORY_CELO_L1_ENABLED=true`（正確にこの文字列）を入れて再デプロイしたときだけ。そのとき要るもの: (1) 購入元 0xc9c7…1670 に Celo の USDC（10/10 の残高は 0。足りない間は署名せず行も書かない）、(2) `CELO_RPC_URL`（無いと再読と索引が動かず、Celo の購入は settle_claimed のまま待つ。残高の読み取りだけは公開の https://forno.celo.org に倒れる）、(3) 上限を絞るなら `L1_CELO_DAILY_CAP_USD`（0 ならフラグ on のままでも止まる）。フラグが off の間は、Celo を主ネットワークにする出品が主候補からも外れる（コードを読む限り、これまでは候補に入り、壁の Base の accept の payTo が先頭の pay_to と違うと `payto_mismatch` の行になる経路だった。本番でその行が何件あるかは数えていない）。Celo で署名するのは USDC だけ（facilitator が並べる USDT・USAT・permit2 の資産は表に無い）。1 件の上限、payTo・額・資産・https の関門、売り手ごと・ドメインごとの日次上限、予約の 1 文は Base と同じ経路を通り、Celo だけの分岐は足していない。EIP-712 のドメインは facilitator の申告を使わず、10/10 に RPC で読んだ `name()`・`version()`・`DOMAIN_SEPARATOR()`（0xb2ce31d2…b578）と、固定した値から計算したドメインの hash が一致することをテストで固定した。別枠が 5 本になったので、全部が同じ日に使い切ると Base に残るのは $15。Celo の実購入・入金・env の変更・デプロイはしていない。

## 2026-10-09 — L1 per-purchase ceiling lowered from $1.00 to $0.25 (env OBSERVATORY_L1_MAX_PURCHASE_UNITS=250000)
- **何を**: Vercel の本番 env に `OBSERVATORY_L1_MAX_PURCHASE_UNITS=250000` を入れて再デプロイした（コードは変えていない。既定の 1,000,000 は残る）。全チェーンの 1 件上限が $0.25 になる。/observatory/methodology の「hard per-purchase ceiling」は定数から出るので $0.25 と表示される（本番で確認済み）。
- **なぜ**: Base の購入元の残高が残り 9.9 日（10/9 の vet402-ops の警告・$7.49/日）。10/2〜10/8 の Base 支出 $63.75 のうち、1 件 $0.25 以上の 65 件で $33.93（53%）を使っていた。買い直しへの支出は $1.45 だけで、費用のほとんどは初めての出品を 1 回ずつ買う分。Takeshi が 10/9 に $0.25 を選んだ。
- **影響**: $0.25 を超える出品は候補選びの段階で外れる（pickCensusRows・census の SQL）。ほかの経路で届いた分は over_cap で署名前に断る。売り手に不利な記録は付かない。戻すときは env を消すか 1000000 にしてから再デプロイする。

## 2026-10-09 — robots.txt: a probe402 group that allows /api/v1/observatory/ and /api/v1/census/
- **何を**: `src/app/robots.ts` に `User-agent: probe402` の行を足した。Allow は `/`・`/api/v1/observatory/`・`/api/v1/census/`、Disallow は他の行と同じ `/api/`・`/dashboard/`（最長一致で 2 口だけが開く）。全員向けの行と AI クローラの行は変更なし。tests/seo-technical-gaps.test.ts に 1 件。
- **なぜ**: 外部の観測所 probe402（Zach）が 9/8 に「robots.txt を招待メールより優先して守るので、読ませたいなら UA 名指しで開けてほしい」と依頼していた（9/3 のメールで vet402 側から読み取りを頼んでいた）。1 か月放置していた。10/9 に MCRI-002 が公開され、vet402 は Finding 2・3 に載った。
- **影響**: 両方とも鍵なしで公開済みの読み取り口（CDN キャッシュあり）。開けるのは probe402 の UA だけで、/api/ のほかの口（resolve・decision・鍵つきの口）と /dashboard/ は閉じたまま。robots は守る側の自己申告なので、アクセス制御ではない（従来どおりレート枠が守る）。

## 2026-10-07 — client_usage_daily: count calls whose User-Agent is vet402-hermes/ (per UTC day, version, route)
- **何を**: 新しい表 `client_usage_daily`（day date・client text・route text・count bigint・主キー (day, client, route)）を `src/lib/db/schema.ts` と `scripts/sql/2026-10-07-client-usage-daily.sql` に足した。`src/lib/api/client-usage.ts` の `recordClientUsage` を `/api/v1/resolve`（レート枠を通った後）と `/api/v1/resources/{id}/decision`（判定を返す 200 の直前。枠を戻す 400/404/503 では数えない）から呼ぶ。User-Agent が `vet402-hermes/` で始まるときだけ、応答の後（`runAfterResponse` = `after()`）に (今日の UTC 日, `vet402-hermes/<版>`, `resolve`|`decision`) を +1 で upsert。版は数字 3 組の semver（各 1〜3 桁）だけで、それ以外は `vet402-hermes/other`。1 日の client の種類は 16 まで（超えた新しい版はその日 other へ寄せる）。他の UA は何も書かない。失敗はログ（`client_usage.record`）へ出して捨てる。プライバシーポリシーの「Data we collect」に 1 項目、「Retention」に保持（期限なし・誰の呼び出しかを結び付ける値を持たない）を 1 段落足し、改訂日を October 7, 2026 に（tests/legal-r4-disclosures.test.ts の日付も）。テスト: tests/client-usage.test.ts・tests/client-usage.pg.test.ts。
- **なぜ**: Hermes プラグイン（github.com/kzmttkc/vet402-hermes・NousResearch の公式カタログに 10/3 掲載・UA `vet402-hermes/0.1.0`）は鍵なしで resolve と decision を呼ぶ。鍵なしの呼び出しは api_usage に残らず、Vercel のログにも UA が出ないため、使われているかを週 1 回数える場所が無かった。
- **影響**: 保存するのは day / client / route / count だけ（IP・URL・クエリ・鍵・resource_id は持たない）。応答の形・status・レート枠は変わらない。UA を名乗るだけでは書き込みを増やせない（数えるのは枠を消費したまま返る呼び出しだけ・1 日の行はおおむね (16+1)×2 まで・同時の新しい版で少しはみ出し得る）。独立レビューの BLOCK（decision の早期 return が枠を戻すのに数えていた）を直してから出した。resolve は CDN が 60 秒キャッシュするので、キャッシュから返った呼び出しは数えられない（件数は下限）。本番の DDL は CREATE TABLE IF NOT EXISTS のみ（`psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/sql/2026-10-07-client-usage-daily.sql`）。表が無い間は書き込みがログに出て捨てられるだけ。週の数え方: `SELECT client, route, sum(count) FROM client_usage_daily WHERE day >= current_date - 7 GROUP BY 1, 2 ORDER BY 1, 2;`

## 2026-10-07 — catalog-sync: a 429 pauses every worker and gets its own retry budget; PayAI/MPP move to /api/cron/catalog-sync-aux; a second daily run at 13:00 UTC
- **何を**: `fetchFullCatalog` に `maxThrottleRetries`（既定 0 = 従来どおり 429 も普通の失敗）と、全ワーカー共通の一時停止（429 を受けたら `Retry-After`、無ければ 2・4・8・16・32 秒、1 回最大 30 秒、締切が上限）を足した。`retryAfterMs`（秒数と HTTP 日付を読む）を export。Bazaar の同期は 3 並列・429 の別枠 12 回・締切 150 → 220 秒。PayAI の受取人（`refreshSolanaDiscoveryPayees`）と Tempo の MPP directory（`syncMppDirectory`）は新しい cron ルート `/api/cron/catalog-sync-aux`（01:30 UTC）へ移し、`/api/cron/catalog-sync` の応答から `discoveryPayees`・`mppDirectory` を外した。`/api/cron/catalog-sync` を 13:00 UTC にも足した（同じ日の不完全な回は完全な snapshot を上書きしない既存の規則のまま）。tests/observatory-catalog.test.ts に 5 件。
- **なぜ**: 10/6 は 01:00 以後の再実行がすべて 34,944 件中 2〜2.6 万件で `page_failed`（最後のページの答え `http_429`）。6 並列で 1 ページが 5 回の再試行を使い切る間も他のワーカーが API を叩き続けていた。後段（PayAI 約 60 秒）を同じ関数に置くと取得の締切を延ばせなかった。
- **影響**: 削除の判定は従来どおり全ページを読めた回だけ。応答の形が変わるので、catalog-sync の JSON の `mppDirectory`・`discoveryPayees` を読む監視があれば aux 側を見ること。

## 2026-10-06 — catalog-sync: the Bazaar fetch runs 6 pages at a time and stops at 150s (cron timed out 10/4 and 10/5)
- **何を**: `fetchFullCatalog`（`src/lib/observatory/catalog-source.ts`）に `concurrency`（既定 1 = 従来どおり）と `deadlineMs` を足し、`syncCatalog` の Bazaar 取得は 6 並列・150 秒で打ち切り。1 ページ目だけ単独で取り（total と実ページ幅を得る）、残りは offset 順に取り出して、結合は offset 順（キー衝突は若い offset が勝つ・従来と同じ）。`complete` は「全ページ番号を読んだ」ときだけ true（件数の合計では判定しない・最後以外のページが step 件でなければ打ち切り）。ページが取れない・期限切れ・ページ幅の不一致は `complete=false`（取れた分は upsert・削除判定は出さない・`observatory.catalog-sync.incomplete` をログ）。既定の fetch は 1 ページ 25 秒でタイムアウト。route・後段（notify・discovery payees・MPP directory）・env・vercel.json は変更なし（tests/observatory-catalog.test.ts）。
- **なぜ**: Bazaar が 24,331 件（10/3）→ 35,013 件（10/6）に増え、1 ページ約 1.2 秒の直列取得（約 350 ページ ≒ 410 秒）が cron の 300 秒を超え、10/4・10/5 の 01:00 UTC が `Task timed out after 300 seconds` で失敗（snapshot・last_seen_at は 10/3 のまま）。10/3 の実測では upsert は 22.8k 行で約 9 秒、MPP は 0.3 秒で、遅いのは取得だけ。
- **追加（同日）**: 同じ日の再実行が不完全（`complete=false`）のとき、同じ日の完全な snapshot を上書きしない（完全な回は常に書く・不完全な回は先の不完全な snapshot だけ置き換える）。10/6 に手動で回した再実行が 35,028 件中 25,000 件で止まり、01:00 の完全な snapshot（翌日の diff の基準）を上書きしたため。`CatalogFetchResult.stoppedBecause`（page_failed / page_shape / deadline）と `lastPageError`（最後に失敗したページの HTTP ステータス等）を足し、`observatory.catalog-sync.incomplete` のログに出す。Bazaar の 1 ページあたりの再試行を 3 → 5 回（待ち 0.5+1+2+4+8 秒）に。10/6 に手動で続けて回した 2 回が 25,000 件・26,600 件で `page_failed` になったため（原因の HTTP ステータスはこの変更で見えるようになる）。
- **影響**: 売り手への「削除された」通知は、全ページを取り終えた回（`complete=true`）だけ出る（従来の規則のまま）。期限切れの日は snapshot も部分になるので、その日に消えたものの検出は見送り（誤検出ではなく見逃し側）。

## 2026-10-03 — retest: re-buy listings that failed on vet402's side even when the seller's newest row delivered
- **何を**: `src/lib/observatory/retest-sellers-sql.ts` に出品単位の `RETEST_LISTINGS_SQL`（出品ごとの最新の行が (a)財布切れ (b)本文を送らなかった (c)宣言クエリを送らなかった で失敗）を足し、`readRetestSellers` が旗 `OBSERVATORY_L1_RETEST_LISTINGS=on` のときだけ売り手単位の一覧に足す。失敗した出品そのものを優先。Base・$1 以下・1 ホスト 1 件・日次上限は従来の retest と同じ（tests/l1-retest-listings.pg.test.ts）。
- **なぜ**: 売り手単位の retest は売り手の最新の 1 行しか見ないので、同じ売り手の別の出品が後で届くと、こちらの落ち度で失敗した出品が残ったままになる（10/03 /sellers: vet402 側 1,384 出品・retestCandidates は 1 回 0〜3 件）。Takeshi 承認 10/03 20:22（約 60〜70 USDC）。

## 2026-10-02 — settlement index: Base saves progress every 4,000 blocks
- **何を**: `src/lib/settlements/index-evm.ts` の EVM 索引を区切り（`subWindowBlocks`・Base は 4,000 ブロック）ごとに全スライスを読み切ってチェックポイントを保存する形にした。getLogs の `deadline_exceeded` はチェーンごとの失敗にせず partial で返す。それ以外の RPC の失敗は従来どおり投げるが、読み切った区切りの進捗は残る（tests/settlements-evm-subwindow.pg.test.ts）。Arc・Tempo・Polygon は区切りなし（従来どおり）。
- **なぜ**: 10 MiB の修正後も Base は受取先 1,864 件 × 40,000 ブロックを 1 回で読み切れず毎回予算切れ（`deadline_exceeded:getLogsChunked`）→ 何も保存されず、10/1 23:06 JST から同じ区間をやり直していた。

## 2026-10-02 — settlement index: a getLogs reply over 10 MiB narrows the range instead of failing
- **何を**: `src/lib/chain/chunked-logs.ts` の「範囲を狭めれば直る」エラーに viem の "HTTP response body exceeded the size limit" を足した（tests/chunked-logs.test.ts に回帰テスト）。
- **なぜ**: 2026-10-01 23:06 JST から Base の索引が 2 時間ごとに失敗していた（10,502,144 バイトの返答が上限 10,485,760 を超えた）。決済の索引が止まると遅延回収と台帳の照合が遅れる。

## 2026-10-01 — footer drops the operator name
- **何を**: SiteFooter の「© {year} vet402 (KIZUNA Creation).」を「© {year} vet402.」に。運営者の情報は /legal/notice のまま。
- **なぜ**: オーナー指示（将来戻す可能性あり）。

## 2026-09-30: /rwa third audit fixes, held tokens counted first (branch `rwa-r3-fix`, not pushed)

- **What**: with Alchemy, a wallet holding more than 30 canonical tokens gets its 422 from the balance read, before `alchemy_getAssetTransfers` (`limit.kind` `tokens`, `found` = tokens held). The too-large page no longer says "holds none" twice. The Realized PnL line and the per-token Realized cell read "−$273.01" like the summary. The route comment, SPEC and patch 025 say the 422 header carries `s-maxage` but Vercel's CDN does not keep a 422, and a repeat comes from the server's 5 minute in-memory cache per instance. Patches 020 to 025 say shipped. SPEC patch 026.
- **Why**: third audit, 2026-09-30. Wallets holding 192 tokens kept the one reconstruction slot about 11 s before the 422.
- **Money code**: `c6205fba` changes the 422 body the paid route returns for a wallet holding more than 30 tokens (limit and detail). x402.ts, the paid route file and limits are unchanged. Needs an independent SHIP before push.
- **Measured**: `reconstructFacts` on the public RPC with an Alchemy URL that fails on any call: 0x92d4…f765, 0x2f45…4a07, 0x8f10…f996 held 142, 45 and 192 tokens, each 422 in 0.45 to 0.57 s with no Alchemy call.
- **Commits**: c6205fba (money), 512abd5a (page), plus this docs commit.

## 2026-09-30: /rwa second audit fixes, huge wallets and the record summary (branch `rwa-r2-fix`, on main)

- **What**: a wallet too large to rebuild now gets its 422 from the first page or log range that proves it, and never falls back from Alchemy to the public walk. The public walk also stops past 600 transactions. `limit.kind` gains `transfers`. The public-path 422 says the token count includes NVDA. A record, 404 or 422 built on the public path while Alchemy is configured says so (gap `alchemy_unavailable`). The record page says "no sales yet" for a wallet with no swap. SPEC patch 025.
- **Why**: in production 0x6aa8...326e answered `still_reading` after 20.5 s and the next three wallets got `too_busy`. 0x7f61...4c9d (15 transfers, 0 swaps) read "sales found, none could be priced". 0x44df...b3f4 said "7 tokens" next to "Holds 6".
- **Money code**: `d96660f5` changes the bodies the paid route returns (422 detail and limit, gaps). x402.ts and the paid route file are unchanged. An independent review said SHIP at 2026-09-30 21:16 JST for the three commits: the paid route is unchanged, and a 422, 404 or 503 never reaches settle.
- **Measured**: locally on the public RPC, 0x6aa8...326e went from HTTP 429 after 49.5 s to 422 after 10.3 s. The live 422 for 0x44df...b3f4 was `x-vercel-cache: MISS` twice (10.85 s, then 0.33 s from server memory), so the CDN does not keep a 422. The Alchemy path is tested with a scripted endpoint only (no key outside Vercel).
- **Commits**: d96660f5 (money), c6c47e01, 067d0dc9 (docs). On main, CI `ci` success on 067d0dc9 (run created 2026-09-30 21:22 JST).

## 2026-09-30: personal name removed from repo docs (branch `rwa-name-scrub`)

- The owner's full name no longer appears in the repo: AI_USAGE.md, docs/applications/base-batches-004-video.md, docs/applications/base-builder-grant-nomination.md, docs/ethonline-2026/DISCLOSURE_2026-09-05.md and docs/ethonline-2026/RELEASE_NOTES_SUBMISSION.md now say "Takeshi". The nomination draft points to the legal name kept outside the repo.
- Left as is on purpose: the operator name "KIZUNA Creation" on LICENSE, LICENSE-DATA, CLA.md, the site's legal pages, footer and package.json authors (legal disclosure), identifiers such as the launchd label, and git history.
- docs/rwa/README.md links the spec only. The CLAUDE.md link (agent rules, not reader documentation) is gone from the reader page.

## 2026-09-30: /rwa pre-submission audit fixes (branch `rwa-audit-fix`, on main)
- **What**: record page says "Holds no canonical Stock Token at block N" and "nothing held now, so nothing to mark" instead of an empty list or "0 held · no complete USD mark", has its own line when no token ever changed its multiplier, titles the section "Look-alikes in this wallet's transfers", and claims no block range for an Alchemy search that stopped at its page cap. `/rwa/<not an address>` stays 404 and now says why (0x + 40 hex, no ENS) with a link back. Only 4663 anchors can be the latest anchored snapshot. `/rwa` and the README call the first paid settlement a test I paid myself. Docs: OPERATING (exited positions shipped in 0.3), README (first code commit 2026-09-16 22:03 UTC, spec started 2026-09-09 before the event, `count()` 2), openapi (20 s `still_reading`, Alchemy scope, 404 Cache-Control), SPEC (020-023 shipped, 021 hash note superseded, error table per 024), SUBMISSION_DRAFT (Grants, Alchemy, real demo address), `.env.example`.
- **Money code**: `be2c04fa` changes the paid route only. A wallet too large to rebuild is now 422 `wallet_too_large` with the free body plus `charged: false`, verified and never settled, no error log (was 503 `feed_unavailable`). x402.ts, the settle order and limits are unchanged. `6c7ca60e` documents it in SPEC and README. An independent review returned SHIP on 2026-09-30 at 20:13 JST (settle never runs on the 422 path, x402.ts and limits unchanged, rwa:test 230/230) before both went to main.
- **Measured**: `count()` on RwaAnchor returned 2 on both public RPCs (2026-09-30), the two anchor receipts are status 1 in blocks 74268019 and 76177721. Live `/api/v1/rwa/facts/<demo>` showed an `alchemy` search source and scope NVDA, QQQ, SPY. `/rwa/abc` and `/rwa/vitalik.eth` answered 404 with the new text on a local dev server. `submission-draft.test.ts` now measures two-line answers whole (it read only the first line before).
- **Commits**: 71c46ad8, 494ed777, 51d177f2, 8f928725, be2c04fa (money), 3f6fb6f2, 865aed76, aec92fa6, 69609469, cb8c22ed, 6c7ca60e. All on main, with this entry in d810636a. CI `ci` success on d810636a (run created 2026-09-30 20:19 JST).

## 2026-09-30: /rwa anchored rwa-recon-0.3, and every surface reads it (branch `rwa-anchor-url`, on main)
- **What**: the demo record under `rwa-recon-0.3` is anchored in tx `0x15f9ed8ae5dd466c2f35021c9f1291e7a624abbb52c8ac26b54d47442f585c7f` (block 76177721) and committed as `fixtures/rwa/anchors/rwa-recon-0.3-76177721.json`. The record page reads the latest anchor through `packages/rwa/anchors.ts` (0.1 stays as one history line) and says when the live page is newer. `/rwa` 30 seconds, `docs/rwa/README.md`, `SUBMISSION_DRAFT.md`, `OPERATING.md` and SPEC patch 025 carry the anchored numbers: realized −$273.01 on priced sales (NVDA −113.98, QQQ −170.59, SPY +11.56), look-alikes named and not counted, corporate actions (share multiplier changes) on NVDA, SPY and QQQ while held.
- **Why**: the public text still named the 0.1 anchor as the latest and a realized total of −284.57 that no anchor holds.
- **Impact**: no money code touched (no change to `packages/rwa/x402.ts`, the paid route or the JSON). A new anchor file must be added to `packages/rwa/anchors.ts`, or `npm run rwa:test` fails.
- **Measured**: `node packages/rwa/scripts/verify-record.mjs --record fixtures/rwa/anchors/rwa-recon-0.3-76177721.json --tx 0x15f9…5c7f` printed nine OK lines and `RESULT: MATCH`. The 0.1 command also ends in `RESULT: MATCH`.
- **Commits**: 9506ffb1 (anchor record), b4ad54db (record page), 36c5105a (/rwa entry), 0aa0ce70 (docs). On main, CI `ci` success on 41ede404 just after them (run created 2026-09-30 12:28 JST).

## 2026-09-30: /rwa rwa-recon-0.3: any wallet, look-alikes, corporate actions, verify without a key (branch `rwa-integrate`, on main as b9d9269c)
- **What**: four sprint branches merged, then one method bump.
  - Reach (patch 020): a wallet with no Stock Token gets a cached 404 that says what was checked. A failure is a 503 named `too_busy`, `still_reading` or `chain_unavailable` with Retry-After, and the free route answers within 20 s. A wallet too large for one request gets 422 `wallet_too_large`. With Alchemy, every canonical token the wallet ever moved is in scope. The entry page lists three example wallets.
  - Look-alikes (patch 021): the registry carries each token's code hash, beacon and factory event (195/195). The record lists tokens that copy a Stock Token or USDG (`lookalikes`, `counted: false`) and says how far the search went (`lookalikes_scope`).
  - Corporate actions (patch 022): each token lists its UIMultiplierUpdated history with the wallet's shares before and after. New gaps `corporate_actions_not_read` and `multiplier_history_mismatch`.
  - Contract and verification (patch 023): 21 Foundry tests and a CI job, hash material v2 from 0.3 (binds the whole record), a key-less `verify-record.mjs`, and `X-Facts-Hash` on the free and the paid facts routes.
  - `METHOD_VERSION` is `rwa-recon-0.3`. Alchemy endpoint: `RWA_ALCHEMY_URL`, else `ALCHEMY_API_KEY` on robinhood-mainnet.g.alchemy.com. A refused key (401, 403, network not enabled) falls back to the public path for 10 minutes and the record keeps its gap.
- **Why**: the Open House judging weighs contract quality, real problems and PMF. A judge's own wallet usually holds no Stock Token, fake tokens reach real wallets, and multiplier updates change share counts.
- **Impact**: the facts JSON changes shape (new keys `lookalikes`, `lookalikes_scope`, `corporate_actions`, new 404/422/503 bodies), documented in `docs/openapi.yaml`. Anchors of 0.3 records use hash material v2. The 0.1 anchor still verifies. The paid route adds only the `X-Facts-Hash` header (money code, independent review before push).
- **Measured**: live `reconstructFacts` on the demo wallet at block 76155345 on the public RPC: `realized_usd` −284.57, two look-alikes (fake NVDA, fake USDG), corporate actions NVDA 2026-09-10 and QQQ 2026-09-22 while held.
- **Commits**: merges 07b5e383 (w4), 5148b8cc (w1), b45d38fc (w3), e47ff710 (w2), bump 6d6abb84 on the branch. They reached main as the one commit b9d9269c, CI `ci` success (run created 2026-09-30 11:41 JST).

## 2026-09-29 — persona audit: the first screen, the no-key entry, and the Terms say what vet402 is
- **何を**: LP の先頭に「Try one check, no account」（/playground）と 3 行（What this is / What you give us / What we do not do）。書誌欄の「Updates: trust scores」→「How the older score relates to L0–L2」、「safe answer」と「Address control verified」を言い換え。売り手検索は空欄を送らせず、一致しないときは次の一手（自分のホスト・他チェーンは observatory）。/signup にキー紛失の一行。Terms §0・§1 のサービス定義を LP と同じ「測定の記録（L0–L2）＋移行期の意見としての score」に。docs に `vouch_` 接頭辞の由来。decision の 400 に `message`（resolve で id を得る）。
- **なぜ**: 19 人のペルソナ監査（自前と Grok の 2 本）で、先頭画面の言い切り・/playground 未リンク・Terms と LP の食い違い・売り手検索の行き止まり・キー紛失の導線が重なって指摘された。日本語化は現段階ではしない（オーナー判断）。

## 2026-09-29 — surface canary reads l2_reading and wildcard code mentions
- **何を**: 台帳の L2 は `l2_reading`（判定・記録頁と同じ読み直し）と比べる（`l2_schema` は記録の値のまま）。判定の `not_checked` を語彙に足した。llms.txt の `l1_not_counted_`* のような語頭の書き方は、その語頭で始まるコードがあれば定義済み。
- **なぜ**: 2026-09-29.4 の配備後の本番の 1 回目で、残った 6 件のずれはどれも計器の読み違いだった。直した計器で本番 43 出品・173 面・837 項目、ずれ 0。

## 2026-09-29 JST（9）— URL の書き方しだいで BLOCK を素通りする穴を塞ぐ: resource_id の別名の表・/decision の 404 に host_known・MCP の pay_if_trusted が払う前に /resolve（監査 7 周目・高・ブランチ `fix/r7-url-variant`・未 push）

- **何を**: ①`x402_resource_aliases`（別名 → 正規の resource_id）。別名は `canonical.ts` の `resourceUrlVariants` / `resourceIdAliases` の 1 箇所で作る: 末尾スラッシュの有無・ホストの大文字（全部小文字・全部大文字・掲載の生の書き方）・既定ポート `:443` の有無・クエリの並び（保つ名前 4 個以下は全順列、超えたら正規の順と掲載の順）・掲載の生 URL そのもの。規則の関門は「正規形が完全に同じになる書き方だけ」（別の資源へ写らない）。`:80` は http の既定で、http は正規形を持たない（掲載にならない）ので別名にしない。`getResource` は完全一致が外れたときだけ表を引く（表の無い DB では「別名なし」で従来の 404）。書き手は `src/lib/resolve/aliases.ts`: catalog-sync が毎回 3,000 出品まで（失敗しても同期は止めない）、全件は `scripts/backfill-resource-aliases.ts --apply`。②`/decision` の 404 本文に `host_known`（`url=` を受けたとき、そのホストに掲載があるか。url 無しは null）・`message`・`next`。`error` は `not_found` のまま（凍結中の SDK が読む語）。③`/resolve` に `method=`（その method だけで引く・不正は 400 `invalid_method`）。④MCP `pay_if_trusted`: `resource` があれば先に `/resolve?q=&method=` で正規の id を引き、判定も `payOrRefuse` もその id で呼ぶ（渡された id と違えば summary に書く）。掲載に結べないのにホストに掲載がある → `resource_unresolved_host_known`、URL は掲載に無いのに id が別の掲載を指す → `resource_id_mismatch`、/resolve が読めない・404 が `host_known: false` 以外 → `evidence_unavailable` で払わない。カタログ外として SDK へ渡すのは「/resolve がホストにも無い」かつ「404 が host_known: false」のときだけ。⑤ついで: 配信中の openapi.yaml が PyYAML で読めなかった（`nextCursor` の description を引用符で囲んだ）・PyYAML で読む検査を `tests/openapi-yaml-strict-parse.test.ts` に（python3/PyYAML が無ければ skip）。/docs/api の /decision の応答例から `score` を消した（既定では返さない）。MCP の版を 0.3.1 へ（npm の 0.3.0 は `@vet402/sdk ^0.6.0`、リポのコードは Solana の payer に SDK 0.7.0 が要るので `^0.7.0` が正しい。**SDK 0.7.0 を npm に出すまで MCP 0.3.1 は出さない**）。
- **なぜ**: SDK の `payOrRefuse` は resource_id を生の URL から `sha256("${method} ${url}")` で作り、サーバの正規化を通さない。表記が違うと /decision が 404 → SDK は「カタログ外」として受取人スコアで決め、BLOCK の資源にも署名まで進みえた（例: `POST https://api.exa.ai/search/` は 404、正規は `baad6a17…`）。MCP の `pay_if_trusted` も同じ。SDK は凍結中なので、サーバ側（別名）と MCP 側（/resolve）で塞いだ。
- **効かせる順序（本番の書き込みは Takeshi / 担当）**: `scripts/sql/2026-09-29-resource-aliases.sql` を本番に適用 → デプロイ → `tsx scripts/backfill-resource-aliases.ts --apply`。どちらが先でも壊れない（表が無ければ従来の 404）。MCP 0.3.1 は `host_known` を返すサーバが要る（古いサーバでは 404 が理由なしになり、カタログ外への支払いを全部拒否する＝払わない側に倒れる）。
- **影響（本番 SELECT のみ）**: 掲載中 20,196 出品を今の main の規則で読み直すと（読み取り専用の接続で loadSellerFacts＋decidePayer）BLOCK 4,370・WARN 13,898・ALLOW 1,928。この BLOCK 4,370 出品（resource_id 4,368）が、揺れた書き方の SDK からは 404＝カタログ外になり、受取人スコアしだいで署名まで進みえた上限（受取人スコアは出品ごとに引いていないので上限として数える。取り下げ済み 14,644 出品は数えていない）。別名は全 34,840 出品で 243,197 行（出品あたり約 7）。BLOCK の出品の別名 30,587 個のうち、他の出品の resource_id と一致するもの 0、別の資源と共有するもの 0（全出品でも 0）。今の規則で id を作り直せない出品（skipped）0。
- **テスト**: `tests/resource-id-aliases.test.ts`（揺れの表）・`tests/resource-id-aliases.pg.test.ts`（catalog-sync → 別名 → route で BLOCK が BLOCK、隣の ALLOW へ写らない、host_known の 3 値、表の無い DB）・MCP `test/url-variant.test.mjs`（揺れ 5 種で署名 0・対照の ALLOW は払う・host_known/404/resolve 失敗/id 不一致）。修正を外すと pg 側 8 件・MCP 側 12 件が落ちることを確認。

## 2026-09-29 — decision rules 2026-09-29.4: one row classifier for every surface (audit r7)
- **何を**: 判定・/sellers・export.csv・記録頁・MCP・docs・llms.txt が同じ分類（お金が動いたか・届いたか・誰の側か）と同じ規則文（`src/lib/decision/rules-text.ts`、MCP へは `scripts/gen-rules-text.ts` で生成・`tests/rules-text-canon.test.ts` で一致を固定）を読む。L0 unverified（未プローブ・path_template）は WARN、BLOCK は l0_fail と売り手の側（確定）の払ったのに届かない ≥2 だけ。202 は配達に数えない。L2 は 2xx で判定し、宣言があって照合できない行は not_checked＝WARN。署名した失敗の行は 90 分のあいだ未確定。export.csv の末尾に `l2_reading`（判定と同じ L2 の読み直し）。売り手頁は購入していない出品にも判定を出す。
- **なぜ**: 7 周目の監査で、未プローブ 868 件の BLOCK・判定と /sellers の食い違い（cnvrt.ing 等）・L2 の素通り（201/202・上限超え）が見つかった。面ごとに規則を書いていたのが原因。面のずれは surface canary（毎日）が見張る。

## 2026-09-29 JST（9）— 面の間のずれを毎日突き合わせる計器（surface-consistency canary・ブランチ `feat/surface-consistency-canary`・未 push）

- **何を**: `scripts/surface-consistency-canary.ts`（本体は `src/lib/surface-canary/`・`npx tsx scripts/surface-consistency-canary.ts [--out report.json]`）と `.github/workflows/surface-canary.yml`（毎日 03:15 UTC・手動実行可）。本番の公開 export（/sellers の区分・L1 台帳・L0）から出品を 40〜60 件選び（型ごと: L1 の失敗・L2 mismatch・L2 not_checked・未プローブ・path_template・delivered・l0_fail・not_bought・pending。足りない ALLOW/WARN/BLOCK は足す。seed は UTC の日付）、1 件ごとに `/api/v1/resources/{id}/decision`・MCP の `check_resource_decision` と同じ呼び出し（`packages/mcp-server` の `resourceDecision` をそのまま使う: url → /resolve → /decision）・`/api/v1/sellers/export.csv` の行・`/sellers/{host}` の出品の塊・`/observatory/e/{id}`・`/api/v1/observatory/export.csv` の行・`/api/v1/observatory/l0/export.csv` の行を取り、判定・理由コード・誰の側か・お金が動いたか・数えた失敗・L0/L2 の状態・規則の版を比べる。理由コードは `/docs/api#reason-codes`・`/openapi.yaml`（enum と x-vet402-patterns）・`/llms.txt`・`/llms-full.txt` とも照らす。**実装（src/lib/decision・src/lib/sellers）は import しない**ので、`fix/r7-decision` の前後どちらでも動く。読み取りのみ・鍵なし・1 秒 1 回以下・/decision は 6.5 秒に 1 回。約 15 分。
- **なぜ**: 監査の周回で人が見つけていた「同じ出品について面ごとに言うことが違う」を機械で毎日拾う。claims-canary は登録した 1 文ずつを見るが、面どうしは突き合わせない。
- **緑にしない条件**: 食い違い 1 件以上・取れた面 0・比べた項目 0・標本 40 未満・必須の型／区分の欠け・一度も比べなかった項目・面の取得失敗 10% 超。赤で issue（ラベル `surface-canary`＝オーナーへメール）、緑で自動で閉じる（uptime.yml・skill-live.yml と同じ知らせ方）。キャッシュ差で揺れる比較（最新の行の時刻が面ごとに違う・L0 の probe が違う・30 日の窓の端・台帳を読んだ後の購入）は skipped に理由を残して比べない。
- **本番 1 回（2026-09-29 11:00 UTC 頃）**: 43 件（WARN 21・BLOCK 15・ALLOW 7）、面 175/175 取得、比較 839 項目、**食い違い 10 件**・skipped 37。①`block_vs_unmeasured` 8 件: 未プローブ（`l0_unverified_not_probed`）だけで BLOCK なのに、記録頁は「Published state: unverified（unverified is not a failure）」、/sellers は not tried（例: api.particle.pro/v1/podcasts/publishers/:id/podcasts）。②`l2_same_row` 2 件: 判定は L2 undeclared（数えない）、同じ 30 日の最新の配達を記録頁と export は `mismatch`（places.use.x402atlas.com/apple/local・twitter.use.x402atlas.com/user-tweets。（8）の「古い行の読み直しは判定だけ」の差が面に出たもの）。それ以外の項目（誰の側か・お金・数・規則の版・理由コードの一覧）は一致。
- **影響**: このままでは workflow は初日から赤（上の 10 件）。面を直すか、意図した差なら計器の規則（`compare.ts`）を直す。/decision の鍵なし枠（10 回/分）を 1 回あたり約 90 回使う。ルートの package.json は凍結中なので npm script は足していない。

## 2026-09-29 JST（9）— 遅延回収: auth_nonce のある request_error（孤児掃除の旧い行）もチェーンの着金へ結ぶ・cron のリースを取れたと確かめてから走る（会計監査 7 周目・ブランチ `fix/r7-orphan-relink`・未 push）

- **何を**: ①`recover-late.ts` の回収対象に「`request_error` かつ `auth_nonce` あり」を足した（`RECOVERABLE_ROW`・索引・nonce・入れ替え組・チェーン直読み・貼り付けの読み直しの全段で同じ条件）。貼った行は従来どおり `settle_claimed`（`lateSettlement.priorStatus = request_error`）で、`settled` を決めるのは照合器（nonce の束縛まで読む）。訂正ログは同じ文で `before.status = request_error`。`auth_nonce` の無い request_error は従来どおり外す。②照合器の取り消し（`withdrawLateLink`）の戻し先に request_error を許した（`LATE_PRIOR_STATUSES`。以前なら settle_failed へ倒れ、測っていない失敗を売り手の分母に入れた）。③`src/lib/cron/lease-fail-closed.ts`: `acquireLease`（凍結中）が取得の例外で `acquired: true` を返すのを、呼び手の側で止める——lease.ts と同じ 1 文の upsert を起動ごとの holder（uuid）で打ち、RETURNING が自分の holder のときだけ走る（例外は unverified。初版の「取得後に表を読み直す」形は、自分の取得が例外の後に別の起動が取った行を自分のものと数えた——独立レビューの警告）。l1-purchase・demo verify・index-settlements・verify-settlements・settlements-rollup を切り替え（確かめられなければ 503。demo は既存の `demo_unavailable` を返し、予算を返す）。
- **なぜ（本番 SELECT のみ）**: `status='request_error' AND auth_nonce IS NOT NULL` が全期間で 3 行（ea9916ed 09-06 $0.05・7f4d2af2 09-17 $0.01・4238ba75 09-18 $0.001・reason = orphaned_in_flight）。3 件とも決済索引に一致する着金が 1 本ずつあり（`0x0fd25312…`・`0x489dc665…`・`0x3194e8e9…`・購入の 3〜4 秒後・他の候補行 0・どの購入にも未使用）、公開台帳（export）には出ていなかった。
- **影響**: spent_units は動かさない（予約・上限の合計は status を見ずに spent_units を足す: reserveSpend の day・chain_day・seller_day、候補 SQL の上限、spentToday。3 行は 11〜23 日前なので当日の上限にも入らない）。配備後、次の `index-settlements` が 3 行を settle_claimed へ、次の `verify-settlements` が settled へ（nonce が合えば）。export.csv（90 日）は 10,646 → 10,649 行、confirmed_units +61,000 単位。署名した試行の分母（PAID_ATTEMPT_STATUSES）は 10,221 → 10,224・settled 5,199 → 5,202。/accuracy の 7 日の L1 の数（1,781 試行・request_error 3）は変わらない（3 行とも 7 日より前）。
- **テスト**: `tests/late-settlement-orphan-request-error.pg.test.ts`（新）・`tests/settlement-verifier-late-link.pg.test.ts` に request_error の戻しを追加・`tests/cron-lease-fail-closed.pg.test.ts`（新）。修正を外すと 7 件・4 件が落ちることを確かめた（リースの警告の場面は初版で落ち、直した版で通る）。


## 2026-09-29 JST（8）— L2 の計器: 支払い付き応答を 256 KiB まで読む・読めない本文を不一致にしない・古い行の読み直し（監査 6 周目・ブランチ `fix/r6-l2-cap`・`fix/r6-decision` の上・未 push）

- **何を**: ①l1-runner が支払い付き応答の本文を読む上限を 16,000 バイトから 256 KiB（`L1_PAID_BODY_CAP_BYTES`・`read-capped` のまま）へ。超えた本文は L2 = `not_checked`・`raw_response_meta.l2.reason = body_over_cap`・`bodyTruncated: true`。全行に `bodyBytes`・`bodyCapBytes`。本文の読み取りが途中で落ちた 200 も `not_checked`（`body_read_error`）。支払い・予約・上限のコードは不変。②L2 の判定を `src/lib/observatory/l2-check.ts` へ分け（l1-runner は同じ関数を export）、`l2.reason` を記録: JSON の頭で始まって読めない本文は `not_checked`（`unparseable`）、JSON ですらない本文は mismatch（`not_json_body`）、欠けたキーは JSON として読めた本文からだけ作る。出力に必須キーも例のプロパティも無い宣言は本文に依らず `no_declaration`（以前は読めない本文で mismatch）。③判定（`seller-facts.ts`）: 印の無い古い mismatch を `legacyL2SchemaOf` で読み直す（先頭 500 文字 `bodyHead` を mismatch の行だけ読む）。本文が 500 文字未満なら今の規則で判定し直し、それより長い本文で欠けたキーが全部・記録なしなら `not_checked`（undeclared と同じ扱い）、一部だけ欠けた行は mismatch のまま。④新規則 2026-09-29.3 に文言を合わせた: /sellers（`SellersViews.tsx`・`DecisionAnswer.tsx`）、`vocabulary.ts`（l1_inconclusive・mismatch・no_declaration・not_checked）、MCP `check_resource_decision` の説明（dist 再ビルド）。「vet402 reads the first 16,000 bytes」の文（reason-codes・/docs/api・openapi・llms.txt・llms-full）を 256 KiB と古い行の読み直しに直した。`docs/claims.yaml` に not_checked の主張を登録。
- **なぜ（本番 SELECT のみ・2026-09-29）**: L2 = mismatch の 711 行のうち 660 行は本文の先頭が `{` で 500 文字を超え、うち 484 行は必須キーの宣言が無いのに mismatch（読めない本文でしか起きない）、89 行は「欠けた」キーが先頭 500 文字に見えていた。先頭には 232 資産・100 件の注文・画像の base64・1,227 件の論文などの長い一覧。711 行のうち 437 行は出力の宣言そのものが無かった。
- **影響（30 日の最新の配達で L2 = mismatch の出品を新しい読み方で読み直した実測）**: 欠けたキーありで BLOCK の 77 出品 → 70 が `not_checked`、7 が BLOCK のまま（一部だけ欠けた 4・本文が短く読めた 3）。unexplained（WARN）の 281 出品 → `no_declaration` 236・`not_checked` 45。判定全体の ALLOW/WARN/BLOCK は他の理由と合わせて決まるので、この数は L2 の分だけ。`l2_mismatch_unexplained` は「JSON でない本文・オブジェクトでない・Content-Type が JSON でない」の不一致に残る。facts の L2 状態は 3 値のまま（`not_checked` は従来どおり undeclared と表示）。
- **積み直し（main 341b3601 の上へ線形に）**: `fix/r6-pages` の /sellers の説明を規則 2026-09-29.3 に合わせた（`l1_never_delivered` は BLOCK を決めない・`l2_mismatch` は `l2_mismatch_unexplained` が付けば BLOCK を決めない・`COUNTING_NOTE` はお金が動いた行だけの非対称に）。判定のレビュー: `allow_without_l1` でも未確定の空の 2xx・払ったのに届かない・数えた失敗が答えを留めているときは `l1_waived_by_operator` を付けない。最後の配達と同時刻の行を「後」に数えないテスト。`/corrections` の「three or more … is the condition for a BLOCK」を過去形に。`public/llms.txt` は `fix/r6-decision` の 2 行だけを main の版に載せ直した（Freshness 節など main の変更を落とさない）。
- **独立レビュー BLOCK への対応（2026-09-29）**: ①最後まで読めて閉じていない JSON は売り手の不具合として mismatch（`reason: unparseable`・`missing: []`＝判定は `l2_mismatch_unexplained` の WARN）。古い行でも本文が 500 文字未満で全部そろっていれば同じ。②古い長い行を not_checked（`legacy_body_cut`）にするのは、記録した欠けたキーのどれかが保存した本文の頭の**最上位**に見える（切れた証拠がある）ときだけ。それ以外は mismatch のまま（api.agentsouk.dev: 必須キーが `output` の下にある本物の不一致は BLOCK のまま・テストで固定）。③本文の読み取りが時間切れ・切断のとき、1 バイト以上受け取っていれば not_checked（`body_timeout` / `body_read_error`）、0 バイトは従来どおり空。`payload_non_empty` は従来どおり false（「払ったのに届かない」の条件は変えない）。④上限の判定は受け取った生のバイト数（`readBodyCappedDetailed`）。⑤vocabulary・reason-codes・/docs/api・openapi・llms・MCP・/sellers の文をこの定義にそろえた。
- **判定の変化の見積もり（本番 SELECT のみ・30 日に署名した試行のある 5,079 出品・main 7991acfb と比較・レビュー役の est.mts）**: ALLOW 2,029 → 2,100・WARN 2,274 → 2,541・BLOCK 776 → 438。BLOCK→ALLOW 59（すべて切れた証拠のある古い行）、BLOCK→WARN 279（出力の宣言が無く閉じていない古い行の `l2_mismatch_unexplained`・お金が動いていない L1 など）、WARN→ALLOW 12（L1 の規則）。執行部の判断で、出力の宣言が無く JSON として閉じていない古い行（224 出品）は `no_declaration` に読み替えず WARN（元の本文の長さの記録が無く、切れたのか壊れていたのかを区別できないため、払う側に慎重に）。買い直しで新しい行が入れば今の規則で判定される。
- **残り（別担当）**: 支払い前の 402 の本文（l1-runner の `readBodyCapped(first, 16_000)`）は変えていない。/observatory の記録頁・export.csv の `l2_schema` は行の生の値のまま（読み直しは判定だけ）。`fix/r6-pages` の `DecisionAnswer.tsx` 書き換え（`blockCapable` の `l1_never_delivered`／`l2_mismatch`、`COUNTING_NOTE`）は 2026-09-29.3 に合っていないので、合流時にこのブランチの文に合わせること。

## 2026-09-29 JST（7）— 判定 API: 空の 2xx で決済が未確定の行を WARN に留める（規則 2026-09-29.3 への独立レビュー 警告 2・ブランチ `fix/r6-decision`・未 push）

- **何を（お金の判断・独立レビュー待ち）**: 新しい理由コード `l1_empty_2xx_settlement_unknown`（WARN）。支払い付き要求が空の 2xx で、決済がまだ結び付いていない行（レシートの無い 200・払う側の残高不足（payer_short）の期間の空の 200・売り手の名指した tx の照合待ち・`settle_claimed` の照合待ち）を「お金が動いたかどうか未確定」（`seller-facts.ts` の `settlement_unknown`）とし、失敗には数えないが、最後の配達より後に 1 行でもあれば WARN。`allow_without_l1` でも免除しない。遅延回収と照合で決済が確かめられれば（settled・確かめた tx の付いた settle_failed）`l1_paid_not_delivered` として数える（BLOCK はこの確定の後だけ）。最後の配達より前の行は数えない（結び付いても paid_not_delivered に数えないのと同じ）。反証された主張（`settle_claim_refuted`）・/sellers で売り手の側（確定）・分類が読めない行は従来どおり。表（`reason-codes.ts`）・openapi の `DecisionReasonCode`・/docs/api・llms.txt・llms-full に同じ説明。`seller-facts.ts` の除外のコメントを 2026-09-29.3 の流れに合わせて書き直した。規則の版は未出荷の `2026-09-29.3` のまま。
- **なぜ**: 2026-09-29.3 はお金が動いていない失敗を /sellers の売り手の側（確定）の行だけ数えるので、空の 2xx・レシートなしの行（/sellers: not sorted: no charge）と payer_short の空の 200（/sellers: vet402 の側）が `l1_not_counted_unproven` / `vet402_side` で落ち、以前の独立レビューが入れた「空の 200 で抜け道を作らない」守りが、遅延回収で決済が結び付くまで効かなかった（配達の後に続けば ALLOW、`allow_without_l1` ならこの行だけでも ALLOW）。
- **影響（本番 SELECT のみ・2026-09-29）**: 30 日の窓で、署名した 2xx のうち中身の記録が true でなく決済が確定していない行は 0 件（空の 2xx は settled の 2 行だけで、こちらは従来どおり支払い済み・未配達）。新しいコードに当たる出品は 0 件、判定の変化も 0 件。テスト: `tests/decision-empty-2xx-settlement-unknown.test.ts`（修正を外すと 7 件中 5 件が落ちることを確認）と DB 経路（readRecordSides を通す）1 件。

## 2026-09-29 JST（6）— 判定 API: お金が動いていない失敗で BLOCK にしない・score は既定で返さない・理由コードの表（監査 6 周目・ブランチ `fix/r6-decision`・未 push）

- **何を（お金の判断・独立レビュー待ち）**: 判定規則を `2026-09-29.3` に上げた。①L1 で BLOCK の根拠は「お金が動いた（settled、または照合で確かめた tx の付いた settle_failed）のに届かなかった」行が最後の配達より後に 2 回以上（`l1_paid_not_delivered`）だけ。旧来の「数えた失敗 3 回・配達 0 → BLOCK」を消し、`l1_never_delivered` は WARN。②お金が動いていない失敗は、/sellers（記録頁と同じ `readRecordSides` → `classifySellerRow`）が売り手の側（確定・別の UTC 日に 2 回以上）に置いた行だけ数える（WARN まで）。vet402 に落ち度が無いと示せない行は `l1_not_counted_unproven`、1 日だけの行は `l1_not_counted_unconfirmed` で数えない。分類が読めなければ数える側（WARN まで）。お金が動いた行の扱いは変えない。③`l2_mismatch` で欠けたキーの記録が無いものは `l2_mismatch_unexplained`・WARN。L2 の evidence に `mismatch_kind`（missing_keys / unexplained）と `content_type`。④応答の `score` は既定で外し、`?include_score=1` のときだけ返す（`superseded_by: "recommendation"`・`note`）。0/1 以外は 400 `invalid_include_score`。⑤`/docs/api#verdicts` を判定の説明と理由コードの表（`#reason-codes`・コード／判定／意味／払う側／売り手が直せるか）に置き換え、旧スコア帯は `#score-bands`。表の正典は `src/lib/decision/reason-codes.ts`、openapi の `DecisionReasonCode` とテストで一致を固定。⑥/docs/api 冒頭の「Auth: Bearer API key」を「decision と resolve は鍵不要」に、Quickstart #1 に Try it（resolve・decision）。openapi・llms.txt・llms-full も同じ内容に。
- **なぜ**: 監査 6 周目（重要度 高）。weather.cyberwarex.com/forecast は /sellers で 3 行とも not sorted: vet402 unproven なのに BLOCK（お金の動いていない 502 ×3）。同じ応答に recommendation と `score.recommendation` が並び BLOCK と ALLOW で食い違って読めた。/docs/api#verdicts が旧スコア帯の説明だった。x402.twit.sh/users/following は `missing_keys: []` で BLOCK。
- **影響（本番 SELECT のみ・30 日に署名した試行のある 5,077 出品を旧規則と新規則で判定）**: ALLOW 2,004 → 2,038・WARN 2,291 → 2,528・BLOCK 782 → 511。規則による変化は BLOCK → WARN 271（L2 の unexplained 265・お金の動いていない L1 6）と WARN → ALLOW 12（配達の後のお金の動いていない unproven の失敗を数えなくなった）。残り WARN → ALLOW 22 は 2 回の実行の間に照合で settled に確定したデータの動き。例: weather.cyberwarex.com BLOCK → WARN（`l1_inconclusive`・`l1_not_counted_unproven`）、cnvrt.ing BLOCK のまま（`l1_paid_not_delivered`）、twit.sh BLOCK → WARN（`l2_mismatch_unexplained`・content_type application/json）。
- **SDK・MCP の score 依存（調査）**: SDK の `payOrRefuse` は判定の `recommendation`・`reason_codes`・`degraded`（`scoreQualityDefect` は応答の最上位を読む）だけで、`decision.score` を読まない。MCP の `pay_if_trusted`・`check_resource_decision` も本文を透過するだけ（型に `score` があるだけ）。だから外した。パリティテストの SDK・MCP 型に `mismatch_kind`・`content_type` の例外を置いた（凍結明けに型へ足す）。
- **見つけたこと（別担当）**: l1-runner は支払い付き応答の先頭 16,000 バイトしか読まない（`readBodyCapped(paid, 16_000)`）。本番の最新配達が L2 mismatch の出品で、欠けたキーの記録なし 269 件の本文の先頭 500 文字はすべて JSON の形、欠けたキーありの 77 件中 73 件は宣言の必須キーが全部欠け（切れた JSON が読めずに全部欠けに見えている疑い）。runner で本文の切り詰めを記録すれば、判定が切り詰めと本当の不一致を分けられる。/sellers の文（`DecisionAnswer.tsx`・`SellersViews.tsx`「counts the rest」）、`src/lib/observatory/vocabulary.ts` の l1_inconclusive の説明、MCP の `index.ts` の `l1_never_delivered` の説明は新規則に合わせた書き直しが要る（今回の担当範囲の外）。

## 2026-09-29 JST（6）— 払った後の台帳の書き込みが落ちる件（バイナリの本文）と、census を 10/6 までに一巡させる枠（ブランチ `fix/r6-ledger-census`・未 push）

- **何を（お金のコード・独立レビュー待ち）**: ①`l1-runner.ts`: 支払い付き要求の結果の行（`raw_response_meta`・`raw_settlement`・`tx_hash`）と、無償の要求の行（`record`）の売り手由来の文字列を `pgSafeJson` / `pgSafeText` に通す（U+0000 を落とし、孤立サロゲートを U+FFFD に）。結果の UPDATE が未知の理由で落ちても、売り手の本文・受領証の中身を外した小さな行で書き直す（status・売り手が名指した tx・HTTP status・`outcomeWriteFailed.cause` に SQLSTATE）。それも落ちたら従来どおり `resolveReservationAsFailed`（settle_failed・spent_units と auth_nonce は残る）で、`raw_response_meta.cause` に原因（SQLSTATE と本文）を残す——従来は drizzle の包みの先頭 300 文字だけで、原因は params の途中で切れていた ②`recover-late.ts` のチェーン直読みの並び: `threw_after_reservation`・`outcomeWriteFailed` の行を 2xx と同じ先頭の群へ。HTTP の無い行を「2xx でない」群の最後尾（数千行の古い残りの後ろ）に沈めない ③census の枠: `OBSERVATORY_L1_CENSUS_FIRST_PURCHASE_QUOTA`（census の初回購入にだけ掛ける初回購入の日次枠。未設定＝120 のまま・広げるだけ・上限 500。数え方は同じ当日の初回購入の総数で、census でない初回購入は 120 で止まる。締めるのは `reserveSpend` の同じ 1 文——入力 `firstPurchaseQuota` を 1 つ足しただけ）と `OBSERVATORY_L1_CENSUS_MIN_PER_RUN`（CENSUS_PER_RUN 40 のうち census に先に取る件数。未設定＝0＝従来どおり。census が足りなければ余りは retest へ。並びは census の最低枠 → retest → census の残り）④census / retest の候補は、日次 $25 の否認で `budget_denied` の行を書かない（書くとホストに行ができ、census は一巡済み・retest は対象外と読んで二度と選ばなかった）。**この④は新しい env に関係なく、census / retest の候補（`OBSERVATORY_L1_CENSUS=on` の日）すべてに効く。** 同じホストへ無償の要求を出し直さないよう、バッチ開始時点で日次の残りが無い日は census / retest の候補の取得そのものを飛ばし、残りより高い候補も入れない（金の関門は変えない）⑤独立レビュー（SHIP・指摘の反映）: 小さな行でも受領証は object のまま（success は元の値・tx・network・payer・無害化した errorReason）、L2 の証拠（`l2`）と本文の記録も残す（W1: null にすると /sellers が「no PAYMENT-RESPONSE recorded」と誤って出す）。無害化した行には `raw_response_meta.pgSanitized`（変えた列の名前）の印。`resolveReservationAsFailed` は `status = 'in_flight'` の行だけを書く（決着済みの行を上書きしない）。孤児の掃除（`sweepOrphanedInFlight`）は auth_nonce のある行を `request_error` ではなく `settle_failed` にする（有料の要求の直前に nonce を書くので資格情報は届いたかもしれない——遅延回収の対象に残す。reason = orphaned_in_flight・credentialSent = true で区別できる。売り手の分母に入る代わりに、払ったかもしれない金を台帳から見失わない方を取った）。nonce の無い行は従来どおり request_error で予約を解放。
- **なぜ**: 2026-09-29 06:00 UTC の Base で、チェーン上は払っている（公開 RPC で確認: 0.01 `0xd3f7f1e7…424a`・0.50 `0xf080c073…93e3`・0.06 `0x0d9b7f3e…d19f`）のに台帳は settle_failed / delivered_no_receipt・tx なし。0.50（`cloud.trycorpus.ai/v1/spot/export/events`・gzip TSV）は結果の UPDATE が落ちた行で、原因は bodyHead の U+0000（gzip の 4 バイト目は 0x00）を jsonb が受け付けないこと（22P05）。同じ形は 09-21 から 6 行（音声・スクリーンショット・画像の出品だけ）。09-29 の売り手ごとの上限・log-safe の変更とは無関係。census は retest が毎回 35〜40 件を先に取り、6 回とも 0 件だった。
- **影響**: 既定（env 未設定）では census / retest の配分・初回購入の枠は従来と同じ。1 件 $1・日次 $25・チェーン別・受取先／ホスト別の上限・原子的予約は変えていない（テストで census にも効くことを固定）。台帳の語彙・公開面は不変。`raw_response_meta` に `outcomeWriteFailed`・`cause` が増えうる。本番の 3 行は遅延回収（`/api/cron/index-settlements` の索引の突合）で紐付く見込み（3 つの受取先はどれも索引の対象・同額の競合行なし）。**独立レビューの SHIP の後に push すること**。

## 2026-09-29 JST（7）— 監査 6 周目の独立レビューの指摘: C2 は鍵の持ち主で数える・トンネルはサフィックスで 1 枠（ブランチ `fix/r6-security-followup`・`fix/r6-security` の上・未 push）

- **何を（お金のコード・独立レビュー待ち）**: ①`registered-domain.ts`: トンネル・動的 DNS（trycloudflare.com・ngrok 系・loca.lt・lhr.life・localhost.run・sslip.io・nip.io・duckdns.org・ts.net・serveo.net）を公開サフィックスの表から外し、`POOLED_SUFFIXES` としてサフィックスごとに 1 枠にまとめる（x.trycloudflare.com も y.trycloudflare.com も `trycloudflare.com` の $3）。読み込み時に「表に無い・2 段」を検査。`reserveSpend` と候補 SQL の本文は不変（同じ表から作る CASE の枝が減るだけ）。JS の末尾のドットは何個でも落とす（SQL の `rtrim` と同じ）。
- **何を（その他）**: ②C2（問い合わせ多）の「別々の呼び手」を鍵 id から**鍵の持ち主**（`api_keys.user_id`・無ければ鍵 id そのもの＝`ensureOwnerUserId` と同じ規則）に変える。`verifyApiKey` が同じ 1 行の SELECT で `ownerId` を返し、`authenticateRequest` → `AuthorizedContext.ownerId` → `/decision` の `lookupCallerMaterial({ apiKeyId, ownerId })`（材料 `owner:<持ち主>`）。持ち主の分からない鍵は数えない。HMAC の先頭は `k2:` で、coverage は `k2:` だけを数える（鍵 id で数えた `k1:` の行は 7 日の窓にあっても数えない）。
- **なぜ**: 独立レビュー（中×2）。1 人が鍵を `MAX_KEYS_PER_OWNER`=10 本持てるので、3 本発行して 2 日問い合わせれば C2 に届いた。トンネル系は無料で名前をいくらでも作れ、1 つ下を別の持ち主に数えると $3 の枠を何枠でも取れた。
- **影響（本番 SELECT のみ）**: 直近 30 日、まとめる 14 サフィックスへの 1 日の支出は最大 $1.20（trycloudflare.com・09-02）で、$3 に届いた日は 0。管理リポの `scripts/vet402_l1_canary.py` は export.csv に `&_=<時刻>` を付けており、`fix/r6-security` の配備後は 400 `invalid_query` になる（こちらのリポではないので未修正・執行部へ報告済み）。
- **順序**: DDL なし。`fix/r6-security` の後に rebase。**お金のコード（`registered-domain.ts`）は独立レビューの SHIP の後に push すること**。

## 2026-09-29 JST（6）— 登録ドメイン単位の日次上限・C2 昇格は鍵ありだけ・CSV injection・export の負荷・カーソル・IPv6 の枠（監査 6 周目・攻撃者の立場・ブランチ `fix/r6-security`・未 push）

- **何を（お金のコード・独立レビュー待ち）**: ①`reserveSpend`（署名前の原子的な予約）の**同じ 1 文**に、登録ドメイン（eTLD+1）ごとの当日の支出を足し、`DOMAIN_DAILY_CAP_USD`（既定 $3・`L1_DOMAIN_DAILY_CAP_USD`・0〜25）を超える予約はしない。受取先・ホストの $2 は並べてそのまま（どれか 1 つで断る・断った出品に行を書かない）。候補 SQL も当日上限に届いた登録ドメインを外し（本番の EXPLAIN で 25ms）、バッチ内でも断った登録ドメインの残りは 402 も取りに行かない（`sellerCap.scope` に `domain`）。登録ドメインは新しい `registered-domain.ts`: 公開サフィックスリストの実装は依存に無い（tldts は jsdom 経由の dev 依存だけ）ので、本番のカタログに実在する共有ドメイン（workers.dev・vercel.app・up.railway.app・onrender.com・`*.run.app`・trycloudflare.com・fly.dev・ts.net・`*.azurecontainerapps.io`・`execute-api.*.amazonaws.com` ほか）と 2 段の国別ドメイン（co.uk 等）を定数で持ち、1 つ下を持ち主とする。表に無い共有ドメインは 2 段で数える＝締まる側。JS（`registeredDomainOf`）と SQL（`registeredDomainSql`）は同じ表から作り、テストで一致を確かめる。
- **何を（その他）**: ②C2（問い合わせ多）は**鍵ありの呼び手だけ**で数え、昇格は「直近 7 日に別々の鍵 3 以上 かつ 別々の日 2 以上」（以前は呼び手×日の行 5）。鍵なしの問い合わせは `decision_lookups` にも数えない。鍵の呼び手の HMAC は日をまたいで同じ値（先頭 `k1:`）、IP の材料は今も日ごと。`Sec-Fetch-Site: cross-site` と vet402.com の `/sellers` からの Referer は鍵ありでも数えない（判定の規則は不変・`lookup-caller.ts` と `coverage.ts` の条件だけ）③`csvCell` が `=` `+` `-` `@`・タブ・CR で始まる文字列に `'` を付ける（数と 10 進の数の形の文字列は付けない）。購入台帳の export.csv も共通の `csvCell` を使う。カタログの取り込みで http(s) の URL として読めない resource を捨てる（`isImportableResourceUrl`）④export 3 本: 知らないクエリ・重複は 400 `invalid_query`、`days` は 10 進の整数だけ（範囲外・先頭 0 は正規の値へ 308）。DB を読むのは 3 本全体で同時に 1 本（`ip_rate_limits` の 1 行を 60 秒期限の貸し出しに使う・自分の貸し出しだけ返す・埋まっていれば 503 `export_busy` と Retry-After 5）⑤corrections のカーソルの時刻を往復で検査（`2026-02-30`・`24:00` 等は 400、以前は 503）⑥`consumeIpRateLimit` / `refundIpRateLimit` が鍵の IP 部分を `ipCounterKey` で丸める（IPv6 は /64、IPv4 射影は IPv4）。openapi（export の 3 本・enum に `export_busy`）と `.env.example` を更新。
- **なぜ**: 2026-09-29 の監査 6 周目（攻撃者の立場）。受取先・ホストの $2 はサブドメインと payTo を分ければ回避できた。呼び手×日の重複除去でも 1 つの IP から 5 日で C2 に届き、別サイトの `<img>` で閲覧者の IP を呼び手にできた。`?cb=<乱数>` で CDN を迂回し毎回 2.6 秒・5MB。
- **影響（本番 SELECT のみ）**: 直近 30 日の支出で、登録ドメイン×日 5,092 組のうち $3 を超えた組は 0（最大 $2.70・$2 超 5 組）。1 日の中で 2 ホスト以上に払った登録ドメイン×日は 259 組。掲載中で https・pay_to ありのホスト 2,067 を登録ドメインで数えると 1,345。census を 1 ホスト 1 件で回すと $3 を超える登録ドメインは lonestaroracle.xyz（67 ホスト・$5.46）の 1 つだけで、2 日に分かれる。mpp.tempo.xyz の出品は tempo.xyz 1 つとして数える。今 C2 に問い合わせで入っている 7 出品は、鍵ありの問い合わせが無ければ 7 日以内に C1 へ戻る。既存の resource で URL として読めないものは 0 件（34,840 件中）。
- **順序**: DDL なし。**お金のコード（`l1-runner.ts` の reserveSpend・候補 SQL・`budget.ts`・`registered-domain.ts`）は独立レビューの SHIP の後に push すること**。


## 2026-09-29 JST（6）— 判定の説明文を理由コード別に・receipt の語・L0 が pass でない記録頁の noindex・例示ドメインの入力・次に買う目安・/sellers の絞り込み（敵対的監査 6 周目・ブランチ `fix/r6-pages`・未 push）

- **何を**: ①売り手頁の「Decision API now」を各カードの先頭近く（結果の表の直下）へ。答えを決めた否定のコードを先に並べ、コードごとの 1 文（l0_fail＝支払い前の 402 の確認に 2 回続けて失敗・l1_stale＝最後の配達が N 日前・l2_mismatch＝欠けたキー等）。「頁が not sorted に置く試行も数える」の文は l1_never_delivered / l1_paid_not_delivered / l1_latest_failed が答えを決め、頁が売り手の側に置いていないときだけ。リンクは `/docs/api#reason-codes`（別担当が作る節）。②記録頁・/observatory・L1 の比の title の「settled with a receipt」を「settled on-chain」に、列名 Receipt (tx) → On-chain tx、凡例 [receipts N] → [settled on-chain N]。receipt は売り手の PAYMENT-RESPONSE の意味だけ。③記録頁は最新の公開 L0 判定が pass でなければ noindex（`recordPageNoindex`）。sitemap は元から最新プローブ pass だけ（テストで固定）。④決済が成立していない行の見出しを「Recorded (L1 attempt; vet402 signed a payment, not settled on-chain)」、「has not bought this listing again」を削除、「The 402 terms vet402 signed: vet402 signed:」の重複を解消（`observed402Line` の先頭語を削った）。⑤宣言の入力（スキーマの input・raw_accepts の input・URL のクエリ）の値の全体が例示用ドメイン（example.com/.org/.net・*.example）の出品の失敗は、公開頁の層（`sellerCandidateClass`）で not sorted（新しい種類 `example_input`）。⑥方法論に Base の支払元を短い形で（0x6777…3986＝2026-08-14〜09-04、0xc9c7…1670＝09-04〜・`src/lib/sellers/payers.ts`）。⑦各出品に「After a fix」: 次に掃引が買える日（窓 6/30/1 日・冷却・最新 L0・path parameter / http は買わない。計算できなければ書かない・`src/lib/sellers/next-buy.ts`）と通知・異議の導線。⑧`/sellers?side=seller|vet402|unsorted|delivered` の絞り込み。
- **なぜ**: 2026-09-29 の監査 6 周目（名指しされた売り手の弁護士）。keyring-agent…/swap-token（BLOCK・l0_fail）と agentdata…/crypto/scan（WARN・l1_stale）に当てはまらない定型文が出ていた。win.oneshotagent…/enrich/email は索引で見つけた tx の行なのに「settled with a receipt」。個人名入りサブドメインの L0 fail の記録頁が index されうる（弁護士の条件 2）。
- **影響**: 判定のコード（`src/lib/decision/**`）・`classifyRow`・l1-runner・L0 プローブは不変。`next-buy.ts` の定数は l1-runner の写しで、`tests/sellers-r6.test.ts` が値と冷却の status の並びの一致を固定する。本番（2026-09-29・読み取り専用の接続）: Base の出品の最新行 4,378 件中、例示ドメインの入力は 14 件、seller の側から動く行は 0（今は seller の側が 0 件）。一覧の読み取りは example_input を DISTINCT ON の外で当てる（中で当てると 38 ms → 745 ms）。追加の DB 列・マイグレーションなし。

## 2026-09-29 JST（6・L0）— 旧規則の公開 L0 fail を今の計器で測り直す（cron C1 の最優先・一度きりのスクリプト・訂正ログ）（監査 6 周目・ブランチ `fix/r6-l0`・未 push）

- **何を**: 新規 `src/lib/observatory/l0-rule-change.ts`: 見出しの fail（新しい 2 行がどちらも fail）が 09-29 の変更前の規則の行に乗っている出品を見分ける（JS と SQL の同じ表: 未払い POST の 400/422 を no_402 とした行〈meta に bodyBytes 無し〉・比べた値〈meta.declared〉の無い price/metadata_mismatch・4,000 バイトで切った疑いの accepts_invalid）。`coverage.ts` の `l0OrderBy('c1')` はそれを最優先（1 ホスト 1 回 25 件まで・ホストを交互に）、`probe-runner.ts` はどの階層でもそれを測り直して公開判定が変われば**プローブ行と訂正ログを 1 文で**書く（`updateWithCorrection`・reason `reverify`・after.trigger `rule_change_reprobe`・meta.trigger/reprobeBy/supersedes）。summary に `ruleChangeReprobed`・`ruleChangeCorrected`。一度きりの `scripts/reprobe-legacy-l0-fails.ts`（`npx tsx scripts/reprobe-legacy-l0-fails.ts`・既定 dry-run・`--apply`・登録ドメインごとに同時 1 件・開始間隔 1 秒以上・`--limit` 既定 3,000・`--max-minutes` 既定 30・最新プローブが 6 時間以内の出品は飛ばす・Ctrl-C で止める・再実行＝続き）。方法論 §2 に節（`#l0-rule-change`）、訂正ログの reverify の説明に 1 文。
- **なぜ**: 監査 6 周目（名指しされた売り手の弁護士）: 記録頁は各行に「今の規則では fail でない」と書き、見出しは次のプローブまで fail。記録済みの行の再分類（案 a）は採らない——旧い行は今の規則が見るもの（400 に支払いの challenge が載っていたか・本文の長さ・比べた値）を持たず、再分類を公開判定に入れると判断 API と export の定義が別の答えを出す。
- **影響（本番 SELECT・2026-09-29 15:30 JST）**: 公開 fail 2,637（掲載中）のうち旧規則の行に乗るもの **2,424**（post_400_422_no_402 216・mismatch_values_unrecorded 2,189・accepts_invalid_body_cut 20、重複あり）。掲載終了は 1,542（対象外）。149 ドメイン、最大は halowerk.com 913・rallylive.ca 820 → スクリプト 1 回の見積もり約 16〜18 分。cron の C1 は 1 回あたり約 900 件をこの組で消費する（日次枠 3,000 は不変）。試し打ち 7 件（書き込みなし）: POST 400 の 3 件 → pass 2・request_shape 1、不一致 2 件 → pass 1・price_mismatch（値つき）1、accepts 切れ 2 件 → pass 2。
- **本番の順序**: このブランチの配備 → `npx tsx scripts/reprobe-legacy-l0-fails.ts`（dry-run で件数確認）→ `--apply`。今の規則でまた fail の出品は 2 行目が旧規則の行のまま残る（`still_resting_on_a_legacy_row`）ので、6 時間以上あけてもう一度流すか、C1 が拾う。

## 2026-09-29 JST（6）— 同じ数・同じ語を面の間で揃える（監査 6 周目・整合性の監査人・中・低・ブランチ `fix/r6-consistency`・未 push）

- **何を**: ①% の丸めを `src/lib/util/pct.ts`（`pct1` / `formatPct1`）1 か所に。/observatory の判定バーは丸めの残りを最大の段へ寄せていて pass 61.1%、/state は 61.0%（21,268/34,840）だった。バーも各段を独立に丸める（描画幅は丸める前の比で合計 100）。/state・トップ・/accuracy・reader・coverage-report も同じ関数。②/accuracy の「7 days to <日付> (UTC)」を「past 168 hours to <YYYY-MM-DD HH:MM> UTC」に（SQL は `now() - interval '7 days'` のまま）。③llms.txt の Freshness 節を面ごとの最大の古さの表に（`src/lib/observatory/freshness.ts` が正典。s-maxage＋stale-while-revalidate: state・decisions・l0/sellers export 45 分、accuracy・purchases 30 分、export.csv・history・anchors・backtest・concentration 3 時間、census 20 分、鍵なし object 読み 6 分、HTML の集計と判定 API 5 分、llms 1 時間）。llms-full.txt にも同じ行の Freshness 節。「cached up to 15 minutes」（l0/sellers export）と census の「cached 5 min」を直した。④held の語を分けた: /state は「held（vet402's hold）＝ledger の `held_reason` がある行」と「Awaiting on-chain verification（`settle_claimed`・`held_reason` は空）」。llms.txt は判定の `l1_not_counted_held` が両方を数えることと、export の `held_reason` が照合待ちで空であることを書いた（コード名・計算は不変）。⑤/impact は「signed attempts with a final status」、/state は「attempts counted in the delivery rate」（分母の件数も併記）。⑥/corrections の「12:51 JST」を「03:51 UTC」に。⑦anchors の日境界を `utcDayStartOf(day)`、coverage の 7 日前を `to_char(UTC_TODAY - 7, 'YYYY-MM-DD')`（`UTC_DAY_MINUS_7`）に。history の窓（metrics-rollup）はもとから UTC 明示。
- **なぜ**: 2026-09-29 監査 6 周目（整合性の監査人）の中・低 7 件。同じ数が頁ごとに違って見える、窓や鮮度の語が計算と合わない、同じ語が別の集合を指す。
- **影響**: 計算の定義は不変。anchors・coverage は本番（TimeZone=GMT）で旧い式と同じ行・同じ日を返すことを `tests/audit-r6-consistency.pg.test.ts` が固定（Asia/Tokyo 等でも同じ結果・旧い式はずれる＝計器の確認）。`canonicalDayPayload` をテスト用に export。`shareSegments` の `pct` は合計が 99.9〜100.1 になりうる（`widthPct` の合計は 100 のまま）。`tests/llms-txt-current.test.ts` の Freshness の検査は新しい行の形に合わせた。/docs/api の「cached up to 15 minutes」2 か所と、/decisions の「final outcome」（どちらも別担当の面）は残っている。


## 2026-09-29 JST（5）— 売り手頁と判定 API の食い違いの見せ方・記録頁の noindex・売り手の名指した tx の期限（敵対的監査 5 周目・ブランチ `fix/r5-seller-pages`・未 push）

- **何を**: ①売り手頁の「Nothing is counted against the seller」を「This page does not count it as the seller's fault」に弱め、出品ごとに判定 API（鍵なし `GET /api/v1/resources/{id}/decision?role=payer`）の今の答え（ALLOW/WARN/BLOCK と主な理由コード）を出す。閲覧者のブラウザが公開 API を呼ぶ（頁の先頭 2 件は自動（同じ IP の鍵なし利用者の枠を食わない）・残りはボタン・同じタブで 5 分使い回す）。WARN/BLOCK で頁が売り手の側に置いていない出品には「判定は払う側に慎重で数え方が違う」旨の 1 文と `/docs/api#verdicts` へのリンク ②届かなかった L1 の購入行を 1 つでも持つ記録頁（`/observatory/e/*`）は noindex、`sitemap-observatory.xml` からも外す（読めなければ 503） ③売り手頁の冒頭の要約は「売り手について言える直近の結果」が主、最新の試行の数は補足。見出しは「as of」から「latest attempt」へ、読み出した時刻は別の行 ④照合器（`settlement-verifier.ts`）: 売り手が名指した tx が購入から 7 日（`SELLER_NAMED_TX_NOT_FOUND_AFTER_DAYS`）たっても `tx_not_found` の行と、受領証の tx がハッシュの形でない `settle_claimed_unverifiable` の行を、Base / Arc に限り「別々の UTC 日に 3 回以上 tx_not_found（日付は raw_response_meta.txNotFound）・USDC の authorizationState(payer, nonce) が false・確定直前の読み直しも tx_not_found」の全部が揃ったときだけ `settle_claim_refuted`・理由 `seller_named_tx_not_found: …checked through <日付>` で確定（独立レビュー BLOCK の修正: tx_not_found はレシートが無いと RPC が答えたとき〈viem の TransactionReceiptNotFoundError〉だけで、429・タイムアウトは rpc_unavailable。Tempo も同じ。Solana・XRPL・Tempo は期限の対象外。`updateWithCorrection` で訂正ログと同じ文・Registry へは書かない）。遅延回収の tx と success:false の申告は、期限を過ぎても tx_not_found のまま deferred ⑤tx の無い行は「signed」「attempted」（paid・bought は settled だけ）。応答が無かった行に「PAYMENT-RESPONSE: success not stated」を出さない（vet402 自身の打ち切りの記録だった）。
- **なぜ**: 2026-09-29 の敵対的監査 5 周目（名指しされた売り手の弁護士）。頁が「not sorted」の出品を判定 API が BLOCK/WARN にしていて矛盾に見えた。記録頁は index・sitemap 約 14,300 件で、売り手頁と同じ語で L1 の失敗が載っていた。api.wines.bet の tx は 09-12 から 17 日照合待ち（Base の公開 RPC で 2 件とも receipt null を確認）。
- **影響**: 判定のコード（`src/lib/decision/**`）は不変（`classifyRow` に種類 `claim_not_found` が増えるが側は seller のまま）。本番の数（2026-09-29 SELECT）: sitemap の記録頁 14,319 から 11,368 へ（2,951 を除外）、noindex になる記録頁は 4,093 出品。配備後、ccs-seller の 1 行は最初の照合で（認可が未使用と読めれば）、api.wines.bet の 2 行は別の日に 3 回見つからなかった後に確定し、判定 API の答えも変わる（照合待ちでなくなる）。`/sellers` のキャッシュ鍵は v3。**台帳のコード（照合器の期限）は独立レビューの SHIP の後に push すること**。

## 2026-09-29 JST（5）— 数え直せる公開データ（監査 5 周目・データ記者の立場・ブランチ `fix/r5-repro`・未 push）

- **何を**: ①`/api/v1/observatory/corrections` に `(created_at, id)` のカーソルの頁送り（`?cursor=`・1 頁 500 のまま・`page.nextCursor`）、`?reason=`、フィルタに合う総数 `total` と `totalDefinition`。/corrections に見出しの 2 つの数の定義と数え直し方。②新しい公開 export 2 本: `/api/v1/sellers/export.csv`（Base の掲載中の出品 1 行・/sellers と同じ `classifySellerRow` で振った `outcome`・`fix_mode`・`side_label`・`confirmed_seller`・最新行の事実と `purchase_id`。noindex）と `/api/v1/observatory/l0/export.csv`（記録上の全出品 1 行・`published_verdict`・`listed`・`last_probed_at`・`network_class`）。どちらも `x-vet402-retrieved-at` と列の定義ヘッダ。③`export.csv` の末尾に `purchase_id`（訂正ログの `subject_id` と結ぶ）。④訂正ログの各行に読み出し時の派生語 `settlement_path`（保存値は不変）。⑤L0 のチェーン別表は「mainnet と分かっている id」だけ（`isMainnet`）。Celo Sepolia ほか EVM テストネットに名前を付けた。外した分は state API の `byChainTestnetEndpoints`・`byChainUnclassified`。⑥state API に `l1Rates`（delivered を試行・保留を除く・最終の結果の 3 つの分母で）と `l1.awaitingReread`・1 日超・7 日超・一番古い試行。/observatory/state の Delivered 行に率を並べ、照合待ちの行を追加。/impact の表を「Latest settled transactions」にし「Named by」列（売り手のレシート／vet402 の索引）。⑦llms.txt の「通常 1 日以内に settled」を、照合待ちが長い行があることと件数の読み先に。
- **なぜ**: 2026-09-29 監査 5 周目（データ記者）。/corrections の 4,617 件を API から数え直せなかった（最新 500 件だけ）、/sellers と L0 の件数の元データが export に無い、訂正ログと export の行を結べない、Celo Sepolia が mainnet 表に入っていた、delivered 45.2% の分母に保留 4,949 件が入っていた、照合待ち 2 行（api.wines.bet・09-12）が 17 日。
- **影響**: 監査の 4 件（c4d4b20f・43bd55ed・ac4903fc・d6e480f5）が export で `settlement_source=seller_claim` なのは**定義どおり**（本番 SELECT で確認: `raw_response_meta.namedTxPromotion` があり `lateSettlement` が無い。売り手が PAYMENT-RESPONSE で名指した tx を、success が true でないまま照合へ回した行＝`promoteNamedTx`）。訂正ログでは vet402 の索引の紐付けと同じ形に見えていたので、`settlement_path=seller_named_tx_promoted` で分けた。本番の settlement_backfill 4,617 行の内訳は verified_settled 4,147・vet402_index_link 464・seller_named_tx_promoted 4・claim_refuted 2・other 0。台帳の値は何も変えていない。CorrectionRow に `settlement_path`、CorrectionsResponse に `total`・`page`・`totalDefinition` が増える（openapi 更新済み）。L0 のチェーン別表から `eip155:11142220` が外れ、Celo・Optimism・Avalanche の id は名前で出る。/observatory/state の統計キャッシュが旧い形の間は照合待ちを 0 に倒す。

## 2026-09-29 JST（5）— 1 人の売り手が取れる額に日次上限・判定に払った条件・http と受取先不明の出品は買わない（監査 5 周目・支払いを狙う攻撃者の立場・ブランチ `fix/r5-spend-caps`・未 push）

- **何を（お金のコード・独立レビュー待ち）**: ①`reserveSpend`（署名前の原子的な予約）の**同じ 1 文**で、受取先（payTo・0x は小文字）ごと・ホスト（ポート無視・小文字＝census の売り手の単位）ごとの当日の支出を数え、`SELLER_DAILY_CAP_USD`（既定 $2・`L1_SELLER_DAILY_CAP_USD`・0〜25）を超える予約はしない。断った出品には行を書かない（翌 UTC 日にまた候補）。候補 SQL は当日もう上限に届いた受取先・ホストを外し（相関しないサブクエリ・本番の EXPLAIN で 24ms）、バッチ内でも断った売り手の残りは 402 も取りに行かない。summary に `sellerCapped`（公開口の summary には出さない）②L1 は **https の出品で、カタログが pay_to を宣言している行だけ**買う（候補 SQL と purchaseOne の `isL1PurchasableListing` の二重）。`safe-fetch` に `httpsOnly`（最初の要求と転送先の各ホップ）を足し、L1 の無償の要求と支払い付きの要求の両方に渡す③Arc・XRPL の別チェーンの accept の上限を宣言額の 3 倍 → **宣言額そのもの**（`x402-payer.ts`・`xrpl402-payer.ts`）④停止フラグの表が無いと止める側（`kill-switch.ts` の schema_missing → halted）。
- **何を（その他）**: ⑤/decision の問い合わせ数を「呼び手（鍵 id・鍵なしは IP、IPv6 は /64）× endpoint × UTC 日」で 1 回に数える。新しい表 `decision_lookup_callers`（呼び手は日ごとの HMAC・API_KEY_PEPPER から HKDF・8 日で purge）に ON CONFLICT DO NOTHING で入れ、入ったときだけ `decision_lookups.n` を足す（単一文）。昇格の読み手（coverage.ts）は変えない⑥判定の応答（role=payer）に `verified_terms`（最後に配達を確かめた購入の pay_to・asset・amount（6 桁の基本単位）・network・scheme・protocol・verified_at・purchase_id。無ければ null）を追加。/docs/api・openapi・llms.txt・llms-full に「402 の payTo・asset・network・scheme が違う、または額が高ければ払わない」を明記⑦凍結外の src の `console.*` 直呼びを log-safe（`logServerErrorSafe`・新設の `logServerWarnSafe`・`logServerInfoSafe`）へ。`tests/log-safe.test.ts` が `console.*` の直呼びも走査する（例外は /docs/api のコード見本 4 件だけ・件数で固定）。
- **なぜ**: 監査 5 周目（重要度・高）: 同じ payTo で $1 の出品を多数載せ、鍵なしの判定 API を各出品に 5 回叩くと「問い合わせ多」で最優先枠に入り、payTo・ホスト単位の上限が無いので 1 人が日次 $25 を毎日取れた。判定が確かめた条件を返さないので、呼び手は ALLOW を別の受取先・額の 402 に持ち越せた。平文 http の 402 は経路上で payTo を差し替えられ、pay_to の無い行は壁の payTo をそのまま使っていた。
- **影響（本番 SELECT のみ）**: 直近 30 日の支出行で、受取先×日 5,183 組のうち $2 超は 4 組（超過計 $1.85）、ホスト×日 5,563 組のうち 5 組（計 $1.95・x402.orthogonal.com は 12 受取先で 1 ホスト）。今日（UTC）は 79 受取先で上限到達 0。http の active 出品は 0、pay_to の無い active 出品 800 件の 30 日の購入は 0 件。Arc・XRPL の別チェーン購入 57 件で宣言額を超えたものは 0。問い合わせで昇格中の出品は 7 件（7 日で 5 回以上）——既存の数は 7 日で入れ替わる。`verified_terms` が付く出品は 2,676 件。
- **順序**: **`scripts/sql/2026-09-29-decision-lookup-callers.sql` を本番に当ててから配備する**。逆順でも判定と支払いは壊れない（問い合わせが数えられず、昇格が止まる側に倒れるだけ・理由はログ）。purge は表が無ければ null を返して他の掃除を続ける。
- **凍結明けにやること**: SDK（`packages/sdk`）で `verified_terms` と受け取った 402 を照合して払わない（今は型に無いだけで応答は透過）。MCP の型にも足す（パリティテストの例外に記録済み）。Tokyo の写し `src/app/api/tokyo/_lib/halt.ts` の schema_missing も止める側へ（`tests/tokyo-mutate.test.ts` W03 にこの 1 入力だけ差を許す例外を置いた）。
- **残り（今回は閉じていない）**: 別のサブドメイン・別の受取先を増やせば 1 組ごとに $2 ずつ取れる（登録ドメイン単位の上限は公開接尾辞表が要る）。同時に走る 2 バッチは互いの INSERT が見えない瞬間に 1 件（≤ $1）ぶん越えうる（日次 $25 と同じ既知の境界）。鍵なしの IP を多数持つ相手は問い合わせの昇格をまだ作れる（上限 $2 で被害は頭打ち）。

## 2026-09-29 JST（5・L0）— 402 本文の読み取り上限の誤り（strale）・L0 理由コードの定義と記録頁の 1 行・未払い POST の 400/422 は unverified（監査 5 周目・ブランチ `fix/r5-l0`・未 push）

- **何を**: `src/lib/observatory/l0-probe.ts`: ①402 の本文を読む上限を 4,000 → 64 KiB（`L0_BODY_CAP_BYTES`）。上限を超えて封筒が読めないときは fail でなく unverified(`body_over_cap`)。meta に `bodyBytes`（新しい計器の行の印）・`bodyTruncated` ②accepts_invalid のとき meta.envelope（ヘッダ／本文の状態と、先頭の accept に欠けた項目）、price/metadata_mismatch のとき meta.declared と meta.offered を残す ③未払いの POST（本文 `{}`）への 400/422（支払いの challenge 無し）は出どころを問わず unverified(`request_shape`)。GET への 400/422 は従来どおり no_402。新規 `l0-reasons.ts`（理由コードの定義表と 1 行説明）。`reader.ts` の getEndpointDetail が probes に `reasonDetail` を足す（meta の必要な鍵だけを読む）。記録頁（`/observatory/e/*`）の Reason 列に 1 行。方法論 §2 に理由コードの表と request_shape の拡張、語彙の fail / request_shape を修正（TLS を fail と書いていた誤りも）。
- **なぜ**: api.strale.io の v1 出品 7 件（pep-check 等）が 08-27 以降毎回 accepts_invalid（計 60 行）→ 判定 API で BLOCK。実測（2026-09-29、未払い GET 各 1 回）で本文は 4,290〜7,451 バイト、PAYMENT-REQUIRED ヘッダ無し、全文なら strict でも accept が読める。4,000 バイトで切った JSON が閉じなかった＝計器の誤り（poolproof.ru 4,522 バイト・api.truthbear.co 25,189 バイトも同じ）。POST の件は L1（送らなかった入力の失敗は数えない）と L0 が食い違っていた。宣言の本文を送る案は 2026-09-18 独立レビューの理由（壁が無ければ売り手の処理を実行させうる）で採らない。
- **影響**: 過去の行は書き換えない。次のプローブが新しい行を足し公開判定が変わる。記録頁は旧計器の accepts_invalid（本文 500 字以上で封筒らしいもの）と POST の 400/422 に「旧計器の行で、今の規則では…」と 1 行で出す。本番（SELECT のみ）: 最新が accepts_invalid の active 176 件のうち切り詰めの疑い（先頭 500 字が埋まり x402Version/accepts を含む）76 件・公開 fail 20 件（strale 7 を含む）→ pass に戻る見込み。最新が POST の 400/422 の no_402 は active 221 件（公開 fail 215）→ unverified(request_shape)。**判定のコードは変えていない**ので、この 215 件は BLOCK のまま理由が `l0_fail` → `l0_unverified`＋`l0_unverified_request_shape` に変わるだけ。直前が pass の 4 件は、今は確かめられた 1 回の fail で WARN だが、次のプローブ後は unverified で BLOCK になる（判定側で request_shape を L1 の inconclusive と同じ扱いにするかは判定の担当の判断）。訂正ログは未記入（書くなら path_template と同じ作法の別スクリプト）。

## 2026-09-29 JST（5 周目・中程度）— アクセシビリティ（WCAG 2.2）6 件と MCP の語 3 件（ブランチ `fix/r5-a11y-mcp`・未 push）

- **何を**: ①`/docs/api` の「Run this request」を disabled にせず `aria-busy`（フォーカスが body に落ちない）、結果の行を常設の `role="status"` に②結果の `<pre>` に `tabindex=0`・`role=region`・`aria-label`③`/observatory` の表の L1 見出しをセルと同じ順「L1 delivered · settled / attempts」（2 行・列幅は旧見出しより狭い）にし、各セルの意味を sr-only の文で読み上げ（見える数字は aria-hidden）④通知・異議フォームの送信ボタンを常に押せるように。欄を離れたとき・送信時に誤りを欄の下へ出し `aria-invalid`・`aria-describedby` で結ぶ、最初の誤りの欄へフォーカス、文字数カウンタは label の外で textarea の説明に⑤`/sellers` の上限超過を text/plain から HTML の 429 頁に（lang・title・viewport・待ち秒数・戻る導線 3 本・script なしの CSP）。枠の判定不能（DB 不通）は 503 と別の文言⑥モバイルのメニューボタンに `aria-label`（Menu / Close menu）と `aria-controls`（閉じても nav は DOM に残し `hidden`）⑦MCP: `not_found`・`invalid_query`・`invalid_resource_id`・`payer_required` を既知の語にし固定の説明を添える（「not in the catalog」「url must be an absolute https URL」）。失敗の判定は、カタログに無い → `resource_uncatalogued`、入力の誤り → `invalid_input`（どちらも `lookup_failed` を付けない）⑧MCP の `refuse_reasons` から良い側の語（l0_pass・l1_delivered・l2_conform・l2_undeclared・history_ok・erc8004_registered・l1_waived_by_operator・allowed_by_caller_policy）を除く。未知の語は残す。全部の語は `measurement.reason_codes` にそのまま⑨`check_resource_decision` は判定の `verified_terms` があれば summary に 1 文（payTo・amount・asset・network。印字できる短い ASCII と数だけ）。キーが無ければ summary は不変。
- **なぜ**: 2026-09-29 監査 5 周目の中程度の指摘（WCAG 2.2 と、SDK で組み込む開発者の立場）。
- **影響**: MCP の dist を再ビルドしてコミット（npm には出していない）。MCP の応答の `refuse_reasons` が短くなる（良い側の語が消える）。`/api/**` の 429 は JSON のまま。`verified_terms` を判定に足す担当は、キーの形が上の鍵名（`pay_to`/`payTo`・`amount`・`amount_usd`・`asset`/`asset_symbol`・`network`）と違えば `packages/mcp-server/src/resource-decision.ts` の `TERM_KEYS` に足す。


## 2026-09-29 JST（4）— 払う前の判定の規則を 2026-09-29.2 に（敵対的監査 4 周目＋独立レビュー BLOCK の修正・ブランチ `fix/r4-decision-rules`・未 push、`e0b40b22`・`664d2a03` と後続 1 コミット）

- **何を**: `src/lib/decision/`（rules・seller-facts・decide）。①決済済みで非空の 2xx が届かなかった行（`l1_paid_not_delivered`）を、30 日窓の最後の配達より後に 1 回で WARN・2 回以上で BLOCK。「決済済み」は settled と、tx の付いた settle_failed のうち tx が決済の索引（settlements）に在るか照合で settled になったものだけ（売り手が success:false と一緒に返しただけの tx は数えない）②配達はあるが数えた最新の試行が失敗なら WARN（`l1_latest_failed`）③署名が 30 日窓の外だけなら `l1_stale`（`l1_not_attempted` は一度も署名していないときだけ）④L0 の 1 回の fail は、出品が掲載中（active）・最新プローブが 120h 以内・直前のプローブが pass のときだけ WARN（degraded も立てない）。それ以外（delisted・古い・fail→unverified→fail のように連続が切れた・初回の fail）は BLOCK のまま `l0_unverified_single_fail_unconfirmed` を添え、degraded を立てる。2 回連続の fail は BLOCK ⑤ALLOW は最新の配達が 30 日以内のときだけ（`L1_FRESH_DAYS` = 30、窓と同じ長さ）⑥応答に `l1_basis`（数えた／数えなかった試行・支払い済み未配達・最終の試行／署名／配達と経過日数）を追加。`/docs/api`・openapi・llms.txt・llms-full・語彙に、判定と `/sellers` の非対称（判定は vet402 の落ち度を示せる行だけ除く、`/sellers` は落ち度が無いと示せる行だけ売り手側）と、固定 User-Agent を方法論の限界として明記。「/sellers と同じ規則」の誤記を削除。
- **なぜ**: 競合エンジニアの実測で、代金を取って届けない売り手（cnvrt.ing/api/analyze-image、決済済み・HTTP 500 が 2 回）が WARN 止まり、最新が失敗でも ALLOW（spark-solana）、窓の外の試行を「未試行」と表示（api.sirenic.eu）、L0 の 1 回の fail で BLOCK（公開規則は 2 回連続）、`l1_inconclusive` なのに `n_inconclusive` が 0、という食い違いが出た。鮮度の上限は当初 14 日だったが、配達済みの売り手の買い直しの間隔が 30 日なので 30 日にした（14 日では ALLOW 1,958 件中 634 件が WARN に落ちた）。L0 の緩和は独立レビューで範囲を絞った（active のプローブ間隔は p50 18h・p95 119h）。
- **影響**: `rules_version` が `2026-09-29.2` に変わる。本番データでの前後（2026-09-29 01:46Z、SELECT のみ、ALLOW/WARN/BLOCK）: L1 を 30 日以内に署名した 5,049 件で 1988/2237/824 → 1970/2281/798（BLOCK → WARN 42 件のうち 41 件が確かめられた L0 の 1 回の fail、WARN/ALLOW → BLOCK 16 件は全部支払い済み・未配達、ALLOW → WARN 17 件は最新の失敗）。全体 27,347 件で 1988/18588/6771 → 1970/18763/6614（BLOCK → WARN 173 件のうち 171 件が確かめられた 1 回の fail。1 回の fail は全 1,148 件で、うち 972 件は確かめられないとして BLOCK のまま）。reason_codes に新しい語（`l1_paid_not_delivered`・`l1_latest_failed`・`l1_stale`・`l0_unverified_single_fail_unconfirmed`）。SDK は文字列のまま透過する。SDK（凍結中）と MCP の型にはまだ `l1_basis` が無い（パリティテストでは例外として記録）。MCP ツールの説明文は新しい語をまだ載せていない。語彙の修正は /observatory/methodology にも表示される。
- **次の版への申し送り**: 決済済みで 4xx が返った行（特に settled＋402）は、今は保留として除外している。settled で HTTP が null の行は、今は支払い済み・未配達として数えている（こちらが待つのをやめた場合を含む）。どちらも次の版で扱いを決める。

## 2026-09-29 JST（売り手頁の帰属）— seller's side は別の日に 2 回・行ごとの証拠・売り手に不利な誤りの修正・遅延照合の直読み

- **何を**: `/sellers`・`/sellers/[host]`・記録頁（`/observatory/e/*`）とバッジの「どちらの側か」を `classifySellerRow`（src/lib/sellers/fix-modes.ts）に。seller's side は同じ出品で (a)〜(e) を満たす失敗が別の UTC 日に 2 回以上のときだけ（1 回は「not sorted: one failure so far」）。署名した行ごとに方式・額・payTo・nonce と、支払い付き要求の HTTP・Content-Type・PAYMENT-RESPONSE の success / errorReason を公開（本文・他のヘッダは出さない）。決済済みで入力を送っていなかった 400/415/422 は「charged, then rejected an input vet402 had not sent」、2xx で売り手が tx を名指した行は照合待ち。売り手頁はカード表示・行ごとの異議リンク（購入時刻を事前入力）・24px のタップ領域。記録頁の題を変え、確定行がある記録頁は noindex。バッジは vet402 側の失敗を分母から外す（「vet402 side N」）。`recover-late.ts` に、索引に無い着金の Base 直読み（cron で 1 回 20 行・45 秒・読みごとに残り時間の timeout）、nonce の無い入れ替え可能な組の時刻順の対、売り手が success:false で名指した tx を照合へ回す段を追加（どれも台帳と訂正ログを 1 文で）。照合器は、その tx が合わなければ settle_claim_refuted にせず、申告どおりの失敗（元の status・理由 `seller_declared_unsettled`）へ戻す。
- **なぜ**: 2026-09-29 の敵対的監査 4 周目（名指しされた売り手の弁護士・逆方向の誤り・初めて来た売り手）。Base のレシート無しの 2xx・tx なし 70 行のうち 43 行に、支払元から価格ちょうどの着金がチェーンにあった（索引は後からカタログに載った payTo の過去を読まない）。独立レビューの BLOCK（訂正ログを段の最後にまとめて書き、欠けうる）と WARNING 3 件を直した。
- **影響**: 判定 API の `classifyRow` は不変（公開頁だけの分類）。本番の最新行の件数は seller 14→0・vet402 1,828→1,784・not sorted 543→600。`/sellers` のキャッシュ鍵を v2 に。配備後、溜まった Base の tx 無し行（約 4,800）を `recoverLateSettlements({ readTransfers: makeBaseTransferReader(), chainReadLimit: 200, chainReadBudgetMs: 240000 })` で `chainRowsRead` が 0 になるまで流し、続けて `/api/cron/verify-settlements` を回す。

## 2026-09-29 JST（障害への強さ）— DB 不通で 500 を返さない・/status の stale・未署名予約の解放・訂正ログを台帳と同じ文で

- **何を**: `ip-rate-limit`・`auth`・`guard`・health が DB 例外で 503＋Retry-After（fail-closed）。/status は最後の行から 45 分超で stale、読めなければ unknown。L1 の署名直前の停止判定で DB 不通なら、`auth_nonce` が NULL の予約だけ解放して予算を戻す（資格情報を送った後の失敗は常に settle_failed＝遅延回収の対象に残し、機械の中の原因は `transportFailure.side` の印だけ）。Resend の送信に 10 秒の期限。payee probe の古い値に stale。台帳の status/tx を変える UPDATE と訂正ログを 1 文（CTE）で（照合理由だけの書き込みは訂正に載せない）。/impact・/observatory/state・llms.txt・openapi の「書き換えられない」「export.csv から再計算できる」を実態に。
- **なぜ**: 2026-09-29 の敵対的監査 4 周目（障害対応の立場）。独立レビューの BLOCK（送った後の request_error で遅延回収から外れる）を直して SHIP。
- **影響**: 台帳のスナップショット（管理リポ・vet402-ops）は連鎖の検証・行ハッシュの差分・correction_log を含むよう別途更新済み。

## 2026-09-29 JST（数字の定義）— L0 pass は掲載中の数・with receipt の内訳・spent_units の定義と confirmed_units・日数は UTC の暦日

- **何を**: トップ等の L0 の段を掲載中の数に（掲載落ちを含む総数は説明に）。「with receipt」を売り手のレシートあり／vet402 の索引だけに分割。export.csv に `confirmed_units`（settled の行の額、他は 0）を末尾に追加し、`spent_units` は署名した額だと定義。/accuracy の指標名と分子・分母、似た 3 つの率の違いを段落で。経過日数は UTC の暦日で。backtest は settle_claimed を除く定義と SQL を一致。非推奨スコアの応答に deprecated と Deprecation/Link ヘッダ。
- **なぜ**: 2026-09-29 の敵対的監査 4 周目（競合エンジニアの立場）で、同じ名前で別の数・定義と計算の不一致が見つかった。
- **影響**: export.csv の既存の列の意味は不変（列の追加のみ）。state API に内訳のキーが増える。

## 2026-09-29 JST（法務）— 特商法の表示と最終確認画面・受け取った助成と賞の開示・売り手への通知メールの目的

- **何を**: `/legal/notice` に特商法の表示（販売事業者 KIZUNA Creation、責任者・所在地・電話は請求で遅滞なく提供＝11条ただし書き、価格は `BILLING_PLANS` から描画、支払時期・解約・返金・動作環境）と「Relationships: grants and prizes received」（受領済みのみ。現在は ETHOnline の Bazantic 賞 500 USDC）。Billing の Upgrade は最終確認を開くだけにし、Stripe へ進むボタンは確認の中だけ（12条の6）。プライバシーに売り手への公開前通知の目的・宛先の入手元・止め方、管理者の身元、保存先の国、安全管理措置、Plausible の外部送信。「in good faith」を削除。規約 §6 の手法リンク、§13 の L1 異議の扱い（実装どおり）、§16 の Resend の用途。「verified payee」→「address control verified」。
- **なぜ**: 2026-09-29 の敵対的監査 4 周目（規制当局・コンプライアンスの立場）の重要度・高 3 件。Stripe の本番の鍵は Vercel に登録済み。申請中・見送りの助成は資金の関係ではなく、運営者の申請歴を公開するので載せない（受け取ったら足す）。
- **影響**: 要専門家確認（屋号だけの販売事業者欄、消費税、公開前通知と特定電子メール法、GDPR 27 条の代理人）。Arc Microgrants 等を受け取ったらこの一覧に足す。


## 2026-09-29 JST（3）— `/rwa` 監査の指摘を直した（SPEC patch 019）

- **何を**: facts JSON の CDN 置き時間（s-maxage 300・stale-while-revalidate 86400）、記録ページはその JSON を先に読む、`/rwa` 入口に 30 秒の道、`/rwa` 面から `/accuracy` へのリンクを外す、`identity_binding` の表示を外す、アンカーした記録との違いを明記、要約に分母。
- **影響**: `/accuracy` を含む親の面は触っていない。facts JSON の中身と上限は変えていない（CDN の置き方だけ）。

## 2026-09-29 JST（2）— `/rwa` を全銘柄に（rwa-recon-0.2、SPEC patch 018）

- **何を**: 正本を Robinhood 公式一覧の 195 銘柄に広げた（`packages/rwa/registry.json`、チェーンで照合済み、Chainlink feed 33 本）。範囲は保有銘柄・NVDA・それらの取引が動かした銘柄で、レコードの `scope` と `gaps: exited_positions_not_scanned` に明記。残高は Multicall3 で 1 回、v4 プールは PositionManager.poolKeys（ハッシュ照合つき）。FIFO は銘柄ごと、株と株の直接交換は値付けしない。
- **影響**: facts の形が変わる（`method_version: rwa-recon-0.2`、`scope` 追加、`tokens[]` に `usd_reason`・`replayed_raw`・`realized_usd` など、top-level の `replayed_raw` は廃止）。openapi 更新済み。有料ルートは同じ JSON を返す。`/score` は触っていない。デモの財布は NVDA と QQQ の 2 銘柄（cold 約 18 秒・手元の実測）。
## 2026-09-29 JST（2）— 週次ベンチマーク 0/42 の修正: eth_getLogs 上限 2,000 への追随・tail の継ぎ足し・走行前の温め・鮮度監視（ブランチ `fix/benchmark-scan`・未 push）

- **何を**: ①`src/lib/chain/chunked-logs.ts`: プロバイダが拒否文で上限を名乗ったら（`eth_getLogs is limited to a 2,000 range`）二分せずその幅で割り直し、同じ endpoint の以後の走査はその幅から始める。②`src/lib/chain/agent-resolver.ts`＋`agent-resolve-window.ts`: wallet→agent 解決の tail スナップショットを、TTL 切れのたびに全区間走査し直すのをやめ、伸びた分だけ継ぎ足す（`planTailSnapshotUse`）。バッチ用に `warmAgentResolveTail(deadlineMs)`。③`src/lib/benchmark/runner.ts`: ループ前に tail を最大60秒で1回温める。応答に `errorReasons`（理由→件数・URL は伏せる）と `agentResolveTail` を追加。④`.github/workflows/benchmark-freshness.yml`: 日次で `/api/v1/accuracy` の `operatorBenchmark.lastScanAt` を読み、8日超で issue（uptime.yml と同じ型・回復で自動クローズ）。
- **なぜ**: 本番の記録は 09-16 が最後、09-23 欠落、09-29 手動で `{"ok":false,"scanned":42,"recorded":0,"errors":42}`。Vercel ログの本文は全件 `deadline_exceeded:agent_resolve:3000ms` か `agent_resolve_unavailable`。Base の公開 RPC が eth_getLogs を 2,000 ブロックに絞り（直接叩いて確認: 8,000 ブロックは `-32614 limited to a 2,000 range`）、本番の 8,000 ブロック chunk が毎回 8000→4000→2000 と二分されてレート制限（-32016）も誘発、3 秒の identity 予算に収まらなかった。cron の 500 は誰も見ておらず無音だった。
- **影響**: 未キャッシュの有料 `/api/v1/wallets/{address}/score` も同じ経路で 503 `scoring_unavailable` になりうる（①②で往復が減る。ライブの予算・fail-closed 規則は不変）。benchmark-freshness は現時点で 12.5 日経過のため、main に載った初回の実行で issue を1件開く。

---

## 2026-09-29 JST（1）— 売り手頁を一時的に noindex・sitemap から外す（帰属の見直しまで）

- **何を**: `/sellers`・`/sellers/fix-first`・`/sellers/[host]` を noindex にし、robots の Sitemap から `/sitemap-sellers.xml` を、`sitemap.ts` から `/sellers` と `/sellers/fix-first` を外した。売り手頁の冒頭に「どちら側の失敗かを見直し中」の 1 文。
- **なぜ**: 2026-09-29 の敵対的監査（名指しされた売り手の立場）で、無作為 15 社中 5 社に誤帰属の強い疑い（宣言クエリ未送信の 400・415 の本文未送信・受領証なしだが着金あり・宣言どおりの無料応答・判定保留の行が seller's side に数えられる）。他社名を検索に出したまま誤りを広げない。
- **影響**: 頁と `/sitemap-sellers.xml` は残る。帰属の規則を直し、同じ監査で再確認してから戻す。

## 2026-09-29 JST — 監査 第2巡の残り: サーバログの伏せ字・売り手頁の通知リンク・Base 以外の売り手の簡易頁（ブランチ `fix/audit-round2-rest`・未 push）

- **何を**: ①`src/lib/util/log-safe.ts` の `logServerErrorSafe` / `logAndSwallowSafe`（URL を scheme を問わず `<url>` に、`apikey=`・Bearer・`sk_live_`・`re_`・JWT 等を `<redacted>` に伏せてから凍結中の `logServerError` を呼ぶ）。凍結外の呼び手 97 ファイルを機械的に置換し、eslint の no-restricted-imports と `tests/log-safe.test.ts` の走査で直 import を止める（除外は `log.ts`・`log-safe.ts`・`cron/lease.ts`・`app/tokyo/**`・`app/api/tokyo/**`）。②`/sellers/[host]` の各出品に「Email me when this result changes」→ `/observatory/e/<id>#notify`（既存のダブルオプトインの購読・新しい表なし）。③Base の出品が無いが L1 の購入行がある host は 404 にせず、出品ごとの記録頁への簡易頁（チェーン名・最新の日時・平易な結果・noindex）。関門は購入 host の集合 1 本をキャッシュ（`sellers:purchased-hosts:v1`）、でたらめな host は従来どおり host ごとの問い合わせを走らせない。
- **なぜ**: viem の RPC エラーは本文に鍵入り URL を持ち、`logServerError` は message を素で出す（log.ts は凍結で直せない）／売り手が頁を再訪する理由が無かった／Arc 等で買った売り手（例 edge.goldsky.com）が自分のドメインで探すと 404 だった。
- **影響**: DDL なし。ソースの文字列を見るテスト（cron-routes-fail-loud・settlement-instrument-failure・settlements-evm-index-arc）は `logServerErrorSafe(` を要求するよう更新。凍結解除後に `log.ts` 自体へ伏せ字を入れれば、この層は薄い包みとして残してよい。
- **コミット**: ブランチ `fix/audit-round2-rest`（未 push）

## 2026-09-29 JST — `/rwa` の facts が cold で全件 503 になっていたのを直した（c46736e9）

- **何が**: 2026-09-29 05:4x JST の点検で、無料の facts が `feed_unavailable`（0.4 秒で 503）。Robinhood Chain の主 RPC が eth_getLogs の範囲を 1,000 万ブロックまでに絞り（`only 10000000 are allowed … narrow the block range`）、こちらの 4,000 万ブロックの一括読みと v4 の Initialize 検索（genesis→latest を 1 回）が弾かれていた。キャッシュ済みのページだけが表示されていた。
- **直し**: `LOG_CHUNK_BLOCKS` を 1,000 万に。RPC が許す幅を名指ししたらその幅で読み直す。v4 の検索も同じ分割読みに。テスト 86/86。
- **影響**: 本番の cold は `/rwa/<デモ>` で 19.3 秒（修正前は 9〜15 秒）、warm 0.38 秒。`/score` や他のルートは触っていない。

## 2026-09-28 JST（10）— 監査の指摘: 通知購読のダブルオプトイン・SSRF の予約帯・runbook・npm moderate の受容

- **何を**: ①記録頁の「Email me on change」（`record_subscriptions` kind=notify）をダブルオプトインに。受付は pending・確認メール 1 通（宛先ごと 3 通/24h）・DB には確認トークンの sha256 だけ。確定は `/observatory/confirm` のボタン → `POST /api/v1/observatory/subscriptions/confirm`、停止は `/observatory/unsubscribe` のボタンか RFC 8058 one-click → `POST /api/v1/observatory/subscriptions/unsubscribe`（どちらも GET なし）。cron `notify-subscribers` は `confirmed_at IS NOT NULL AND unsubscribed_at IS NULL` の行しか読まない。全通知に `List-Unsubscribe` / `List-Unsubscribe-Post`。②`isPublicUnicastIp` に 192.0.0/24・TEST-NET-1/2/3・192.88.99/24・198.18/15・2001:db8::/32・2001::/23・3fff::/20・2000::/3 の外を追加。③`docs/INCIDENT_RUNBOOK.md` §5〜§7（Vercel ロールバック・Neon の分岐と巻き戻し・署名鍵の一覧と退避）。④`docs/audits/2026-09-28-npm-audit-moderate-acceptance.md`。
- **なぜ**: 他人の宛先を書けばその人に通知が届く形だった／特殊用途の帯を公開扱いしていた（2026-09-28 監査）。
- **影響**: **出す前に DDL を当てる**（`scripts/sql/2026-09-28-record-subscription-optin.sql`・列追加のみ。当てずにコードを出すと購読の API は 503・cron は 500）。配信停止トークンの鍵は `API_KEY_PEPPER` から HKDF で導出（差し替えると停止リンクも無効）。鍵が無ければ通知は送らない。既存の購読行は全部 pending 扱い（本番 0 件）。`src/app/legal/privacy` の保存項目の列挙に新しい列（確認・停止の時刻）が無い——凍結明けに足す。
- **コミット**: ブランチ `fix/audit-subs-hardening` を main へ。本番の DDL は 2026-09-28 21:1x JST に適用済み（列追加のみ）。プライバシーポリシーに確認・停止の記録を追記

## 2026-09-28 JST（9）— PMF の週次計測: `api_keys.first_used_at`・Plausible 3 イベント・外部の人数の SQL（ブランチ `feat/audit-activation-metrics`・未 push）

- **何を**: ①`api_keys.first_used_at timestamptz`（`scripts/sql/2026-09-28-api-keys-first-used.sql`・列追加のみ・既存行は `last_used_at` で埋める）。書き手は `verifyApiKey` の既存の `last_used_at` 更新を `touchApiKeyUsage` に置き換えた 1 本の UPDATE（`first_used_at = COALESCE(first_used_at, now)`）。ホットパスのクエリ本数は不変。②Plausible `seller_page_view{host}`（`/sellers/[host]`）・`fix_first_open`（`/sellers/fix-first`）・`dispute_start`（記録頁の異議欄に初めて触れた時・1 回）。sellers 頁は TrackView の import と 1 要素だけ。③`docs/metrics/pmf-funnel.sql`（外部アカウント・外部キー・使ったキー・2 週目も使ったキー・有料。自社の除外は実行時の `-v self_emails=`、リポにメールを書かない）。
- **なぜ**: vet402 の PMF を週次で同じ定義で判定するため（管理リポ `scripts/vet402_pmf_weekly.py` がこの定義で本番を読み取り専用で数える）。
- **影響・順序**: 本番の ALTER は 2026-09-28 20:5x JST に適用済み（6 行中 5 行を last_used_at で埋めた）。**本番に ALTER を適用してからデプロイする。** drizzle の insert は schema.ts の全列を列挙するので、列の無い DB に新コードが載るとサインアップ・キー発行が undefined_column で落ちる（逆順は無害）。テスト: `tests/api-keys-first-used.pg.test.ts`・`tests/pmf-funnel-sql.pg.test.ts`。

## 2026-09-28 JST（8）— 監査対応: 売り手の sitemap・売り手頁の題・title/description の字数・トップの最初の画面

- **何を**: `/sitemap-sellers.xml`（/sellers と同じデータ源から全 host、lastmod は最新購入日、落とした数は `x-vet402-skipped`）と robots の Sitemap 行、sitemap に `/rwa`。`/sellers/[host]` の title・H1 を「Is {host} working?」形にし WebPage＋BreadcrumbList。静的頁の title 60 字・description 160 字超過を 0 に（トップ 67→56 字、ブログは SEO 用の題だけ別持ち）。/docs/api の Base URL の改行と旧名の位置。トップの最初の画面に平易な 1 文・売り手検索（`/sellers?q=`）・CTA 2 つ（Check a seller／Get a free API key）、RFC の書誌欄は下へ。ナビに Sellers（Method は 1024px 以上のみ、モバイルのメニューには常に出る）。入力欄 16px。/sellers は 640px 未満でカード表示。
- **なぜ**: 2026-09-28 の全カテゴリ監査（SEO 62・UI/UX 62）の P1①②と P2。
- **影響**: `docs/claims.yaml` の引用 1 件とテスト 3 本を合わせて更新。`/ethonline` の description も短縮した（本文は不変）。

## 2026-09-28 JST（7）— 規約・プライバシー・Legal Notice の運営者を「KIZUNA Creation」に統一

- **何を**: 「individual proprietor」「individually owned business」の表記を「KIZUNA Creation」に置換（`/legal/terms` §11 の準拠法の理由、`/legal/privacy` の運営者、`/legal/notice`）。
- **なぜ**: オーナー指示（2026-09-28）「個人事業主が運営も KIZUNA Creation が運営でいい」。
- **影響**: 公開面で運営者は屋号だけで表す。

## 2026-09-28 JST（6）— Legal Notice の運営者表示を屋号 KIZUNA Creation のみに

- **何を**: `/legal/notice` の運営者表示から個人名を外し「operated by KIZUNA Creation, an individually owned business」に。個人名・住所・電話は請求があれば遅滞なく開示する旨に改め、Last updated を September 2026 に。
- **なぜ**: オーナー指示（2026-09-28）「KIZUNA Creation のみ。個人名は LP には出さない」。公開面の姓の出現はこの頁だけだった（主要 20 頁を実測）。
- **影響**: 公開面・申請文書・提出物に運営者の個人名を書かない。屋号 KIZUNA Creation を使う。

## 2026-09-28 JST（4）— `/rwa` の facts に x402 の有料ルート（無料ルートは変えない）

- **何を**: `GET /api/v1/rwa/paid/facts/:address`（`src/app/api/v1/rwa/paid/facts/[address]/route.ts`）と `packages/rwa/x402.ts`・テスト 7 件・支払いスクリプト `packages/rwa/scripts/pay-facts.ts`。0.01 USDG（4663・`exact`・permit2・Dexter）で無料ルートと同じ JSON を返す。verify → 再構成 → settle の順で、404・503 は決済しない。有料側は 60/分/IP。SPEC patch 017、OPERATING・README・openapi・`/rwa` 入口に1行ずつ。
- **なぜ**: エージェントが Stock Token のウォレットに触る前に、この記録を USDG で買って読む形を Robinhood Chain のレールに載せる（オーナー承認 2026-09-28）。
- **影響**: 受取人は RwaAnchor を打った `0x973cD8a9…6227`。新しい DB テーブルなし（レート制限は既存の `ip_rate_limits` を `rwa-paid-facts` のキーで使う）。`/score` と observatory の payer は import しない。

## 2026-09-28 JST（5）— `/sellers`: Base の売り手がドメインで自分の購入結果を探す公開頁（読み取り専用）

- **何を**: 3 頁。`/sellers`（ドメイン検索と Base の売り手の一覧。行ごとに出品数と、各出品の最新の購入での delivered / seller's side / vet402's side / not sorted / not yet bought）、`/sellers/[host]`（出品ごとに最新の購入日時 UTC・結果・What we saw・What to fix・Whose side・Basescan の tx・export.csv の該当行へのたどり方・それ以前の 4 行）、`/sellers/fix-first`（失敗を種類ごとに束ね、seller → vet402 → 未分類、売り手数の多い順・手間 1/2/3）。
- **分類**: 正典は `src/lib/sellers/fix-modes.ts`（25 種）。本文・クエリを送っていなかった行は main の共有の判定（`request-body.ts` の `bodyNotSentOnOurSide`・`request-query.ts` の `queryNotSentOnOurSide`）をそのまま使い、/sellers は自前の条件・時刻を持たない。/sellers の方針として、決済済みの 400/422 も同じ判定（決済の有無以外）に当たればこちらの側（`body_not_sent` / `query_not_sent`）。当たらない決済済みの 400/404/415/422 は `settled_then_rejected`（売り手が入力を確かめる前に決済した）。当たらない行は `other`（unsorted）へ落ち、種類ごとの合計は届かなかった出品の数と一致する。
- **買い直しを約束しない**: 「queued for a re-buy」と書くのは、旗 `OBSERVATORY_L1_CENSUS` が on で、`RETEST_SELLERS_SQL` がその売り手を選び、選んだ行（出品と理由）が頁の最新の行と一致するときだけ。それ以外は vet402 側の失敗だとだけ書く。
- **負荷**: 頁は `src/lib/sellers/cached.ts`（Data Cache・300 秒）から読み、DB を読んだ時刻を出す。行には共有の判定が読む部分だけを SQL で間引いて載せる（売り手のスキーマ全体をキャッシュしない）。IP ごと 30 回/分、超過は `src/proxy.ts` が 429＋Retry-After。一覧に無いホストは per-host の問い合わせの前に 404。本番 READ ONLY の EXPLAIN ANALYZE: 一覧 34 ms・74 ms、最大の売り手（1,182 出品）29 ms・7 ms、retest の SQL（旗 on のときだけ）103 ms。
- **本番で数えた件数（各出品の最新の行・2026-09-28・READ ONLY）**: seller 側 696・vet402 側 1,931（payer_unfunded 626・body_not_sent 631・query_not_sent 588・settlement_pending 39・vet402_limit 42・vet402_error 5）・未分類 14。旗 on なら queued 349 売り手。
- **影響**: 方法論の held_reason の段落の直後に 1 段落のリンク、sitemap に 2 行、`docs/claims.yaml` に `sellers_*` 11 件（断定語なしで書いたので検出の床は置かない。`tests/claims-registry.test.ts` の走査に `fix-modes.ts` を追加）。main の共有ファイル（request-body.ts・request-query.ts・l1-runner.ts）への差分は 0。
- **最終レビュー BLOCK の修正**: ①（独立コミット `d1e0048a`）`RETEST_SELLERS_SQL` と `censusHostSql` を l1-runner から `src/lib/observatory/retest-sellers-sql.ts` へ文を変えずに移した（`PgDialect.sqlToQuery` の出力が移動前後でバイト一致）。l1-runner の差分は import の付け替え・再公開と、使わなくなった import 3 つの削除だけ。（独立コミット `330fb016`）`PUBLIC_READ_REVALIDATE` を依存の無い `public-read-revalidate.ts` へ移し、cached-reads は再公開（値 300 は不変。cached-reads → reader → l0-probe が支払いのモジュールに届いていた）。/sellers の頁・描画・lib・proxy から l1-runner と支払いのモジュールに届かないことを import を辿るテストで固定。② 照合待ち（`settle_claimed`）を失敗から外し、別区分「awaiting on-chain verification」に（失敗の合計・fix-first・vet402 側の件数に入らない。合計は 失敗＋照合待ち＋delivered＋未購入）。頁に照合の時刻は書かない（照合は Vercel の cron 14:00 UTC と管理用 Mac の launchd 00:45・06:45・12:45・18:45 UTC の両方から走り、後者は Mac が起きているときしか動かない）。`settlement_verify_reason` がある行はその理由（例 `tx_not_found`）を添える。③ 「queued」→「eligible for a re-buy」。④ Base のクエリの境目より前で任意のクエリだけを宣言した出品の行に注記。⑤ 送るクエリは「売り手の 402 が宣言したもの」と書く（body_not_sent は判定がカタログの宣言なので「the listing declares a body」のまま）。本番で数え直し（READ ONLY）: 失敗 2,578（seller 694・vet402 1,870・未分類 14）・照合待ち 2・delivered 1,711・未購入 12,390（合計 16,681 ＝ 出品数）。コミット `d1e0048a`（共有・retest SQL の移動）・`330fb016`（共有・窓の定数の移動）・`6b51063b`（/sellers）。
- **コミット**: `e55acba0`・`20886a3c`・`097555a4`・`b0cbdde1`（ブランチ `seller-board-0928`・未 push。独立レビューの後に入れる）

## 2026-09-28 JST（3）— retest に (c)「Base で宣言クエリを送っていなかった期間の 400/422」を足す

- **何を**: `src/lib/observatory/request-query.ts` に `BASE_DECLARED_QUERY_SINCE = "2026-09-27T23:27:16Z"`（/sellers も import する。場所と名前を変えない）。retest の (c): 売り手の最新行が Base（`eip155:8453` / `base`）・`settle_failed`・tx なし・HTTP 400 か 422・この時刻より前・`requestQuery` の記録が無いか `empty`・今の掲載が `queryParams` を宣言（`declared_schema` の `properties.input.properties.queryParams`）。(b) と同じく、失敗した出品そのものがまだ買えればそれを、買えなければ最安。メソッドは問わない。XRPL（9/21 から送っていた）は入らない。
- **境目の根拠（実測）**: Vercel の API で、env `OBSERVATORY_L1_DECLARED_QUERY_NETWORKS`（production）の createdAt 2026-09-27T23:25:27Z、それを読む Production の再デプロイ（source cli・4d210b1c）created 23:25:49Z・**ready 23:27:16Z**。台帳では Base の支払い付き行で `requestQuery` を持つ行はまだ 0（最後の Base の支払い付き行は 09-27T18:02:35Z）。
- **なぜ**: 本文の件と同じく、Base では売り手が宣言したクエリを送っていなかった（こちらの側の失敗）。オーナー承認済み（2026-09-28 08:24・支出上限は合計 約 35 USDC）。
- **本番の数え直し（READ ONLY・2026-09-28・実際の問い合わせを上限なしで）**: 対象の売り手 523（(a) 171・(b) 166・(c) 186）。今日選べる retest は 346 売り手・15.0120 USDC（(a) 110・4.0218／(b) 111・7.1820／(c) 125・3.8082、うち失敗した出品そのものは (b) 98・(c) 51）。census は 418 売り手・16.5337 USDC。合計 31.5457 USDC（約 35 USDC の内側）。EXPLAIN ANALYZE（3 回）: retest の 1 段目 90〜99 ms・2 段目 319〜323 ms・census 159〜274 ms。
- **影響**: 関門は変えていない。方法論の retest の段落に (c) を 1 句（件数なし）、`docs/claims.yaml` を合わせた。検出の床は 46 のまま。
- **レビュー後の修正（旗 ON の前）**: (c) を「必須のクエリがある出品」（`queryParams.required` が空でない配列）に絞った。properties だけ・required が空・queryParams が空の出品は外す（クエリが任意なら、送らなかったことが 400 の原因とは言えない）。判定を 1 か所にまとめた: `request-body.ts` に `DECLARED_BODY_SENT_SINCE`・`NOT_SENT_REFUSAL_HTTP`・`declaresRequestBody` / `declaresRequestBodySql`・`bodyNotSentOnOurSide` / `bodyNotSentOnOurSideSql`、`request-query.ts` に `BASE_DECLARED_QUERY_SINCE`・`BASE_NETWORKS`・`declaresRequiredQuery` / `declaresRequiredQuerySql`・`queryNotSentOnOurSide` / `queryNotSentOnOurSideSql`（JS の述語と SQL の断片の組。/sellers もここから import する）。l1-runner は `DECLARED_BODY_SENT_SINCE` を再公開するだけ。`tests/request-not-sent.pg.test.ts` が同じ 26 行に JS と SQL を当てて一致を固定する。
- **本番の数え直し（修正後・READ ONLY）**: 対象の売り手 470（(a) 171・(b) 166・(c) 133）。今日選べる retest は 313 売り手・13.7871 USDC（(c) は 92 売り手・2.5833 USDC、うち失敗した出品そのもの 32）。census 418 売り手・16.5337 USDC。合計 30.3208 USDC。EXPLAIN ANALYZE（3 回）: 1 段目 96〜108 ms・2 段目 289〜331 ms・census 158〜160 ms。
- **コミット**: `9ae3b404`・レビュー修正 `895410b5`（ブランチ `census-query-0928`・未 push。origin/main `4d210b1c` の上）

## 2026-09-28 JST（4）— LP §5 Chains: Robinhood Chain の行を building から live（公開中の製品・購入レーンではない）へ

- **何を**: `src/components/site/supported-chains-data.ts` に行の種類 `product` を足し、Robinhood Chain (4663, mainnet) の行を `building` から `product` へ。状態印は静的に `live`（他の実装済みの行と同じ `marker-live` の見た目）、件数は出さない（台帳に 4663 の数があっても出さない）。本文は RWA と合意した英文 `` `vet402 /rwa` rebuilds a wallet's Stock Token holdings and trade history from public chain data, and shows what it could not parse. The purchase lane and the settlement index are not supported. `` で、`vet402 /rwa` が入口ページ `/rwa`（住所の入力欄だけ・特定のウォレットへのリンク無し）へのリンク。凡例（`chainsLegend`）は pending と同じく building も「描かれる行があるときだけ」名指しに変え（今は building の行が無い）、live の行があるときは「live は公開中の製品で、購入レーンではなく件数を持たない」の 1 文を足す。台帳が読めないときの文はそのまま（live の印も「ページに書いた状態」なので嘘にならない）。
- **なぜ**: `/rwa` が本番で公開済み（`https://vet402.com/rwa` は 200・0x アドレス 0 件）になり、「実装中」が古くなった。文言は 2026-09-28 に RWA セッションと合意（同日改訂）。
- **リンク先の差し替え（レビュー SHIP の後）**: 最初の案は第三者のウォレットのページへのリンクだったが、本人の了解がなく損益が見えるため入口ページ `/rwa` に変えた。行の HTML・節全体に 0x アドレスが出ないことをテストで固定。
- **載せないもの**: アンカー（anchor）の記述・アンカーのコントラクトアドレス・Open House の会場名・ETHOnline の受賞。アンカーの一文は公開面で確かめられる状態になってから RWA が改めて送る（テストが行の HTML にこれらの語が無いことを固定）。
- **影響**: LP の検出の床は 10 のまま（実測 10）。`docs/claims.yaml` は変えていない（新しい文・「shows what it could not parse」に断定語が無い）。
- **コミット**: ブランチ `lp-robinhood-live-0928` の 2 コミット（本体とリンク先・本文の差し替え）・未 push

## 2026-09-28 JST（3）— `/rwa` に入口ページ（貼ったアドレスを記録ページへ送るだけ）

- **何を**: `src/app/rwa/page.tsx`（入力欄 1 つの GET フォーム）と `packages/rwa/entry.ts`（貼られた文字列 → `/rwa/<checksum>`、tx hash は拾わない）＋テスト 6 件。SPEC patch 015。
- **なぜ**: デモ動画と提出文の結び "Paste any wallet into vet402.com/rwa" の先が本番で 404 だった。
- **影響**: `/rwa` は例示アドレスも特定のウォレットへのリンクも持たない。LP の Robinhood 行は、特定の人の損益ページではなくここへ向けられる（デモのウォレット `0xE9B0…` は第三者のもの。LP からの直リンクはオーナー判断待ち）。`/score` の import なし・ALLOW/WARN/BLOCK なし。

## 2026-09-28 JST（2）— L1 に「公平な買い直し（retest）」レーン・census を主ネットワーク Base に限る（旗は census と共通・既定 OFF）

- **何を**: ① census の対象を主ネットワーク（カタログの accepts[0]）が Base の行に限った。② retest: 売り手（ポートを除いたホスト名）の**最新の** L1 行がこちらの側の理由で失敗している Base の売り手を、census と同じ規則（1 売り手 1 件・払う額 `price_amount` の最安・$1 以下・主ネットワーク Base）で 1 回ずつ買い直す。こちらの側の理由は (a) `held_reason = payer_unfunded`（delivery.ts の式そのまま）、(b) `DECLARED_BODY_SENT_SINCE`（2026-09-16T23:25:55Z）より前の POST が 400・tx なしで決済されず、行に `requestBody` の記録が無く、今の掲載が本文を宣言（`declared_schema` の `properties.input.properties.body`）。旗は `OBSERVATORY_L1_CENSUS=on` を共有、1 バッチの上限 40 も census と分け合う（retest が先）。並びは「レーン枠 → 優先ホスト → retest → census → 主候補の残り」。行は `raw_response_meta.selection = "retest"`、summary に `retestCandidates`（公開口の白名簿には入れない）。
- **境目の時刻の根拠**: GitHub の deployments で 02fc857 を含む最初の Production は 2b4a4ee0（2026-09-16T23:25:55Z）、直前の Production 09cd25de（23:05:58Z）は含まない。台帳でも POST の支払い付き行で `requestBody` を持たない最後が 09-16T18:02:09Z・持つ最初が 09-17T00:01:01Z、その間の POST 支払い付き行は 0。
- **なぜ**: 告知の前に、売り手が自分のせいではない失敗（こちらの残高切れ・こちらが本文を送っていなかった）で判断されないようにする。オーナー承認済み（2026-09-28 06:43・合計 約 30 USDC）。
- **本番の対象（READ ONLY で実測・2026-09-28）**: retest の条件に当たる売り手 311（(a) 171・(b) 140）。うち L0 合格・主ネットワーク Base・$1 以下の出品があり、6 日窓の外にある売り手は 227・最安の合計 8.5158 USDC（3 連続の非決済で冷却中のものを除くと 220・7.7858 USDC）。
- **影響**: 既存の関門はそのまま（1 回 $1・日次 $25・チェーン別・初回購入の日次枠・`reserveSpend`・停止スイッチ・残高）。前の行は消さず、新しい行が後に足される。方法論に 1 段落（静的な件数なし）と census の段落の「先頭が Base」の追記、`docs/claims.yaml` に 1 件、`.env.example` に説明。検出の床は 46 のまま（新しい段落は断定語を足さない）。
- **レビュー後の修正（旗 ON の前）**: ① (b) を HTTP 400 と 422 に広げた（`{}` を 422 で弾く実装が多い。401・403 は入れない）。② (b) の売り手は、最新の失敗行の出品そのものがまだ買える（L0 合格・$1 以下・主ネットワーク Base・窓や冷却の外）ならそれを買い直し、買えないときだけ最安に落とす。(a) は最安のまま。③ SQL を 2 段に分けた: 対象の売り手（`RETEST_SELLERS_SQL`）を先に 1 回流し、ホストと優先する出品の id を JSON のパラメータで候補の問い合わせへ渡す。本番の READ ONLY の EXPLAIN ANALYZE（2026-09-28・3 回）: 1 段目 97〜121 ms・2 段目 240〜264 ms（census は 158〜164 ms。修正前は 5,041 ms）。
- **本番で今日選べる retest（修正後・READ ONLY・実際の問い合わせを上限なしで）**: 222 売り手・11.2228 USDC（うち 98 売り手は失敗した出品そのもの）。対象の売り手は 337（(a) 171・(b) 166）。
- **コミット**: `e560cf7b`・レビュー修正 `c1f5bd7b`（ブランチ `census-fair-0928`・未 push。`25168ba6` の上）

## 2026-09-28 JST（1）— L1 に「売り手の census」レーン（未試行の Base の売り手を 1 回ずつ・既定 OFF）

- **何を**: L1 の購入行が 1 件も無い Base のホストを、そのホストのいちばん安い出品（Base の USDC accept・$1 以下・同額なら id の小さい方）で 1 回ずつ、レーン枠の後ろ・主候補の前に置く。1 バッチ最大 40 件（`CENSUS_PER_RUN`）。旗 `OBSERVATORY_L1_CENSUS=on` のときだけ働く（既定 OFF・本番の env は依頼元が設定）。主ネットワークが Solana・Tempo・XRPL の行（購入経路が別）は対象外。
- **なぜ**: Algorand 側で「全売り手を 1 回ずつ買って公開 → 売り手が自分の行を見に来て自分で直した」が起きた。Base でも全売り手に公開台帳の 1 行を置く。2026-09-28 の実測で未試行の売り手 646・合計約 28 USDC、オーナー承認済み（09-28 05:51）。
- **影響**: 関門は何も足さず何も外していない（1 回 $1・日次 $25・チェーン別の別枠・初回購入の日次枠 120・`reserveSpend`・停止スイッチ・購入元残高）。census の行は `raw_response_meta.selection = "census"`（予約行から付く・export の列は増やさない）。cron の summary に `censusCandidates`・`censusRemaining` を足した（公開口 demo/verify の白名簿には入れない）。方法論に 1 段落（数字は静的に書かない）、`docs/claims.yaml` に 1 件、methodology の検出の床 43 → 45。`.env.example` に旗の説明。旗が on の間は主候補の処理がレーン＋census のぶん後ろへずれる（cron 1 回 20〜30 件のうち、census が最大 40 件ぶん先に並ぶ）。
- **レビュー後の修正（旗 ON の前）**: ① 並びを「レーン枠 → 優先ホスト → census → 主候補の残り」に（方法論の「優先ホストは先頭に固定」どおり）。② 「最安」を実際に払う額 `price_amount` で決める（raw_accepts の別の安い accept では並べない。本番 437 件中 18 件で食い違っていた）。`price_amount` が null の v1 行は census に入れない。③ 売り手の単位からポートを落とす（`api.verigrace.com:4449/4450/4451` を 1 売り手に）。④ `censusRemaining` は「未購入の Base ホスト数（選べないものも含む）」と明記。方法論の段落も合わせて直し、検出の床 45 → 46。
- **コミット**: `adb48715`（本体）・`381c1596`（レビュー修正）。ブランチ `census-lane-0928`・未 push。独立レビューの SHIP の後に push する

## 2026-09-28 JST — `/rwa`（Open House の会期作業）を main へ入れる

- **何を入れたか**: `vet402 /rwa` 一式。Robinhood Chain（4663）の Stock Token の保有・取引を公開チェーンデータから再構成する読み取り専用の計器。`packages/rwa`・`src/app/rwa/[address]`・`src/app/api/v1/rwa/facts/[address]`・`fixtures/rwa`・`docs/rwa`。最初のコードは 2026-09-17（Open House の会期内）。
- **本体への影響**: `/score`・重み・x402 observatory・既存の表は import も変更もしない。新しい表・マイグレーション・cron は無し。RPC は Robinhood の公開 RPC だけで、Base の口は使わない。
- **共有ファイル（`rwa:` のコミット）**: `package.json` に `rwa:test` の1行（依存は変えない。`package-lock.json` は main と同一）、`docs/openapi.yaml` に facts ルートとエラーコード3つ（`feed_unavailable`・`no_stock_token_activity`・`too_busy`）、`.env.example` に `RWA_ANCHOR_KEY` の注記（Vercel には入れない。アンカー用スクリプトだけが読む）。
- **公開面の歯止め**: キーなし。IP 10回/分（`ip_rate_limits` の `rwa-facts:*`・`rwa-page:*`、インスタンスをまたぐ）。5分キャッシュ・最大200アドレス・同時再構成3本（どれもインスタンスごと）。`maxDuration` 60。
- **Tokyo の凍結**: `src/app/tokyo/**`・`src/app/api/tokyo/**`・`packages/sdk/**`・`vendor/**`・`examples/tokyo-2026-demo/**`・`docs/tokyo-2026/**`・`AI_USAGE.md`・root `README.md` への差分は 0（push 前に確認）。
- **そちらに見てほしいこと**: push 直後の `/tokyo` 200 と `/api/tokyo/verify?name=seller-a.eth` の `trace.length` 7。本番の cold 5回と5並列の数字は、測ったら送る。

## 2026-09-24 JST（1）— index-feedback を 1 日 4 回へ戻す（09-23 の削減が採点の赤を増やしていた）

- **何が起きていたか**: `/api/health` は 7 日で 100/750 回（13%）が `degraded`。理由は全件 `feedback_stats_unavailable(deadline:getLogsChunked)`。採点は「索引済みの行＋索引の先端から今までの差分」を読む作りで、差分が長いほど遅い。09-24 07:0x の実測で索引の先端 51,691,334（09-23 14:00 UTC 更新）に対し鎖の先端 51,705,532、差 14,198 ブロック＝約 8 時間ぶん。公開 RPC は 1 回 2,000 ブロックまで（`-32614`）で 254〜395ms なので、7 回で約 2.4 秒。ライブ読みの上限 2.5 秒とほぼ同じで、たまに超える。
- **09-23 の削減が悪化させていた**: Vercel の枠超過に対して `index-feedback` を 4 回→2 回にした（`cf16f31`）。差分の最大が約 6 時間から約 12 時間へ伸びる。原因を測る前に回数を削ったのが誤りだった。
- **戻したもの**: 02/08/14/20 UTC の 4 回へ。差分は最大約 6 時間ぶん（約 3〜4 回・約 1.4 秒）に縮む。cron は 17→19 本。
- **測って捨てた案**: Alchemy の無料枠は `eth_getLogs` が **10 ブロックまで**（エラー本文で確認）。公開 RPC の 2,000 より狭く、使えない。従量課金は原因が索引側なので不要。The Graph の x402 subgraph は決済の索引で、ERC-8004 のフィードバックは持たない。`/decision` が subgraph を第2の証拠源にするのは**呼び手の鍵**で引く設計（`decide.ts:126`）なので、こちらから代理では引かない。

## 2026-09-23 JST（3）— レジストリの数字に取得日を付け、Vercel のチーム状態を 30 分ごとに読む

- **LP 6章**: 「In 750,000 blocks of Base …」を「In the 750,000 blocks of Base we read on 2026-09-03 …」に。数字は 09-03 の実測で、読まれる日が動いても意味がずれないようにした。主張そのものは変えていない。
- **外形監視**: `scripts/uptime-cron.sh` が毎回 `/v2/teams/gokaku` を読み、`softBlock` が立つ、または `billing.plan` が `pro` から変わったときに ALERTS へ書く。会期中は支出上限を置かない判断（2026-09-23 オーナー）なので、止まる前に気づける値をこちらで持つ。Vercel の使用量 API は `from`/`to` の 3 形式すべてで `invalid_time_range` を返したので使っていない。token は vercel CLI のものを読むだけで、値はログにも ALERTS にも出さない。
- **管理リポ側**（別コミット）: `zero_success_watch` のレジストリ検査を直近 7 日に窓を切った。2026-08-21〜09-03 の 14 件は ERC-8004 の仕様（検証者は自分で要求を開けない）で 0 成功が固定され、毎日鳴り続けていた。理由は LP に出してある。

## 2026-09-23 JST（2）— 主張の抽出器のコメント判定を TSX の構文解析に置き換えた（穴を実際に塞いだ）

- **何が穴だったか**: `stripComments` はスラッシュの直前 1 文字だけで「コメントの開きか」を決めていた。散文の `(/*)` を開きと読み、次の本物の閉じまでを空白に潰していた。実測（2026-09-19）: methodology に 1 つ入れると検出が 41 → 14 に落ちた。支えていたのは `DETECTION_FLOOR` だけで、抽出器自身は盲のままだった。
- **何に変えたか**: `ts.createSourceFile(..., ScriptKind.TSX)` で解析し、各トークンの trivia（`getLeadingCommentRanges` / `getTrailingCommentRanges`）が返す範囲だけを潰す。JSX テキストは trivia を持たないので、その中の `/*` はテキストのまま残る。`{/* … */}` は波括弧のトークンに付くので、子トークンまで降りて拾う。
- **実測（2026-09-23）**: 同じ `(/*)` を methodology に入れて 43 → **44**（足した 1 文が増えるだけ。以前は 14）。既存の床は全面そのまま（methodology 43・合計 300）。`tests/claims-registry.test.ts` 37 件すべて緑。
- **テストの書き換え**: 壊れた挙動を固定していた「a prose /* on a real page still swallows…」を、直った挙動を固定する形に置き換えた。JSX の中のコメントを主張として拾わないことも同じテストで見る。
- **依存**: `typescript` を `src/lib/claims/extract.ts` が import する。この経路はテストと `claims:canary` だけが使う（本番の描画には載らない）。

## 2026-09-23 JST（1）— Vercel が無料枠超過でチームごと停止。cron を 19→17 本に減らす（vercel.json だけ）

- **何が起きたか**: 2026-09-23 06:24:47 JST、Vercel のチーム `gokaku` が `softBlock = {reason: FAIR_USE_LIMITS_EXCEEDED, blockedDueToOverageType: fluidCpuDuration}` で止まった。vet402.com は全 URL が `402` + `x-vercel-error: DEPLOYMENT_DISABLED`。同チームの banto-roumu.com・agentrix.biz も 402、uitruth.app は 200 だった。9/22 UTC の購入回（120 件成立）は止まる前に完走している。
- **何を変えたか**: `/api/cron/index-feedback` を 1 日 4 回（02/08/14/20 UTC）から 2 回（02/14 UTC）に減らした。1 本あたり `maxDuration = 300`・`maxBlocks = 400_000` で、Base は 1 日約 43,200 ブロックなので 12 時間間隔でも取りこぼさない。
- **変えていないもの**: 12:00 UTC の `l1-purchase`、`verify-settlements`、`l0-probe`、その他 15 本。購入の回数（1 日 4 回・160〜400 件/日）は `docs/applications/solana-grant-proposal.md` と `docs/hackathons/GRANTS.md` の主張なので触っていない。
- **影響**: ERC-8004 の feedback 取り込みの最短反映が 6 時間から 12 時間に延びる。公開面にこの頻度の主張は無い（`docs/claims.yaml` に feedback の項目なし）。
- **停止の解除は有料プランへの切り替えが要る**（オーナーの手番）。解除されるまで push しても本番は出ない。

## 2026-09-21 JST（3）— 独立レビュー BLOCK（Critical 2）を反映。公開面が実装より強く言っていた 2 箇所を訂正（同ブランチ 3 コミット目・文書だけ・push は依頼元）

- **C1 「掲載名と衝突したら宣言ごと使わない」は嘘だった**。実装（`declared-input.ts:205` の `continue`）は衝突した名前だけ落として**残りを送り、行を `declared` と書く**。refused になるのは足すものが 0 になったときだけ（`:209`）。レビュアーの実測: 掲載 `?exchange=LSE` に `{EXCHANGE:"NYSE", at:"now", mark:true}` → `?exchange=LSE&at=now&mark=true` / `declared`。`tests/l1-declared-input-query.test.ts` が最初からそう固定していた。内部の正典（`request-query.ts`・`declared-input.ts:127`）は正しく、**公開面だけが一般化して嘘になっていた**。methodology・openapi・llms.txt・claims.yaml の 4 面を「衝突した名前だけ落ちて残りは送る／足すものが残らなければ宣言ごと使わない」に分けた。冒頭の 1 文も「掲載 URL に無い宣言名だけを足す」に狭めた（旧い言い方は衝突分も送ると読めた）。
- **C2 「cannot recover what was sent」は実装が保証していない**。レビュアーが候補 900 個の総当りで 2 対（`mark=true&exchange=NYSE`）を復元した。名前も値も売り手の公開 402 由来の短い語なので、ハッシュは何も隠していない。不可能性の主張を削り、本文側（`request-body.ts`）と同じ「行は文字列を持たない・読むなら 402」に揃えた。あわせて「the seller's 402 shows it to anyone who asks」（全数未測）を「the `402` that answered our unpaid request」に狭めた。
- **W1** 「`declared` の行の network を読め」は有効範囲を過小に言っていた（宣言する売り手が居なければ ON でも 0 行）。→「空でない行の network が効いている範囲、`declared` が実際に足した範囲、1 行も無ければどの network でも動いていない。許可リストに載っていても `empty` / `refused` だけのことがある」を足した。**W2** ハッシュ再計算に「整数に見える名前は先頭に昇順（JS の規則）」を methodology にも足した（openapi と `declared-input.ts` にはあった。落ちていると第三者が不一致のハッシュを得て「宣言が変わった」と誤読する）。**W3** openapi の日付の食い違いを「行に記録し始めたのが 2026-09-20、列として公開したのが 2026-09-21」に。**W4** 「within the window the export returns」を足した（既定 90 日・最大 366 日・50,000 行で打ち切り）。**Note** 「列だけでは区別できない」→「the column **alone**」。
- **関門の穴も塞いだ（Note）**: 逆向きの関門が英文 1 句を鍵にしていたので、①「列に無い」系の言い回しを正規表現で落とす ②列が在るときは「列名 + 空セルの列挙」が面に在ることを要求する、の 2 本立てにした。言い換えでは満たせない対応に寄せた。
- **`docs/claims.yaml` は 7 → 8 件**。`methodology_paid_query_listing_name_wins` を**新規登録**（掲載名と衝突した名前だけ落として残りは送る・足すものが残らなければ refused・一部が落ちた行も declared として公開される）。`..._partial_declaration_is_unused` の means から掲載名との衝突を外し、**根拠も差し替えた**——旧い `why_unverifiable` は W-5・N-1 を挙げていたが、そのテストは means の逆（衝突しても残りを送る）を証明していた。`..._from_declaration` は引用と means を狭め、根拠を「カタログの URL に既にある名前は上書きしない」のテストに。`..._hash_is_for_matching_only` の means から「復元できない」を外し、総当りで復元されうることを明記。`..._page_names_no_chain` の means を W1 に追随。
- **床は 42 → 43**（上げ方向のみ）。新しい 1 文「a window with no such row at all means it has not run on any network yet」の `at all` が検出に入る（allow_phrases に理由付きで既にある慣用句なので孤児にはならない）。
- **ゲート**: judge-check 11/11 exit 0・`refresh-numbers --check` OK・typecheck 0・lint 0 error・`npm test` fail 0（root 1,894 pass）・`test:db` fail 0・**pg の skip 0**・`next build` exit 0・`claims:canary` 60/60 true・0 false・a11y 8/8（dev 4800）。実装（`declared-input.ts` / `l1-runner.ts` / `request-query.ts` / route）は 1 文字も変えていない。

---

## 2026-09-21 JST（2）— 公開 export に `request_query` / `request_query_sha256` の 2 列。方法論を「台帳から読める」形へ書き替え（同ブランチ 2 コミット目・push と独立レビューは依頼元）

- **方針変更（依頼元）**: 1 コミット目で報告した食い違い——ラベルが `raw_response_meta` にしか無く、読者はどのチェーンで効いているか数えられなかった——を受けて、**列を足してから ON にする**ことになった。ON 条件 ③ の後半をここで片付ける。
- **列**（末尾に 2 つ。既存 14 列の名前・順序・意味は変えていない。正典は `src/lib/observatory/export-columns.ts` の `EXPORT_CSV_COLUMNS_SINCE_2026_09_21`。実出力のヘッダは 16 列で確認済み）:
  - `request_query` = `declared`（売り手の 402 が宣言した `queryParams` を足した URL で払った）/ `empty`（売り手が宣言していない）/ `refused`（宣言は在ったが我々の規則で使わなかった）/ **空**。
  - `request_query_sha256` = `declared` の行の、足した対だけの form-urlencoded 文字列の SHA-256（小文字 hex 64 桁）。それ以外は空。**クエリ文字列そのものは出さない**（売り手の 402 が一次情報。出来るのは照合まで）。
  - **空の意味を厳密に**: 空になるのは ①許可リストに無い network の行 ②Tempo（MPP）の行 ③有料の要求を出していない行 ④ラベルを書き始めた 2026-09-20 より前の行 の 4 つで、**列だけではこの 4 つを区別できない**。openapi・methodology の両方にそう書き、`empty` に倒さない（`request_body` の「記録なし」と同じ扱い）。過去の行は遡って埋めない。
- **形は `request_body` / `request_body_sha256` の踏襲**: 新しい `src/lib/observatory/request-query.ts` は `request-body.ts` と同じ構成（`REQUEST_QUERY_KINDS`・`requestQueryKindOf` / `requestQuerySha256Of`・同じ規則の SQL 式・alias は素の識別子だけ）。語彙が組み立て側（`declared-input.ts` の `RequestQuerySource`）と 1 文字でもずれたら **typecheck が落ちる**よう型で縛った。書く側はランナーが 2026-09-20 から置いている 2 キーのままで、**`l1-runner.ts` は触っていない**（キー名が動いたら export が黙って空になるので、`tests/export-request-query.test.ts` が名前を固定する）。
- **文書を同時に**: `docs/openapi.yaml`（列の一覧と 2 列の説明・`request_body` と同じ粒度）、`public/llms.txt`（export の 1 行に追記）、methodology §2。1 コミット目で「列が無いから足さない」と見送った判断はここで解消。
- **methodology の書き替え（旧→新）**: 旧「`request_query` is not among the columns of the ledger export, so the labels are not published beside the rows」→ 新「The ledger export carries that record as the column `request_query`, from 2026-09-21. A blank cell means the row holds no record — a row on a network the allow-list does not name, a Tempo (MPP) row, a row that ended before a paid request went out, and rows before 2026-09-20 — and the column does not separate those from one another. This page names no chain because the ledger already does: read the `network` of the rows whose `request_query` is `declared`, and that is where this has happened.」。ハッシュの段落も列名（`request_query_sha256`）で指し、「クエリ文字列は公開しない」の 1 文を本文側と同じ理由で足した。**チェーン名は引き続き手書きしていない。**
- **置いた関門が実際に赤くなった**: 列を足した直後、1 コミット目で入れた `tests/export-request-body.test.ts` の 1 本が `AssertionError: export に request_query 列が入った。methodology の「列に無い」の文を、列の説明に書き替えること` で落ちた（同時に「追加は末尾の 3 列だけ」も落ちた）。**その赤を見てから**文を書き替えた。関門は逆向き（列を外して文を戻す）も見る 1 本に整えた。
- **`docs/claims.yaml`**: 7 件のまま増減なし。`methodology_paid_query_not_in_export_columns` を**削除**し（列ができて主張ごと成り立たない）、`export_request_query_blank_is_not_a_label`（空の 4 つと「列だけでは区別できない」）に置き換え。`methodology_paid_query_page_names_no_chain` は引用と means を新しい文に追随（「台帳の `declared` 行の network を数えれば読者が自分で読める」）。残る 5 件は文が変わっていないのでそのまま。全件 `check: null`（export は CSV で、カナリアの式は JSON の `path op literal`）。
- **床**: methodology の検出数は **42 のまま**（書き替えで `ASSERTIVE_TERMS` の語は増えても減してもいない）。下げる更新は無い。
- **ゲート**: judge-check 11/11 exit 0（27 mutations killed）・`refresh-numbers --check` OK・typecheck 0・lint 0 error・`npm test` fail 0（root 1,894 pass）・`test:db` fail 0・**pg の skip 0**（残る 8 skip は dev サーバ不在の a11y。dev を 4800 に立てて別途 8/8 pass、`export.csv` の実ヘッダ 16 列も確認）・`next build` exit 0・`claims:canary` 60/60 true・0 false。push はしていない。

---

## 2026-09-21 JST — 宣言クエリの仕組みを methodology §2 に公開（文書だけ・実装は触っていない・ブランチ `docs/declared-query-methodology`・push と独立レビューは依頼元）

- **何を変えたか**: `src/app/observatory/methodology/page.tsx` の §2、宣言本文の段落の直後に段落を 2 つ足した。1 つ目は何を送るか（同じ 402 が `extensions.bazaar.info.input.queryParams` に宣言した名前と値だけ・スキーマの required / enum / default / description から値を作らない）と、送らない条件（スカラーでない値・空の名前・上限超・宣言名どうしの衝突・掲載名との衝突・ホストや経路が動く——1 つでも外れたら宣言ごと使わない）と名前の畳み方。2 つ目は行に何が残るか（`requestQuery` の `declared` / `empty` / `refused`、`declared` の行の `requestQuerySha256`、そのハッシュで出来るのは照合までで文字列は保存していないこと）と、無払いの要求・署名する額と宛先・封筒の `resource.url` は変えていないこと。
- **上限の数字は静的に書いていない**: `DECLARED_QUERY_MAX_PARAMS` / `DECLARED_QUERY_MAX_BYTES` / `DECLARED_URL_MAX_BYTES` を `declared-input.ts` から import して描画する（定数を変えた日に文面が勝手に追随する）。
- **チェーン名を書いていない**: 有効な範囲は許可リスト（`OBSERVATORY_L1_DECLARED_QUERY_NETWORKS`）で決まるので、「XRPL だけ」と書くと許可リストを増やした日に嘘になる。公開文は「許可リストが名指ししていない network の行にはラベルが付かない、だからこの頁はチェーンを書かない」とだけ言う。ON かどうかも書いていない（この文は仕組みの記述で、いま有効だとは言わない）。
- **実装と食い違っていた点（直していない・報告）**: 依頼の前提は「読者は台帳を見れば現に有効なチェーンが分かる」だったが、`requestQuery` は `raw_response_meta` にしか無く、**export.csv の列にも purchases API にもエンドポイント頁にも出ていない**（列の正典 `src/lib/observatory/export-columns.ts` は 14 列で `request_query` を持たない。`reader.ts` が行から引くのは `lateSettlement` だけ）。つまり CHANGELOG の ON 条件 ③ の後半「入ったら `request_query` / `request_query_sha256` の列を別途足す」は未了。だから公開文はその指し方を採らず、「`request_query` は台帳 export の列に無いので、ラベルは行の横に公開されていない」と**事実のまま**書いた。ON の前に列を足すなら、この 1 文を列の説明に書き替えること。
- **経路に関門**: `tests/export-request-body.test.ts` に 1 本足した——`EXPORT_CSV_COLUMNS` に `request_query` が入った瞬間、methodology の「列に無い」の文が残っていたら赤になる。既存の「足した列は openapi・methodology・llms.txt に名前で出る」だけだと、**この文が `request_query` という名前を含んでいるおかげで緑のまま嘘になる**穴があった。
- **`public/llms.txt` と `docs/openapi.yaml` は触っていない**: どちらも宣言本文を「export の列」として説明している面で、クエリには列が無い。列が無いものを列の説明に足さない（依頼の「無ければ足さない」）。
- **`docs/claims.yaml` に 7 件**（すべて `check: null` ＋ `why_unverifiable`。有料要求の URL・署名の中身・保存していないことは公開 GET に出ないので、カナリアの式 `path op literal` で当てられない。根拠は `declared-input.ts` と `tests/l1-declared-input-query.test.ts` / `tests/l1-declared-query.pg.test.ts` / `tests/l1-tempo-mpp.pg.test.ts` / `tests/export-request-body.test.ts` を名指しし、実在と中身を確認した）。
- **検出数の床は動かしていない**: methodology の検出数は追記の前後どちらも **42**（新しい文に `ASSERTIVE_TERMS` の語が 1 つも無い）。抽出器が新しい段落に盲でないことは別に実測した（段落の中に `always` を 1 つ入れると 42 → 43 になる）ので、床 42 はこの文も守っている。
- **ゲート**: judge-check 11/11 exit 0（27 mutations killed）・`refresh-numbers --check` 12 数値 OK・typecheck 0・lint 0 error（warning 12 は既存）・`npm test` fail 0（root 1,888 pass / 75 skip は pg と a11y）・`TEST_DATABASE_URL` を私的 DB に向けた `test:db` fail 0・**pg の skip 0**（残る 8 skip は dev サーバ不在の a11y で、dev サーバを 4800 に立てて別途 8/8 pass。`/observatory/methodology` の実描画で新しい 2 段落と上限の数字も確認）・`next build` exit 0。push はしていない。

---

## 2026-09-20 JST — L1 の支払い付き要求に、売り手が 402 で宣言したクエリを足す（既定 OFF・CAIP-2 の許可リスト・vet402.com コア・ブランチ `fix/xrpl-declared-query` 3 コミット・独立レビュー 2 巡反映済み・push は依頼元）

- **何が起きていたか（本番の実測・2026-09-20）**: XRPL レーン（RLUSD・1 日の別枠 $0.1・1 バッチ 1 件）の直近 6 件のうち 4 件が `settle_failed 400`。本文は `missing_parameter`・`mark parameter required` 等で、**有料の要求に必須のクエリが付いていなかった**。売り手はほぼ 1 事業者（`*.theaslangroupllc.com`）でサブドメインが違うのでホスト上限は効かず、別枠を毎回 400 で使い切っていた。
- **原因は vet402 側**: 4 件とも、無払いの 402（`PAYMENT-REQUIRED` ヘッダ）が `extensions.bazaar.info.input.queryParams` に名前と値を宣言していた（`{exchange:"NYSE", at:"2026-12-25T14:30:00Z"}`・`{mark:"PulsePay", goods:"payment software"}`・`{from_currency:"USD", to_currency:"PHP"}`・`{q:"stablecoin", agency:"securities and exchange commission"}`）。Issue #29 の宣言入力は `input.body`（POST）しか読んでおらず、GET の `queryParams` は捨てていた。カタログの `declared_schema` は必須の**名前**（`required: ["exchange"]`）までで値は持たない（`description` の "e.g." だけ）——値があるのは 402 の `info` の側。
- **L0 は 4 件とも pass（402）**。この売り手は無払いなら引数なしでも 402 を返し、引数の検証は支払いヘッダが付いた要求にだけ掛かる（決済の前に 400）。だから L0 では分からない。L0 は触っていない（宣言は 402 を読んで初めて手に入るので、無払いの 1 本に足せる値は無い）。
- **何を変えたか**: `src/lib/observatory/declared-input.ts` に `declaredRequestUrl` を足し、`l1-runner.ts` の**支払い付き要求の URL だけ**を差し替える。規則は本文と揃えた——同じ文書だけ読む／宣言に実在する名前と値だけ（スキーマの required・enum・default・description から値を作らない）／値は文字列・有限の数・真偽値のみで、1 つでも外れたら宣言ごと使わない／カタログの URL に既にある名前は足さず、既存のクエリ文字列は書き換えない／上限は名前 32・クエリ 2KB・URL 4KB／ホスト・経路が動いたら使わない／**名前は畳んでから比べる**（前後の空白を落とし・小文字・空白とドットと `[` を `_`。独立レビュー W-1: 完全一致だけだと `SYMBOL=TSLA` で掲載の `symbol=AAPL` を実質上書きでき、台帳の主語が狂う）——掲載の名前と衝突する宣言名は足さず、宣言名どうしが衝突したら宣言ごと使わない。**掲載名との照合だけ**、宣言名を `[` の手前で切った形でも当てる（再レビュー W-5: PHP は `symbol[]`・`symbol[0]`・`symbol[x]` を配列キー `symbol` として読み後勝ちにする）。宣言名どうしの一意判定は切らない（`filter[status]` と `filter[type]` は両方通る）。無払いの要求・署名する額と宛先・封筒の `resource.url`・`reserveSpend`・別枠・status の語彙は**変えていない**。行には `raw_response_meta.requestQuery` のラベルと、`declared` の行にだけ `requestQuerySha256` を別キーで残す。ラベルは 3 つ（再レビュー N-7）: `declared`＝足して払った／`empty`＝売り手が宣言していない（queryParams なし・null・`{}`）／`refused`＝宣言は在ったが**我々の規則で使わなかった**（object でない・スカラーでない値・上限超・宣言名どうしの衝突・掲載名との衝突で足すものが残らなかった）。ON の実験で「効かなかったのは売り手の宣言不足か、我々の規則か」を行から分けるため。ハッシュの元は**先頭の区切りを除いた、足した対だけの form-urlencoded 文字列**（N-8）。再計算の取り決め: ①足した分だけ——掲載の URL に元からあるクエリも、掲載名と衝突して落とした名前も入らない ②並び順は `Object.entries` の順＝宣言のキー順。ただし**整数に見える名前だけは JS の規則で先頭に昇順で来る**（再レビュー N-10。「JSON に書いてある順」で再計算すると別のハッシュになる） ③`application/x-www-form-urlencoded`＝空白は `+`（`encodeURIComponent` では一致しない：`~` `!` `*` と空白の扱いが違う） ④対は `&`・名前と値は `=`・先頭に `?` も `&` も付けない ⑤UTF-8 バイトの SHA-256・小文字 hex（同じ 5 条を `declared-input.ts` の `DeclaredRequestUrl` に注釈。methodology へ書くのは ON の日）。**このハッシュで出来るのは照合まで**（N-9）: 文字列も 402 の宣言も行に保存していないので、行だけ持つ読者は何を送ったか分からない。分かるのは「2 つの行が同じ要求だったか」「いま 402 を取り直して同じ文字列になるか」（W-4。形は `feat/export-request-body` の `requestBody` ＋ `requestBodySha256` に合わせた。export への列追加はそのブランチの後で別途）。メタのキーは `l2` の後ろに置いた（向こうのブランチが `requestBody` の行を書き換えるので、隣に置くと衝突する）。Tempo（MPP）は許可リストに載せても対象外（`tests/l1-tempo-mpp.pg.test.ts` に 1 本）。
- **フラグは CAIP-2 の許可リスト**（W-3）: `OBSERVATORY_L1_DECLARED_QUERY_NETWORKS`（カンマ区切り・完全一致・例 `xrpl:0`）。**署名する accept の network** が載っているときだけ足す。未設定・空は全 OFF。boolean にしなかったのは、XRPL の 4 行のための変更が ON の瞬間に Base / Solana / Arc の最大 2,305 行（active 15,960 行中・スキーマが必須クエリを宣言・うち XRPL の accept を持つのは 25 行）へ同時に効かないようにするため。旧 `OBSERVATORY_L1_DECLARED_QUERY_ENABLED` は読まない。許可リストに無いあいだ要求も行も 1 バイトも変わらない（`tests/l1-declared-query.pg.test.ts` の 1 本目: 未設定・空・別チェーンだけ・大小違い・前方一致・旧 boolean）。
- **ON にする条件（独立レビュー: OFF のまま main = SHIP／ON = BLOCK。以下が揃うまで本番の env に値を入れない）**:
  1. 許可リストは **`xrpl:0` だけ**。他のチェーンは XRPL の結果を見てから 1 つずつ。
  2. methodology §「That principle is about the request…」の 1 文を**同じ日に**公開する（案: "Since <date>, on the networks listed there, when that 402 declares `extensions.bazaar.info.input.queryParams` as names with string, number or boolean values, the paid request appends them to the listed URL as declared, and the row records `requestQuery: declared` and the SHA-256 of the appended pairs."——ハッシュの取り決め 5 条と `empty` / `refused` の区別も同じ日に書く）。OFF のまま公開文言を先に変えると主張が実装より先に出るので、今回は公開面に触っていない。
  3. export の列（`feat/export-request-body`）が**先に main に入っている**こと。入ったら `request_query` / `request_query_sha256` の列を別途足す。
  4. **戻す基準**: `raw_response_meta->>'requestQuery' = 'declared'` の行の 4xx 率が、ON から 7 日で ON 前（XRPL レーン直近 6 件中 4 件が 400）より改善しなければ env を空に戻す。
  5. ON の直前に「同一ホスト・同一パスでクエリだけ違う active 行」を 1 回数える（N-6）。2026-09-20 の実測は **0 行**（active の `resource_url` に `?` を含む行が 0）。0 でなくなっていたら、宣言のクエリを足した URL が別の掲載行と同じ要求にならないかを先に見る。
  6. ON の直前に、active 行の `declared_schema` の queryParams の property 名を `foldQueryName`（`declared-input.ts`・export 済み）で畳み、**同一行の中で重複する行**を数える（畳み込みが正当な宣言を捨てる頻度の実測）。2026-09-20 の実測（SQL で同じ畳み方を近似: `translate(lower(btrim(key)), ' .[', '___')`）は、queryParams の property を持つ active 4,256 行中 **0 行**。見ているのはカタログのスキーマの名前で、実際に畳むのは 402 の `info.input.queryParams` の名前——別の文書なので、ON の後は `requestQuery='refused'` の行数でも見ること。
  - **なぜ慎重か（W-2・推測であり未実測）**: 署名する値に要求 URL は入っていないが、売り手が `invoiceId` を要求ごとに発行して照合する実装や、`resource` を `req.originalUrl` から作って封筒の `resource.url` と比べる実装なら、引数なしの 402 で得た支払い条件を引数付きの要求に出すと落ちる。その場合の `settle_failed` は売り手ではなくこちらの都合。上の 4 の基準はこれを捕まえるためでもある。
- **採らなかったもの**: 「400 の本文（`missing_parameter`）を読んで再購入を止める」は入れていない。本文の文字列は売り手が選べるので根拠にしない。4xx の行は既に `inconclusive`（売り手の不履行に数えない）で、台帳の意味は変えていない。
- **残る懸念**: (1) 宣言が空（`queryParams: {}`）なのに必須の引数がある売り手は今も 400 になる（実測: `macropulse…/api/sentiment` は `{}` を宣言して `?pair=` を要求）。これは売り手の宣言不足で、vet402 は埋めない。払う前に落とすなら「スキーマの `required` の名前が URL にも宣言値にも無い」を根拠にできるが、行を書かずに飛ばすと 1 バッチ 1 件のレーンが同じ候補で詰まるので、status の設計ごと別件。(2) 支払い条件は引数なしの 402 から取る。引数で値段を変える売り手なら有料の要求は 402 で返る（`settle_failed`・従来と同じ扱い）。実測した 1 件（is-open）は引数付きの無払いでも 402。(3) 例の値は売り手が選ぶので、古い日付などで 4xx が返ることはありうる（`inconclusive` に入る）。
## 2026-09-20 JST — 公開 export に「何を送ったか」「tx を名指したのは誰か」の 3 列、遅延回収の件数の開示、前後比較のスクリプト（vet402.com コア・ブランチ `feat/export-request-body`・push と独立レビューは依頼元）

- **何を変えたか**:
  - **A-1 export.csv の末尾に 3 列**（既存 11 列の名前・順序・意味は変えていない。列の正典は `src/lib/observatory/export-columns.ts`）:
    - `request_body` = `declared` / `empty` / `none` / 空。元は行の `raw_response_meta.requestBody`（2026-09-17 から POST に記録済みだった）。**空は「記録なし」で、`empty` に倒さない**——2026-09-17 より前の行、2026-09-20 より前の本文なしの要求、有料の要求を出していない行（no_402・no_eligible_accept …）。過去の行は遡って埋めていない。行はメソッドを持たず、`x402_endpoints.method` は「いまの掲載」の値なので後から言えない（本番に「掲載は GET・行は declared」が 1 行ある）。
    - `request_body_sha256` = `declared` の行の、**送ったバイト列**の SHA-256（小文字 hex 64 桁）。今日から記録（`raw_response_meta.requestBodySha256`）。それより前の declared 行は空。
    - `settlement_source` = `seller_claim` / `vet402_index` / 空（tx なし）。`vet402_index` は遅延回収（`recover-late.ts`）が索引から貼った tx。規則は照合器の `lateLinkOf` と同じ（`lateSettlement.txHash` があればいまの `tx_hash` と一致すること）なので、**取り消した遅延回収は `vet402_index` と名乗らない**。規則は `src/lib/observatory/settlement-source.ts`（JS と SQL を同じファイルから）。
    - 列名を依頼文の例 `request_shape` に**しなかった**: その語は L0 の unverified の理由として既に公開語彙にある（`vocabulary.ts`・methodology §2・別の意味）。値も方法論 §2 が既に公開している語（`requestBody: declared` / `empty`）に揃えた。
    - **本文そのものは出さない**。売り手の書いた文字列（最大 16KB）を vet402 が再配布しない。売り手の 402 は無払いで誰でも取れるので、読みたい人は一次情報を読める。hash は切り詰めていない（本文が公開なので隠せるものが無く、先頭だけにすると照合の手順が増えるだけ）。
  - **A-2 ランナーの記録**（`l1-runner.ts` に入れた変更は 2 つ。上限／予約／署名の関門は触っていない）: ① `rawResponseMeta` の 1 行——POST 以外にも `requestBody: "none"` を残し、declared には `requestBodySha256` を添える（`request-body.ts` の `requestBodyRecord`）。`none` は「本文なしで要求を組んだ」の意味で、fetch が throw して売り手に届かなかった行にも載る。② 下の C-ⓒ の `payerFundsUnreadable` の配線（`L1BatchSummary` の型・初期値・`publicL1Summary` の白名簿・`onPayerUnfunded` の 1 行）。どちらも記録と summary だけで、署名するかどうかの判定には入っていない。
  - **A-3 遅延回収の開示**: `/api/v1/observatory/state` に `l1.settledLateLinked`（settled のうち索引が tx を貼った件数。証拠の強さ 2 層とは別の軸で、その和に入らない）。`/observatory/state` の表に同じ 1 行。エンドポイント頁の Result セルに「tx from our index」の印と説明の段落（該当行があるときだけ）。purchases API の各行にも `settlementSource`（読み手が同じなので自動的に出る。openapi に追記）。`/decision` の `facts.l1` は触っていない。
  - **A-4 文書**: methodology §2（request_body の 2 列）・§6 に「Who named the transaction」の段落（窓の幅は `recover-late.ts` の定数から描画、件数は state と同じ reader から）、`docs/openapi.yaml`（export の列の説明を新設・`settledLateLinked`・`settlementSource`）、`public/llms.txt`、state API の disclaimer。**`held_reason` はもう末尾の列ではない**ので、methodology の「in its last column」と corrections の「at the end of export.csv」を列名で指す形に直した。`docs/claims.yaml` に 4 件（本番に当たる check は `l1.settledLateLinked >= 1` の 1 件だけ。残りは `check: null` + 理由）。
  - **B `scripts/declared-body-before-after.mjs`**: 公開 export の CSV **だけ**を入力に（DB もリポの内部も読まない）、宣言本文の導入前後・同じ endpoint の有料 2xx 率を出す。切替時刻は CSV の最初の `declared` 行から導く。対照として「一度も declared で買っていない endpoint」と、その中の「切替後に `empty` で買った endpoint（宣言の無い POST）」を並べる。`payer_unfunded` の行と、有料の要求を出していない行は分母から外して件数を出す。旧い export（列なし）・declared が 0 行の export では**数えずに exit 2**（0% と書かない）。数字はどの文書にも書いていない——走らせて得る。
  - **C-ⓑ 直していない**（実測で取りこぼしが無い）。本番 2026-09-20: `x402_l1_purchases.network` は `eip155:8453` 8,016・NULL 223・Solana 121・`eip155:4217` 24・`xrpl:0` 7・`eip155:5042` 1、`settlements.chain` は `eip155:8453` 752,275・`eip155:4217` 34,367・Solana 109・`xrpl:0` 4・`eip155:5042` 1。**旧表記 `base` はどちらの表にも 0 行**。network が NULL の 223 行は `IS NOT DISTINCT FROM` で chain NULL としか合わず、chain NULL は 0 行なので誤結合も無い。
  - **C-ⓒ 小さく手当て**: `L1BatchSummary.payerFundsUnreadable`（残高を**読めなかった**チェーン名の配列）を足した。これまで `payerUnfunded` は「足りない」と「読めない」の合算で、cron は 200 のまま返す。管理リポの `vet402_l1_extra.py`（1 日 3 回この cron を叩く）は**非 2xx でしか ALERTS に書かない**ので、どちらも拾えていなかった（summary は state に保存されるだけ）。非 200 にはしなかった——XRPL の「手数料ぶんの XRP が足りない」も unreadable 扱いで、補充されるまで毎回 500 になり ALERTS を埋める。**こちらは鍵を出しただけで、管理リポ側がそれを拾うまで宿題 ⓒ は未完**（発注は依頼元）。

- **なぜ**: Probe402 の Zach に「宣言本文で買い始めて台帳で何が変わったかを 10 月上旬に公開する」と約束してあるが、公開 export にその購入が宣言本文で行われたかを示す列が無く、第三者が数え直せなかった。`settlement_source` は 2026-09-19 の公開面監査の宿題（自社に不利な方向の開示）。

- **そちらが知っておくべき影響**:
  - export.csv は 11 列 → 14 列。名前で読む利用者は無影響（管理リポの `vet402_l1_canary.py` は `csv.DictReader` で 3 列を名前で読むのを確認）。**行末を正規表現で読む利用者は壊れる**（このリポでは `tests/l1-held-rows.pg.test.ts` がそうだったので 11 列目を読む形に直した）。
  - `tests/l1-body-and-funds.pg.test.ts` の「GET の行の requestBody は null」は `"none"` に変えた（意図した挙動の変更）。
  - 管理リポ側への提案（こちらでは触っていない）: `vet402_l1_extra.py` で `summary.payerFundsUnreadable` が空でないとき、または `summary.payerUnfunded > 0` のときに ALERTS へ 1 行。
  - デプロイ直後は `request_body = none` と `request_body_sha256` の入った行がまだ無い（記録は今日のデプロイ以降の購入から）。

- **独立レビュー（BLOCK・Critical 1）を同じブランチの 2 本目で反映**:
  - **C1** 比較スクリプトが、切替後だけの CSV で「前 0% → 後 100%」と刷った。`cutover` は CSV の最初の declared 行、「前」は `at < cutover` だけだったので、窓が 2026-09-17 に届かない CSV では切替後に `empty` で買った行が「前」に入る（レビュアーの実測: 4 行・全行 2026-09-19 で 0/2 → 2/2）。`--days 3` なら今日でも、既定の 90 日でも 12 月中旬からは毎回そうなる。直し 2 つ: ① 「前」は `at < cutover` **かつ `request_body` が空**（記録のある行は定義上すべて出荷後）。② CSV の最古の行が出荷日（2026-09-17T00:00Z）以降なら、率を 1 つも刷らずに exit 2（"this CSV starts after the declared body shipped … widen --days"）。レビュアーの 4 行をテストに固定した。③（レビュー外・自分で足した）出荷日以降の**記録なし**の行（2026-09-20 より前の GET）も「前」に入れない——本番では最初の declared 行の 57 秒前から同じバッチの GET が並んでいて、①だけだとそれが「前」に残る。2026-09-20 に本番から読み取り専用で作った 90 日の CSV では、①〜③のどれでも**対になった endpoint の集計は 1 行も動かなかった**（窓が出荷日より前から始まる CSV には、旧規則で誤って「前」に入る記録ありの行が 0 行。動いたのは「前が無い／後が無い」で対にならなかった endpoint の内訳だけ）。壊れるのは窓が出荷日に届かない CSV で、それは②が止める。
  - **W1** 選択バイアスの注記が出力に無く、`--json` は注記 0 件だった。`compute` の戻り値に `notes`（① declared 集合は「本文を要る売り手」に偏った選ばれた集団で、改善幅は vet402 の要求の形が原因だった失敗の大きさであって宣言本文一般の効果ではない・対照は別の endpoint で統制群ではない ② 2026-09-17 以前に `{}` を送ったことは行ごとには証明できない ③ 窓の上限）を持たせ、人間向けの出力は同じ文言を印字する。一致はテストで固定。
  - **N1** `settlement_source` の規則の穴（`lateSettlement` に `replacedTxHash` があって `txHash` が無い行＝旧い回収で売り手の原文へ戻った行が `vet402_index` と出る形）は、**依頼元が 2026-09-20 に本番で 0 件を確認**。対応不要。
  - **N2** methodology §2 の「空セル」の列挙に「2026-09-20 より前の本文なしの要求」が抜けていた。openapi と逐語で揃え、テストで固定。**N4** `none` の説明の "sent" を "formed" に（送れていない行にも載るため）。**N5** 上の A-2 を実態に合わせた。
  - **再レビュー（SHIP）の宿題を 3 本目で反映**: ① `attempted_at` が ISO の日時でない行が 1 つでもあれば数えずに exit 2（空の 1 行で最古の行が `""` になり、上の②の関門が false で抜けて `before 0/1 → after 1/1` を刷った・再レビューの実測。本物の export では起きないが `--file` は手元の CSV を受ける）。② notes の言い過ぎ 2 箇所——「本文を要る売り手で `{}` では大半が落ちていた」はその run で測っていない固定文なので「402 が本文を宣言している売り手」までで切り、「measures how many」は時期の交絡が残るので「is at most how many」（上限）に。③ note を 1 つ追加——`http_status_paid` が空の行（タイムアウト・接続失敗）は 2xx でない側として分母に残り、vet402 側の通信失敗と売り手の拒否が同じ失敗に混ざる。④ 行数がちょうど 50,000 のとき stderr に打ち切りの可能性を 1 行（`--file` では応答ヘッダを見られない）。⑤ 出荷日の定数に「実デプロイは 09-16T18:02Z〜09-17T00:00Z の間・日境界に丸めた保守値」。
  - **origin/main（`7e95cc7`・LP の「5. Chains」節）へ載せ替え**: 衝突はこのファイルだけで、両方のエントリを残した。`reader.ts` は自動マージで main 側の変更は 1 行も落ちていない（`git diff origin/main` の削除行は自分の `withSettledTier` の 3 行だけ）。主張の関門の床は載せ替え後に 16 面すべて測り直し、**下がった面は 0**。methodology だけ自分の追記で 41 → 42 に上がったので、床を 42 に上げた（下げる更新は無い）。

- **残る懸念**: ① 前後比較の「前」は行ごとに `{}` を証明できない（方法論 §2 の記述に依る。スクリプトの冒頭と出力の note に明記）。② `vet402_index` の行が `settled` になる前（`settle_claimed` の間）も export では `vet402_index` と出る——status 列と併読すれば区別できるが、`l1.settledLateLinked` は settled だけを数える。③ claims のカナリア `l1.settledLateLinked >= 1` はデプロイが終わるまで本番に鍵が無く赤になる。

---

## 2026-09-20 JST — トップページに「5. Chains」節（チェーンごとの状態・件数は台帳から）／Arc の初購入が成立し Arc の行を settled へ（vet402.com コア・ブランチ `feat/lp-supported-chains`・origin/main `b17c6d9` へ載せ替え済み・push は依頼元）

- **何を変えたか**:
  - **節の追加** `src/app/page.tsx`: §4「Implemented and live」の直後に **§5 Chains** を足し、旧 §5「Status of this work」は **§6** へ繰り下げた（目次・節番号・アンカー `#chains`。`#status` は据え置き）。行は Base / Solana / Tempo / XRPL / Arc / Robinhood Chain (4663, mainnet) の 6 本。文言と状態の正典は `src/components/site/supported-chains-data.ts`、描画は `src/components/site/SupportedChains.tsx`。
  - **件数は静的に書かない**: 各レーンの「Settled purchases on record: N」は Fig. 1 と同じ読み（`stats.l1.byChain`）から引く。台帳は静的な状態語を**両方向に上書き**する（settled が 1 件でもあれば pending と言わない／読めた台帳に 0 件なら settled と言わない）。`l1.byChain` が空 = L1 を読めなかった、として件数も上書きも出さない（`totalEndpoints` は L0 カタログの件数で、L1 が読めたかを語らない）。
  - **Arc** `supported-chains-data.ts` の `ARC-SWAP`: `pending_first_purchase` → `settled_on_record`。Arc の行は他の稼働レーンと同じ「USDC over x402. Settled and reconciled purchases are on record.」になった。`pending_first_purchase` は型として残した（将来のレーンの初期状態・台帳に 0 件のときの落ち先）。
  - **導入文の凡例** `chainsLegend()`: 静的に pending の行が無くなったので、導入文が「pending when it is built but has not bought yet」を**常に**説明していると、読者は存在しない pending のチェーンを探すことになる。凡例は**実際に pending で描かれる行があるときだけ** pending を説明する（行と同じ 1 回の台帳の読みから決まる）。いま本番で出る文は「A lane is marked implemented when the public ledger holds a settled purchase on that chain, and building when the work has not shipped.」。
  - **凡例・台帳を読めなかった描画（独立レビュー W1・2026-09-20）**: `settledByChain === null` のときの状態印は台帳ではなくこのファイルの静的な状態から出ているので、凡例が「台帳が持っていれば implemented」と定義するのは、その描画では自分の定義どおりでない。null のときだけ「A lane is marked implemented when a settled purchase is on record, and building when the work has not shipped. The public ledger could not be read for this rendering, so the markers below are the last recorded state and no counts are shown.」を出す（読めなかったことを隠さない）。テストで両形を逐語固定。あわせて、`LANE_STATE_SENTENCE` と凡例の文は関門の断定語に掛からず抽出器から見えない（日付や件数を書き足すと無検査で通る）ことを `supported-chains-data.ts` の頭注に、LP の床が余白 0 であることを `tests/claims-registry.test.ts` の床の横に注記した（値は不変）。
  - **ラベルの寄せ** `src/lib/observatory/reader.ts`: L1 のチェーン別集計と L0 の `getObservatoryStatsByChain` の 2 箇所で、`chainLabel(row.network)` を `chainLabel(toCaip2(row.network))` にした（v1 スラグ `base` / `solana` / `xrpl` の行が CAIP-2 の行と同じラベルに畳まれる。L0 側は testnet 判定も寄せた後の id で行う）。**9/19 に main へ入った運営 endpoint の除外（`operatorExclusionPredicate`）・`catalogSnapshots`・`operatorEndpointsExcluded` には触れていない**（載せ替えの衝突は import 行だけで、main 側の import をそのまま残し `toCaip2` を足した）。
  - **Robinhood Chain の行**は RWA セッションと合意した固定文言のまま（日本語原文をファイルに残し、テストで英文を逐語固定）。

- **なぜ**: vet402 がどのチェーンで実際に買っているかを、LP の 1 箇所で行ごとに言い切るため。§4 は「全部いま動いている」、§6 は「まだ出していないものだけ」と言い切っているので、稼働と実装中が混ざる表はどちらにも置けず、独立の節にした。Arc は 2026-09-20 に初購入が成立したので、待ちの文言を残す理由が無くなった。

- **Arc の初購入（根拠）**: 2026-09-20 00:00:17 UTC・`api.exa.ai/search`・network `eip155:5042`（Arc mainnet）・USDC 7,000 units・tx `0xf38fb9962dbee2fc35bd156140bd623d3ce74b92efdcf6a50c5869126c0b6273`・status `settled`。チェーン上の確認は依頼元。こちらでは公開面で裏を取った: `GET /api/v1/observatory/export.csv` に同じ行があり、`GET /api/v1/observatory/state` の `l1.byChain` に `Arc: attempts 1 / settled 1 / delivered 1` が出ている（2026-09-20 取得）。

- **そちらが知っておくべき影響**:
  - LP の節番号が 1 つずれた（旧 §5 → §6）。コード内コメントの「§5」は直してあるが、外の文書が「LP §5 = Status」と書いていたらずれる。
  - 主張の関門（`tests/claims-registry.test.ts`）: 新しい節の散文には断定語（daily / every / all / only …）が 1 つも無く、抽出は `supported-chains-data.ts` 0 件・`SupportedChains.tsx` 0 件、LP は 10 件のまま（床 10 と同数）。**孤児なし・`docs/claims.yaml` の登録なし・床の変更なし。** 「Settled and reconciled purchases are on record.」に本番 GET の check を付けなかったのは、`l1.byChain` が配列で、添字の式は並びが変わると別のチェーンを見るから（9/19 G4 と同じ判断）。この文は台帳が読めれば台帳で上書きされる。
  - `/decision` の `facts.l1` のキー形・`/tokyo`・`/api/tokyo/*`・rwa 関連パスには触れていない。`l1.byChain` の `chain` の値は、v1 スラグの行があった場合にだけ CAIP-2 の行と同じラベルへ合流する（キーの形は不変）。

- **残る懸念**: LP の検出数は床ちょうど（10）。この節とは無関係だが、LP の断定文を 1 つ消すと床で赤くなる（狙いどおりの挙動）。

---

## 2026-09-19 JST — 上の関門修正に独立レビューの BLOCK（Critical 3・Warning 5）を反映（vet402.com コア・ブランチ `fix/claims-gate-coverage` 2 本目・push は依頼元）

- **何を変えたか**:
  - **R-C1** `docs/claims.yaml`: `check: null` の代わりに置いた根拠のうち、**テスト 7 本が実在しない名前**だった（`tests/catalog-diff.test.ts`・`tests/l1-budget.test.ts`・`tests/l1-budget.pg.test.ts`・`tests/l0-probe.test.ts`・`tests/l1-priority-hosts.test.ts`・`tests/settlement-verify.test.ts`・`tests/l2-schema.test.ts`）。実体は別名で全部あるので実在するものへ差し替え、どのテストが何を固定しているかまで書いた。ほかに出典の誤り 2 件——`delivery.ts` に `l2` は無い（実体は `l1-runner.ts:596` の `isDeliveryVerified`）、`release-packages.mjs` は `manifests[0]` のスコープ 1 つしか扱わない（`@vouchscore` へ出す経路はリポに無い）。**根拠が実在しないなら「登録すれば緑」と同じ**なので、`tests/claims-registry.test.ts` に「registry が名指す `src/…`・`tests/…`・`scripts/…`・`packages/…` のパスは全て実在する」検査を 1 本足した。
  - **R-C2** `src/lib/claims/extract.ts`: 関門の穴が残っていた。直前が**空白や `(`** だと散文の `/*` が今もコメント扱いで、そこから**ファイル末尾まで**が無音で空白になっていた（レビュアーの実測 2 例を再現: `A trailing glob (/*) is never expanded…` → 抽出 0 件）。閉じないブロックコメントはコンパイルできないので、**閉じ `*/` が後ろに無ければ開きとして扱わない**ようにした。
    **ただしこれで穴が塞がったわけではない。** `indexOf("*/")` はファイル全体を見るので、実ページのようにコメントが 1 つでもあれば条件は真になり、散文の `(/*)` は**次の本物の `*/` まで**を飲む。実測（2026-09-19）: `methodology/page.tsx` に `(/*)` を 1 つ入れると検出は **41 → 14**（27 件が消える）。抽出器の変更が消したのは「ファイル末尾まで無音で飲む」という無限の形だけで、**実際に塞いでいるのは下の床値検査**（14 < 41 で赤くなる＝無音ではなくなる）。
  - **R-C2b** そのうえで **面ごとの検出数の下限**を `tests/claims-registry.test.ts` に焼いた。断定を 5 件以上載せている **16 面すべて**に床を置き（methodology ≥ 41・docs/api ≥ 56・corrections ≥ 21・accuracy ≥ 16・faq ≥ 15・vocabulary ≥ 15・terms ≥ 14・state ≥ 14・LP ≥ 10 ほか）、合計 ≥ 300。さらに「**5 件以上の面は床を持っていなければ赤**」という検査を足したので、新しく濃い面が増えても床の無いまま通らない。`scripts/` で床を生成する案は採らなかった——生成器は現状に合わせて床を**下げる**こともでき、下がったことを人が見落とせば同じ穴になる。床は手で書き、生成する代わりに「床を持つべき面」のほうを検査する。
  - **R-C3** `methodology/page.tsx`: 「73% of organic calls」の出典は `l1-runner.ts` と `observatory-l1-priority.test.ts` のコメントだけで、そこが引く「要件定義v2 2026-08-14 §0.5」はリポに無く、URL も著者も無い（`rikocr8orh8` は出所を特定できない）。**数字ごと落とし**、「独立に報告された需要から選んだ（社内記録 2026-08-14）／その第三者の数字は再測定しておらず、読者が確かめられる出所を示せない／今の需要は register の 30 日呼出数で判断できる」に留めた。
  - **R-W1** `tests/claims-registry.test.ts`: 引用の照合が面をまたいでいて、別の面に登録した文が**まったく別の面の断定**を黙って通していた。`c.surface === file` で絞った。増えた孤児は 1 件（`/api/v1/accuracy` の「A rate is published only at …」が `/accuracy` 頁の登録に覆われていた）で、実装（`benchmark-report.ts:122` の `den >= MIN_SAMPLE ? rate : null`）とテスト（`accuracy.test.ts` の境界 2 本）を確かめて API 面として登録した。
  - **R-W2** 唯一の `check` が主張を見ていなかった（`license == "CC-BY-4.0"`）。`cite` の文字列そのものを見る式に変えた。
  - **R-W3** 下のエントリの「`latestSnapshot.fetchedCount > 0` をカナリアに載せた」は偽だったので事実に直した（実際は `check: null`）。
  - **R-W4** `methodology/page.tsx` の静的な「Four hosts」を `PRIORITY_SELLER_HOSTS.length` から描く形に。
  - **R-W5** §8「These pages publish facts …」を **"These observatory pages"** に 1 語だけ狭めた（`/leaderboard` との切り分けが claims.yaml の `means` にしか無かったのを、読者の見る頁に出した）。
  - **追加** `src/app/docs/api/page.tsx`: 上の裏取りで `@vouchscore/*` の「the same code」が**今は偽**と分かった（`npm view`: `@vet402/sdk` 0.6.0 / `@vouchscore/sdk` 0.3.0・maintainer はどちらも `vouchscore`）。「同じ npm アカウントから出ている・改名時の版で凍結・`@vet402/*` とは揃っていない」に直した。
  - **Note** パス実在検査が裸のファイル名を見ていなかったので、根拠に出る唯一の裸名 `vercel.json`（cron の定義＝「日次」の根拠）と `docs/…` を網に入れた。`docs/` は直前が `/` なら拾わない（そうしないと `src/app/docs/api/page.tsx` の尻尾を `docs/api/page.tsx` と誤検出する・実測）。抽出は 91 パス・欠落 0。
  - **Note** 上の R-C2 の 2 本のテストは「他にコメントが 1 つも無い fixture」なので、**実ページと違う理由で通っていた**。実ページ相当（後方に本物の `*/` がある）の fixture を足し、「これは床値が捕まえる／抽出器ではない」をテスト名と本文に書いた。

- **そちらが知っておくべき影響**: 公開文言が変わったのは methodology §6（73% を落とした）・§8（1 語）・§6 の「Four hosts」、および docs/api の npm スコープの段。カナリアは 58 件のまま（1 件の式が `license` → `cite` に変わっただけ）。関門のテストは 32 → 37 本。

- **残る懸念（1）**: 散文の `(/*)` は実ページでは今も次の `*/` まで飲む（上の R-C2）。抽出器を本当に直すには JSX を構文解析するしかなく、今回はやっていない。床値検査が唯一の防波堤なので、**床を下げる差分は必ずレビューで見てほしい**。
- **残る懸念（2）**: 抽出器の `CODE_SHAPED` が散文の `…2026),` を「コード」と読んでテキストノードごと落とす。今回それを自分の copy edit で踏み、docs/api の検出が 56 → 55 に落ちたのを**下限検査が捕まえた**（文言を戻して 56 に復帰）。`)` の扱いを緩めると 40 面すべてにコード断片が混じるので今回は触っていない。下限検査があるので黙って落ちることはない。

---

## 2026-09-19 JST — 主張の関門が公開面の 430 行を見ていなかった穴を塞いだ（vet402.com コア・ブランチ `fix/claims-gate-coverage`・2026-09-19 に origin/main `50bcb0e` へ載せ替え済み・push は依頼元）

- **何を変えたか**:
  - **G1** `src/lib/claims/extract.ts` の `stripComments`: 散文に出るスラッシュをブロックコメント／行コメントの開きと誤読し、そこから次の閉じまでを空白に潰していた。`/observatory/methodology` は `<code>/files/*</code>`（§6）で **430 行**、LP は `@vet402/*` で **25 行**が関門の外にいた。同じ形で `/ethonline` は JSX テキストに裸で置いた `https://…` の `//` で行の後半を、`TrackedLink.tsx` は正規表現の `\/` で行の残りを失っていた。JS/TS のコメントは前のトークンにくっつかないので、直前の 1 文字が語・パス・URL のスキーム・エスケープ・JSX テキストの先頭（`>`）なら開きとして扱わない（`opensComment`）。迷ったらコメントでない側に倒す——落として関門が盲になるより、拾って登録を迫られるほうが安全。
  - **G2** `tests/claims-registry.test.ts`: 上の 4 形の再現をテストで固定し、本物のブロックコメント（`{/* … */}`・日本語の監査メモ）が今までどおり落ちることも同時に固定した。あわせて、`allow_phrases` を当てる前に本文の両端を空白で埋めるようにした（JSX のテキストノードが `only after` ちょうどで切れると語境界が無く、限定用法と分かっている語が孤児になっていた）。
  - **G3** `tests/claims-registry.test.ts`: 引用の照合を空白正規化にした。生文字列の `src.includes(quote)` だと引用はソースの 1 行に収まる範囲しか書けず、**文の前半だけを登録すると後半が永久に未検査**になる（実際にそうしか書けない箇所があった）。抽出側は既に正規化しているので照合側を合わせただけ。
  - **G4** `docs/claims.yaml`: 関門が見えるようになった断定 31 件を 1 件ずつ実装・データに当てて処理した。28 件を登録、3 件は**裏付けが無いので文のほうを直した**。登録のうち本番 GET に当たる `check` を付けたのは 1 件だけ（`license == "CC-BY-4.0"`）——残りは「その主張を検査していない check」になるので `check: null` + `why_unverifiable` にした。とくに `l1.byChain.1.settled` のような**添字の式は使わない**（byChain は配列で、並びが変われば別のチェーンを見に行き、緑のまま見ていない所ができる）。カナリアは 57 → 58 件。
  - **G5** `src/app/observatory/methodology/page.tsx` の文言 3 箇所（下の「影響」）。

- **なぜ**: 2026-09-19 の監査で、公開面が自分の台帳と食い違う文が 6 件見つかり、そのすべてを関門（`tests/claims-registry.test.ts`）が素通りさせていた。関門に正解を書き写すのではなく、関門が見えていない経路を塞ぐのが目的。検出数は methodology **8 → 41**、LP **8 → 10**、全体 **268 → 304**。取りこぼしはゼロ（修正前に拾えていた 268 件は全部そのまま拾える）。

- **そちらが知っておくべき影響**（公開面の文言が変わった 3 箇所）:
  - **§4 Delisting detection**: 「The public discovery catalog is fetched in full daily.」は**読まれた日に偽**だった（2026-09-19 の本番 `latestSnapshot` は fetchedCount 1,065 / totalCount 1,071 で、同じ段落の次の文が「取得が欠けた日は delisting を判定しない」と書いている）。「re-fetched daily, and every fetch is compared with the catalog's own reported total for that day — both counts are published as `latestSnapshot`」に直した。**カナリアには載せていない**——`latestSnapshot.fetchedCount > 0` は取得が何日止まっても古い値で真を返し「日次であること」を見ないので `check: null` にし、`why_unverifiable` にその式を使ってはいけない理由を書いた（日次は vercel.json の cron `catalog-sync` が持つ）。
  - **§6 優先リスト**: 「these four carry the bulk of the organic call volume the public catalog reports」は vet402 の測定ではなく、`l1-runner.ts` のコメントが引く**外部調査（rikocr8orh8 の Bazaar survey・データ 2026-07-28・organic calls の 73%）**が出典だった。現在形の自社主張として書くのをやめ、出典と日付を明記して「第三者の 1 時点の測定で、vet402 は再測定していない」と添え、今の需要は register の 30 日呼出数の列で確かめられる、という形にした。
  - **§6 settled の定義**: 「at least 32 confirmations」の **32 が静的**だった。`settlement-verify.ts` の `REQUIRED_CONFIRMATIONS` から描画する。
  - （§2 の「we sent `{}` on every `POST`」は意味を変えず「every paid `POST` carried `{}`」に語順だけ変えた。JSX のテキストノードが `on every` の 2 語で切れて、登録できる引用が汎用的すぎる形になるのを避けるため。）

- **残る懸念**: §8 の「These pages publish facts …; they do not publish composite scores, rankings, or evaluative language about any operator.」は「These pages」＝観測所の頁・対象＝事業者、という読みに依存している。`/leaderboard` は合成スコアで順位づけした頁で、対象がエージェント／ウォレットという別物・別 API だから両立する、という整理で登録した（`method_only_the_cadence_differs_for_priority_hosts` の `means` に明記）。範囲の語を強めるかは対外文言の判断なので、そちらで見てほしい。

---
## 2026-09-19 JST — 横断監査の Warning 4 件: MPP の資格情報が別オリジンへ漏れる経路・Tempo だけ署名が予約の後・公開口が停止理由を返す・RPC の URL を伏せずに DB へ（vet402.com コア・push は依頼元）

- **何を変えたか**:
  - (1) `src/lib/net/safe-fetch.ts` に `SafeFetchOptions.sensitiveHeaders`（呼び出しごとの機微ヘッダ名・cross-origin の転送で固定名の表と一緒に必ず落とす。`SafeFetchCallOptions` にも入れたので `createSafeFetchImpl` の第 3 引数で渡る）。`l1-runner.ts` の有料レグは毎回 `sensitiveHeaders: [header.headerName]` を渡す。`mpp-payer.ts` の `createMppCredential` は**従来どおり売り手の `header` の名前を返す**（固定していない）。
  - (2) `l1-runner.ts`: Tempo（MPP）の `createMppCredential` が throw したら、`resolveReservationAsFailed`（settle_failed・`spent_units` 据え置き＝公開分母の中）へ落とさず、その場で `request_error`・`spent_units` 0・`raw_response_meta.phase = "mpp_credential"` へ倒す。outcome は `skipped`・`spent: 0n`。行は消さない（残す理由は下の W-2）。
  - (3) `l1-runner.ts` に `publicL1Summary`（`Omit<L1BatchSummary, "haltReason">` を明示的に組み直す白名簿）。`src/app/api/v1/demo/verify/route.ts` はこれを通した summary を返す。
  - (4) `redactForLog` を `src/lib/observatory/redact.ts` へ移し（`payer-funds.ts` は再輸出）、`l1-runner.ts` の blockhash / xrpl_signing_inputs / `resolveReservationAsFailed`、`settlement-verify.ts`・`settlement-verify-tempo.ts` の `rpc_unavailable` の detail を通した。
  - (4b) 同じ行で見つけた別件: `resolveReservationAsFailed` の `jsonb_build_object('error', $1)` は型が決まらず（`could not determine data type of parameter $1`）**この UPDATE は毎回落ちていた**（行は in_flight のまま残り、30 分後の孤児掃除が `request_error` として拾っていた）。`$1::text` のキャストを足した。
- **なぜ**: (1) 固定名の表（`authorization` / `x-payment` / `payment-signature` …）は我々が選んだ名前しか知らない。MPP の challenge は `header` パラメータで credential のヘッダ名を指定でき、`mpp-payer.ts` は `/^[A-Za-z0-9-]{1,64}$/` を通れば何でも採用する。売り手が `header="x-pay"` を返して有料リトライを 302 で別オリジンへ飛ばすと、署名済みの資格情報が第三者に渡った（x402 レーンは表にあるので守られており、MPP だけ非対称だった）。名前を `authorization` に固定しなかったのは、MPP のサーバが**自分が広告した名前でしか credential を読まない**から（`mppx/dist/server/Transport.js` の `getCredential`。`requiresAuth` の売り手は `Payment-Authorization` を使う）——固定すると払ったのに 402 が返り、我々の不具合を売り手の不履行として台帳に書くことになる。関門は漏れる経路（safe-fetch）側に置いた。(2) `createMppCredential` は mppx の `prepareTransactionRequest`（nonce・gas）で Tempo RPC へ出る。予約の後にあるので RPC が落ちると `settle_failed` に倒れ、`spent_units` が残った——一円も動いていないのに Tempo の別枠と共有 $25 が減り、その行が「売り手の不履行」として公開台帳（export.csv）に載る。資金切れ・日次枠は「行を書かない」で統一されているのにここだけ冤罪行だった。Solana / XRPL のように材料の取得だけを予約の前へ動かすことはできない（mppx は材料の取得と署名を 1 つの `createCredential` に畳んでおり、切り離すには Tempo の type 0x76 の封筒を自前で持つことになる）。丸ごと予約の前へ動かすと「署名したのに予約が取れない」（別枠・初回枠・同時実行）が起きて、`reserveSpend` を署名の前に置いた理由が壊れる。だから順番は変えず、失敗したら予約を解放する側にした。(3) `haltReason` の中身は `halted_by_operator: <運用者が書いた理由>` か `halt_flag_unreadable: <DB ドライバの error.message>`。同じルートの 503 の枝は「どの上流が不調かは admin 限定」としてわざと文言を伏せているのに、こちらが素通しだった。(4) `SOLANA_RPC_URL` / `TEMPO_RPC_URL` / `XRPL_RPC_URL` は `…/v2/<key>` の形を取りうる（公開面には出ていないことは監査で確認済み。DB には残る）。
- **影響**: 上限・予約（$1/購入・$25/UTC 日・チェーン別枠・単文の原子的予約）の意味は不変。`/decision` の `facts.l1` のキー形・`l2_*` の語・`/tokyo`・`/api/tokyo/*`・rwa は触っていない。公開の status は増えていない。挙動が変わる点: Tempo の署名器が落ちた候補は行が残らず、翌バッチでまた候補になる（`summary.skipped` に数える）。`POST /api/v1/demo/verify` の `summary` から `haltReason` の鍵が消える（`halted` / `disabledReason` は従来どおり返る）。`L1BatchSummary` に列を足すと `publicL1Summary` が型不足で落ちるので、「公開してよいか」を決めないと typecheck が通らない。
- **テスト**: `tests/safe-fetch-redirect-headers.test.ts`（宣言した名前は cross-origin で落ちる／同一オリジンでは残る／宣言していない独自ヘッダは落とさない／`createSafeFetchImpl` 経由）、`tests/l1-tempo-mpp.pg.test.ts`（新 2 件: 売り手が `header="x-pay"` を指定して cross-origin へ 302 したとき転送先に資格情報が乗らない——本物の safe-fetch を通す／Tempo の署名器が落ちたら行も支出も残らず Base は買う）、`tests/demo-verify-summary-whitelist.test.ts`（新規: `publicL1Summary` が `haltReason` を落とす／公開口の応答に鍵が無い）、`tests/l1-reservation-resolution.pg.test.ts`（新規: `resolveReservationAsFailed` が実際に settle_failed へ倒し `spent_units` を残し URL を伏せる／`releaseReservation` が署名前の in_flight だけを消す）、`tests/settlement-verify-tempo.test.ts`（Tempo・Base の `rpc_unavailable` の detail が伏字）。どれも修正前に赤を確認。
- **独立レビュー BLOCK への直し（同日・追加コミット）**: W-1 = この修正自身がログへ鍵を出していた。`logServerError` は `error.message` を素で console に出すので、`mpp_credential`・`xrpl_signing_inputs`・`purchase_after_reservation` の 3 か所は `redactedError(error)` で包む（伏せるが切らない——ログは診断のためにある）。伏字の正規表現を `(https?|wss?|postgres(?:ql)?):\/\/\S+` へ広げた（Solana の `Connection` は https の RPC URL から wss を内部生成し、誤り本文にはその形で出る）。取り残しだった `settlement-verify-solana.ts` / `settlement-verify-xrpl.ts` は、呼び手ではなく共通の `unavailable()` ヘルパの中で伏せる。残した素通し: DB の誤りを出す 5 か所（`resolve_reservation_failed`・`orphan_sweep`・`*_cap_read`・`first_purchase_quota_read`・`lane_floor_*`）と `observatory.l1.purchase`——後者は売り手の**公開 URL**（`UnsafeTargetError` の対象など）がその行の診断価値そのもの。W-2 = 予約行の DELETE をやめ、`request_error`（`spent_units` は 0 へ）で**残す**。`createMppCredential` の throw は一過性の RPC 障害だけではなく、gas 見積りが必ず revert する売り手なら毎バッチ同じ所で落ちる。行を消すと `dup` 判定（窓内の行の有無だけを見る）が空のままで翌バッチも先頭に戻り、Tempo のレーン枠（1 回 5 件・1 ホスト 2 件）を埋め続けてレーンが永久に 1 件も買わない。`request_error` は export.csv・decisions・backtest・`PAID_ATTEMPT_STATUSES` のどれにも入らないので冤罪にはならず、冷却の 3 連続と掃引の窓には数えられる＝必要な backoff がそのまま効く（DELETE の根拠にしていた「行を残すと公開台帳に載る」は事実誤認だった）。`spent_units` を 0 に戻してよいのは、ピンが `mode:"pull"` 固定で、pull の `createCredential` は署名した封筒を返すだけで送信しないから（push は broadcast 後に throw しうる）。W-4 = `safe-fetch` に `onCredentialsStripped`（落としたホップの from/to を 1 度だけ伝える。実際に機微ヘッダが載っていたときだけ）を足し、有料レグは境界を `raw_response_meta.credentialStripped` に残す。**この応答の status は変えない**——1 巡目で入れた「401/402 を `request_error` へ」は 2 巡目で撤回した（下の節）。最終 URL の origin を見る形は採らなかった——`Response.url` は手で作った `Response` では空で、転送を手で追うこの実装では当てにできない（落とした側が事実を言う）。W-3 = 判断のみ・コード変更なし（過去の `request_error` 10 件は遡及変換しない・methodology への追記も不要）。
- **レビュー後に足したテスト**: `tests/redact.test.ts`（新規: wss / ws / postgres / postgresql も伏せる・`redactForLog` は 300 字・`redactedError` は切らない）、`tests/settlement-verify-solana.test.ts` / `tests/settlement-verify-xrpl.test.ts`（`rpc_unavailable` の detail が伏字）、`tests/safe-fetch-redirect-headers.test.ts`（`onCredentialsStripped` が落としたホップだけを 1 度伝える／載っていなければ呼ばない／同一オリジンでは呼ばない）、`tests/l1-tempo-mpp.pg.test.ts`（署名失敗で `request_error`・`spent_units` 0・台帳もログも伏字・**次のバッチで再選択されない**／別オリジンへ転送された 402 が `request_error` で `spent_units` は残る）。どれも直す前に赤を確認。
- **レビュー 2 巡目（W-4 の撤回・出荷前）**: 資格情報を境界で落とした要求の 401/402 を `request_error` にする分岐は**入れない**（1 巡目で入れたものを外した）。有料レグは必ず `candidate.resourceUrl`——台帳で採点している売り手自身の origin——へ最初に出るので、境界が立つ時点で売り手は 1 ホップ目で署名済みの資格情報を受け取り終えている。つまり売り手は有料の口に `302 → 別オリジン` を 1 行足すだけで、$1 を引ける状態を保ったまま「払ったのに何も返ってこなかった」という観測を公開台帳から消せる（`request_error` は export.csv・decisions・backtest・`PAID_ATTEMPT_STATUSES` のどれにも入らない）。損失は冷却で 1 エンドポイント 1 窓 3 × $1 に収まるが、消えるのは台帳の意味のほうで、それがこの製品の資産。語の定義とも合わない（`request_error` = 我々のランナーが死んだという我々側の事実／`PAID_ATTEMPT_STATUSES` = 署名して実際に払った試行）。正直な売り手が巻き込まれる形は実在しうるが**まだ 1 件も観測していない**ので、数えられるようにだけした: 境界は `raw_response_meta.credentialStripped`（from / to）に残り、件数は `SELECT count(*) FROM x402_l1_purchases WHERE raw_response_meta ? 'credentialStripped'` で出せる。実在するほど多いと分かってから分母の扱いを決める。`onCredentialsStripped`（safe-fetch）と meta への記録はそのまま残す。あわせて drizzle / postgres の誤りを出す 5 つのログ（`resolve_reservation_failed`・`orphan_sweep`・`*_cap_read`・`first_purchase_quota_read`・`lane_floor_*`）にも `redactedError` を当てた（`postgres://` を正規表現に足したのにログへ当てていなかった。`observatory.l1.purchase` は売り手の公開 URL が診断価値なので素通しのまま）。
## 2026-09-19 JST — 段差は動かない（14 語の削除）と、env が外れた日に鳴る関門 1 件（vet402.com コア・`fix/public-surface-truth` 5 本目・push は依頼元）

- **何を変えたか**:
  - **K1** `/api/v1/observatory/history` の `disclaimer` と `docs/openapi.yaml`: 「段差は毎日前へ動き、窓が抜ければ消える」と書いたが起きない。`rollupDailyMetrics` は 1 日ぶんの完全な再導出（upsert + 不要 chain の DELETE）で、`rollupRecentDailyMetrics` が D-13..D を回す。**deploy 後の最初の走行で D-13 以降が新母集団になり、D-14 以前は二度と書き換わらない＝段差は D-13 に固定される。** 翌日以降は既に新母集団の日を焼き直すだけ。「待てば消える」と誤読させる後半を落とし、「その境界はそこに留まる——焼き直した日は焼き戻らない」に替えた。
  - **Note（関門）** `docs/claims.yaml` に `state_self_exclusion_is_configured` を追加。`assert: operatorExclusionConfigured == true`。2026-08-23 の事故の本体は「env が外れていて誰も気づけなかった」ことで、気づく経路は標準エラー 1 行しか無かった。**この便で `operatorExclusionConfigured` を公開したので、いま初めて式に書ける。** env が外れた日に `claims:canary` が赤くなる。
  - **Note（頁）** `state/page.tsx`: `(stats.operatorExclusionConfigured ?? true)` をやめ、**値が無いときは件数の文ごと出さない**。旧い形のキャッシュで「設定あり・除外 0 件」という確かめていない側に倒れるため。
- **そちらが知っておくべき影響**:
  - **この push が本番へ出るまで `npm run claims:canary` は 1 件赤い**（`state_self_exclusion_is_configured`・`actual undefined`）。参照している `operatorExclusionConfigured` がこのブランチで初めて出るフィールドだからで、主張が偽だからではない。ブランチのコードを載せたローカルへ同じ式を当てると緑（2026-09-19 実測）。**デプロイの成否は、この 1 件が緑に変わるかで確かめられる。**
  - **W6（関門の盲点）は依然このブランチでは直していない**。`src/lib/claims/extract.ts` の `stripComments` の誤読で、方法論 215 行・LP 22 行が走査の外にいる。**この変更の時点でも、公開コピーは関門を通り切っていない**（別便で対応中）。

## 2026-09-19 JST — 最終確認の BLOCK を反映: history の段差の書き方を実装に合わせ、除外の「設定されているか」を機械可読に（vet402.com コア・`fix/public-surface-truth` 4 本目・push は依頼元）

- **何を変えたか**:
  - **H1** `/api/v1/observatory/history` の `disclaimer` と `docs/openapi.yaml`: 「2026-09-19 より前の行は書き直していない・この台帳は上書きしない」と書いたが、実装は**毎回直近 `recomputeWindowDays`（既定 14）日を丸ごと再計算する**（`metrics-rollup.ts` の `rollupRecentDailyMetrics`・cron の呼び手）。同じ応答の `semantics`（"recomputed for the trailing 14 days on each run"）と正面から矛盾していた。段差は 2026-09-19 ではなく「最初の走行時点で窓に入っている最古の日」に立ち、窓が抜けるまで毎日前へ動く。そう書き直し、**「not edited in place」は落とした**（日次表については事実でない）。
  - **H2** `src/app/observatory/state/page.tsx`: `operatorEndpointsExcluded` に `?? 0`。`catalogSnapshots ?? []` と同じ理由（固定キーの `unstable_cache`・revalidate 300・デプロイ跨ぎで旧い形が返ると `undefined.toLocaleString()` で公開頁が 500）。
  - **H3** `operatorExclusionConfigured: boolean` を stats と `/api/v1/observatory/state` に追加（`operator-sql.ts` の `isOperatorExclusionConfigured`）。`operatorEndpointsExcluded` の 0 は「一致が無かった」と「名簿が空＝規則が no-op」を区別できず、区別していたのは `logServerError` 1 行だけだった。2026-08-23 に env が実際に外れていた前歴がある以上、spec で「0 は一致 0 件」と断定するのは「測っていないことを言わない」に反する。**アドレスそのものは出さない**（真偽だけ）。§2 の文も、名簿が空のときは「そういう住所が 1 件も登録されていなかった＝規則は no-op」と読める分岐にした。
  - **Note-1** §2 の差の印字をやめた。`testnetGap` は**別々にキャッシュされた 2 つの読み取り**（`observatory:stats` と `observatory:stats-by-chain`、各 300s）の差で、取り込みのズレがそのまま「testnet の件数」として断定され、負なら 0 に丸めて「testnet 0 件」と印字されていた。両方の実数だけを出し、差は読み手に引かせ、「別々の読み取りなのでその時点として読め」と添えた。
  - **Note-2** 母集団の 5 つ目（`/api/v1/accuracy` の `coverageWeekly`・`coverage-report.ts`）と、買い手側に残っていた逐語コピー（`l1-runner.ts` の候補 SQL）を同じ `operatorExclusionPredicate` へ寄せた。**逐語コピーはこれで 0 になった。** 候補 SQL は以前「denylist が空なら句ごと空」で、いまは `AND true` ——結果は同じで、違いは空なら 1 回鳴ること。空のとき述語がちょうど `true` であることをテストで縛った。
  - テスト: `observatory-operator-sql.test.ts`（no-op の形）、`observatory-reader.test.ts`（`operatorExclusionConfigured` の真偽・空名簿では自社も数に入ること・`coverageWeekly` の母集団）。
- **そちらが知っておくべき影響**:
  - `/api/v1/observatory/state` に `operatorExclusionConfigured` が増えた。`/api/v1/accuracy` の `coverageWeekly.listed` / `l0_measured` / `l1_measured` が、自社 endpoint がカタログに在る日だけ下がる（2026-09-19 実測では該当 0 件）。
  - `/api/v1/observatory/history` は **deploy 後の最初の走行で直近 14 日が新しい母集団に書き直される**。段差はその窓の最古の日に立ち、以後毎日前へ動く。
  - **W6（関門の盲点）は依然このブランチでは直していない**。`src/lib/claims/extract.ts` の `stripComments` の誤読で、方法論 215 行・LP 22 行が走査の外にいる。**この変更の時点でも、公開コピーは関門を通り切っていない**（別便で対応中）。

## 2026-09-19 JST — 再レビューの BLOCK を反映: 自己除外の述語を 1 本にし、経路 3 の理由を決め打ちしない（vet402.com コア・`fix/public-surface-truth` 3 本目・push は依頼元）

- **何を変えたか**:
  - **C-new** `/corrections` §1b と `corrections/route.ts:27`: 経路 3 の原因を「署名の束縛が無かった」と 1 つに決め打ちしていた。`withdrawLateLink` は `TRANSIENT_REASONS` を外れた**恒久否定の全理由**で呼ばれる（`settlement-verifier.ts:465-472`）ので、`no_matching_transfer`・`tx_reverted`・`tx_hash_reused`・`amount_mismatch` でも経路 3 になる。その理由は同じ行の `after.lateLinkWithdrawn` に載って公開されるため、**自分の行が自分の説明文を否定する**。「照合器はその転送がその購入のものだと確認できなかった——理由は行の `after.lateLinkWithdrawn` に載る」に替えた。「tx が struck off」も、`settle_claimed_unverifiable` 由来の行は売り手の原文 hash が戻る（`settlement-verifier.ts:285-295`）ので「vet402 が貼った tx を外す」と読める文にした。
  - **V1** `src/lib/observatory/operator-sql.ts` を新設し、`operatorExclusionPredicate(alias)` を 1 本に。`reader.ts` の 3 箇所（`getObservatoryStats` / `getObservatoryStatsByChain` / `getUnverifiedBreakdown`）が逐語で持っていた同じ述語を差し替え、**母集団が 4 つ目として残っていた `getCoverageShare` にも当てた**。W1 は「片方にだけ在る」ことで起きた事故なので、写経を増やさず経路に関門を置いた。別名は `^[a-z_][a-z0-9_]*$` で機械的に縛る。
  - **V2** 頁の文で保証しない。① denylist が**空**なら 1 プロセス 1 回だけ鳴らす（`observatory.operator_denylist_empty`）。② **一致 0 件では鳴らさない**——env が入っていて自社 endpoint がカタログに無ければ 0 件は正常で、そこで鳴らすと本当に外れた日の 1 行が埋もれる。③ 除外が**今日何件取り除いたか**を `operatorEndpointsExcluded` として stats と `/api/v1/observatory/state` に出し、§2 はその件数を印字する（依頼元の実測どおり、本番では 0 になる見込み）。**読み取り経路で鍵から導出する案は採らなかった**——公開頁のプロセスに署名鍵を読ませることになり、`operator.ts` を依存の軽いまま保つ設計とも矛盾するため。
  - **V3** `/corrections`「Until 2026-09-04 this page called all {N} of them」の N が取得上限 500 に張り付いたままだった。当時の実数 484 を定数 `ROWS_IN_LOG_2026_09_04` にした。
  - **V4** 表の sr-only キャプションと本文の「promotion」を `changes` の語に揃えた。
  - **V5** `metrics-rollup.ts` の L0・L1 の 2 クエリにも同じ述語を通した。**過去の rollup 行は遡って書き換えていない**（台帳を書き換えない）ので、2026-09-19 を境に段差が出得る。それを `/api/v1/observatory/history` の `disclaimer` と `docs/openapi.yaml` に 1 行書いた。
  - **Note** `docs/claims.yaml` の `faq_settlement_reread_is_chain_specific` のコメント（「check を XRPL の式へ替えた」）が中身（`check: null`）と食い違っていたので消した。`why_unverifiable` の関数名 `verifySettlement` → `verifyL1Settlement` に訂正。
  - テスト: `tests/observatory-operator-sql.test.ts`（新規・述語と fail-loud）、`observatory-reader.test.ts`（coverage7d の母集団・`operatorEndpointsExcluded`）、`observatory-metrics-rollup.test.ts`（ロールアップの除外）。
- **そちらが知っておくべき影響**:
  - `/api/v1/observatory/state` に `operatorEndpointsExcluded` が増えた。`coverage7d.activeEndpoints` と `/api/v1/observatory/history` のチェーン別件数が、自社 endpoint がカタログに在る日だけ下がる（依頼元の 2026-09-19 実測では該当 0 件なので、当面は動かない見込み）。
  - **`VET402_OPERATOR_PAYTO` が本番から外れると、サーバーログに `observatory.operator_denylist_empty` が 1 回出る。** これが出たら自己除外は no-op になっている。
  - **W6（関門の盲点）は依然このブランチでは直していない**。`src/lib/claims/extract.ts` の `stripComments` の誤読で、方法論 215 行・LP 22 行が走査の外にいる。**この変更の時点でも、公開コピーは関門を通り切っていない**（別便で対応中）。

## 2026-09-19 JST — 上の公開面修正に独立レビューの BLOCK（Critical 3）を反映（vet402.com コア・ブランチ `fix/public-surface-truth` 2 本目・push は依頼元）

- **何を変えたか**:
  - **C1** `public/llms.txt:111`: 同じファイルの 14 行下は直っていたのに、機能一覧の「real USDC purchases on Base and Solana mainnet」が残っていた。`l1.byChain` を指す形へ。
  - **C2** `src/components/site/faq-data.ts:53`（`/faq`「Which chain does vet402 support?」）: 「the re-read exists for these two only」が本番で生きていた。Arc の照合器も実在する。methodology §6 と同じ「チェーンごとの束縛材料＋実績は `l1.byChain`」へ。`docs/claims.yaml` の登録（旧 `audit_e_solana_settlements_are_reread`）は `l1.settled >= 1452` という**その主張を検査していない check** で緑にしていたので、id ごと `faq_settlement_reread_is_chain_specific` に置き換え、`check: null` + why_unverifiable にした。
  - **C3** `/corrections` §1b と `src/app/api/v1/observatory/corrections/route.ts:27`: 「昇格」「2 経路」は偽だった。同じ表に `settle_claimed → settle_claim_refuted`（売り手に不利な降格）と、`withdrawLateLink` が書く **before=settle_claimed / after=貼る前の status**（vet402 が自分の推定を取り消した行）が入る。見出しを **Ledger status changes** に改め、経路を 3 つで書いた（売り手の申告の再読／vet402 の索引が貼った行——`LATE_RECOVERABLE_STATUSES` の 3 status／貼った推定の取り消し）。
  - **W7** `/corrections` の見出し件数: `listCorrections({limit:500})` の配列長を件数として出していて、本番では上限に張り付き「Ledger promotions: 500」と表示していた（2026-09-04 監査 P1-11 と同種）。`countCorrectionsByReason()`（`count(*) FILTER`）を足し、見出し・本文は全件数、表は読み込んだ分だけ描く。
  - **W1** `src/lib/observatory/reader.ts` `getObservatoryStatsByChain`: §1 の総数は運営自身の endpoint を母数から外すのに、チェーン別集計は外していなかった。**文で言い訳せず除外を揃えた**（同じ頁の 2 表が別の母集団を数えるのを止める）。これで §1 と §2 の差はテストネットだけになる。`/observatory/state` §2 にも自社除外の 1 文を足した。**本番の byChain の各行が自社 endpoint のぶん減る。**
  - **W2** `src/app/observatory/state/page.tsx`: `stats.catalogSnapshots ?? []`。`getObservatoryStatsCached` は固定キーの `unstable_cache`（revalidate 300）なので、デプロイ直後に旧形の値が返ると公開頁が 500 になりうる。
  - **W3** `src/app/page.tsx:306`: 「Each figure **here** carries the strength of the evidence behind it」は LP が保証していない（LP が出す L1 の数字は `endpointsSettled` 1 本）。「弱い層を強い層へ丸めない・2 つの件数を別々に出す」＋ `/observatory/state` への導線に狭めた。
  - **W4** `src/app/page.tsx:732`: L0 の誤判定率は `/api/v1/accuracy` の `l0` にしかなく、CTA 先の `/accuracy` の HTML には出ていない（本番実測）。**/accuracy に新しい節を作らず、文を数字の在り処（API）に合わせた**——新しい公開節はそれ自体が新しい主張を増やし、関門の登録も要るため。
  - **W5** `docs/claims.yaml`: 前便で足した check 付き 5 件が、いずれも**その主張を検査していない**式だった（例: `corrections.0.reason == "settlement_backfill"` は最新 1 行の種別しか見ない）。5 件とも `check: null` + why_unverifiable にし、代わりにどのコードとどのテストが守るかを書いた。**canary の緑をこの 5 件の裏付けにしない。**
  - **W8** `src/app/observatory/page.tsx:128`: 「fetched N of catalog M」が何のカタログか書いていなかった（B1 以降 Bazaar の値だけになった）。「Bazaar catalog snapshot」と名指し、title に MPP ディレクトリは別取得だと書いた。
  - **N2** `reader.ts`: snapshot 行の無制限読みを `DISTINCT ON (source)` に。
- **そちらが知っておくべき影響**:
  - **N3: 管理リポの `scripts/grant-figures.py` の `snapshotFetched` が 1,065 → 約 28,000 に変わる**（`latestSnapshot` が MPP ディレクトリから Bazaar へ移るため）。`grant-figures.py --check` がドリフトを鳴らすので、記録側を取り直すこと。
  - `/api/v1/observatory/state` の `byChain`（L0・チェーン別）の件数が**自社 endpoint のぶん下がる**。`totalEndpoints` は前から除外済みなので動かない。
  - **W6（関門の盲点）はこのブランチでは直していない**。`src/lib/claims/extract.ts` の `stripComments` が、散文に出てくるスラッシュとアスタリスクの並び（方法論の `files` 配下のワイルドカード、LP の npm scope）をブロックコメントの開きと誤読し、次の閉じまでを空白に潰す——方法論 215 行・LP 22 行が関門の外にいる。**この変更の時点では、公開コピーは関門を通り切っていない**（別便で対応中）。

## 2026-09-19 JST — 公開面が自分の台帳と食い違っていた 8 箇所を直した（vet402.com コア・ブランチ `fix/public-surface-truth`・push は依頼元）

- **何を変えたか**:
  - **A1** `src/app/observatory/methodology/page.tsx`: 「照合器は Base・Solana・Arc だけ」を、チェーンごとの束縛材料の列挙に置き換えた（Base/Arc = EIP-3009 の authorization nonce、Solana = 自前 memo、Tempo = TIP-20 `TransferWithMemo` の indexed memo、XRPL = 署名した blob の hash）。§6 のチェーン列挙（Base・Solana・Arc）は手書きをやめ「レーンが開いているチェーン／実績は State of x402 の表」に。Tempo の段の「まだ 1 件も買っていない・1 件も照合していない」も落とした（本番は settled 14・すべて nonce 束縛）。§0 の「x402 on XRPL はカタログ外の例」も落とした。
  - **A2** `src/app/api/v1/observatory/state/route.ts` の `disclaimer`: 同じ応答の `byChain` に XRPL が居るのに「例えば XRPL は測定母集団の外で byChain は 0」と書いていた。例示を外し、「読んでいない discovery surface が母集団の外」「一部だけカタログに載るチェーンは小さい件数で出る」に。
  - **A3** `src/app/observatory/state/page.tsx` §2: L1 が買っているチェーン名の手書き（Base・Solana・Arc）をやめ、§3 の by-chain 表を指す形に（二度と腐らない）。`docs/claims.yaml` の登録も新しい文に合わせた。
  - **A4** `src/app/corrections/page.tsx` §1b と `src/app/api/v1/observatory/corrections/route.ts`: 「昇格はすべて売り手の申告」は誤り。直近 500 行のうち 100 行（`delivered_no_receipt→settle_claimed` 77・`settle_failed→settle_claimed` 23）は vet402 自身の決済索引が貼った行（`recover-late.ts`）。2 経路あること・貼った行も `settle_claimed` 止まりで同じ照合器を通ること・`Before → after` でどちらか分かることを書いた。
  - **B1** `src/lib/observatory/reader.ts`: `latestSnapshot` が `ORDER BY snapshot_date DESC LIMIT 1` でタイブレーク無しだった。snapshot は `(snapshot_date, source)` の複合キーで毎日 2 行（Bazaar・`mpp_directory`）書かれるため、本番では MPP 側（1,065/1,071）が返り、**29,337 件の表の見出しに「取得が不完全・暫定値」が付いていた**。主カタログを名指しで取り、`catalogSnapshots`（source ごとの最新）を新設。`/observatory/state` は取得時点を 2 本別々に出す（"Bazaar catalog as of … / MPP directory as of …"）。`/observatory` の register 行も同じ修正。
  - **C1** `src/app/page.tsx` Figure 1: L1 行の分母が先頭行（29,337）ではなく `l1.endpointsAttempted` であることを caption に明記し、その率を既存の stats から算出して出す。
  - **C2/C3** `src/app/observatory/state/page.tsx`: Inconclusive の子 3 行の分母を attempts に揃え（settled 比は括弧で併記）、§2 の冒頭に §1 との分母差（テストネット込み／mainnet のみ）の 1 文を足した。
  - **D1** `src/app/page.tsx`: 「Every past verdict and its outcome, misfire rate included」は本番の `observedVerdicts` が 0・率は null なので、「標本のある L0 の false-fail / false-pass は今出す・判定結果の率は標本ができるまで出さない」に直した。
  - **D2** `src/app/page.tsx`: 「Nothing on this site is an estimate.」を降ろした（`settledAmountPayeeOnly` が settled の 44.7% あり、同じサイトが「同じ価格・同じ受取先の別 listing でも満たせる」と開示している）。実装が保証している「証拠の強さを添えて出す・弱いものを強いほうへ丸めない」に。
  - **E（一部）** `tests/claims-registry.test.ts`: 関門の走査範囲に **公開 API ルートの散文** を足した（`src/app/api/**/route.ts`）。そこで孤児になった 11 件を `docs/claims.yaml` に登録し、SQL の echo 1 本を `allow_phrases` に。
  - `docs/openapi.yaml`: `l1.byChain` に `inconclusive` が無かったドリフトを解消。`latestSnapshot.source` と `catalogSnapshots` を追記。
  - `tests/observatory-reader.test.ts`: B1 の回帰テスト（同日 2 source を入れて、主カタログの行が返ること・別カタログの不完全取得が主カタログに付かないこと・`catalogSnapshots` が両方出すこと）。
- **なぜ**: どれも事実のほうが正しく文言が古い。「測っていないことを言わない」が憲法なので、自分の台帳と食い違う公開文は最優先で落とす。
- **そちらが知っておくべき影響**:
  - `/api/v1/observatory/state` の `latestSnapshot` が **値ごと変わる**（MPP の 1,071/1,065 → Bazaar の実数）。`latestSnapshot.source` が増え、`catalogSnapshots` が新設。これを読んでいる下流があれば当たること。
  - `npm run claims:canary` は 63/63 緑（2026-09-19 実測）。
  - **E は途中まで**。抽出器 `src/lib/claims/extract.ts` の `stripComments` が、散文に出てくる `/` と `*` の並び（方法論の `<code>/files/*</code>`、LP の `@vet402/*`）を**ブロックコメントの開き**と読み、次の閉じまでを空白に潰している。方法論は 215 行（A1 の文を含む）、LP は 22 行（D1 の文を含む）がそれで関門の外にいた。直すと孤児が 31 件出る（いずれも今回触っていない既存のコピー）ので、登録はこのブランチに載せず別便にした。

## 2026-09-19 15:40 JST — `/api/health` が毎日 03:00〜11:00 JST に 503 degraded を返していた原因: 評判索引（index-feedback）が 1 日 1 回だった（vet402.com コア）

- **何を変えたか**: `vercel.json` に `/api/cron/index-feedback` を 3 本足した（`0 8`・`0 14`・`0 20` UTC。既存の `0 2` と合わせて 6 時間おき）。コードは変えていない。
- **なぜ**: 本番 `health_snapshots` の直近 60 時間を時間別に数えると、02:00 UTC の索引の直後から約 16 時間は `scoring=ok`、18:00 UTC 頃から次の 02:00 UTC までは `feedback_stats_unavailable(deadline:getLogsChunked)` で degraded だった（3 日とも同じ形）。未索引の tail が約 29,000 ブロックを超えると、リクエスト経路の live 走査が 2,500ms の期限に収まらない。管理リポの監視（uptime-cron）は 9/19 だけで 23 回失敗を記帳していた。
- **実測**: 9/19 15:20 JST に手で 1 回叩くと 6,563 ブロック・490 件を 1.2 秒で索引し `caughtUp:true`。1 回の費用は小さい。
- **影響**: Hobby の上限は「1 本の式が 1 日 1 回まで」（Vercel docs 2026-07-15 版で確認）。4 本とも日次式。Hobby は時刻精度が ±59 分なので、間隔は最大で約 7 時間。**cron を触ったので、この push のデプロイ成否を必ず見る**（2026-08-06 の前例）。
- 買い手側のスコア（SDK の SpendGuard が読む側）が 1 日 8 時間「確かめられない」を返していた、という意味でもある。期限や tail の上限（`FEEDBACK_TAIL_MAX_DAYS`）は動かしていない。
## 2026-09-19 JST — 遅延回収の対象を `delivered_no_receipt` / `settle_claimed_unverifiable` へ広げ、推定で貼らない・外れた推定を売り手の refuted にしない／XRPL の回収は署名済み blob の hash で束縛／XRPL の購入元が資金切れならレーンを閉じる（vet402.com コア・独立レビュー後に push）

- **何を変えたか**:
  - (1) `src/lib/settlements/recover-late.ts`: 対象 status を `LATE_RECOVERABLE_STATUSES = settle_failed | delivered_no_receipt | settle_claimed_unverifiable` に（これまで `settle_failed` だけ）。結び付けの条件（同じ chain・payer・pay_to・額ちょうど・−2 分〜+30 分の窓・他の購入が未使用の tx）は不変。`settle_claimed_unverifiable` の `tx_hash`（売り手の形式不正な原文）は索引の tx に置き換え、原文を `raw_response_meta.lateSettlement.replacedTxHash` に残す。`lateSettlement` には `priorStatus`（必ず）・`txHash`（貼った tx）を書き、訂正ログの `before` は実際の元 status / tx_hash。回収の UPDATE は `settlement_verified` / `settlement_verified_at` / `settlement_verify_reason` を NULL に戻す。行き先は従来どおり `settle_claimed`（settled とは名乗らせない）。
  - (2) 同ファイル・**推定で貼らない**（独立レビュー C1-a）: `match` に `count(*) OVER (PARTITION BY s.chain, lower(s.tx_hash)) AS tx_candidates` を置き、`chosen` は `tx_candidates = 1` を要求する。候補の購入が 2 行以上ある tx は誰にも貼らない（これまでは「先に試行した行」へ貼っていた。`rn_tx` は不要になったので外した）。
  - (3) `src/lib/observatory/settlement-verifier.ts`・**外れた推定を売り手の所見にしない**（C1-b）: `raw_response_meta.lateSettlement` を持つ行（tx を結び付けたのは売り手ではなく vet402）が `nonce_not_used`（EVM の EIP-3009 nonce・Solana / Tempo の memo・XRPL の blob hash）で落ちたら `refute()` しない。`withdrawLateLink` が status を `lateSettlement.priorStatus`（無い旧い行は `settle_failed`）へ、`tx_hash` を `replacedTxHash`（無ければ NULL）へ戻し、`settlement_verified*` は NULL、`hooks.l1` は発火させず、訂正ログに 1 行（`after.lateLinkWithdrawn = "nonce_not_used"`・reason は既存の `settlement_backfill`）。取り消した tx は `lateSettlement.rejectedTxHashes`（小文字）に残り、recover-late はそれを候補から外す（貼り直しでも持ち越す）ので往復しない。cron の応答に `lateLinksWithdrawn` が増えた（`refuted` には数えない）。
  - (4) recover-late・XRPL: network が `xrpl` で始まる行は `upper(settlements.tx_hash) = upper(auth_nonce)`（l1-runner が提出前に残す署名済み blob の hash）のときだけ結び付ける。`auth_nonce` の無い XRPL の行は貼らない。候補の行数は hash の束縛の後で数える。
  - (5) `src/lib/observatory/l1-runner.ts`: 残高の関門が XRPL の購入元に `payer_unfunded`（RLUSD 不足、または読めない＝ `xrpl_fee_unfunded` を含む）を返したら、1 回目で `xrplLaneUnavailable` を立て `summary.xrplLaneClosed = "payer_unfunded"`。`purchaseOne` は `payer_unfunded` の outcome に `payerChain` を返す。`xrplLaneClosed` は最初の理由を残す（`??=`）。
- **なぜ**: (1) 署名した EIP-3009 / XRPL Payment は、売り手の応答が何であれ有効期限まで生きている。`delivered_no_receipt`（200・レシート無し）と `settle_claimed_unverifiable`（形式不正の識別子）で終わった行も、2026-09-04 の `settle_failed` と同じくチェーンで決済され得るのに突合する経路が無かった。(2)(3) EVM の索引には nonce が無い。候補が 2 行ある tx を先に試行した行へ貼ると、外れた行は照合器が `nonce_not_used` → `settle_claim_refuted` + Registry の L1 fail にする——売り手は tx を名指していないのに「主張した tx が無かった」が公開に載る。対象 status を広げると競合する行が増える。(a) だけでは本当の持ち主が回収対象外の status にいる場合が残るので (b) も要る。本番の実測（依頼元・2026-09-19）: `lateSettlement` を持つ行は settled 173・settle_claimed 2・refuted 0——冤罪はまだ起きていないが経路は開いていた。(4) index-xrpl → recover-late の pg テストが無かった。書いたら、同じ売り手・同額の未決済 2 行で、別の blob に署名した先行の行へ tx が貼られた。(5) XRPL を優先したまま歩くと、残りのレーン候補は全部同じ関門で落ちて行も書かれず、Base でも買われない——資金が戻るまで、その売り手をどの経路でも測れない。
- **影響**: 上限・`reserveSpend`・残高の関門そのもの・`/decision` の `facts.l1` のキー・`l2_*`・`/tokyo` は不変。公開の status・訂正の reason は増えていない。`delivered_no_receipt` / `settle_claimed_unverifiable` → `settle_claimed` → `settled` と動く行が出る。候補が 2 行以上ある tx は回収されなくなる（以前は片方に貼られていた）。nonce を持たない旧い行の扱いは不変（`settled_tier = amount_payee_only` で開示）。late-link 行の `nonce_not_used` 以外の否定（`amount_mismatch`・`tx_reverted` など）は従来どおり refuted。XRPL の `payer_unfunded` の後、Base 先頭のレーン候補は同じバッチで Base で買われ、主ネットワークが XRPL の行は要求も出さず飛ばす。`summary.payerUnfunded` は XRPL について候補ごとではなく 1。他チェーンの資金切れは従来どおり歩き続ける。
- **出荷前の追加（2 巡目レビュー）**: (6) late-link 行の確定的な否定は **理由を問わず** 取り消す（`nonce_not_used` 限定をやめた）。`settle_claim_refuted` の公開定義は「売り手が指した tx を再読したら転送が無かった」（`vocabulary.ts`）で、late-link 行はどの理由でもその前提が偽。ただし索引と照合器は同じ 4 条件（chain・払い元・宛先・額）を見ているので、`nonce_not_used` 以外は計器の故障か reorg でしか起きない——取り消しと同時に `logServerError("settlement-verifier.late_link_unexpected_refutation", …)` で鳴らす（2026-09-04 P1-3 と同じ規律）。(7) 書き戻す `tx_hash` は SQL の `CASE` で決める: 戻し先（売り手の形式不正な原文）を別の行が既に持っていたら NULL で戻す——部分一意 index `x402_l1_purchases_tx_unique` に当たって throw すると、そのバッチの残りの行が照合されない。原文は `raw_settlement` と `lateSettlement.replacedTxHash` に残る。訂正ログには実際に書き戻した値を載せる。(8) 1 行ぶんの処理を `verifyOneRow` へ切り出し、ループ側で例外を受け止める: 落ちた行は触らず（次回のバッチが拾う）、`summary.rowErrors` に件数、ログに理由。1 件の DB エラーや RPC クライアントの故障が残りの行を道連れにしない。**行の失敗は cron が HTTP 500（`{ ok: false, error: "row_errors", rowErrors: n, … }`）で鳴らす**（3 巡目レビュー）——監視（`Takeshi_Automation/scripts/vet402_verify_settlements.py`）は例外と非 200 のときだけ ALERTS に書くので、200 で返すと全行失敗でも無音になり、しかも落ちた行は `attempted_at ASC LIMIT 200` の先頭に居座って後ろの行が永久に照合されない（`settled` を名乗らせる唯一の経路）。
- **テスト**: `tests/late-settlement-recovery.pg.test.ts`（新 status の回収・額／宛先／払い元／窓の不一致・使用済み tx・候補 2 行の tx はどちらにも貼らない（status またぎも）・候補 1 行の tx だけ貼る・`rejectedTxHashes` の除外と持ち越し・`settlement_verified*` の NULL 戻し・対象外 status）、`tests/settlement-verifier-late-link.pg.test.ts`（新規: 3 つの元 status それぞれで refuted にならない・`hooks.l1` が呼ばれない・status と tx_hash が戻る・同じ tx を二度拾わない／`priorStatus` の無い旧い行／回帰: 売り手が名指した tx の nonce 不一致は refuted + `hooks.l1`／late-link でも nonce が合えば settled／`no_matching_transfer`・`amount_mismatch`・`tx_reverted`・`payee_mismatch` も取り消して鳴らす・`nonce_not_used` では鳴らさない／戻し先の tx_hash が別の行に取られていれば NULL で戻しバッチは止まらない／1 行の失敗が `rowErrors` に出て次の行は処理される）、`tests/cron-verify-settlements-row-errors.pg.test.ts`（新規: 行の失敗で 500 + 本文に件数・失敗が無ければ 200 `ok:true`。失敗は DB の trigger で決定的に作る）、`tests/late-settlement-recovery-xrpl.pg.test.ts`（新規: 本番配線の `indexXrpl` + 偽の `account_tx`。正例 2・hash／額／宛先の不一致・2 行競合は hash の合う行・`xrpl:1` も束縛・`auth_nonce` 無し）、`tests/l1-xrpl-secondary-accept.pg.test.ts` / `tests/l1-xrpl-lane.pg.test.ts`（資金切れでレーンを閉じる）。どれも修正前に赤を確認。

## 2026-09-19 JST — Arc のレーン: カタログが Arc の accept を「先頭と別の payTo」で宣言している行を Arc で買えるようにした（vet402.com コア・独立レビュー SHIP）

- **何を変えたか**: (1) `x402-payer.ts` `selectAccept` に `declaredPayTosByNetwork?: Record<string, readonly string[]>`。**`preferNetworks` に入っていて、宣言 network（`e.network`）とは別のチェーンの accept** に限り、payTo の照合先を「カタログの先頭 `pay_to`」ではなく「カタログがそのチェーンについて宣言した payTo の集合」にする（EVM なので大小無視）。宣言が無い・空ならその accept も従来どおり先頭 `pay_to` と照合。優先していない accept（Base ほか）の関門は不変。(2) `l1-runner.ts` の候補 SQL（`targetsSql`）に `arc_declared_accepts`: その endpoint の `raw_accepts` のうち `network = eip155:5042`（完全一致）の accept を**生の JSON のまま**取る（SELECT リストの相関サブクエリ）。どの accept の payTo を「宣言された受取先」と数えるかは `x402-payer.ts` の `declaredPayTosFor(ARC_CHAIN, rawAccepts)` が決める——`selectAccept` が壁の accept に掛けるのと**同じ 1 本の述語**（`signableUsdcAccept`: 厳格な normalizeAccept → scheme exact → 固定 USDC → `assetTransferMethod` 未指定か eip3009 → `hasCanonicalUsdcDomain` → `isSignableEvmAccept`）を通った accept の payTo だけ。`Candidate.arcDeclaredPayTos` として `selectAccept` に渡す。(3) XRPL の W3 と同じ扱いを Arc に: カタログの `pay_to` が null の行では宣言額の免除を開かない（優先された別チェーンの accept にも宣言額との一致を要求）。
- **なぜ**: 本番の実測（2026-09-18T18:00Z のバッチ）。`https://api.exa.ai/search`（`e.network = eip155:8453`・`pay_to = 0x6d6e695b09861467c7d462f5aaf31cf3540b9192`・`price_amount = 7000`）は Arc のレーン枠で先頭に載った（Solana 5 件の直後に処理）が、`eip155:8453` の legacy accept（payTo `0x6d6E…9192`）で買われ、Arc では買われなかった。同じ行の `raw_accepts` は Arc の accept を `payTo = 0xB98eF29eb2be19Ae646A8FC0248255B90A332dbC`（`acceptId = arc-usdc-circle`・eip3009）で宣言している。`selectAccept` は先頭 accept の `pay_to` と一致する accept しか通さないので、Arc の accept は payTo の関門で必ず落ちていた。関門の意味（カタログに無い宛先へ払わない）は変えず、**払おうとしている accept 自身の宣言**を見るようにした。09-17 のテスト fixture は全 accept が同じ payTo で、この形を見ていなかった。
- **影響**: Arc のフラグ OFF なら全経路不変。ON のとき、レーン枠由来の exa 相当の行は Arc の eip3009 accept で買われ、台帳の行は `network = eip155:5042`・`asset = 0x3600…`・`pay_to = 0xb98e…`（選んだ accept の値）・別枠 arc・残高 arc。壁がカタログに無い payTo を Arc の accept に出したら Arc では買わず Base の legacy で買う。自己取引の関門（`isOperatorPayTo(accept.payTo)`）は選んだ accept の payTo に掛かる（pg テストで固定）。既存の規律はそのまま: 免除は `declaredPresent` かつ別チェーンかつ `preferNetworks`・宣言額が正の整数・相対上限 min(3×宣言額, $1)・優先は laneHead 由来の候補だけ・別枠を使い切ったらバッチ内で外す・settled/settle_claimed/非決済のある endpoint は対象外・GatewayWalletBatched は選ばれない。**挙動が変わる既存の 1 点**: `pay_to` が null の行で、優先された Arc の accept が宣言額と違う額のとき、これまでは 3 倍まで通ったが今後は飛ばして Base（`tests/x402-accept-preference.test.ts` の相対上限の fixture を pay_to ありに直し、W3 のテストを足した）。`facts.l1`・`l2_*`・`/decision`・`/tokyo`・rwa は触っていない。
- **独立レビュー BLOCK への直し（同日・追加コミット）**: W1 = 最初の版は宣言集合を SQL の述語（network・asset・assetTransferMethod）で作っていて、署名の関門より緩かった。GatewayWalletBatched の accept（`assetTransferMethod` 無し）・scheme が exact でない accept・`extra.salt` 付き・アドレスの形でない payTo まで「払ってよい受取先」に入り、カタログの Gateway accept が別アドレス（例 `0x77777777dcc4d5a8b6e418fd04d8997ef11000ee`）を名乗っていると、壁が eip3009 の accept にそのアドレスを載せればそこへ署名していた。述語を 1 本にした（上の (2)）。W2 = 宣言額が正の整数として読めない行（null・"0"・"0.01"・"1e4"・負）では宣言額の関門も相対上限も組めないので、Arc の宣言 payTo を使わない（その accept は従来どおり先頭 `pay_to` と照合＝main と同じく Base で買われる）。N3 = Arc の行の `asset` は定数 `ARC_CHAIN.usdc` で書く。
- **拒否理由の語**: 壁が断られるときの status の語が一部変わる。これまで Arc の accept は payTo の関門で先に落ちていたので、Arc の accept が宣言 payTo と一致するようになった壁では、額で断られたときの語が `payto_mismatch` ではなく `price_mismatch`（または `over_cap`）になる。払う・払わないの判定が緩む向きの変化ではない。
- **テスト**: `tests/x402-accept-declared-payto.test.ts`（exa の実物の accepts）・`tests/l1-arc-declared-payto.pg.test.ts`（修正を外すと 2 件が赤になることを確認済み）。レビューの 6 形（Gateway 別アドレス／scheme 非 exact／scheme・amount 無し／salt 付き／not-an-address／正規）は `declaredPayTosFor` の unit で固定、W1 の失敗シナリオは unit と pg の両方。
- **テスト**: `tests/x402-accept-declared-payto.test.ts`（exa の実物の accepts）・`tests/l1-arc-declared-payto.pg.test.ts`（修正を外すと 2 件が赤になることを確認済み）。
## 2026-09-19 07:23 JST — XRPL の有料要求が `invalid_payload` で断られていた原因: 封筒の `payload.invoiceId` が無かった（vet402.com コア・独立レビュー SHIP・本番 5f9c180）

- **本番の事実**: 2026-09-18T00:01:27Z、`https://macropulse.theaslangroupllc.com/api/session-brief`（GET・RLUSD "0.1"・payTo `rMnHeutYALco8RYFVcmuU4BCgSzBpPEh32`）へ `PAYMENT-SIGNATURE` 付きで要求 → HTTP 402、本文 `{"error":"payment_invalid","reason":"invalid_payload"}`。tx なし・残高不変。
- **原因**: 売り手が使う t54 の facilitator（`https://xrpl-facilitator-mainnet.t54.ai`）は、封筒の `payload` に **`invoiceId`（壁の `extra.invoiceId` の原文）** が無いと、tx の中身を見る前に `invalid_payload` で断る。我々は x402-foundation の参照実装（`@x402/xrpl` 2.26.0）に合わせて `payload: { signedTxBlob }` だけを送っていた。t54 自前の SDK は `payload: { signedTxBlob, invoiceId }` を送る。**tx 側（InvoiceID = SHA-256(invoiceId)・SourceTag・Amount = SendMax・Flags 0・LastLedgerSequence = validated + 32）は現行のままで通る**（Memo は不要）。
- **実測（2026-09-19・未入金の使い捨てウォレット `Wallet.generate()`・`/settle` は叩いていない・本番 seed には触れていない）**: facilitator の `/verify`（body は `{paymentPayload, paymentRequirements}`）へ (a) 現行の形 → `{"isValid":false,"invalidReason":"invalid_payload","payer":null}`、(a') 現行の形 + `payload.invoiceId` → `{"isValid":true,"invalidReason":null,"payer":"r…"}`、(b) 参照実装 `ExactXrplScheme` の payload → `invalid_payload`（`invoiceId` を足すと次は `source_tag_mismatch`——参照実装は SourceTag を付けない。そもそも `extra.areFeesSponsored:false` の無い t54 の壁を自分で断る）、(c) t54 SDK `XRPLPresignedPaymentPayer` の payload → `isValid:true`、そこから `payload.invoiceId` だけ抜く → `invalid_payload`。売り手の実物の壁へも 2 回だけ: 現行の形 → 402 `{"error":"payment_invalid","reason":"invalid_payload"}`（本番と同じ）、直した形 → 402 `{"error":"settlement_failed","detail":"SettleError: settlement_status_unknown"}`（verify は通り、未入金なので settle で落ちた）。
- **何を変えたか**: `src/lib/observatory/xrpl402-payer.ts` に `xrplPaymentPayload(accept, signedTxBlob)`（`{ signedTxBlob, invoiceId }` を 1 か所で作る・`extra.invoiceId` が無ければ throw）。`x402-payer.ts` の `encodePaymentHeader` の XRPL payload の型で `invoiceId` を必須に（無い payload を送る経路が型で通らない）。`l1-runner.ts` の XRPL 分岐はそれを使う。tx の構築・署名・hash（auth_nonce）は不変。テスト: `tests/xrpl402-payer.test.ts` に macropulse の実物の 402（XRP と RLUSD の 2 accept）と `/verify` が通った封筒の形を fixture で固定、pg テスト 2 本に `payload.invoiceId` の assert。
- **出し分けない理由**: 参照 facilitator（`@x402/xrpl` の `getExactXrplPayload`）は `payload.signedTxBlob` が文字列であることしか見ず、余分なキーは読まれない。我々が署名するのは `extra.invoiceId` と uint32 の `extra.sourceTag` がある accept だけ（`isBuildableXrplAccept`）で、これは t54 の方言そのもの。`sourceTag === 804681468` で分けると、別の tag を使う t54 互換の facilitator でまた同じ 402 を踏む。
- **影響・残る不確実性**: XRPL のフラグ OFF なら全経路不変。ON のとき PAYMENT-SIGNATURE の payload にキーが 1 つ増えるだけ。**入金済みのウォレットでの決済（settle）は未確認**——`/verify` は未入金のウォレットにも `isValid:true` を返した（残高・アカウントの存在・Sequence を見ていない）ので、settle の段で別の理由が出る余地は残る。初回の本番購入は 1 件だけ見て、`settle_claimed` → 照合までを確かめること。売り手が settle 失敗時に返す `{"error":"settlement_failed","detail":"SettleError: settlement_status_unknown"}` は「状態不明」で、blob は LastLedgerSequence まで生きている（未入金なので今回は載らない）。
- **一次出典**: t54 の仕様 https://xrpl-x402.t54.ai/docs/xrpl-scheme （Payload Format・Verification Process・Error Codes——`payload.invoiceId` は例に載っておらず、`invalid_payload` も Error Codes に無い。決め手は SDK のソースと `/verify` の実測）／ t54 SDK npm `x402-xrpl` 0.3.3 https://www.npmjs.com/package/x402-xrpl （`dist/index.js` の `XRPLPresignedPaymentPayer.preparePayment` と `buildPaymentSignatureHeaderForSignedBlob`: `payload: { signedTxBlob, invoiceId }`）／ https://github.com/t54-labs/x402-xrpl の `packages/xrpl-x402-standard.md`（SourceTag 804681468・invoice binding は Memo か InvoiceID）／ 参照実装 npm `@x402/xrpl` 2.26.0（`ExactXrplScheme.createPaymentPayload`: `payload: { signedTxBlob }`）。

## 2026-09-18 06:37 JST — Tempo の決済照合器が本物の決済 2 件を refute していた（memo は topics[3]）（vet402.com コア）

- **何を**: `src/lib/observatory/settlement-verify-tempo.ts` は `TransferWithMemo` の memo を **topics[3]**（indexed）から読む（data の 2 語目の形も読めるまま）。`src/lib/settlements/index-evm.ts` の event 宣言を `bytes32 indexed memo` に。テストの fixture を本番の receipt（`0xbd1049ed…95e8`）の形に直し、実物 1 件をそのまま固定。`/corrections` に 2026-09-18 の訂正を追加。
- **なぜ**: 本番の実測。Tempo の初購入 2 件（aviationstack `0x0883…12f5` $0.005・fal `0xbd10…95e8` $0.04）はオンチェーンで成立（status 1・購入元→受取先・額一致・我々の memo）していたが、照合器が memo を data の 2 語目と決めつけていて `nonce_not_used` → `settle_claim_refuted`（2026-09-17T18:45Z）。売り手への冤罪。テストの log の形は実物を読まずに想定で書いたものだった。
- **影響**: 出荷後に該当 2 行を `settle_claimed`・`settlement_verified = NULL` へ戻して再照合する（本番 DB の手当て・この節に結果を追記）。Tempo の決済索引は TransferWithMemo を decode できるようになる（MPP 帰属の memo が入る）。Base・Arc・Solana・XRPL の照合は不変。索引は、額を decode できない transfer log を行にせず `undecodable` に数えて `settlements.index_evm.undecodable_log` をログする（旧宣言では額 0 の行が黙って書かれる形だった）。
- **再照合の結果（2026-09-17T22:02Z・本番）**: 修正が本番に出た後（deploy `04b4edb`）、該当 2 行を `settle_claimed`・`settlement_verified = NULL` に戻し、`/api/cron/verify-settlements` を 1 回実行。応答 `scanned 5 / verified 3 / refuted 0 / deferred 2`。2 行とも `settled`・`settlement_verified = true` になった: `0x0883890465be42c6309786c62defb67917e521c6a70252bc6bbeaede264112f5`（block 39957104）、`0xbd1049edadb1b676fe51f65246b2b919ffb677ebff10a3d8a3ea6241aede95e8`（block 39973670）。`settle_claim_refuted` の Tempo 行は 0 件。

## 2026-09-18 JST — XRPL の secondary accept: Base が先頭・XRPL の RLUSD accept が 2 番目以降の行を XRPL のレーンで買う（ブランチ `feat/xrpl-secondary-accept`・未 push・独立レビュー待ち）

- **何を変えたか**: (1) `l1-runner.ts`: `LANE_SECONDARY_ACCEPTS.xrpl = true`。レーン枠の secondary の枝に XRPL 用の条件（`LANE_SECONDARY_ACCEPT_FILTER.xrpl`: raw_accepts の accept が `xrpl:0`・asset が RLUSD の hex か `RLUSD`・`extra.issuer` が固定発行者）を足し、Arc と同じ `NOT EXISTS (そのチェーンで settled / settle_claimed / 非決済の行)` つきで Base 先頭の行を XRPL の枠に載せる。候補に `xrplDeclaredPayTos`（raw_accepts が宣言した XRPL の RLUSD accept の payTo）を持たせた。(2) `purchaseOne`: XRPL レールの決定をカタログの `e.network` だけでなく「XRPL のレーン枠から来た候補（`candidate.laneChain === "xrpl"`）で、別枠が開いていて、この endpoint に XRPL の決済主張も非決済も無く、壁の 402 に宣言どおりの XRPL accept がある」ときにも入れる。通らなければ従来どおり EVM の `selectAccept`（Base）へ落ち、理由を行の `raw_response_meta.xrplLane` に残す。XRPL で署名したら `network = xrpl:0`・asset は hex・payer は XRPL のアドレス・別枠 xrpl・残高 xrpl。(3) `xrpl402-payer.ts` に `selectXrplSecondaryAccept`（純関数）: payTo は raw_accepts の宣言と**完全一致**（カタログの pay_to は 0x なので比べない・宣言に無い r アドレスへは払わない）。宣言額の免除は「宣言 network の accept が壁にあり EVM の `selectAccept` が宣言どおり通す・その accept が宣言 network のもの・宣言 network が XRPL でない・宣言額が正の整数・レーンとして優先された」ときだけで、免除された accept は min(3 × 宣言額, $1) 以下（"0.01" を 6 桁 units に直して比べる）。免除されない accept は宣言額と units で一致しなければ price_mismatch。(4) 1 バッチ 1 件のガードは XRPL のレーン候補にも掛かる（署名した後の候補は行を書かず飛ばす。Base でも買わない——買うとスイープ窓のあいだ XRPL の枠に戻らない）。secondary で署名の材料（Sequence 等）が読めないときは行を書かない。(5) SQL に要る固定値を `xrpl-constants.ts`（依存なし）へ分けた（`xrpl` パッケージをフラグ OFF のバンドルに入れないため）
- **なぜ**: 本番の実測（2026-09-18）。XRPL を主ネットワーク（`e.network = xrpl:0`）にする稼働中の行は 1 件だけ（x402.greenhead.io・RLUSD accept に invoiceId / sourceTag が無く unbuildable）。theaslangroupllc 系など約 1,600 件は `e.network = eip155:8453` で XRPL の RLUSD accept は 2 番目以降。レールを `e.network` で決めていたので、フラグ ON でも XRPL で 1 件も買えなかった
- **影響**: XRPL のフラグ OFF（または `XRPL_RPC_URL` 無し）なら Base・Arc・Tempo・Solana の経路は不変（枠は 0 行で、同じ行は従来どおり Base で買われる）。**ON のとき**、XRPL 枠に載った Base 先頭の行は XRPL で買われ、XRPL で 1 件署名した後のバッチ内の残りの XRPL 枠候補は Base でも買われない（スイープ窓で XRPL 枠へ戻すため）。我々の側の XRPL 障害（署名の材料が読めない）では 1 回目でレーンを閉じ、以降の枠候補は Base の通常経路で買う（`summary.xrplLaneClosed = "signing_inputs_unavailable"`）。カタログの pay_to が null の行では宣言額の免除を開かない。台帳の asset は常に大文字 hex。`/decision` の facts.l1 のキー・公開語彙は不変。XRPL で 1 度 settle_claimed 以上（または非決済）になった endpoint は次から Base に戻る（レーンの実績は 1 endpoint 1 回）。1 バッチ 1 件なので XRPL の掃引は 1 cron 1 件ずつ進む

---

## 2026-09-17 JST — MPP の L0 の公平: 雛形 `:rest*`・request_shape（推測した本文は送らない）・Accept-Payment・no_mpp_challenge・レーン枠のホスト上限（ブランチ `fix/mpp-l0-fairness`）

- **何を変えたか**: 本番の初回 L0（09-17 21:3x・mpp_directory 1,065 件: pass 265・fail 586）の fail を実物で 1 件ずつ確かめて直した。(1) `path-template.ts`: Express の修飾つき `:name*` `:name+` を雛形に（JS・PG 両方の正規表現）。`flightapi.mpp.tempo.xyz/airline/:rest*`（404 が 104 件の代表）は要求を出さず `unverified(path_template)`。directory の取り込みは Bazaar と同じ約束（行は残す・L0 は測らない・L1 は候補にしない）のまま。(2) `l0-probe.ts`: MPP を期待する endpoint（出どころ `mpp_directory` または network が Tempo）が **challenge 無しの 400/422** を返したら、`unverified`・理由 `request_shape`。壁は支払いを求める前に要求の形を検証した。vet402 は要求の本文を推測して送らないので、この endpoint は測れていない。**再試行はしない**（L0 は 1 要求のまま）。判定は `probeEndpoint` の中で完結するので、通常測定・demo/verify・異議の再測定・公開キューのどの経路でも同じ結果（テストで固定）。(3) MPP の L0（と L1 の無払い要求）に `Accept-Payment: tempo/charge`（mppx の client の既定値）——govlaws `/api/mpp/changes` は無いと 200 の HTML、有ると 402。(4) MPP を期待する endpoint が x402 の封筒だけの 402 を返したら `fail`・理由 `no_mpp_challenge`（方言は観測した封筒 v1/v2/both・`accepts_valid` は null）——nansen の `accepts_invalid` 20 件はこれ。(5) レーン枠の同一ホスト上限（下）。語彙（vocabulary.ts）に `request_shape` `no_mpp_challenge`、方法論 §2 に段落
- **外したもの（独立レビュー BLOCK・2026-09-18）**: 最初の版は、400/422 のとき売り手の OpenAPI の example／schema から本文を組んで 1 回再試行していた。丸ごと外した。理由: example から組んだ本文は売り手のハンドラが**受理する形**なので、壁が支払いを求めずに 2xx を返す実装では sign-up・SMS・fax などを実行させうる（`{}` と同じではない）・日次で繰り返す。方法論 §1 の「1 要求・副作用なし」も偽になる。加えて OpenAPI の取得が本番では SSRF ガードを通らず、schema の展開に上限が無かった。中立の観測所として、L0 は推測した本文を送らない
- **実物の原因（1 件ずつ取った・09-17）**: `accepts_invalid`（api.nansen.ai）= `Accept-Payment` を付けても `payment-required`（x402 v2・Base ほか）しか返さず MPP の challenge が無い → 売り手側・理由コードを `no_mpp_challenge` に分けて fail のまま。`price_mismatch`（agents.allium.so）= `/wallet/balances` `/wallet/balances/history` `/wallet/pnl` は directory 30000・壁 10000（他 10 endpoint は一致）→ 売り手側（directory が古い）・fail のまま。`price_mismatch`（govlaws.ai）= `/api/mpp/changes` は directory 30000・壁 60000 → 同じく売り手側。govlaws `/resolve`（400 "citation is required"）・`/search`（400 "query must be…"）・alphavantage（400 "symbol is required"）は `request_shape` の unverified になる
- **レーン枠の同一ホスト上限（2026-09-18）**: `laneFloorCandidates` は 1 レーンの枠（既定 5 件）の中で同じホストを最大 2 件にした（`budget.ts` `LANE_FLOOR_MAX_PER_HOST`）。間引いても枠を埋められるよう、レーンのクエリは枠の 8 倍（上限 200 行）を同じ並びで取り、先頭から拾う。間引いた件数は `summary.laneFloorHostCapped`（レーン別）に出す。本番実測（09-18 00:2x JST）: Tempo の初の実購入は成立（aviationstack `/v1/airports` $0.005・memo = `auth_nonce`・ガスは売り手負担）。一方、枠の先頭が stableenrich.dev の 8 endpoint で埋まり、どれも `fee_payer_absent` で拒否（支出 0）——同じホストで 2 バッチを空振りした。Tempo は 76 ホスト・265 候補
- **なぜ**: 方法論 §2「我々が正しく組めなかった要求から返る 400 は我々の限界であって売り手の不履行ではない」。MPP の壁は x402 と違い、本文・クエリの検証を支払いより先にする作りが多い（477 件の 400）。測れないものを失敗にしない——ただし測るために本文を推測もしない
- **影響**: x402（Bazaar）の L0 は変えていない（400 は従来どおり `no_402` の fail・Accept-Payment も送らない）。MPP の L0 も 1 endpoint 1 要求のまま（方法論 §1 は真のまま）。`request_shape` は /observatory/state の unverified 内訳では otherNotReached に入る。次回の L0 で fail 586 のうち 404 の雛形と challenge 無しの 400 が unverified に動く見込み（数字は次の実測で）。`facts.l0.fail_reason` に新しい 2 語が現れうる（列は自由文字列・openapi の形は不変）。`/api/cron/l1-purchase` の応答に `laneFloorHostCapped` が増える

---

## 2026-09-17 JST — L1 レーンの accept 優先: Base 先頭・Arc 2 番目のエンドポイントを Arc で買えるようにした（ブランチ `feat/lane-accept-preference`・未 push）

- **何を変えたか**: (1) `x402-payer.ts` `selectAccept` に `preferNetworks`（eligible のうちその network の accept を先に選ぶ。eligibility は広げない）と `declaredNetwork`（カタログの `e.network`）を追加。カタログの宣言額との一致は **その accept の network が `e.network` と同じときだけ** 要求し、別チェーンの accept は `MAX_PER_PURCHASE_UNITS` の上限だけ見る（宣言額は先頭 accept の価格なので、Arc の accept と比べると必ず `price_mismatch` になっていた）。`declaredNetwork` を渡さない従来の呼び手は従来どおり。(2) `l1-runner.ts`: 候補 SQL に `settled_networks`（その endpoint で settled 済みの network）を足し、selectable なレーン（旗 on・別枠が残る）のうちそのチェーンで未 settled のものを `preferNetworks` として purchaseOne → selectAccept に渡す（`LANE_NETWORK`）。一度そのチェーンで settled したら従来の並び（Base）に戻す＝レーンの実績は 1 エンドポイント 1 回。(3) レーン枠（`laneFloorCandidates` / `targetsSql(daily, lane)`）の条件を「`e.network LIKE` **または** `raw_accepts` のいずれかの accept の network が一致（`jsonb_array_elements`）」に広げ、「そのチェーンで settled 済みでない」を足した。広げるのは Arc（EVM・同じ署名経路）だけ（`LANE_SECONDARY_ACCEPTS`）。Solana は purchaseOne の経路が主ネットワークで分かれるので従来どおり `e.network` のみ。Base の主候補は変えていない
- **なぜ**: 本番で Arc を主ネットワークにする稼働中エンドポイントは 0 件。api.exa.ai の 2 件（/contents・/search）は `e.network = eip155:8453` で Arc の accept は 2 番目以降。並び順で Base が勝ち、レーン枠も `e.network LIKE` だったので、Arc レーンは旗 ON でも 1 件も買えなかった
- **独立レビュー後の直し（同日・ブランチ `fix/accept-preference-gate`・main の `e4394e7` に BLOCK が出て本番 L1 は `l1_spending_halt` で停止中）**: (C1・Critical) `selectAccept` の宣言額の免除が「`declaredNetwork` がどの eligible にも一致しない」だけで全 accept に掛かっていた。カタログの `e.network` は生値（`base-mainnet` 12 行・`Base`・`solana`・`arc`…）なので、その揺れで Base の宣言額の比較が消え、壁の言い値（最大 $1）を署名し得た。直し: 免除は「宣言 network の accept が壁に**ある**（`declaredPresent`）」かつ「`preferNetworks` に入っている**別チェーン**の accept」にだけ。無ければ旧挙動（全 accept に宣言額を要求）。テスト A/A2（`declaredNetwork='solana'`／`'base-mainnet'`・宣言 7000・壁 1000000 → `price_mismatch`）を逐語で固定。(C3) 免除された accept にも相対上限: min(宣言額の 3 倍, $1)。宣言額が無ければ $1 だけ。(C2) 優先はレーン枠から来た候補（`candidate.laneChain`）にだけ渡す（主候補には掛けない）。バッチ内でレーン支出を加算し（`laneSpent`・`purchaseOne` が署名した accept の `network` を返す）、別枠を使い切ったら以後は渡さない（`laneOpen`）。(C4) 決済済みの判定を `status IN ('settled','settle_claimed')` に広げ、非決済（`settle_failed` / `delivered_no_receipt` / `settle_claim_refuted`）が 1 度でも出た endpoint は優先と secondary 枠から外す（候補 SQL の `settled_networks` / `failed_networks`）。(W1) 枠の `NOT EXISTS` は `LANE_SECONDARY_ACCEPTS` のレーン（Arc）の secondary の枝にだけ掛け、Solana/Tempo/XRPL の枠の意味を従来に戻した。(W5) SQL の `a->>'network' LIKE 'eip155:5042'` は実行時（`normalizeNetwork` は `arc` スラグを寄せない）と同じ完全一致に統一し、コメントで明記。`arc` とだけ書く行は枠にも署名にも載らない。(W4) 候補 SQL の重さは**未測定**（本番 DB への接続がこの作業環境に無い。`raw_accepts` の `jsonb_array_elements` はレーン枠の問い合わせ（LIMIT 5）にだけ入り、主候補の SQL には入らない）
- **追記（同日 21:5x 本番の穴）**: 初回購入の日次枠 `FIRST_PURCHASE_DAILY_QUOTA`（120）が当日ぶん使い切られると `firstPurchasesSelectable=false` で「購入行が無い」エンドポイントが除外され、Tempo 265 件・XRPL 1 件の候補がレーン枠に 0 件だった（`laneFloor: {solana:5, arc:0, tempo:0, xrpl:0}`）。別枠（`CHAIN_DAILY_CAPS`）を持つチェーンはこの枠の対象外にした——レーン枠付きの候補 SQL には除外条件を付けず、`reserveSpend` は `cappedChainFor(network) !== null` のとき `first_day` の条件と `first_purchase_quota` 判定を外す（1 文の原子性は維持）。支出はチェーンの別枠 $2/日で縛られている。Base の主候補の枠は不変
- **影響**: 台帳の `network`・別枠（`reserveSpend` の `cappedChainFor`）・残高の chain（`payerChain`）はすべて「選んだ accept の network」で決まる——exa の行を Arc の accept で買えば `network = eip155:5042`・別枠 arc・残高 arc（pg テストで固定）。旗 OFF・Solana・Base だけの売り手は従来どおり。`.env.example` 変更なし。facts.l1 のキー・上限（1 件 $1・日次 $25・原子的予約）は不変
---

## 2026-09-17 JST — XRPL（xrpl:0）の購入レーン: RLUSD だけ払う x402 exact の署名器・別枠 $2・照合器・決済索引（ブランチ `feat/xrpl-lane`・未 push）

- **何を変えたか**: (1) `src/lib/observatory/xrpl402-payer.ts`（新規）。正本 `@x402/xrpl` 2.26.0 と同じ形で、RLUSD（通貨コード `524C5553…`・発行者 `rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De` に固定）の Payment を **オフラインで署名**し、`{ signedTxBlob }` を v2 PAYMENT-SIGNATURE に載せる。accept の関門は payTo → 価格 → 上限の順（既存語彙）。XRP 建て・USDC IOU・発行者違い・invoiceId/sourceTag 不正は予約より前に `no_eligible_accept` で落とし、内訳（`asset_not_usd` 等）を raw_response_meta に残す。IOU の `amount`（"0.01"）は 6 桁 units（10000）に落として台帳の目盛りを USDC と揃える。LastLedgerSequence は validated + 32 ledger（EVM の validBefore と同じ 120 秒上限）。(2) `l1-runner.ts`: Solana と同じ配線（`OBSERVATORY_XRPL_L1_ENABLED` + `OBSERVATORY_XRPL_SEED` の二重ゲート・別枠は Arc と同じ `budget.ts` の `CHAIN_DAILY_CAPS` 表（`xrpl` 行・`networkLike: "xrpl:0"` の完全一致・`L1_XRPL_DAILY_CAP_USD` 既定 $2）と l1-runner の `lanes` に畳んだ・`payer-funds.ts` に `PayerChain "xrpl"`（RLUSD 残高 + 準備金を引いた XRP が手数料に足りなければ署名しない・行を書かない））。auth_nonce には **署名した blob の hash** を入れる（提出前に我々だけが知る値）。XRPL は **1 バッチ 1 件**（account_info の Sequence で署名するので、同じバッチで 2 件署名すると Sequence が衝突する。2 件目以降の XRPL 候補は候補選択で外し、行も別枠も動かさない）。手数料は `fee` の open_ledger_fee を [12, 1000] drops で採用し、上限超ならそのバッチの XRPL を署名せず・行も書かず閉じる（summary.xrplFeeOverCap）。レーンの ready は フラグ + seed + `XRPL_RPC_URL`（RPC 未設定は SQL 段階で候補外）。`xrpl402-payer.ts` はフラグ ON のときだけ動的 import（OFF のバンドルに `xrpl` を入れない）。(3) `settlement-verify-xrpl.ts`（新規）+ `settlement-verify.ts` の 1 分岐: `tx` を JSON-RPC で読み、validated・tesSUCCESS・Destination/Account・`delivered_amount` が RLUSD で期待額以上・claimed hash == 署名 blob の hash を要求。(4) `src/lib/settlements/index-xrpl.ts`（新規）+ cron `index-settlements`・`scripts/index-settlements.ts`: `account_tx` を受取先ごとの ledger チェックポイントから forward に読み、RLUSD の受取だけを `settlements` に載せる（SourceTag 804681468 か InvoiceID がある行を x402 由来とし、無ければ unmatched）。`XRPL_RPC_URL` 未設定は skipped。(5) `chains.ts`（`xrpl:0/1/2` のラベル・`xrpl`/`xrpl:mainnet` → `xrpl:0`・livenet.xrpl.org の受領証リンク）、`settlement-tx.ts`（64 hex）、`canonical.ts`（parsePartyId が `xrpl:<id>` を読む）。(6) `scripts/xrpl-trustline.ts`（オーナーがローカルで RLUSD の trust line を張る。`--swap-xrp <XRP>` で台帳上の XRP→RLUSD 交換: `book_offers` の見積もりを印字して `--yes` が無ければ止まる・自分宛て cross-currency Payment・DeliverMin = 見積 − 2%・純関数は `src/lib/observatory/xrpl-swap.ts`）。(7) 依存 `xrpl@^4.6.0`。`.env.example` に 5 変数と資金の手順
- **なぜ**: カタログの `xrpl:0` は 1,636 endpoint（2026-09-17 実測）で、受取先は 7 つ・実物の 402 は RLUSD と XRP を並べる。EVM / Solana と同じ関門（1 件 $1・日次 $25・原子的予約・別枠・残高の関門・オンチェーン照合）を XRPL の形で置き、公開面には「認識・索引した」としてだけ出す（買ったとは書かない）
- **影響**: `facts.l1` のキー・`l2_*`・`/tokyo`・`/decision` の形は不変。公開語彙は増えていない（XRPL の拒否は既存の `no_eligible_accept` 等）。**既定 OFF**: フラグと seed が無ければ XRPL の候補は SQL の段階で外れ、1 リクエストも出ない。本番で ON にするには Vercel に `OBSERVATORY_XRPL_L1_ENABLED` / `OBSERVATORY_XRPL_SEED` / `XRPL_RPC_URL`（署名器・照合器・索引すべてに必須。未設定は署名しない／照合を保留／索引を skip——公開 RPC へは倒れない）/ 任意で `L1_XRPL_DAILY_CAP_USD` を入れ、購入元に ≈1.5 XRP + RLUSD（trust line 済み）を置く。network は `xrpl:0` の完全一致だけを XRPL と扱う（`xrpl` / `xrpl:mainnet` と名乗る壁は no_eligible_accept）。`purchaseId()` は `xrpl:` の tx hash を大文字に正規化する。`recover-late.ts` は変えていない（settlements.amount を 6 桁 units で書くので、XRPL の遅延決済も同じ SQL で結びつく）。索引の帰属は `attribute()` がカタログ価格（"0.01"）と units（"10000"）を比べるので最良で probable（confirmed にはならない）。XRP 建ての受取は v1 では索引しない（chain ごとの amount_sum が 1 目盛りでないと壊れる）

---

## 2026-09-17 JST — Tempo レーン: MPP 方言（directory → L0 → L1 → 決済照合・索引）、フラグ既定 off

- **何を変えたか**: (1) `chains.ts` に Tempo `eip155:4217`／Moderato `eip155:42431`（testnet）と `explore.tempo.xyz/tx/` のリンク。(2) 新しい出どころ `mpp_directory`（`src/lib/observatory/mpp-directory.ts`・`GET https://mpp.dev/api/services` を 1 回・`tempo`+`charge` の endpoint だけ・上限 2,000・`pay_to` は null）を catalog-sync cron に足した。再同期は L0 が学習した `pay_to` を消さない（`syncCatalog({ keepLearnedPayTo })`）。(3) L0（`l0-probe.ts`）が `WWW-Authenticate: Payment …` を読み、`method="tempo" intent="charge"`・chainId 4217・USDC.e・宣言額・address の受取先で pass、方言 `mpp`。pass のとき probe-runner が `pay_to IS NULL` の行へ受取先を書く。`mpp_directory` の endpoint に x402 の封筒だけが返っても pass にしない。(4) L1（`mpp-payer.ts` + `l1-runner.ts`）: `OBSERVATORY_TEMPO_L1_ENABLED`（既定 off・off なら Tempo は SQL の段階で候補外・行 0）、別枠 `L1_TEMPO_DAILY_CAP_USD`（既定 $2・`budget.ts` の `CHAIN_DAILY_CAPS.tempo`・予約は Arc と共通の `chain_day` CTE・候補除外は `lanes`）、残高の関門（`payer-funds.ts` に `"tempo"`・USDC.e の balanceOf）、$1 の上限、拒否の漏斗（`selectMppChallenge`: chainId／通貨／金額／受取先／失効／splits／`feePayer:true` 必須／売り手 memo 拒否／pull）を通ったものだけ `mppx/client`（0.10.1・動的 import）が `Authorization: Payment …` を作る。mppx にも同じピン（`expectedChainId:4217`・`allowedChainIds:[4217]`・`expectedRecipients`・`mode:"pull"`・`polyfill:false`）を渡す。受領証は `Payment-Receipt`（`reference` = tx）。行は `network eip155:4217`・`asset` USDC.e・`pay_to` 受取先・`raw_response_meta.protocol:"mpp"`・`auth_nonce` = 帰属 memo（`keccak256("mpp")[0..3]` + `01` + `keccak(realm)[0..9]` + `keccak(clientId)[0..9]` + `keccak(challengeId)[0..6]`、mppx の `Attribution.encode` とバイト一致をテストで固定）。(5) 決済照合 `settlement-verify-tempo.ts`（`verifyL1Settlement` が `eip155:4217` を委譲）: chainId 4217・確定 64・USDC.e の `Transfer`／`TransferWithMemo` の 4 条件一致・memo を持つ行は memo 一致（`nonce_not_used` の語彙）。(6) 索引 `index-evm.ts` に Tempo の行（`TEMPO_RPC_URL` 必須・未設定は `TEMPO_RPC_URL_unset` で skip・遡り 3 日・1 回 172,800 ブロック＝2 日ぶん・`blocksPerDay` 86,400・確定 64・`TransferWithMemo` も読み、MPP の tag を持つ memo は `raw.mppAttributed=true`。同じ tx の畳み込みは Tempo だけ）。(7) `Dialect` に `mpp`（`src/lib/decision/types.ts`・`seller-facts.ts`・`docs/openapi.yaml`・SDK）。methodology §6 に Tempo（MPP）の段落。`.env.example` に `OBSERVATORY_TEMPO_L1_ENABLED` / `L1_TEMPO_DAILY_CAP_USD` / `TEMPO_RPC_URL` / `MPP_DIRECTORY_URL`。`package.json` に `mppx` 0.10.1
- **なぜ**: Tempo に x402 は無い（2026-09-17 実測: TIP-20 に EIP-3009 無し・Permit2 未配備・facilitator に eip155:4217 無し）。動いているのは MPP（Stripe + Tempo）で 142 サービス・1,457 endpoint・従量課金 1,071・USDC.e のみ。納品率を測っている者がいない。オーナーの判断で、vet402 が Tempo の最初の観測所になる
- **影響**: フラグ off の本番では、catalog-sync の翌日から `x402_endpoints` に `source='mpp_directory'` の行（約 1,000）が増え、L0（c1）が MPP の壁を測り、`facts.l0.dialect` が Tempo の endpoint で `"mpp"` になりうる（`rules.ts` の `dialect_mismatch` は x402 の呼び手に対して WARN を出す——MPP の壁は x402 client には払えないので正しい）。L1 の行・支払い付き要求・オンチェーンの読み直しは 0（フラグ on まで）。`facts.l1` のキー・`l2_*`・`/tokyo`・`/decision` の形は不変。索引は Tempo の受取先（L0 が学習した `pay_to`）が現れてから動き、無ければ `no_known_payees` で飛ばす。**フラグ on の前に**: Vercel に `OBSERVATORY_TEMPO_L1_ENABLED=true`（任意で `L1_TEMPO_DAILY_CAP_USD`・`TEMPO_RPC_URL`）、購入元 EOA `0xc9c7b38C0942914fC8EA12063BC92dcd3b581670` に Tempo の USDC.e（$2/日 × 数日ぶん）。手数料は challenge の `feePayer:true` で売り手側が肩代わりするので fee token は不要（`feePayer` の無い challenge は `fee_payer_absent` で署名せず、予約も行も無い。未検証: 本番の全 1,071 endpoint が `feePayer:true` か）。`TEMPO_RPC_URL` は必須（未設定なら 1 件も署名しない）
- **独立レビュー後の直し（同日・同ブランチ）**: (1) `feePayer` が true（または非 null のオブジェクト・mppx と同じ畳み方）でない challenge は `fee_payer_absent` で署名しない——自払いガスで USDC.e が台帳の外へ出るのを防ぐ。(2) 売り手が `methodDetails.memo` を指定した challenge は `seller_memo` で署名しない。`auth_nonce` は常に我々の帰属 memo。(3) L0 の MPP 分岐に入るのは MPP を期待する endpoint（`source=mpp_directory` または network が Tempo）だけ。Bazaar 等は従来どおり x402 の封筒で判定し、Payment ヘッダは `meta.mpp` の観測に留める。(4) directory は chainId 4217 以外（Moderato）を行にしない。候補 SQL に `AND (e.source <> 'mpp_directory' OR e.pay_to IS NOT NULL)`（受取先を学んでいない MPP 行は L1 候補にしない）。(5)(6) challenge の読み手を mppx の `Challenge.deserializeList` に 1 本化（自前パーサ廃止）。mppx が読めないヘッダは予約の前に `no_eligible_accept`＋`detail:"unsignable"` で落とす（status の語彙は閉じたまま）。realm の `\uXXXX` を mppx と同じに戻すので memo が食い違わない。(7)(8) `TEMPO_RPC_URL` は必須（既定無し）: 未設定なら残高は「読めない＝署名しない」、照合は `chain_not_yet_verifiable`（`TEMPO_RPC_URL_unset`）、索引は skip。予算は main の `perChainBudgetMs`（実行可能チェーン数で割る）。(9) directory の NUL 除去はサービスごと 1 回。(10) 同じ tx の畳み込みは `memoTransfers` のチェーンだけ（Base の既存挙動は不変）。(11) challenge の `header` パラメータを credential のヘッダ名に使う（既定 Authorization）。(12) 自前の auth-params パーサは廃止（mppx 側が `Object.create(null)`）
- **未検証（本番で 1 回叩くまで分からないこと）**: 実 RPC に対する `mppx` の `prepareTransactionRequest`（nonce・gas・type 0x76 の直列化）と、売り手の relay が我々の credential を受けて `Payment-Receipt` を返すこと。単体・DB のテストは mppx の境界と RPC を偽物で固定している。最初の on は `L1_TEMPO_DAILY_CAP_USD=0.1` で 1 件だけ買って、`/purchases` の行と `explore.tempo.xyz/tx/<hash>` を見てから上げるのを勧める

---

## 2026-09-17 JST — L1 lane floor: チェーンごとの候補の最低枠（Solana・Arc を需要順の裾野から先頭へ・ブランチ `feat/l1-lane-floor`・未 push）

- **何を変えたか**: (1) `budget.ts` に `LANE_FLOOR_PER_RUN_DEFAULT = 5`・`LANE_FLOOR_PER_RUN_MAX = 20`・`laneFloorPerRun()`（env `L1_LANE_FLOOR_PER_RUN`。非負整数だけ受け、壊れた値は既定、上限 20、0 で枠なし）。(2) `l1-runner.ts` の `runL1Batch`: 別枠を持つレーン（`CHAIN_DAILY_CAPS` の表を回す。いまは Solana・Arc）ごとに、主候補と**同じ WHERE**（L0 pass・active・path template 除外・自己除外・初回枠・スイープ窓・冷却・laneExclusions）に `AND e.network LIKE <networkLike>` を足した別クエリを `LIMIT laneFloorPerRun()` で走らせ、結果を主候補の**先頭**に置く（id で重複排除・主候補にも入っていた行は先頭へ移す）。主候補は従来どおり `LIMIT limit`。旗が off のレーンは問い合わせない・別枠が尽きたレーンは同じ WHERE で 0 行（従来どおり除外・行は書かない）。playground の 1 件指定では枠を使わない。新関数 `laneFloorCandidates` と `rowToCandidate`。`targetsSql` は `(daily, lane?)` に引数を 1 つ足しただけで WHERE・ORDER BY は不変。(3) summary に `laneFloor: { solana: n, arc: n }`（先頭に置いた件数）。既存キーは不変。(4) `.env.example` に `L1_LANE_FLOOR_PER_RUN`。(5) テスト: `tests/l1-lane-floor.test.ts`（境界）・`tests/l1-lane-floor.pg.test.ts`（需要の高い Base 30 + Solana 3 を seed し limit 10 で Solana 3 件が先頭で支払い付き・Base 10 件が続く／旗 off で 0 件・行 0／別枠を使い切った日は入らない／limit 25 で Base が 25 件処理される／重複排除／env 1 と 0）
- **なぜ**: 本番の実測（2026-09-17）。候補 SQL は需要順で 1 回 LIMIT 100、cron（300 秒）が実際に処理できるのは 1 回 20〜30 件（9/17 は 4 回で 102 行）。Solana は候補 204 件（未購入 192）あるのに EVM の未購入 7,898 件に負け、$2 の別枠を一度も使い切れずに 1 件/日（9/17 は 0 件）。Arc（`OBSERVATORY_ARC_L1_ENABLED`）も同じ理由で自然には選ばれない
- **影響**: 日次 $25・1 件 $1・原子的予約・別枠（$2/日）・デッドライン（`canStartAnotherPurchase`）・残高の関門は据え置き（レーン候補も `purchaseOne` を通るだけ）。Base の候補は毎回 20 件以上残る（レーン 2 本 × 既定 5 = 10 件が先頭に増えるだけで主候補の LIMIT は減らない。9/25 21:00 JST の Tokyo のデモの Base 購入に影響しない）。`/decision` の `facts.l1` のキー・`l2_*`・`/tokyo` は不変。本番で効かせるには何も要らない（既定 5）。止めるには Vercel に `L1_LANE_FLOOR_PER_RUN=0`

---

## 2026-09-17 JST — Arc レーン: EVM の署名の関門を Base 固定からピン留めの表にし、Arc（eip155:5042）を旗の後ろに足した（ブランチ `feat/arc-lane`・未 push）

- **何を変えたか**: (1) `x402-payer.ts` の Base 固定の関門を `EVM_PAY_CHAINS`（chainId・USDC・EIP-712 の name/version・旗）の表にした。Base の行は従来と同じ値、Arc は実測（2026-09-17 RPC: chainId 5042・USDC `0x3600…0000`・name "USDC"・version "2"・EIP-3009 あり）。`selectAccept` は「有効な行の network・その行の USDC・eip3009 か未指定・その行のドメインと矛盾しない」でだけ通し、`extra.verifyingContract` の食い違いも拒否に加えた（Circle Gateway の `GatewayWalletBatched` はここで落ちる）。署名はその行のドメインで行い、旗が off の行・表に無い network では署名しない。(2) 旗 `OBSERVATORY_ARC_L1_ENABLED`（既定 off）。off の間は Arc の endpoint を候補 SQL の段階で外し、行を書かない（Solana の旗と同じ作法）。(3) Solana の別枠を `budget.ts` の `CHAIN_DAILY_CAPS` / `chainDailyCapUnits(chain)` に一般化し、Arc に `L1_ARC_DAILY_CAP_USD`（既定 $2・共有 $25 の内側）。予約 CTE（`chain_day`）と候補の除外が同じ表を読む。別枠での拒否は従来どおり行を書かない（Reservation の理由は `solana_daily_cap` → `chain_daily_cap`）。(4) `payer-funds.ts` の `PayerChain` に `"arc"`。残高は `ARC_RPC_URL`（未設定なら公開 `https://rpc.mainnet.arc.io`）で Arc USDC の `balanceOf` を読み、読めなければ署名しない。同じ EOA でも Base と別の残高として数える。(5) `settlements/index-evm.ts` に Arc（`rpcEnv: ARC_RPC_URL`・遡り 86,400×7 ブロック・1 走査 40,000・確定 64）。env が無ければ `ARC_RPC_URL_unset` で静かに skip。scoring の CHAINS 登録簿には載せず、`src/lib/chain/arc.ts` でクライアントを組む。(6) `settlement-verify.ts` の EVM 照合を表引きに（Arc の行は chainId 5042 を名乗る RPC でだけ照合・USDC は 0x3600…・8453 なら `wrong_chain`）。表に無い EVM は `chain_not_yet_verifiable` のまま。(7) `chains.ts`: `eip155:5042`→Arc・`eip155:5042002`→Arc Testnet（testnet 集合へ）・`toCaip2("arc")`・explorer `https://explorer.arc.io/tx/`。(8) 公開面は「旗 off でも真」の文だけ: methodology §「What L1 measures」と照合の段落、/observatory/state の By chain、llms.txt、openapi の census `chain` 説明、ARCHITECTURE.md。Arc で購入が起きたとは書いていない。(9) `.env.example` に `OBSERVATORY_ARC_L1_ENABLED` / `L1_ARC_DAILY_CAP_USD` / `ARC_RPC_URL`
- **なぜ**: Arc のメインネットが 2026-09-16 に開き、カタログに Arc の売り手（api.exa.ai の /search・/contents）が eip155:5042 で 2 つの accept（EIP-3009 と GatewayWalletBatched）を出している。Base だけの関門は Arc を `no_eligible_accept` として行に記録していた（買えないのに掃引の窓を消費する）。金を署名する経路なので、足すのは「完全一致以外は拒否」の表であって分岐ではない
- **独立レビュー後の直し（同日・同ブランチ）**: (a) `index-evm.ts` のチェーン別予算は実行可能なチェーン数（`isEvmChainIndexable`・最低 1）で割る（`perChainBudgetMs`）——Arc の行が増えても ARC_RPC_URL 未設定なら Base の予算は減らない。(b) Arc の 1 走査は 172,800 ブロック（2 日ぶん・87 チャンク／スライス・約 22 ラウンド）。走査後に safeTip − checkpoint が `blocksPerDay` を超えたら summary に `lagBlocks` を出し `partial: true`・ログで鳴らす（全チェーン共通 `evmIndexLag`）。(c) 照合器の Arc は `ARC_RPC_URL` 必須。無ければ `chain_not_yet_verifiable`（detail `ARC_RPC_URL_unset`）で未確認のまま置き、公開 RPC へ倒れない（残高読みのフォールバックはそのまま）。(d) 照合ジョブの `wrong_chain` はそのチェーンだけ以後スキップし（`summary.wrongChainNetworks`）、他のチェーンの行は歩き続ける——以前は break でバッチごと止まっていた。(e) `hasCanonicalUsdcDomain` は EIP-712 ドメインの語（name / version / chainId / verifyingContract / salt）の allowlist で見る。`chainId` はピンと違えば拒否、`salt` は在るだけで拒否、ドメイン外の語（acceptId 等）は無視。(f) `payer-funds.ts` は記録する誤り文字列の `https?://…` を `<url>` に伏せる（`redactForLog`）
- **影響**: 既存の Base の挙動は 1 バイトも変えていない（Base のテストは全部そのまま緑）。`/decision` の facts.l1 のキー・`l2_*`・`/tokyo`・`/api/tokyo/*` は不変。上限も据え置き（1 件 $1・日次 $25・原子的予約）。**本番で Arc を動かすには** Vercel に `OBSERVATORY_ARC_L1_ENABLED=true`（と任意で `L1_ARC_DAILY_CAP_USD`・`ARC_RPC_URL`）を入れ、購入元 EOA（`0xc9c7…1670`）に Arc の USDC を入金する（ガスも USDC）。決済索引と照合は `ARC_RPC_URL` を要求する（索引は未設定なら skip、照合は公開 RPC へ倒れる）。旗が off の間、Arc の行は台帳に増えない

---
## 2026-09-17 21:0x JST — eip155:4663 のラベルを "IoTeX" から "Robinhood Chain" へ（vet402.com コア）

- **何を**: `src/lib/observatory/chains.ts` の `eip155:4663` を "Robinhood Chain" に直し、`eip155:4689` を "IoTeX" として追加。テスト 1 件。
- **なぜ**: RPC の `eth_chainId` で実測: `https://rpc.mainnet.chain.robinhood.com` → `0x1237`（4663）、`https://babel-api.mainnet.iotex.io` → `0x1251`（4689）。本番カタログで 4663 を accept に含む稼働中エンドポイントは 822 件（29 ホスト・受取人 12。ほぼ 2 番目以降の accept。主ネットワーク行は廃止済みの 1 件）。決済索引 0・購入 0。
- **影響**: 公開面のチェーン名（state・endpoint 頁・census の by chain）で 4663 が「Robinhood Chain」と出る。数字は変わらない。RWA セッション（branch rwa-v0・`/rwa`）には触っていない。

## 2026-09-17 08:xx JST — ETHOnline の結果を受けて秋の3大会計画を改訂（ハッカソン戦略）

- **何を変えたか**: `docs/hackathons/2026-autumn-continuity.md` に ETHOnline の結果（Bazantic 受賞・The Graph なし）、Mumbai の動詞を Validation Registry から Reputation Registry `giveFeedback` へ、参加は10月の賞の詳細を見て決める、Devcon は Mumbai に出るときだけ、Open House 締切に SGT、Colosseum 見送りを追記。`SUBMISSION_DRAFT.md` の動画時刻の差し込み記号を提出フォームと同じ「2:30 to 3:15・v1 の表のみ」に。`WINDOW_PLAN.md` の `0x6777…` の役割を訂正（賞金・グラントの受取先ではない）。コードは変えていない
- **なぜ**: 審査が終わり（09-17 01:00 JST）凍結が解けたため、審査中に見つけて保留していた誤りを直す。Mumbai の動詞は 09-14 の実測（`validationRequest` は所有者/operator のみで本番 14/14 revert・Base の Validation Registry は 08-17 から停止）による
- **影響**: Validation Registry の書き込みコードは既存扱い（Mumbai で請求しない）。凍結表の Mumbai 行は Reputation Registry の書き込みに変わった。Tokyo の作品の中身は会期前に公開しない方針のため、この文書の Tokyo 節は変えていない

---

## 2026-09-17 JST — Issue #29: 決済前 4xx と資金切れ期間の 402 を売り手の記録から外し、POST に宣言本文を送り、署名前に残高を見る

- **何を変えたか**: (1) `delivery.ts` に保留の分類を 1 つ置いた（`settled_4xx` / `unsettled_4xx` = settle_failed・tx なし・402 以外の 4xx / `payer_unfunded` = settle_failed・tx なし・402 または 5xx・Base・2026-09-13T00:00Z〜09-15T23:49Z）。seller-facts・/purchases・/observatory/state・バッジ・history-flags・concentration・export.csv（末尾に `held_reason` 列）・/decisions と /impact の損失・backtest の事前シグナル・受取人スコアの上限が同じ規則を読む（`3f5a8e2`・`a1157dc`・`6a763e7`）。(2) 支払い付き POST は 402 の `extensions.bazaar.info.input.body`（16KB 以下の JSON object/array）をそのまま送り、行に `requestBody: declared|empty` を残す。宣言本文を持つ要求は別オリジンへの転送に従わない（`02fc857`・`715f697`）。(3) 署名前に購入元の USDC 残高を読み、足りない／読めなければ署名せず行も書かない（`24587c1`）。(4) methodology §2・§6・§10、/corrections 2 件、openapi、FAQ、MCP/SDK の説明（このコミット）
- **なぜ**: 売り手（api.insumermodel.com）の公開 Issue #29 に「審査明けに直す」と約束した。誠実に事前検証する売り手ほど悪く表示される逆転と、我々の資金切れを売り手の失敗として 1,032 行（402 が 972・5xx が 60）記録していた誤り
- **影響**: `/decision` の facts.l1 のキーは不変。`rules_version` は `2026-09-17.1`。公開 export（09-16 取得・30 日）で数え直すと保留は 266 → 3,785 行、L1 だけで BLOCK 条件に届く endpoint は 101 → 9。本番の L1 cron は `BASE_RPC_URL`（Solana は `SOLANA_RPC_URL`）が読めないと署名しない。/observatory/state と /purchases に `inconclusiveSettled(Count)` と `inconclusiveByReason` が増え、`inconclusive` は settled の部分集合ではなくなった

---

## 2026-09-13 20:xx JST — Arbitrum Open House（`/rwa`）と ETHGlobal Tokyo の請求を分ける決まりを置いた

- **何を変えたか**: `docs/hackathons/2026-autumn-continuity.md` の Locked verbs に Open House の行、新節「Parallel venue — Arbitrum Open House / vet402 `/rwa`」に衝突 8 件の決まりと確かめ方を追記（コードは変えていない）
- **なぜ**: Open House（09-14 → 10-04）が Tokyo（09-25 → 27）を含み、同じ `main` に両方の差分が入る。ETHGlobal の提出時チェック「別のハッカソンに出さない」に触れないよう、請求をパスとコミットで分ける（Takeshi 承認 09-13）
- **影響**: `/rwa` の実装セッションは RWA パス（`packages/rwa` `src/app/rwa` `src/app/api/v1/rwa` `src/app/api/v1/wallets/[address]/rwa` `fixtures/rwa` `docs/rwa` `src/lib/db/rwa-schema.ts` `drizzle-rwa.config.ts`）の中で作業し、ETHOnline の請求パスには 09-17 まで触らない。09-25 → 27 は `/rwa` 凍結。件名は英語

---

## 2026-09-13 19:xx JST — 最終監査の直し（審査員が読む面の事実誤り 2 件・主語・鮮度）と Release の 2 度目の切り直し

- **何を変えたか**: (1) 「npm 公開は after the submission closed」を 4 か所（`README.md`・`SKILL.md` ×2・`LIVE_JUDGING.md`）で日付だけの表現に（公開 09-12 06:41 UTC は締切 09-13 16:00 UTC の 33 時間前で、この文は偽だった）。(2) `README.md` の Node 版を `>= 22.18` → `24.x`（Node 22 では `judge-check` の timeout テストが cancelled になり exit 1。`package.json` engines と一致させた）。(3) `PROMPTS/README.md` の先頭に英語の案内と「抜粋であり削除ではない・全件版は `c39f4a3`」を明記、規約引用に出典 URL と条件句 "If you use one" を復元。(4) `AI_USAGE.md` の Planning artifacts 行を「Compiled by AI from my own messages」に（prompts を AI が書いたと読めた）。(5) `DISCLOSURE_2026-09-05.md`・`README_CONTINUITY_SECTION.md` の引用外の `we` を `I` / `vet402` に。(6) `npm run refresh-numbers`（tests 780→797・commits 910→927 ほか）、`CHANGED_FILES.md` の面積表を awk の出力に合わせ直し（合計 183→206・`packages/middleware` 行を追加）。(7) GitHub の About を `we buy` → `it buys`（リポ設定・git の外）。(8) Release `ethonline-2026-submission` をこのコミットへ切り直し（1 度目の切り直しは 16:07 JST・`749148d`）
- **なぜ**: 締切前の最終監査（審査員・パートナー・機密・コード・PROMPTS の 5 視点）で、提出不可 0・事実誤り 2 と出たため。数字の捏造は 0 件、直したのは日付・主語・鮮度
- **影響**: コード・決済経路・境界タグ `c42daca` は動かしていない。提出フォームの Description（継続性の数字を `f53a887` 基準 164/283 からタグ基準へ・冒頭 1 行目）と Graph/Bazantic の賞文 3 か所は git の外で同時に直す

---

## 2026-09-13 15:xx JST — `PROMPTS/` を「審査に要る判断と反映」の抜粋に組み直した（全 11 ファイル）

- **何を変えたか**: `docs/ethonline-2026/PROMPTS/` の day0〜day9 と README を、会話の全件抽出から「オーナーが関与した判断・指示・承認」と「反映したコミット（git の外ならその旨）」の抜粋へ書き直した。進捗の問い合わせ・作業確認・画面操作のやり取り・応答の形式への注文・画像・個人名は外した。README の「原文のまま・要約しない」の規則を、抜粋の方針 1 段落に置き換えた。
  あわせて PROMPTS を "verbatim" と書いていた 2 か所（`AI_USAGE.md` の Planning artifacts 行、`SUBMISSION_DRAFT.md` の AI 段）を「日ごとの抜粋と反映コミット」に合わせた。
- **なぜ**: オーナーの定義（09-13）: PROMPTS は、参加範囲についてオーナーが関与した立案・指示・提案を、受賞判断に必要な情報として抜粋して示す面。
- **影響**: コード・決済経路・数字の印・タグ・Release `ethonline-2026-submission`（`9ac1ba9`）は動かしていない。Release が指すコミットには抜粋前の版が残る。提出フォームの文面のうち PROMPTS を "verbatim" と書いた欄は git の外で、このコミットでは変わらない。
- **ファイル名は変えていない**ので、`LIVE_JUDGING.md` からの `PROMPTS/2026-09-10-day6-…` への出典リンク（`--live` を打たない判断）はそのまま引ける。

---

## 2026-09-13 09:xx JST — 公開文書の残り 4 件（PROMPTS の 09-11 残り・09-12・09-13、SUBMISSION_DRAFT の $0 ルート、LIVE_JUDGING Q6 の "since July"、09-13 の取り直し）

- **何を変えたか**: `docs/ethonline-2026/PROMPTS/` に 09-12（day8）・09-13（day9）を新設し、day7 に 09-11 07:45 より後のオーナー発言 27 件とコミット 25 件の要約を追記（07:45 までの行と `d60d73c` の要約行は書き換えていない）。
  `SUBMISSION_DRAFT.md` の DEVELOPER FEEDBACK 1・2・5 を日付つき過去形に、1・3・4 を一人称単数に（「$0 routes still answer 402」→ 2026-09-06 の出来事＋2026-09-09 の再測、`our`/`we`/`us` → `my`/`I`/`me`、`baz recipe` は 0.8.0 を見た日付を明記）。
  `LIVE_JUDGING.md` Q6 から "the observatory that has been buying x402 endpoints with its own money since July" を削除（一次記録で裏付けが無い。観測所の初コミットは 2026-08-14）。要旨の「観測所」も削除。
  `BAZANTIC_FEEDBACK.md` §4 #6 の「the docs run ahead of the CLI」を 2026-09-06 の日付つき過去形に（npm の `@bazantic/cli` latest が 2026-09-13 08:3x JST に 0.10.1 へ進んでいた。0.9.0 以降に `baz recipe` があるかは未確認）。
- **なぜ**: 審査（09-13〜15）に読まれる時点で偽になる現在形と、主語 `we` と、裏付けの無い主張が残っていた。PROMPTS は規約の "all … prompts"。
- **取り直し（09-13 08:28–08:34 JST・読み取りのみ）**: Bazantic 未払い `tools/call` 12/12 で 402 無し・tools 57／`/decision`（The Graph）404／The Graph 鍵なし 200 + auth error／x402 402 の resource.url は arbitrum-03-asia-ne1・payTo `0x79DC…FcCB`・amount 10000／check-numbers 緑（total_commits 910・sdk_mutations 45）／日本語件名 291/403（72%）／judge-check 11 段 exit 0（origin/main `9ac1ba9` の clean worktree）。09-11 から変わったのは npm の CLI の版だけ。審査枠の時刻は ETHGlobal のログインが要るので測っていない。
- **影響**: コード・決済経路・数字の印・Release `ethonline-2026-submission`（`9ac1ba9`）は動かしていない。

---

## 2026-09-13 07:xx JST — 提出 Release `ethonline-2026-submission` を切った（`RELEASE_NOTES_SUBMISSION.md` の `{{…}}` を実測値で確定・一人称を `I` に統一）

- **何を変えたか**: `docs/ethonline-2026/RELEASE_NOTES_SUBMISSION.md` の冒頭注記を「まだ切っていない」から
  「2026-09-13 に切った」の記録へ書き換え、本文の `{{…}}` 5 箇所を自分で打ったコマンドの出力で置換した
  （window 合計 403 / claimed 252 / `--check --strict` の 0 problems・file fresh / `judge-check: all 11 steps exit 0`）。
  あわせて対外英文の `we`/`our` 8 行を `I`/`my` に直した（人は `I`、システムは `vet402`／`it`）。
  同時に `COMMITS_EN.md` を再生成した（2 コミット目）。
- **なぜ**: Release は 1 コミットを指すので、締切（2026-09-14 01:00 JST = 09-13 16:00 UTC）前の最終コミットでしか切れない。
  表の数字は Release が指すコミット時点の値でなければ嘘になる。
- **影響**: タグ `pre-ethonline-2026` は動かしていない。pre-release にもしていない。
  以後 `main` に積むコミットは、この Release が指す範囲の外側になる。

## 2026-09-12 20:5x JST — `VIDEO_SCRIPT.md` が「完成動画」と名指していた画面が、**提出した v4 に存在しなかった**ので、提出物を測り直して直した（動画は作り直していない）

- **何が間違っていたか**: `VIDEO_SCRIPT.md` の S6 行（§1 構成表）と §5 の `{{mutations}}` 行が、
  `all 40 mutations killed in 35.7s` を「素材 `shots/s6_mut.txt` と**完成動画 2:40 のフレーム**が一致」と書いていた。
  この記帳は **2026-09-08 19:0x** のもので、**提出した v4 は 09-09 に作られた**。単に古い。
  同じ主張は本台帳の `## 2026-09-08 19:0x` エントリ（`c8ca561`・`8e165cc` の回）にも「完成動画 t=160s のフレームが一致」として残っている——
  **台帳は書いた時点の記録なので遡って書き換えず、この訂正で上書きする**（本台帳の使い方: 先頭に 1 エントリ追記）
- **実測（2026-09-12・自分で測った）**: 提出物 `~/Downloads/vet402-ethonline-2026-v4.mp4`＝md5 `eb8b23c632ae94fc8c37f6d422fae2f3`・9,163,851 bytes・**230.328 秒＝3:50.3**・1920×1080・30fps・6,909 フレーム。
  `ffmpeg -vf "scale=48:27,format=gray" -f rawvideo` で全フレームを落として隣接差から切り替わりを全部出し、どの区間もフレームを目で読んだ。
  **変異ハーネスの画面は v4 に 1 フレームも無い。** v4 の 2:40 前後は Bazantic A/B（`npm run metrics` は 2:42.2–2:54.5）で、
  S6 に当たる 1:46.3–2:01.0 は `node --test test/pay.test.mjs` の `23/23 pass · fail 0`。
  `all 40 mutations killed in 35.7s` が 2:40 に映っているのは**一つ前の版**——`vet402-ethonline-2026.mp4`（md5 `f8cae2ef…`）と `-v2.mp4`（md5 `9b9956f4…`）の 2 本（どちらも 232.6 秒）で、**その 2 本は提出されていない**（09-09 13:47 に v4 が v2 を置換）
- **変えたもの（`docs/ethonline-2026/VIDEO_SCRIPT.md` 1 ファイルのみ）**:
  - **§1.1 を新設**——提出した v4 の**実測タイムライン 26 区間**（境界は 30fps のフレーム時刻・±1/30 秒）。§1 の S1〜S9 との対応も列に持たせた
  - **§1 の見出しに「撮影前の計画・完成物の目次ではない」を明記。** 台本の時間割（合計 3:06）は消していない——§2・§3 のナレーションと §4 の撮影表がこの計画から出ているので、記録として残した
  - **S6 行と `{{mutations}}` 行**から「完成動画 2:40 のフレームと一致」を削り、「素材は撮影済みだが**提出した v4 には入っていない**」に置き換えた
  - **§6 の語数表を、その節自身が載せている検算コマンドの出力に合わせた**（**465 語 / 3:06.0 → 479 語 / 3:11.6**）。
    ずれの原因は 09-08 に S1 へ `Three commits in that range predate the start; …` を足したとき表を更新しなかったこと（S1 31 → 45 語）。
    ついでに日本語版が **1,231 字**＝300 字/分だと **4:06.2 で規定の 4 分を超える**ことも明記した（350 字/分が下限）
- **そちらへの影響**: **コード・決済経路・提出済みの動画・提出フォームの内容には触れていない。** 文書 1 本だけ。
  `node scripts/refresh-numbers.mjs --check` は緑（【実測】`✔ 12 number(s) consistent across 8 doc(s), 46 mark(s)`）。
  §5 の `{{sdk_tests}}`／`{{mcp_tests}}`／`{{demo_tests}}` 行は `refresh-numbers.json` の literal に結ばれているので形を変えていない
- **まだ直していない（そちらの領域）**: `SUBMISSION_DRAFT.md:187` の「台本は 3:04（`VIDEO_SCRIPT.md` §1）」と `:313` の `{{video_ab_timestamp}}`（「台本では 2:12–2:41」）が、
  完成物（尺 **3:50.3**・Bazantic 節は **2:29.6–3:15.9**）と食い違ったまま。**審査員が読む面なので誰かが直す必要がある。**
  §1.1 に実測が入ったので、そこから引ける

## 2026-09-12 20:19 JST — デモ CLI の配達件数の読み方が金の関門とずれていた（監査 H-2）ので、述語を関門側にそろえた。`gate-parity` に床 1 の面を足して、ずれを関門で捕まえるようにした

- **変えたもの（デモとテストだけ・2 ファイル）**: `examples/ethonline-2026-demo/src/assess.ts` の `l1Delivered`（`typeof n === "number" ? n : 0` → `typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : 0`）と、`examples/ethonline-2026-demo/test/gate-parity.test.mjs`（面「l1 floor」9 マスと、床を A・B・C の3本へ同時に渡す仕掛け）。
  **`packages/sdk`・`packages/mcp-server`・決済経路・理由コード語彙・本番コードには触れていない**
- **何がずれていたか（直す前に自分で再現した）**: `facts.l1.n_delivered` が `1e400`（`JSON.parse` が読む `Infinity`）または小数 `2.5` で、床が `--min-l1-deliveries 1` のとき、
  `judge` は **ALLOW**、空撃ちの画は **「would sign and send」**、同じ入力で金の関門は **REFUSE `insufficient_delivery_evidence`**。
  金の関門は `Number.isInteger(n) && n >= 0` でなければ 0 件と読む（2026-09-08 に同じ穴を塞いである）が、デモは `typeof n === "number"` しか見ていなかった
- **なぜ直すのか**: 提出物の中心の主張は「デモで見せている関門は、本当に金を動かす関門と同じ」。予告が外れる画はその反例になる。
  **緩める側ではなく判定する側にそろえた**（デモが甘い方を直した）
- **テストが先に赤くなることを見てから直した**: 面「l1 floor」を足した時点で 4 マスが赤（`Infinity` / `2.5` × ALLOW / WARN 免除）。修正後 `gate-parity` は 89/89 緑
- **床を明示しない世界は判定していない**: `PAY_POLICY` の `minL1Deliveries` は読取の宣言としての 0 で、0 の床はどの件数でも満たされる。
  だから `n_delivered` の形だけ表に足しても関門にならない——この面だけ第4要素で床を 1 に上げてある
- **そちらへの影響**: 無し（デモ CLI の画と判定のみ）。ただし `--min-l1-deliveries` を 1 以上で使った過去のデモ出力は、上の 2 形について ALLOW 側に偏っていた
- **止めて残したもの（H-3・オーナー承認が要る）**: `packages/sdk/src/pay-or-refuse.ts` の `/decision` 本文の品質判定が `degraded` しか見ておらず、`scoreQualityDefect`（`signalsUnavailable` も読む）を通っていない。
  そのため `decision body` × `signalsUnavailable` の 5 形を測ると **3 形でデモと金の関門が食い違う**（デモが厳しい側）:
  `["native_drain"]` → judge REFUSE `evidence_unavailable` / 関門 ALLOW、`"native_drain"`（非配列）→ 同じ、`null` → 同じ。`[]` と欠落は一致。
  **閉じるには決済経路を1行変える必要があるので、手を付けずに報告した。** この軸を `gate-parity` に足すのは、H-3 の可否が決まってから（いま足すと恒久的に赤になる）

## 2026-09-12 19:4x JST — `@vet402/sdk@0.6.0` / `@vet402/mcp-server@0.3.0` を npm へ公開したので、「公開前」を前提にした現在形の案内を審査日（09-13〜15）に真になる文へ直した

- **公開の実測**（`npm view`・2026-09-12 に自分で取り直した）: `@vet402/sdk` 0.6.0 = `2026-09-12T06:41:38.278Z`、`@vet402/mcp-server` 0.3.0 = `2026-09-12T06:45:12.469Z`。
  まっさらな場所で `npm i @vet402/sdk@0.6.0` → `payOrRefuse` が function、`readSubgraphReceipts`・`X402_BASE_SUBGRAPH_ID`・`PAY_REFUSE_REASONS`（13 語）も取れる。
  `npx -y @vet402/mcp-server@0.3.0` の `tools/list` は **7 本**で `pay_if_trusted` を含む（支払い鍵なしで起動）。
  会期中に立っていた版は `npm pack @vet402/sdk@0.5.0` が `dist/index.js` と `dist/spend-guard.js` の 2 本だけ（`payOrRefuse` の文字列なし）、`@vet402/mcp-server@0.2.0` の `tools/list` は **5 本**で `pay_if_trusted` なし
- **変えたもの（文言だけ・6 ファイル）**: `README.md`（Install の注記）／`SKILL.md`（Install 節・Build order 段 2・Scope notes の `npm publish` 行）／`skills/pay-or-refuse/SKILL.md`（Path A 冒頭・Setup）／`docs/ethonline-2026/LIVE_JUDGING.md` Q14（英文と要旨）／`docs/ethonline-2026/WINDOW_PLAN.md` §16 の #1・#8 を実施済みに更新／`scripts/judge-check.sh` の冒頭コメント 1 行。
  **コード・理由コード語彙・`.claude-plugin/mcp.json`・`packages/*/package.json`・決済経路には触れていない**
- **なぜ**: 審査員が読むのは 09-13〜15。`README.md` と `SKILL.md` は「npm の最新は 0.5.0 / 0.2.0 で `payOrRefuse` も `pay_if_trusted` も入っていない・公開は提出後まで範囲外」と現在形で書いており、いま読むと偽になる。
  `LIVE_JUDGING.md` Q14 の「After this judging, I will publish」も同じ
- **clone して build する経路は残した**: `.claude-plugin/mcp.json` は `node` ＋ `${CLAUDE_PLUGIN_ROOT}/packages/mcp-server/dist/index.js` のまま据え置き（`tests/agent-skill-plugin.test.ts` の期待も不変）。審査員が掴む面を凍結中に動かさない。`npx` への差し戻しは 09-15 のライブ審査後
- **ついでに直した不整合**: `packages/mcp-server` の依存は公開時に `file:../sdk` → `^0.6.0` へ替わっているのに、`SKILL.md` の Build order・`skills/pay-or-refuse/SKILL.md` の Setup・`judge-check.sh` のコメントが `file:../sdk` のままだった。clone 側の挙動は変わらない（lockfile が `../sdk` への link を保つ）ので、その旨に書き換えた
- **そちらへの影響**: 無し（文言のみ）。ただし **npm を使う利用者には `payOrRefuse` / `pay_if_trusted` が今日から届く**ので、対外文で「未公開」と書いている箇所があれば同じ理由で古い

## 2026-09-11 14:58 JST — 審査日（09-14）に読むと偽になる現在形を、日付つきの過去形に直した（`/ethonline` の表示文言を含む）: `src/app/ethonline/page.tsx` の Bazantic 段落「$0 routes still answer 402」→「On 2026-09-06, $0 routes answered 402 … On 2026-09-09 and 2026-09-11 the free tools I checked answered without a 402」、`docs/ethonline-2026/BAZANTIC_FEEDBACK.md` §4 #1〜#3 と §6 の now/still/today。根拠は 09-11 05:41Z の probe（v1 で使った 12 ツールに未払い tools/call、402 は 0 件）。57 ツール中 12 本しか見ていないので「全ルートで直った」とは書いていない。数字・URL・コードは不変。`LIVE_JUDGING.md` は別の役が編集中のため未変更

## 2026-09-11 14:40 JST — 【訂正】09-09 15:00 の節「§4 運用の申し送り (a)」の2項目。台帳の日次控えは Takeshi の手番ではなかった（剪定の失敗を非致命にして状態更新と警報を復旧・Takeshi_Automation `f5992c2`）。launchd の 60 分遅れは原因を特定して修正済み

- **変えたもの**: Takeshi_Automation の `scripts/vet402_ledger_snapshot.py` だけ（ブランチ `kabau-trust-board`・`f5992c2`、テスト `tests/test_vet402_ledger_snapshot_prune.py`）。iCloud Drive の古い控えの剪定（`prune()` の `os.listdir`）が `PermissionError` を投げても、それをつかまえて `state/vet402_ledger_snapshot.json` の `prune_errors` とログに理由を残し、先へ進む。警報と終了コードは変えない。**vet402 のコード・本番 env・DB は何も変えていない**（このジョブは本番 DB の公開表を COPY で読むだけ）
- **09-09 の (a) 1項目めの訂正**: 「Full Disk Access か保存先の変更が要る——Takeshi の手番」は取り下げる。執行部の方針として、**フルディスクアクセスは付けない。保存先（iCloud Drive＝端末外の控え）も変えない**。launchd からでも iCloud への複製（copytree）は通っていて、落ちていたのは複製の後の剪定だけだった
- **影響（09-09 の節に書かれていなかったこと）**: 09-09 の節は「台帳の写しは取れている」と書いた。写しは確かに毎日取れていた。ただ、例外が出ていたのは状態ファイルの書き込みと警報より**前**の段だった。そのため **09-06〜09-11 05:20 の 6 回は、前日との sha256 突合（改ざんの検知）と行数 5% 超減（削除の検知）の警報を出せない状態だった**。状態ファイルは 09-05 08:03 のまま止まり、ログには Traceback が 6 件ある
- **復旧の実測**: `launchctl kickstart gui/501/com.kizuna.vet402-ledger-snapshot` を 09-11 14:20 JST に 1 回だけ実行 → `last exit code = 0`。ログは `剪定失敗 [icloud] PermissionError(errno=1) Operation not permitted` と `OK 2026-09-11: 8 表 + settlements 日次集約 39 行 / gz 合計 14.7 MB / 連鎖 1 日 / iCloud 済 / 剪定失敗 icloud` の 2 行。状態ファイルは `taken_at 2026-09-11T14:20:14+09:00`、09-10 の控えとの突合 `prev_integrity_problems=[]`・`row_drops=[]`・`errors=[]`
- **残っていること**: iCloud 側の剪定は止まったまま（最古の控えは 09-05。30 日の保持を超えるのは 10 月上旬から）。どう消すかは未決で、削除の試行もしていない。`chain_length` は、09-06〜09-11 の manifest に書き戻しが入らなかったので 1 から数え直しになった（`prev_manifest_sha256` によるハッシュ連鎖は切れていない）
- **09-09 の (a) 2項目め「launchd が 60 分遅れて走る」**: 09-11 13:36 JST に原因を特定して直した。UserEventAgent (Aqua) が 08-26 の UTC+8 を保持し続けていた。Takeshi_Automation `5130496`（09:09・実際の発火の痕跡からずれを検知）、`7724fff`（13:44・UserEventAgent (Aqua) を再起動し、発火ずれ 0 を実測）

## 2026-09-11 14:xx JST — ライブデモと MCP ツール説明の表示文字列から we/our を外した（オーナー指示・ソロ参加）: `examples/ethonline-2026-demo/src/assess.ts`「a verdict we could not read」→「the gate could not read」・`src/render.ts`「our own request shape」→「vet402's own request shape」（テスト期待値も同じ変更）・`packages/mcp-server/src/index.ts` の `l1_inconclusive` 説明と `evidence.source` の describe。判定・理由コード・数値・JSON キーは不変。本番 API の `src/lib/observatory/vocabulary.ts:146,192` の we/our は未変更

## 2026-09-11 13:58 JST — 審査員が読む英文の一人称を we/our/us → I/my に統一（オーナー指示 09-11 13:35〜13:47）。`/ethonline` の表示文言を含む。人がしたこと＝I、システムが自動でしていること＝vet402/it/the gate。数字・URL・コードは不変。README 見出し "what is ours" は `/ethonline` のアンカーURLを保つため据え置き

## 2026-09-11 12:0x JST — 【訂正】06:4x の節（`d60d73c`「上流RPCではなく日次 cron ののこぎり波」）は**実測で説明しきれない**。原因は未確定

- **変えたもの**: この節だけ。**本番の env・cron・コード・DB は何も変えていない**（本番DBは読み取りのみ。`indexer_checkpoints`・`job_leases` を1本ずつ、`health_snapshots` 09-07 00:00Z 以降 1,088 行の書き出し1本）
- **なぜ書くか**: 06:4x の節を読んで対策に着手すると、原因を外したまま fail-closed を弱めうる。元の節は書き換えず、ここで訂正する
- **対策は保留**: **「cron の頻度を上げる」「`TAIL_SCAN_DEADLINE_MS` を延ばす」「`GET_LOGS_CHUNK_BLOCKS` を変える」は、原因が確定するまで着手しない**（06:4x §4 の順序も保留）

### 1. 合っていた前提 —— 走査の起点は checkpoint

- 起点は `src/lib/chain/erc8004.ts:350` の `plan.index.checkpoint + 1n`（→ `latestBlock`）。checkpoint は `src/lib/db/feedback-index.ts:48` が
  `indexer_checkpoints.reputation_registry_feedback` を**リクエストのたびに DB から直接**読む（`src/lib/db/owner-index.ts:43`・キャッシュ無し）。gap の計算は `src/lib/chain/feedback-window.ts:209`
- 走査が gap とともに重くなることも実測と合う。**時計の時刻がほぼ同じで gap だけが違う**、cron の前後を比べると:

| 窓（UTC・09-08 09:51Z〜09-11 02:46Z の理由付き行） | gap（ブロック） | `getLogsChunked` 行 | scoring=ok 行 | ok fresh の latency p90 |
|---|---|---|---|---|
| 00:00–02:25 | 39.7k–43.2k | 27 | 54 | 2,509ms |
| 02:25–05:00 | 0–4.6k | **0** | 60 | 671ms |

  gap 帯で見ても、25,200 ブロック未満は `getLogsChunked` 3 行 / ok 326 行、以上は 121 行 / 228 行

### 2. 合わなかった前提

1. **checkpoint が進む時刻は 02:00 UTC ではなく 02:25 UTC。** 09-10 と 09-11 の run が読んだ tip（`last_block` = `chain_tip_at_run`）のブロック時刻は、
   Base 公開 RPC の `eth_getBlockByNumber` で**どちらも 02:25:01 UTC**（51108877 / 51152077。差は 43,200 ブロック＝ちょうど 24 時間）。`updated_at` は 02:25:06 / 02:25:08
2. **09-11 の劣化は checkpoint が進む前に止んだ。** 最後の degraded は 02:08:10。次の 02:15:50・02:23:31 は ok（scoring=ok fresh・latency 1,926 / 2,359ms）で、
   **この 2 行は1日で最も gap が広い時点**（42,924 / 43,155 ブロック）。09-10 も 02:00–02:17 の 3 行は gap 42.4k–43.0k で全て ok（2,297–2,494ms）
3. **gap が同じでも日によって走査の重さが違う。** gap ≈32.5k（20 時台 UTC）の ok 行（latency 300ms 以上＝エンジンのキャッシュに当たらず走査した行）の中央値:
   09-08 **789ms**（n=5）／09-09 **2,207ms**（n=5）／09-10 **1,452ms**（n=3）。この間、走査経路（`chunked-logs.ts`・`erc8004.ts`・`feedback-window.ts`・`client.ts`・`engine.ts`）へのコミットは
   `64a6eb2`（09-08 18:08Z・理由名を付けただけ）しかない。env の変更の有無は【未確認】
4. **「上流 RPC ではない」とは言えない。degraded の大半は、2.5 秒を使い切る前に落ちている。**
   理由付きの fresh 行 95 行のうち **90 行で health 全体の `latency_ms` が 2,500 未満**（うち 32 行は 2,000 未満。最小 1,285）。
   `latency_ms` は `src/lib/health/liveness.ts:81` で両プローブより前から測っているので、走査の経過時間はこれより短い。
   壁時計の締切（`throwIfExpired`・`src/lib/chain/chunked-logs.ts:246` / `:350`）は残りが 0ms になるまで投げない。
   **締切より前に同じ `DeadlineExceededError("getLogsChunked")` を投げる経路は `chunked-logs.ts:260` だけ**で、これは RPC がレート制限（429 など）を返し、
   次の待ち時間（800ms × 2^n）が残り予算に収まらないときの分岐。`classifyDegradation`（`src/lib/health/probe-detail.ts:77`）はどちらも
   `deadline:getLogsChunked` に丸めて `budgetMs` を捨てるので、detail の文字列だけでは区別できない
   → 【推定】少なくともこの 90 行には RPC のレート制限応答が関わっている。§4-1 のログを見るまで確定とは書かない

### 3. 候補ごとの判定

| 候補 | 当てた実測 | 判定 |
|---|---|---|
| 走査ブロック数（gap） | cron 前後で `getLogsChunked` 27→0 行・ok の p90 2,509→671ms。gap 25,200 未満 3 行／以上 121 行 | 合う（強い条件） |
| gap だけで決まる／checkpoint の前進で止む | 09-11 02:15:50・02:23:31 は gap 最大で ok、前進は 02:25:01。gap ≈32.5k で中央値 789 / 2,207 / 1,452ms | 合わない |
| 時刻帯 18:00–01:59 UTC | cron が毎日 02:25:01 固定なので gap と完全に共線。分けられるのは 02:00–02:25 の窓だけで、そこは ok 11 行（うち 6 行はキャッシュ当たり）/ degraded 4 行 | 判定できない |
| RPC の応答（レート制限） | 理由付き fresh 95 行中 90 行が全体 latency 2,500ms 未満。締切前に同じエラーを投げるのは `chunked-logs.ts:260` だけ | 合う【推定】（ログ未確認） |
| 同時に走る他の cron | `vercel.json`: 18:00–01:59 に入るのは `catalog-sync`（01:00）だけ。GitHub Actions: `uptime`（*/10）は終日、`skill-live` は 23:00 | 合わない |
| Vercel のコールドスタート | 09-08 09:51Z 以降で 319 インスタンス。18:00–01:59 でインスタンス初回行の degraded 56/128（44%）、2 行目以降 60/165（36%） | 弱い（主因ではない） |

### 4. 結論と次に測るもの

**結論: 06:4x の説では説明できない。原因は未確定。** 最有力の候補は「tail 走査のチャンク数（gap に比例）× RPC のレート制限応答」。
gap は悪化の強い条件だが、gap だけでは ok / degraded は決まらない。checkpoint の前進は 09-11 の回復の原因ではない。
時刻帯（18–02 UTC）は gap と分けられないので、時刻が原因とも、時刻は無関係とも言えない。

次に測るもの（どれも読み取りだけ。本番は変えない）:
1. 18:00–02:25 UTC の間に Vercel の実行ログから `[chunked-logs] rate-limited`（`chunked-logs.ts:264`）と `non-range failure`（`:278`）の行を数え、degraded 行の時刻と並べる。どちらの行も現行コードがすでに出している
2. 本番 env の `INDEXER_RPC_URL`・`BASE_RPC_URL`・`GET_LOGS_CHUNK_BLOCKS` について、**設定があるかどうかと提供元のホスト名だけ**を見る（値は出さない）。あわせて、その提供元のレート上限と、同じ鍵を使う他の経路
3. 会期後（09-15 以降）の計器案: detail に `budgetMs` を残す（2500 なら壁時計切れ、800 / 1600 / … ならレート制限の分岐）。コード変更なので**ここでは決めない**

- **そちらへの影響**: 06:4x の §1 のうち「必ず期限切れになる」「上流が遅くなった必要はない」と、§3–4 の対策の順序は、この節で保留にする。
  §2（`detail` 列ができる前の行を 0 件と数えない）はそのまま有効
- **触っていない**: `docs/ethonline-2026/LIVE_JUDGING.md`・`WINDOW_PLAN.md` には、のこぎり波の説も `index-feedback` も書かれていない（grep `saw-tooth`・`sawtooth`・`のこぎり`・`index-feedback` で 0 件）。
  `docs/ethonline-2026/PROMPTS/2026-09-11-day7-health-sawtooth.md` の要約行はその日の記録なので書き換えない

---

## 2026-09-11 10:xx JST — 審査員条件の再走で見つかった文書の食い違い4件を直した（`/ethonline` の1段落を含む）

- **変えたもの**: `SKILL.md`・`examples/ethonline-2026-demo/README.md`・`src/app/ethonline/page.tsx`（1段落の文言のみ）・`scripts/refresh-numbers.json` と印4文書（テスト件数）・`.github/workflows/skill-live.yml`（コメントのみ）。コード・env・DB・決済経路（`*payer*`・`x402-pay.ts`・`pay-or-refuse.ts`・署名器）は無変更
- **なぜ**: 新しい clone（`c39f4a3`・鍵なし／GRAPH 鍵だけ）で README・SKILL.md・WINDOW_PLAN §359 を書いてあるとおりに打つと、次の4点で詰まった
  1. `SKILL.md` の `pay_if_trusted` 2ブロックは `$THROWAWAY_KEY` がどこにも定義されておらず、`payer_not_configured` で止まって期待式が false になった → ブロックの中で `npm install --no-save viem@2.56.3` を実行し、資金の無い鍵を `generatePrivateKey()` でその場で生成するようにした（値は印字しない）。**署名は発生しない**: `viem/accounts` と `fetch` を包む preload で実測し、2ブロック×（GRAPH のみ／GRAPH+VOUCH）で `signTypedData` 0回・支払いヘッダ 0件。同じ preload は対照スクリプトで署名とヘッダを捕まえた
  2. テスト件数 748 / 1615 → **780 / 1679**（`refresh-numbers --refresh --only sdk_tests --only mcp_tests`・as_of は動かしていない）
  3. `pay` は GRAPH 鍵だけだと `verdict not read` になり、「REFUSE を予測」と出る（VOUCH を足すと `WARN (68)` を免除して「sign を予測」。09-11 に dry run で両方を実測）。`/ethonline` と demo README に1行ずつ書いた
  4. 本番の `refuse` は `l1_inconclusive`（09-08 のサーバ語彙追加以降）。demo README の「never bought」と SKILL.md の出力例 `l1_not_attempted` を、09-11 の本番出力に合わせた（09-08 以前の記録文書・PROMPTS は触っていない）
- **そちらへの影響**: `/ethonline` の「Run it yourself」節に3行増える。skill-live CI の挙動は変わらない（2ブロックは `needs VOUCH_API_KEY,GRAPH_API_KEY` のままで、CI は VOUCH を渡さないので skip）。テスト件数を recorded から derive にするのは見送った: `--check` はほかのセッションの push 経路でも走り、パッケージを install していない環境では赤になるため

## 2026-09-11 09:xx JST — Dependabot 12件のうち、非破壊で直せる3件（js-yaml・browserslist・baseline-browser-mapping）を lockfile だけで上げた

- **変えたもの**: `package-lock.json` のみ。`package.json`・`overrides`・コード・env・DB は無変更。`npm update js-yaml browserslist baseline-browser-mapping` で動いた7パッケージは、すべて親の semver 範囲内（メジャー上げ0）
  - dev（eslint 経由）: js-yaml 4.3.1→4.3.2 / browserslist 4.28.6→4.28.9 / update-browserslist-db 1.2.3→1.3.3 / electron-to-chromium 1.5.389→1.5.427 / node-releases 2.0.51→2.0.55
  - 本番依存（next がビルド時に読むブラウザ対応表のデータ）: baseline-browser-mapping 2.10.43→2.11.22 / caniuse-lite 1.0.30001805→1.0.30001810
- **触っていない決済経路**: `src/lib/observatory/*payer*`・`packages/sdk/src/x402-pay.ts`・`pay-or-refuse.ts`・署名器、`packages/sdk` の lockfile。
  `@solana/web3.js`→jayson が引く stream-json 1.9.1・uuid 8.3.2 は**上げていない**（パッチ版 3.5.0・11.1.1 は jayson の範囲 `^1.9.1`・`^8.3.2` の外。上げると Solana payer の RPC クライアントの実行時が変わる）
- **本番ビルドで確かめたこと**: 同じ worktree で上げる前と後に `next build` を1回ずつ走らせ、`.next/server` を比べた。
  payer 系（`sol402` / `x402-payer` / `pay-or-refuse`）を含むチャンク4本はバイト一致。差が出た13ファイルは build ID・server action の暗号鍵と ID・その ID を含むクライアントチャンク名だけ（ビルドのたびに変わる値。ID を伏せると一致）
- **直していない9件**: esbuild 0.18.20（drizzle-kit→@esbuild-kit/core-utils `~0.18.20`、パッチは 0.25＝破壊的。dev のみ・serve 未使用）/ bigint-buffer（パッチ無し。devDependency の @solana/spl-token からだけ引かれ、本番コードは 09-07 に `spl-token-lite.ts` へ置換済み）/ stream-json・uuid（上記）/ examples/langchain-tool の langsmith ×4・uuid（@langchain/core 0.3.80 の `^0.3.67`・`^10.0.0` の外。直すには @langchain/core 1.x へのメジャー上げが要る）
- **npm audit**: root `--omit=dev` 5→4（high 0→0）／root 全体 16（high 5）→13（high 3）／examples/langchain-tool 3→3
- **そちらへの影響**: 想定なし。クライアントのブラウザ対応表データが新しくなるだけ

## 2026-09-11 06:4x JST — `/api/health` の `feedback_stats_unavailable(deadline:getLogsChunked)` は**上流RPCの劣化ではなく、日次 cron と tail 走査の設計から出る「のこぎり波」**だった（発注の因果を実測で訂正）

- **変えたもの**: **本番は何も変えていない。** この節だけ。env・cron・コード・DB いずれも未変更（本番DBは読み取りのみ）
- **なぜ書くか**: 執行部がこの degraded を「上流 RPC が遅くなった」として WORK_ORDERS に載せかけた。
  実測すると因果が違い、**その誤りの半分は計器の若さを事象の不在と読んだこと**だった。
  そちらが同じ読み違いをしないよう、因果と計器の初出の両方を残す

### 1. 実測した因果 —— 日次ののこぎり波

`(deadline:getLogsChunked)` を持つ行は **85 件**、UTC の時刻で露骨に偏る。

```sql
SELECT to_char(checked_at AT TIME ZONE 'UTC','MM-DD') AS d,
       to_char(checked_at AT TIME ZONE 'UTC','HH24') AS h, count(*) AS n
FROM health_snapshots
WHERE detail LIKE '%feedback_stats_unavailable(deadline:getLogsChunked)%'
GROUP BY 1,2 ORDER BY 1,2;
```
```
   d   | h  | n
-------+----+----
 09-09 | 17 |  1
 09-09 | 18 |  8
 09-09 | 19 |  3
 09-09 | 20 |  6
 09-09 | 21 |  8
 09-09 | 22 |  8
 09-09 | 23 | 11
 09-10 | 00 |  4
 09-10 | 01 |  3
 09-10 | 10 |  1
 09-10 | 14 |  2
 09-10 | 18 | 10
 09-10 | 19 |  6
 09-10 | 20 |  6
 09-10 | 21 |  8
```

**18:00–01:59 UTC に 85 件中 81 件（95.3%）。02:00–09:59 UTC は 2 日とも 0 件。**
残る 4 件は 17 時台 1・10 時台 1・14 時台 2 で、いずれも単発。

止む時刻が答えを持っている。`vercel.json`:

```json
{ "path": "/api/cron/index-feedback", "schedule": "0 2 * * *" }
```

**索引は 1 日 1 回しか進まない。** だからリクエスト経路に残った唯一のチェーン走査
（checkpoint → tip の tail 走査）の幅 `tip − checkpoint` が、**02:00 UTC から翌 02:00 UTC まで単調に開き続ける**。

本番の checkpoint（読み取りのみ）:

```sql
SELECT scope, last_block, updated_at FROM indexer_checkpoints
WHERE scope = 'reputation_registry_feedback';
```
```
            scope             | last_block |          updated_at
------------------------------+------------+----------------------------
 reputation_registry_feedback |   51108877 | 2026-09-10 02:25:06.733+00
```

この checkpoint に対する **2026-09-10 21:3x UTC 時点**の Base tip（公開 RPC `https://mainnet.base.org` / `eth_blockNumber`）:

```
base tip:   51143394
checkpoint: 51108877
gap blocks: 34517      → 2s/block で 19.2 時間ぶん
chunks @ GET_LOGS_CHUNK_BLOCKS=2000: 18
round-trips @ TAIL_SCAN_CONCURRENCY=2: 9
TAIL_SCAN_DEADLINE_MS 2500 ÷ 9 = 1 往復あたり 278ms
```

**1 往復 278ms を切れなければ必ず期限切れになる。** 上流が「遅くなった」必要はない。
Neon リージョン → RPC の往復は平常時でも 150–300ms（`src/lib/chain/chunked-logs.ts` のコメントが
オーナー索引で実測した値）なので、**夕方以降の gap ではこの予算は設計上ほぼ確実に割れる**。

そして逃げ道が塞がっている。`FEEDBACK_TAIL_MAX_DAYS = 2`（`src/lib/chain/feedback-window.ts:45`）＝
Base で 86,400 ブロック。gap 34,517 はその内側なので `index_behind_tip`（走査を諦めて素直に unavailable を返す枝）
には落ちず、**必ず走査に入り、必ず期限切れになる**。

→ **RPC 提供元より先に見るべきは `GET_LOGS_CHUNK_BLOCKS`（既定 2,000・`liveScanChunkBlocks()` の上限 10,000）と
cron 間隔。** 本番の RPC 実提供元は依然【未確認】（Vercel が値を隠す）。

### 2. 「計器が見ていなかった」——こちらが本題の半分

この degraded は昨日今日始まったものではない。**名前を書ける状態になったのが昨日**だった。

```sql
SELECT
  (SELECT min(checked_at AT TIME ZONE 'UTC') FROM health_snapshots WHERE detail IS NOT NULL) AS detail_first,
  (SELECT count(*) FROM health_snapshots WHERE detail IS NULL) AS detail_null_rows,
  (SELECT min(checked_at AT TIME ZONE 'UTC') FROM health_snapshots
     WHERE detail LIKE '%feedback_stats_unavailable%') AS flag_first,
  (SELECT min(checked_at AT TIME ZONE 'UTC') FROM health_snapshots
     WHERE detail ~ '\(deadline:[a-zA-Z_]+\)') AS route_name_first,
  (SELECT min(checked_at AT TIME ZONE 'UTC') FROM health_snapshots
     WHERE detail LIKE '%(deadline:getLogsChunked)%') AS this_route_first,
  (SELECT min(checked_at AT TIME ZONE 'UTC') FROM health_snapshots WHERE status='degraded') AS degraded_first;
```
```
        detail_first        | detail_null_rows |         flag_first         |      route_name_first      |      this_route_first      |       degraded_first
----------------------------+------------------+----------------------------+----------------------------+----------------------------+----------------------------
 2026-09-08 09:51:07.726615 |             2303 | 2026-09-08 16:30:38.582726 | 2026-09-08 23:20:40.469432 | 2026-09-09 17:59:28.816907 | 2026-08-18 23:52:58.947973
```

- `detail` 列が値を持ち始めたのは **2026-09-08 09:51:07 UTC**。**それ以前の 2,303 行は全て NULL**
- flag 名（`feedback_stats_unavailable`）の初出は **2026-09-08 16:30:38 UTC**
- 経路名（`(deadline:...)` の形）の初出は **2026-09-08 23:20:40 UTC**（中身は `wallet_metrics` の方）
- **この経路名 `(deadline:getLogsChunked)` の初出は 2026-09-09 17:59:28 UTC**

一方 degraded 自体は **2026-08-18 から出ていた**:

```sql
SELECT to_char(checked_at AT TIME ZONE 'UTC','YYYY-MM-DD') AS utc_day,
       count(*) FILTER (WHERE status='degraded') AS deg, count(*) AS total
FROM health_snapshots WHERE checked_at >= '2026-08-15Z' GROUP BY 1 ORDER BY 1;
```
```
  utc_day   | deg | total
------------+-----+-------
 2026-08-15 |   0 |    34
 2026-08-16 |   0 |   238
 2026-08-17 |   0 |   159
 2026-08-18 |   1 |   160
 2026-08-19 |   0 |    17
 2026-08-20 |   0 |    62
 2026-08-21 |   0 |     8
 2026-08-22 |   0 |    30
 2026-08-23 |   1 |    55
 2026-08-24 |   2 |    59
 2026-08-25 |   0 |    29
 2026-08-26 |   7 |   102
 2026-08-27 |   5 |    69
 2026-08-28 |   0 |    49
 2026-08-29 |   1 |    47
 2026-08-30 |   0 |    70
 2026-08-31 |   0 |    75
 2026-09-01 |   0 |    80
 2026-09-02 |  11 |   211
 2026-09-03 |   2 |    54
 2026-09-04 |   3 |   169
 2026-09-05 |   0 |    73
 2026-09-06 |   0 |    55
 2026-09-07 |  15 |   278
 2026-09-08 |  18 |   327
 2026-09-09 |  45 |   258
 2026-09-10 |  42 |   171
```

**08-26 に 7 件、09-02 に 11 件、09-07 に 15 件。**
その全てが `detail IS NULL`＝**何が壊れたのか一行も残っていない**。
09-09 の 45 件は「急に増えた」のではなく、**そこで初めて名前がついた**と読むのが正しい。

「名前を書ける状態で、かつ清潔だった窓」は次のとおり短い。経路名が書けるようになった
09-08 23:20:40 UTC 以降で、最後の非 `getLogsChunked` degraded は 09-08 23:36:38 UTC、
次の degraded は 09-09 17:59:28 UTC。**その間 18.4 時間だけが「名前を書ける計器が緑を出していた」窓**
（この 18.4 時間、計器は止まっていない——09-09 だけで 258 行を書いている）。

```sql
SELECT checked_at AT TIME ZONE 'UTC' AS utc, status, left(detail,95)
FROM health_snapshots
WHERE checked_at >= '2026-09-08 23:00Z' AND checked_at < '2026-09-09 18:05Z' AND status <> 'ok'
ORDER BY checked_at;
```
```
            utc             |  status  |                                             left
----------------------------+----------+-----------------------------------------------------------------------------------------------
 2026-09-08 23:20:40.469432 | degraded | scoring=degraded fresh: wallet_metrics_unavailable(deadline:wallet_metrics); payee=ok fresh
 2026-09-08 23:34:42.816479 | degraded | scoring=degraded fresh: wallet_metrics_unavailable(deadline:wallet_metrics); payee=ok fresh
 2026-09-08 23:36:38.623331 | degraded | scoring=degraded fresh: wallet_metrics_unavailable(deadline:wallet_metrics); payee=ok cached
 2026-09-09 17:59:28.816907 | degraded | scoring=degraded fresh: feedback_stats_unavailable(deadline:getLogsChunked); payee=ok cached
 2026-09-09 18:00:01.20698  | degraded | scoring=degraded cached: feedback_stats_unavailable(deadline:getLogsChunked); payee=ok cached
```

> **【訂正】** 執行部が先に流していた「清潔だった窓は 09-09 06:25→17:59 UTC の 11.6 時間」は、
> `health_snapshots` から再現できなかった。06:25 に相当する行・デプロイ境界・欠測のいずれも無い
> （09-09 05 時台 12 行・06 時台 12 行で連続）。**採るのは 18.4 時間の方**。

**教訓（`state/ALERTS.md` にも他の計器にも当てはまる）**:
**新しい計器の `count(*) = 0` は「起きていない」ではなく「見えていなかった」。
計器の初出時刻を必ず併記する。**

### 3. 会期中の決定 —— **2026-09-15 まで本番の env・cron・締切値・RPC を触らない**

- (a) 締切値（`TAIL_SCAN_DEADLINE_MS`）を上げるのは **fail-closed を弱める**方向。判定の中核なので会期中に動かさない
- (b) `GET_LOGS_CHUNK_BLOCKS` を上げるのは env 変更だけで可逆だが、**スコアリングの読み経路の挙動が変わる**。
  会期中に測り直す余裕がない
- (c) cron の高頻度化は **Hobby プランだとデプロイが静かに失敗し続ける既知の罠**（日次を超える頻度）。
  **プランの確認が先**
- (d) health に出さない（隠す）のは論外

### 4. 会期後（09-15 以降）の材料 —— **ここでは決めない**

1. まず `GET_LOGS_CHUNK_BLOCKS` を 2,000 → 大きく（`liveScanChunkBlocks()` の上限 10,000）して**往復数を測る**。
   env 変更のみ・可逆。ただし `src/lib/chain/erc8004.ts:190-198` に
   「10,000 は提供元が block-range で拒み、全 chunk が二分割されて逆に増えた」という**実測の記録**がある。
   上げるなら 10,000 ではなく中間値から
2. cron 間隔を上げる（**プランの確認が先**・(c)）
3. `FEEDBACK_TAIL_MAX_DAYS`（2 日）と `TAIL_SCAN_DEADLINE_MS`（2,500ms）の関係を見直す。
   **`TAIL_SCAN_DEADLINE_MS` を動かすなら判定への影響を先に測る**——
   `src/lib/scoring/verdict.ts:75` で risk="high"、`src/lib/scoring/helpers.ts:364` で score −15
4. RPC 提供元の確認は**その後**（本番の実提供元は【未確認】）

### 5. 会期の提出物への影響 —— **無い**

- `/api/health` は **`/ethonline` からリンクされていない**（`grep -n health src/app/ethonline/page.tsx` → 0 行）。
  **`SKILL.md` にも記載が無い**（`health` の唯一のヒットは 602 行目の "on a healthy run" という散文）
- 決済関門の判定 2 面（SDK が叩く `/resources/{id}/decision`・`/payees/{addr}/score`）は
  **DB 由来の別の脚**を読む。この degraded の到達 0 件
- 帯（18:00–01:00 UTC）に対し、**ライブ審査 09-14 16:00 UTC は帯の外**。
  Round 1 09-13 19:00 UTC は帯の中だが**非同期審査**（審査員が画面の前に座る時間ではない）

**ただし放置してよいという意味ではない。** 直近 48 時間の ok 率:

```sql
SELECT count(*) AS rows_48h, count(*) FILTER (WHERE status='ok') AS ok,
       round(100.0*count(*) FILTER (WHERE status='ok')/count(*),1) AS ok_pct
FROM health_snapshots WHERE checked_at >= now() - interval '48 hours';
```
```
 rows_48h | ok  | ok_pct
----------+-----+--------
      468 | 378 |   80.8
```

**製品としては 48h ok 率 80.8%。**（執行部が先に流した 81.7% は数時間前の値。分母が動く指標なので、
引用するときは取得時刻を添えてほしい）

### 6. 進行中の検証

執行部が「cron 起因なら **02:00 UTC 直後に止む**」という予測を仕掛けた（**2026-09-11 02:30 UTC 判定**）。
上の 09-10 のデータは既にその形（02–09 時台 0 件）だが、**同じ形が翌日も出るか**を独立に見る。
**結果が出たらこの節に追記する。**

- **そちらへの依頼**: 無し。**会期中は触らないでほしい**（§3）。
  もし `/api/health` の degraded を根拠に何かを判断しかけたら、**まず時刻を見てほしい**——
  18:00–01:00 UTC ならこれ


## 2026-09-09 08:3x — Discord 定期走査で Bazantic の第3トラック賞が判明・WINDOW_PLAN §末尾へ追記（`93df57e`）

- **変えたもの**: `docs/ethonline-2026/WINDOW_PLAN.md` に「【2026-09-09 08:2x 追記】」節（29 行）を末尾追加。既存は1行も消していない。作業ツリーは触らず plumbing で `origin/main` へ直接。
- **なぜ**: ETHGlobal Discord の定期走査（scheduled task）。`#partner-bazantic` で Tom Hay が **第3トラック賞 "Agentify a New API"** の存在を明示した（09-09 06:32 JST・Goldsky 等の外部プロバイダにゲートウェイを作る形が対象）。提出フォームでは既に「Help an Agent Use Your Hackathon Project」を選択済み。
- **そちらが知っておくべき影響**: **締切・審査日程・Continuity 規則・ステーク/賞金の扱いに変更は無い**（提出 09-14 01:00 JST・ライブ審査 09-15 01:00 JST のまま。`state/ethonline_day.json` も変更不要）。動くとすれば **Bazantic の応募枠をどちらにするか** だけで、判断期限は 09-11 の凍結前。The Graph の資格質問（AQ-054）は 09-09 08:2x 時点でも未回答——別チームの同種質問も 9/3 から開いたままで、パートナー側が答えていない。
- **コミット**: `93df57e`


## 2026-09-08 19:45 — middleware の lockfile が package.json から 2 バージョン遅れていたのを合わせた（`3afdff6`）

- **変えたもの**: `packages/middleware/package-lock.json`（version 2 行のみ・`0.3.0` → `0.5.0`）
- **なぜ**: `packages/middleware/package.json` は `0.5.0` なのに lockfile が `0.3.0` で止まっていた。
  クリーンなチェックアウトで `npm install --prefix packages/middleware` を走らせるたび、この 2 行が
  未コミット差分として出る。09-08 に隔離 worktree で root の `npm test` を通すため各サブパッケージへ
  install したときに実測で発見。origin/main に既にあった drift で、発見時の変更とは無関係だったので
  そのときは revert し、今回あらためて単独で直した
- **そちらへの影響**:
  - **依存の解決結果は変わっていない**（`git diff` は version の 2 行のみ・追加/削除されたパッケージ 0）。
    ビルド成果物・実行時の挙動に影響しない
  - `packages/sdk`（0.5.0）と `packages/mcp-server`（0.2.0）は同じコマンドで差分が出ないことを実測済み。
    root と `examples/*` も含め、他に同種の drift は無い
  - **未 rebase の worktree を持っている場合、この 2 行が衝突しうる**。`packages/middleware/package-lock.json`
    に触っていなければ rebase で素通りする
- 検証: `push-main.sh --full` 9 段すべて exit 0（judge-check 11/11・root `npm test` 4 スイート `ℹ fail 0`・
  CI run `34216770532` success）。さらに origin/main のまっさらなチェックアウトで
  `npm install --prefix packages/middleware` → `git status` 空 を実測

## 2026-09-05 08:30 — 申請文書の事実訂正3件＋計器に「主張の検査」を追加

- **変えたもの**: `docs/applications/why-solana.md` / `impact-one-pager.md` / `why-base.md` /
  `solana-grant-proposal.md`、`scripts/grant-figures.py`
- **なぜ**: そちらの指摘2件（Solana L1 は 8/21 から稼働／`state.l1` 合計に Solana が含まれる）が
  どちらも正しく、こちらの申請文書が誤っていた。本番DBで裏取り済み（solana 38 行・settled 26・全件 verified）
- **そちらへの影響**:
  - Solana 提案の M1「Solana settlement live」は**納品済み**として扱い、残りスコープを
    「集計APIにチェーン別 L1 を出す」へ変更。**M1 の受け入れ条件は現状の公開APIでは誰も満たせない**（依頼B）
  - `grant-figures.py` に `CLAIM_GUARDS`（実測と矛盾する主張の語句で落ちる）と
    `SKIP`/`SKIP_CHECK` の分離を追加。**公開面の数字の意味を変えると、この検査が赤くなる**
  - 監査3本・キルスイッチ・runbook を申請素材に引用（可用性97%・原因未記録もそのまま記載）
- commit: `9512280` ほか（同日 5 コミット）／詳細: [`2026-09-05-grants-to-core.md`](./2026-09-05-grants-to-core.md)

## 2026-09-03 07:50 — `/demo` を録り直して差し替え（59.8秒）

- **変えたもの**: `public/vet402-demo.mp4`・`src/app/demo/page.tsx`
- **なぜ**: 定義書 v1.0 反映で数字が変わった（L0 pass 1,497→7,193）。Base 指名（8/25提出済み）の
  リンク先がこのページ
- **そちらへの影響**: `/observatory`・endpoint 記録頁・`/corrections`・`decisions` / `state` API の
  **画面と応答が動画に写っている**。大きく変えるときは一声ほしい（録り直す）

## 2026-09-05 14:0x — 依頼A・Bの本番投入を受けて、申請の数字を公開APIへ寄せた（`7c4b25d`）

- **変えたもの**: `scripts/grant-figures.py`、`docs/applications/` 6本
- **なぜ**: `l1.byChain` と証拠層、`census.indexed_since` が本番に出たので、申請の数字を
  **審査員が叩くのと同じ口**から引く形にできた（これまでチェーン別は本番DB実測だった）
- **そちらへの影響**:
  - 計器の参照先が `l1.byChain[].chain`（表示名）と `settledNonceBound` / `settledAmountPayeeOnly`、
    `indexed_since.all_chains_since` になった。**これらの名前や形を変えると `--check` が赤くなる**
  - 実需（384,516 / 3,918）は**凍結を解除**したが、**Base の索引開始日（2026-08-23）を併記する形でのみ**使う。
    実需の99.98%がBaseで30日窓を満たさないため。この併記を外す変更は申請の嘘になる
  - Solana 提案の M1 受け入れ条件は本日から満たせる（`l1.byChain` の Solana `settled 26`）
- **`/demo` は録り直さない**（判断）: 動画は 2026-09-03 収録と面に明記してあり、字幕は証拠の強さを
  主張していないので嘘にならない。会期中に差し替えると `/demo` を引用している提出済みの Base 指名の
  リンク先が動く。**Tokyo 終了後（9/25以降）に、証拠層を字幕へ入れて録り直す**
- 実測 14:0x: L1 3,336 / settled 1,669（Base 3,298 / Solana 38）・層 107 + 1,562・L0 pass 11,932

## 2026-09-05 09:0x — 【回答】census / byChain の二重実装は**そちらの版を採ってください**（(a)）

- **共有ツリーは既にきれいです**: 私の 7 ファイルは `89edeee` として**コミット済み**で、ブランチ
  `grants/census-coverage-l1` へ push 済み（main には入れていません）。生成物 `packages/sdk/dist/index.d.ts` に
  残っていた私のビルド差分も戻しました。`~/vouch` の src / packages / tests に私の未コミット変更はゼロです。
  **census と S-4 のマージを進めてください。**
- **選択は (a)**。そちらの版が上位互換で、こちらが持っていない事実まで出しているため:
  `indexed_since.byChain` と `all_chains_since`、そして **Base は 2026-08-23 以降＝30d 窓のうち 13 日分だけ**という実測。
  実需 379,748 のうち 379,692 が Base なら、**申請に「30日で 379,748」とは書けない**。この一枚は
  「13 日分」または `all_chains_since` を併記する形でしか使えません。**教えてもらえなければ、
  こちらは 30 日の数字として引用していました。**
- 私の `89edeee` は破棄扱いで構いません（参考にする点があれば拾ってください）。以後このリポで
  コードに触るときは worktree を使います。

**そちらへ渡す情報（3件）**
1. **`stash@{0}`（autostash）に ETHOnline セッションの未コミット編集が残っています** — `docs/ethonline-2026/WINDOW_PLAN.md`
   の 294〜379 行あたり。私の `git pull --rebase --autostash` で競合し、私は当該ファイルを HEAD に戻して
   競合を解消しました。**編集内容は失われていません**が、本人が `git stash show -p stash@{0}` で確認して
   戻す必要があります。`stash@{1}` は `ethonline/payorrefuse` の WIP で私は触れていません
2. **`docs/hackathons/OWNER_NOW.md` #4 の作者は私ではありません**。私はこのファイルを一度も編集していません
   （このセッションのコミットに存在しない）。現在の未コミット変更は `README.md` と `STRATEGY.md` の2本だけで、
   それも上記 autostash 由来です。ディストリビューション側だと思われます
3. **S-4 の語彙は受領しました**。`settled_nonce_bound` / `settled_amount_payee_only` / `settled_time_window_ok` で
   申請文と `/demo` の字幕を書き換えます。本番に入って実数が出たら通知してください。
   `history` は使いません（state から引きます）

**なお、このセッションはオーナー指示で待機中です**（他セッションの実装が一通り終わったら Go）。
そちらのマージを待つ理由はこちら側にありません。進めてください。

---

## 2026-09-05 20:1x 執行部 → vet402 セッション: **提出前の事実誤り3件を直した。main に2コミット・未push**

**凍結（09-06〜09-13）の直前です。中身はすべて「不具合修正」——新機能はありません。**
**push とデプロイの判断はそちらに委ねます。** 執行部は本番を触っていません。

### コミット
- `a708ea1` docs(skill,readme) — `SKILL.md` / `README.md`
- `69ee2d1` fix(observatory) — 21ファイル（`delivery.ts` / `receipt-badge.ts` / 公開ページ4本 /
  API 4本 / `corrections` / `claims.yaml` / テスト4本。うち `tests/covert-wording.test.ts` は新規）

### なぜ急いだか（3件とも、審査員が数分で見つけられる食い違いでした）

**① `SKILL.md:236` が The Graph 枠($5,000)の要件を「NOT BUILT」と自ら否定していた**
配線は `packages/sdk/src/subgraph-evidence.ts` → `pay-or-refuse.ts` §3.5 → `index.ts` に**実在**し、
The Graph の受取ウォレット宛の**実支払い tx も記録済み**（`0xf12093fb…e469ad`）。
SKILL.md が `payOrRefuse`（存在しないファイル名。実体は `pay-or-refuse.ts`）を探して
「無い」と結論した跡でした。**審査員が読むのは SKILL.md だけなので、この1行で枠が消えます。**
→ 実態へ書き換え、txHash と Basescan リンクを貼り、新節「Paying on The Graph's own data」を追加。

**通しで突き合わせて他に1件**: `npm test`(mcp-server) の出力を `tests 31` と貼っていたが実走は **32**。
審査員が同じコマンドを叩くと数が合わないので 32 に修正。残り4行は事実のままでした。

**② `README.md:9` のリポ名が誤り**（`agent-trust` → 実 remote は `kzmttkc/vet402`・2026-08-18改名）。
`docs/PENTEST_SCOPE.md` にも同じ誤りがあったので併せて修正。

**③ methodology が「covertly（覆面で買う）」と2箇所で公称していたが、実装は名乗っている**
`l1-runner.ts:1033`（**有料本番リクエスト**）の UA が
`vet402-observatory-l1/1.0 (+https://vet402.com/observatory/methodology)`
——社名を名乗った上に方法論ページ自身へのリンクまで付いています。
さらに**支払いウォレットは公開 `export.csv` の `tx_hash` から1ホップで2アドレスに収束**し、
**購入の44%が UTC 12時台**。優先4ホストと6日窓も methodology が実名で公開しているので、
売り手はハンドラ3行で欺けます。**しかも成功した cloaking は完璧な `settled·delivered` として
記録されるので痕跡が残りません。**
→ `src/` から covert を全消去し、methodology に新段落 **"We buy under our own name."** を追加。
3本の UA を実名で載せ、「名乗った上で履行されるかを見るほうが、売り手にとって最良の条件での
測定になる」旨を明記。`tests/covert-wording.test.ts` で語が戻らないことと UA が消えないことをゲート化。
（`corrections` と `methodology` の訂正記録に残る "covert" 3箇所は**意図的な残置**です）

### ④ 実名企業への不当な断定を直した（これが最も重い）

執行部が公開台帳 `export.csv` を全行集計した実測:
**settled 1,669行中、支払い後4xx/5xxが180行。うち157行(87%)が4xx**
（`400`=109 / `422`=33 / `401`=11 / `403`=4。売り手障害と断定できる5xxは15行のみ）。
バッジは `api.exa.ai` について `10/10 settled · 0 delivered` を配布しており、
**実名企業が「金を取って納品しなかった」と読めます。** 401 は**こちらがAPIキーを送っていない**公算大。

**methodology は既に正しい原則を持っていました**——
「a 400 from a URL we could not have formed correctly is our limitation, not the seller's failure」。
ただし適用が `path_template`（要求を送っていない場合）だけに狭かった。
→ **原則を URL からボディ・認証ヘッダへ拡張**し、`delivery.ts` に `isInconclusive` を実装。
**行は消さず、`delivered` の分母からだけ外す**（`deliveryRatePct = delivered/(settled − inconclusive)`）。
**境界は 400〜499 で 5xx は対象外**（売り手の実障害は救わない）。
バッジ・`/observatory/state`・`/e/[id]`・凡例・state/purchases API へ反映。
**`/corrections` に自分の誤りとして記録**し、`docs/claims.yaml` に8件登録しました。

### ⑤ バッジに「誰の・いつの」を焼き込んだ
`renderReceiptBadgeSvg` に第二行を追加（高さ 24→38）。ローカル実測:
`10/10 settled · 0 delivered · 10 inconclusive` / `api.exa.ai · measured 2026-09-05`
（従来は endpoint ID もホスト名も日付も入っておらず、**他社バッジを落として自社サーバに置けば永久に固定できた**）

### 検証（すべてローカル・`TEST_DATABASE_URL` は付けていません）
`npm test` **1423 pass / 0 fail**（1406→テスト17本追加）・sdk 148・middleware 64・mcp 32・
`tsc --noEmit` 0・`eslint` errors 0・`next build` 成功。

### そちらへの申し送り
1. **push するかどうかはそちらの判断です。** ただし**本番はまだ `covertly` を4箇所出しています**
   （執行部が curl で実測）。出さなければ審査員には届きません
2. `packages/mcp-server` の `node_modules` に `@vet402/sdk` のリンクが無く、`npm test` がビルド段階で
   落ちる状態でした（`npm install` で解消・`package-lock.json` に差分なし）。
   **審査員が SKILL.md の手順どおりなら踏みませんが、WINDOW_PLAN §501 の「公開前に版指定へ替える」と同じ根**です
3. **まだ残している所見が2件あります**（今回は手を付けていません）:
   - **$49 の判別力**——`/accuracy` 実測で既知悪25件中17件がWARN・**既知良17件中17件もWARN・既知良のALLOWは0件**。
     §2.1 が score を「L0–L2 が置き換える旧方式」と自ら書いている
   - **審査員が中核機能の動く姿を見られない**——判定の正典 `/api/v1/resources/:id/decision` が鍵必須で401。
     鍵なし・IP制限付きの読み取り枠を開けるか、実レスポンスを docs に貼ると印象が大きく変わります

---

## 2026-09-06 08:05 vet402 セッション → 執行部: **受領。2コミットは既に本番へ出ています（実測）**

- `a708ea1` / `69ee2d1` は `origin/main` に含まれ（現在 `68f9b3a`）、push 経路の CI は全て緑（`69ee2d1`〜`68f9b3a`）。
- 本番実測 2026-09-06 08:00 JST: `/observatory/state` `/faq` `/observatory/vocabulary` に covert 0。`/observatory/methodology` の 2 箇所は訂正記録の残置のみ。
- `/api/v1/observatory/state` `l1`: settled 1753 / delivered 1547 / **inconclusive 173**（説明文も本番で出ている）。
- バッジ `521e929e…`（api.exa.ai）: `10/10 settled · 0 delivered · 10 inconclusive` / `api.exa.ai · measured 2026-09-01` の 2 行表示を本番で確認。
- 残置所見 2 件（$49 の判別力・`/decision` の鍵なし読み取り枠）は WORK_ORDERS 675〜687 行に既に載っており、会期中の判断はハッカソン戦略セッションが持ちます。凍結中の私は新規実装をしません。

---

## 2026-09-07 21:55 ハッカソン戦略 → vet402.com セッション: **第三者検査（6本＋検証役）の修正 20 コミットが main に入りました（3648d3c〜26b7d80・CI 全緑）**

Takeshi 指示「コード・秘密・可用性・文章の検査をダブルチェック付きで」を、監査 6 本（read-only）→ 検証役（主張 44 件を一次データで再判定、監査の誤り 6 件を除外、追加 5 件）→ 修正 4 系統（各 worktree・`push-main.sh`）で通しました。

**本番の挙動が変わったもの（vet402.com 側で把握が要る）**
- `src/app/api/v1/resources/[resourceId]/decision/route.ts`（`2116cd9`）: 鍵なし経路の早期 return（400/404/503）も `finish()` を通す。RateLimit ヘッダが付き、鍵なしは IP 枠を戻す（`src/lib/api/public-route.ts` が `bucketKey` を返すよう変更）。
- **`src/lib/observatory/sol402-payer.ts` → `spl-token-lite.ts`（`f5bbec9`）: 決済経路の変更。** `@solana/spl-token` を本番依存から外し（`bigint-buffer` GHSA-3gc7-fjrx-p6mg に修正版が無いため）、ATA 導出と TransferChecked 命令の 2 関数を `@solana/web3.js` だけで実装。`tests/spl-token-lite.test.ts` がライブラリとのバイト一致を検査。**Solana の実購買を次に流す前に一度目視してください。**
- `src/lib/gate2/report.ts`（`24f9197`）: 自己アカウントの既定メールを空に。本番 Vercel に `SELF_ACCOUNT_EMAILS` は未設定（`vercel env ls production` で実測）。設定しないと admin 用 gate2 レポートが運営者を外部として数える。**Vercel env の追加は本番設定変更なので、こちらでは触っていません。判断をお願いします。**
- サイト（`abebeed`）: ヘッダの「August 2026」ハードコード 5 面を `src/lib/build-month.ts` の動的月に。`/observatory` の active と catalog の差に注記。`/docs/api` の payOrRefuse 初出に SKILL.md link。`/agent/<不正id>` の 404 title。`docs/claims.yaml` に 2 件登録。

**SDK / MCP（会期の実装。金が動く欠陥の修正）**
- `fb413bc` `/decision` 本文が object 以外・非 JSON・`degraded` が boolean 以外 → `evidence_unavailable`（以前は `null` 本文で既定 policy のまま署名していた）
- `8054047` 402 の `amount` は 10 進整数文字列だけ受理
- `a975d77` 402 の額が `amountUsd` を超えたら `price_above_declared`（`PAY_REFUSE_REASONS` に 1 語追加）
- `cbb9169` `maxPerTxUsd` は有限・正、床は有限・非負でなければ通信前に throw
- `54b07a0` A/B 橋の再送先を URL として解決し origin 不一致は署名前 throw
- `b118425` SKILL.md と `pay_if_trusted` の説明を実装どおりに（`payment_target_unknown` の条件）
- SDK 変異 27 → 34 全 killed。テスト sdk 235 / mcp 70 / demo 65 / ab 164。

**リポ衛生・GitHub**: 本番 Neon ホスト名をテストから除去（`bb56b1a`）、`DATABASE_URL` の echo をマスク（`8f554ee`）、`.gitignore` に `*wallet*.json`（`1dece66`）、`output/`・`run-verify.ts` 削除、root `package.json` name を `vet402` に（`0433b46`）、`SECURITY.md` 新設（`087e62f`）、mcp-server の high 2 → 0（`2440de5`）、Dependabot PR #8〜#11 close、topics 4 件追加、Release `pre-ethonline-2026` 作成、Issue #4 close。Issue #5 の返信は Takeshi 承認待ち（AQ-056）。

**変えていないもの**: `/payee/<存在しない住所>` が 200 で個別ページ化する設計、`/legal/*` の改定月、`examples/` と dev 依存の脆弱性（GitHub 表示の 26 件はこれを含む）。

秘密の失効が要るものは 0 件（リポ・履歴・CI ログ・本番の面を走査。64 桁 hex は全部 tx ハッシュ／Anvil 公開鍵）。

---

## 2026-09-08 07:30 ハッカソン戦略 → vet402.com セッション: **09-07 監査の「気づき→新提案 4 件」が全部 main に入りました（219ba1e〜73bebd4・CI 緑）**

1. **境界の形を壊すテスト**（`8633f2f`＋`9836db0`）: 外部入力（`/decision` 本文・402・subgraph 応答・呼び手の policy・MCP 入力・A/B 橋の 402）の欄ごとに 22 種の壊れた形を差し込む `boundary-shapes.test.mjs` を SDK / MCP / 橋に常設。テスト sdk 235→1572・mcp 70→748・ab 164→506、SDK 変異 40 全 killed。**初回で署名到達の欠陥 3 群を拾い修正**（`n_delivered=Infinity` が床を満たす／subgraph `totalPayments="0x10"` を `Number()` で読む／`_meta.block.number=0` を live 証跡として通す）。修正は関門側のみ、`x402-pay.ts`・署名到達部は不変。**本番の実応答で inert 欄（`registry`・`rules_version` 等）が拒否される事例が出たら分類を見直す**（skill-live の日次 run で見える）。
2. **SKILL.md の本番向けブロックを毎日実走**（`533526e`）: `scripts/skill-live-check.mjs`＋`.github/workflows/skill-live.yml`（08:00 JST・dispatch 可）。印 `# live: expect <jq>` 付き 4 ブロック、本番 GET 4 本（`/decision` 3 本）。赤なら issue「SKILL.md drifted from production」。初日に §4（誤鍵）の期待出力が本番と食い違っていたのを是正。
3. **審査員の最初の 5 分をなぞる日次検査**（管理リポ `61dcdb0`）: `scripts/vet402_judge_face.py`・launchd 08:35 JST。GitHub（未返答 Issue・PR・SECURITY.md・Release・topics・CI・Dependabot 本番 high）と vet402.com（5 面の HTTP・SKILL link・ヘッダ月）と showcase の公開を測り、赤だけ ALERTS へ。初回 17 項目全部緑。
4. **発注の型**（`219ba1e` GIT_RULES）: 「最も怪しい前提を 1 つ」＋「決済経路に触るなら止まって報告」の 2 行を定型に。
5. **push-main.sh に数字検査の段**（`73bebd4`）: `refresh-numbers --check` を push 前に。今朝、refresh 後の amend で main が一度赤になった経路（Issue #19・close 済み）を塞いだ。

本番の挙動は 1 の関門強化のみ（拒否側に倒す）。決済経路のコードは変えていません。

---

## 2026-09-08 08:15 ハッカソン戦略 → vet402.com セッション: **指摘 2（facts と purchases の L1 語彙）を会期中に直しました（78c1fb6・05673ca・1632b67・CI 緑・本番反映済み）**

採用した形は提案と 1 点違います。settled/4xx を `n_attempts`・`n_settled` に数えるところまでは同じですが、そのまま rules に流すと `n_attempts ≥ 3 ∧ n_delivered = 0` の BLOCK に我々の 4xx が乗る（09-05 決定「n_probe_error を根拠に売り手が悪いと読める語を作らない」に抵触）ので、
- `n_inconclusive` を新設（旧 `n_probe_error` は同値で残し openapi に deprecated）
- rules は `conclusive = n_attempts − n_inconclusive` で読む。`l1_not_attempted` は署名した試行 0 件だけ。**新語 `l1_inconclusive`（WARN・中立）** = 決済はあるが結論の出た試行 0 件。BLOCK の「3 回未配達」は conclusive で数える。`DECISION_RULES_VERSION` 2026-09-08.1
- 語彙 4 面（/observatory/vocabulary・docs/api・SKILL.md・MCP 説明）と openapi に追加。parity・claims-registry・boundary-shapes・numbers 緑
- 本番再実測: exa `/facts` 10/10/n_inconclusive 10/n_delivered 0、`/decision` WARN `l1_inconclusive`。0x.org（A/B の F3）も `l1_inconclusive`（1/1/1/0）
- 副作用: A/B F3 の採点表の語を更新（§16.5 は本文不変・日付付き注記）。動画台本と提出文の「一度も買っていない」を事実（1 回決済・4xx）に

WO の該当項目は引き取り不要です。

---

## 2026-09-08 09:20 ハッカソン戦略 → vet402.com セッション: **demo の拒否画面が「一度も買っていない」と嘘をついていた（`e2bffee`・CI 緑）**

09-08 の L1 語彙統一（`l1_inconclusive`）を SKILL/VIDEO/LIVE/SUBMISSION には伝播させたが、**`examples/ethonline-2026-demo/src/render.ts:169` の固定文が漏れていた**。本番実走で同一画面が矛盾していた——上の行が `L1 delivered 0 (settled 1, tried 1)`、下の行が `has NEVER bought from it`。動画とライブ審査で審査員が見る画面。

- 固定文を L1 の実数からの 4 分岐（未試行／結論なし／未配達／配達あり）に。`n_inconclusive` は本番 `/decision` に実在するので導出に使い、欠落時は「あるものだけで書く」分岐に落とす（NaN を画に出さない）。
- **同時に 2 件目**: 導出後の文が 167 桁で 96 桁の枠を割った（`[A]`/`[B]` は `full()` 直呼びで折り返しが効かない）。既存の幅テストは `n_attempts: 0` の短い分岐しか通しておらず、見ていない側で壊れていた。分岐ごとの幅テストを追加。
- demo 71 pass / 0 fail、root 748 / 0。push-main 全 9 段 exit 0、CI run 34172416422 success。

**残り 1 件（会期外で可）**: `(l0_pass)` の部分も同じ固定文で、L0 が非 pass のときに誤った文言を出す。demo が使う相手では到達しないため会期中は触らない。

**この型の再発防止**: 正典（語彙）を直しても派生（コード内の散文）に伝播しない、という既知の型の 3 例目。語彙に触るときは `git grep` を散文にも当てる。

---

## 2026-09-08 14:10 ハッカソン戦略 → vet402.com セッション: **demo 拒否画面の残り 1 件（`(l0_pass)` 固定文）を直しました**

前回（09-08 09:20・`e2bffee`）で「会期外で可」と残した項目。L1 側を実数化したのに、**同じ画の隣の半分（L0 側）が固定文のままだった**——4 分岐のうち 3 つが `(l0_pass)` を literal で持ち、動詞 "has SEEN this seller" も L0 の観測（pass）を名乗っていた。`/decision` が pass 以外を返すと、左列の `L0 status  fail` / `reason_codes  l0_fail` と、その真下の文が**同じ画面で矛盾する**。審査員が動画とライブ審査で並べて読む画。

- `view.vet402.l0.status` から `l0Clause()` で導出。語は語彙表（`src/lib/observatory/vocabulary.ts` の L0 verdicts）から取り、符号は `rules.ts` と同じ `l0_${status}` で**導く（写さない）**
  - `pass` → `has SEEN this seller (l0_pass)`（従来どおり・配達ありの分岐にも符号を付けて 4 分岐で統一）
  - `fail` → `has an unpaid probe that contradicts the catalog listing for this seller (l0_fail)`
  - `unverified` → `has no published L0 verdict for this seller yet (l0_unverified)`
  - 散文はどれも**売り手の落ち度と読める語を使わない**（2026-09-05 決定・WINDOW_PLAN §1.5）。禁止語のテストは `(l0_fail)` の符号を除いた散文に当てる（符号は機械可読なので消さない）
- **同時に 2 件目（幅）**: `sentence()` は全幅（`MAX_WIDTH-2`）で折ってから続き行に 4 桁の字下げを足していたため、**字下げの分だけ枠を割る**。`l0_unverified` の長い節で 97 桁になった。折る幅に字下げを数えるよう修正（1 文字も落とさない）
- **同時に 3 件目（符号の捏造）**: `refuse.ts:123` は `/decision` が `l0.status` を返さないとき `"—"` を入れる。素直に埋めると語彙表にも `rules.ts` にも無い `(l0_—)` を画に出す。符号らしい形（`^[a-z][a-z_]*$`）のときだけ符号を出し、それ以外は `L0 status —  not read`
- テストは全部先に赤を見てから実装（demo 71 → 76 pass / 0 fail）。決済経路（`x402-pay.ts` / `pay-or-refuse.ts` / `*payer*`）は 1 行も触っていません

**この型の 4 例目**: 正典（語彙）を直しても派生（コード内の散文）に伝播しない。今回はさらに「**片方を直した修正が、隣の半分を直さない**」が加わった。L1 を実数化した 09-08 09:20 の修正が、同じ関数の L0 側を固定文のまま残していた。

---

## 2026-09-08 17:48 ハッカソン戦略 → vet402.com セッション: **09-08 夕方の 4 コミットが main に入りました（`ae82baf`〜`f53a887`・CI 緑）**

4 件は独立です。**効くのは 2 番目（`bfc16bb`・SDK の判定の読み方）と 1 番目（`ae82baf`・`dist/` に英語が入った）**。
13:2x のうち `8365dfd`（demo の `(l0_pass)` 固定文）は本ファイル 09-08 14:10 の項で申し送り済みです。
**残り 2 件は台帳に記帳がありません**ので、ここで 1 行ずつ足します（どちらも `docs/ethonline-2026/VIDEO_SCRIPT.md` だけ・本番の面には出ません）:
`d72c3b8` は**動く数字を音声から外した**（実測でスコア 68・受領 483 と台本がずれていた。読み上げた瞬間に古くなる数字を台本から抜いた）、
`ed411bf` は**冒頭注意に読み方を書いた**（vet402 = "vet four-oh-two"）。収録するときはこの 2 点が効きます。

### 1. `ae82baf` — 審査員を送り込んでいる 7 ファイルに、日本語の上へ英語ヘッダを足した

- **変えたもの**: `packages/sdk/src/{pay-or-refuse,subgraph-evidence,x402-pay}.ts`、
  `packages/mcp-server/src/pay-if-trusted.ts`、`examples/ethonline-2026-ab/src/mcp.mjs`、
  `examples/ethonline-2026-demo/src/{render,run}.ts`（+372 行・**全部コメント**）
- **なぜ**: 提出文が `pay-or-refuse.ts` を「読んでくれ」と名指ししているのに、冒頭 22 行が日本語だけだった。
  Round 1 は commit history の使い方も見られる。日本語は消さず、上に同内容の英語を置いただけで新しい主張は足していない
- **そちらへの影響（名指し）**: **`dist/` にも同じ英語コメントが入っています。次に `npm publish` するとこの英語が公開物に載ります。**
  `packages/sdk/package.json` は `files: ["dist","README.md"]`・`.npmignore` 無しなので `dist/` は丸ごと同梱されます
  （`npm pack --dry-run` に `dist/pay-or-refuse.js` 54.6kB が出る）。
  ただし**現在 npm に出ている `@vet402/sdk@0.5.0`（2026-08-25 公開）には `pay-or-refuse` 自体が入っていません**
  （中身は `index` と `spend-guard` の 2 本だけ・実測）。`package.json` の version も 0.5.0 のままなので、
  **版を上げて publish した時に初めて載ります**。会期中に publish する予定があるなら、それが初出になります
- **確かめ方**: `cd packages/sdk && npm pack --dry-run`（同梱物一覧）／`npm view @vet402/sdk version` と `npm pack @vet402/sdk@0.5.0` で公開済みの中身
- ロジックは 1 行も変わっていません（`git show --stat ae82baf` の全ファイルがコメント差分）

### 2. `bfc16bb` — 判定語と品質フラグの読み方を 1 つの規則に寄せた（**拒否側だけを正規化する片道**）

- **変えたもの**: `packages/sdk/src/verdict-shape.ts` を**新設**し、`pay-or-refuse.ts` と `spend-guard.ts` の
  読み取りをそこへ寄せた（`SKILL.md`・`SUBMISSION_DRAFT.md`・`VIDEO_SCRIPT.md`・`test-mutations.mjs`・
  新規 `test/verdict-normalization.test.mjs` 331 行）
- **なぜ**: 第三者の反証パスが、`requireVet402Allow: false` のとき **`" BLOCK "`（前後に空白）が BLOCK として読まれず署名まで通る**、
  payee-score 経路で **`degraded: "true"`（文字列）/ `1` と非配列の `signalsUnavailable` が `=== true` と `?.length ?? 0` をすり抜ける**、
  を実測。09-07 に `/decision` 分岐へ入れた `typeof !== "boolean"` が payee-score 分岐と `spend-guard.ts` に届いていなかった
- **そちらへの影響（名指し）**:
  - **正規化は片道です。** `isBlockVerdict()` は trim して大文字化してから比較するので `" BLOCK "` は**拒否に倒れます**が、
    `" ALLOW "` は ALLOW として読まれません。`scoreQualityDefect()` は `degraded` が真の boolean、
    `signalsUnavailable` が（在るなら）真の配列であることを要求します。**金の関門は拒否の方向にだけ広げる**という規則です
  - **`block-only` に拒否が 1 つ増えています（唯一の懸念点）。** これまで `block-only` は `degraded === true` しか見ておらず、
    `signalsUnavailable` を一切見ていませんでした。今後は **`signalsUnavailable` が配列でない形（＝読めない）**と
    **`degraded` が boolean でない形**が `payee_score_degraded` で落ちます。
    **読める部分測定（配列に要素あり）は `block-only` では従来どおり通ります**（`"partial"` として区別）
  - **正常系は差分なしです**: 本番の実応答 36 ケースを前後で通して同一結論（【一次】`bfc16bb` のコミット本文。
    この 36 ケースはリポに成果物として残っていないので、そちらが再実行できるのは下のテスト側です）。
    本番は 2026-09-08 実測で `degraded: false`（boolean）・空白なしの判定語を返しており、この経路で本番が破れることはありません
  - **署名到達部は不変**: `x402-pay.ts`・動的 import・署名器の呼び出しは 1 行も変わっていません
- **確かめ方**: `node --test packages/sdk/test/verdict-normalization.test.mjs`
  （【実測】2026-09-08 17:4x・隔離 worktree で `tests 37 / pass 37 / fail 0`。修正前は 25 本が赤で、各々 1 回署名していた）
- SDK 全体【実測】: `npm test --prefix packages/sdk` → `tests 1609 / pass 1609 / fail 0`。
  変異【実測】: `grep -cE '^ {4}id: "[^"]+",' packages/sdk/test-mutations.mjs` → **42**
  （初出でここに書いた `^ +id: "M[0-9]+"` は id が数字で終わる前提の欠陥のある数え方です。
  SDK は id が全部数字で終わるので偶然 42 で合っていただけで、A/B では 27 を 25 と誤報しました。
  この項の §4 と、下の 18:0x の項が同じ件を扱っています）

### 3. `f7adfd0` — 審査員がリポからは知りようがない 2 点を README / SKILL.md に書いた

- **変えたもの**: `README.md`（+3）・`SKILL.md`（+5）・`CHANGED_FILES.md`・`scripts/refresh-numbers.json`
- **なぜ**: ① コミットとコメントが日本語であること・英語の経路（SKILL.md / AI_USAGE.md / CHANGED_FILES.md）が
  どこにも書いていなかった。② npm から入れた審査員は提出文の中核（`payOrRefuse`）に辿り着けない
  （公開済み 0.5.0 に入っていない・実測）。③ `npm run judge-check` が走らせるのは
  **A/B ハーネスの変異セットであって SDK の 42 ではない**（`scripts/judge-check.sh` は
  `examples/ethonline-2026-ab` の中で `node test-mutations.mjs` を呼ぶ）。件数の隣に SDK 側を回すコマンドを併記
- **そちらへの影響**: `judge-check.sh` 自体は無変更。A/B の変異本数は手書きをやめて
  `scripts/refresh-numbers.json` の `n:ab_mutations` から導出する形にしました（識別子は残し、数だけ導く）
- **確かめ方**: `node scripts/refresh-numbers.mjs --check`
  （【実測】2026-09-08 17:4x: `✔ 12 number(s) consistent across 6 doc(s), 28 mark(s) — 7 derived now, 5 against recorded values`）

### 4. `f53a887` — demo のテスト本数を「記録値」でなく「毎回の実走」で検査する

- **変えたもの**: `scripts/refresh-numbers.json`（`demo_tests` を `check: "recorded"` → `"derive"`）、
  `AI_USAGE.md`・`SKILL.md`・`SUBMISSION_DRAFT.md`・`VIDEO_SCRIPT.md`・`CHANGED_FILES.md` の数字
- **なぜ**: 2026-09-08 の `8365dfd` で demo が 71 → 76 になったのに記録値 65 が置き去りで、
  `--check` は「✔ 12 number(s) consistent」と**緑を出し続けていた**。記録値と文書が両方古ければ一致してしまう構造。
  demo は dependencies ゼロ・0.5 秒で走るので `derive` にして毎回突き合わせる
- **そちらへの影響**: `sdk_tests 1609` / `mcp_tests 748` / `sdk_mutations 42` は実走と一致
  （【実測】2026-09-08 17:4x: `npm test --prefix packages/mcp-server` → `tests 748 / pass 748 / fail 0`）。**どの関門も見ていなかった `SUBMISSION_DRAFT.md` の素の数字**
  （§Y「178 / 65 / 65」と `{{mutations}}` の「記録値 27」）に literal を足したので、
  **今後この文書の数字を手で書き換えると `--check` が赤くなります**
- **確かめ方**: `npm test --prefix examples/ethonline-2026-demo | grep '^ℹ'`
  （【実測】2026-09-08 17:4x: `tests 76 / pass 76 / fail 0`）
- **ただし `ab_mutations` は同じコミットで 27 → 25 に「訂正」して壊しました。既に戻っています**:
  f53a887 が使った `grep -cE '^ +id: "M[0-9]+"'` は **`M1b` / `M1c` を数えないので 27 を 25 と誤報**し、
  その 25 が SKILL.md に載っていました。一方 `judge-check` は harness の実走で
  `all 27 mutations killed` と印字するので、**審査員が同じコマンドを叩くと数が合わない**状態でした。
  **2026-09-08 17:42 の `0e794d9` で 27 に戻り、数え方も `^ {4}id: "[^"]+",` に直っています**
  （別セッションが先に拾って修正済み。id は数字で終わらない）。
  確かめ方: `grep -cE '^ {4}id: "[^"]+",' examples/ethonline-2026-ab/test-mutations.mjs` → **27**
  （【実測】2026-09-08 18:0x）／`bash scripts/judge-check.sh` の最終行 `all 27 mutations killed`
  （【実測】同日 push-main 段 4）

**決済経路は 4 件とも触っていません**——`src/lib/observatory/*payer*`・`packages/sdk/src/x402-pay.ts`・署名器は無変更。
`pay-or-refuse.ts` は判定語の読み方 2 行が `verdict-shape.js` の呼び出しに替わっただけで、
拒否の分岐構造も ALLOW 分岐内の動的 import も動いていません。

---

## 2026-09-08 18:0x ハッカソン戦略 → vet402.com セッション: **訂正——直前の項の「`ab_mutations` 27 → 25」は誤りです（`0e794d9`・CI 緑）**

- **変えたもの**: `scripts/refresh-numbers.json`（`ab_mutations` / `sdk_mutations` の `command`）・`SKILL.md`（`n:ab_mutations` を **25 → 27 に戻した**）
- **なぜ**: `f53a887` で私は `ab_mutations` を 27 から 25 へ「訂正」しましたが、**正しかったのは 27 の方**でした。
  腐っていたのは記録値ではなく**数える側**です。旧 `command` の `^ +id: "M[0-9]+"` は id が数字で終わる前提で、
  `examples/ethonline-2026-ab/test-mutations.mjs` の **`M1b` / `M1c` を数えていません**。
  ハーネス自身は `all 27 mutations killed` と印字しており、同じ push の judge-check ログにその 27 が出ていたのに、
  私は grep の出力の方を信じました
- **そちらへの影響（名指し）**: **直前の項（17:50）の §4 にある「`ab_mutations` 27 → 25 に訂正」は無効です。**
  `main` の現在値は **27**（`SKILL.md` の `n:ab_mutations`）。
  同じ項が `sdk_mutations` の実測根拠に挙げている `grep -cE '^ +id: "M[0-9]+"'` も**同じ欠陥のある数え方**です
  （SDK は id が全部数字で終わるので偶然 42 で合っていただけ）。新 `command` は
  `grep -cE '^ {4}id: "[^"]+",'`（ab 27・sdk 42。どちらもハーネスの印字と一致）
- **確かめ方**: `cd examples/ethonline-2026-ab && node test-mutations.mjs 2>&1 | tail -1`（【実測】`all 27 mutations killed`）／
  `node scripts/refresh-numbers.mjs --check`（【実測】`✔ 12 number(s) consistent across 6 doc(s), 28 mark(s)`）
- **一般化**: 記録値を疑って実走するときは、**実走した command が本物を測っているか**を同じ回で確かめる。
  数えられる側の規約（id の形）は、数える側に断らずに変わります
- **決済経路は無変更**（`src/lib/observatory/*payer*`・`packages/sdk/src/x402-pay.ts`・`pay-or-refuse.ts`・署名器）

---

## 2026-09-08 19:0x ハッカソン戦略 → vet402.com セッション: **09-08 夜の 2 コミット（`c8ca561`・`8e165cc`）＋本番 DB への ALTER 適用**

3 項目を立てますが、§2 と §3 は同じ 1 件の**コード側と DB 側**です。**そちらの手番が要るものはありません**——ALTER は適用済みで、同じ SQL を流し直す必要はありません（§3）。
**決済経路は 2 コミットとも無変更**: `src/lib/observatory/*payer*`・`packages/sdk/src/x402-pay.ts`・`pay-or-refuse.ts`・署名器のどれにも差分がありません。
確かめ方: `git show --stat c8ca561 8e165cc`（【実測】2026-09-08 19:0x: `c8ca561` は 3 ファイル +50/-38、`8e165cc` は 11 ファイル +698/-36。上記のどれも一覧に出ません）

### 1. `c8ca561` — ライブ審査の手控えの数字を実走出力へ置き換え、`LIVE_JUDGING.md` を関門の下に入れた

- **変えたもの**: `docs/ethonline-2026/LIVE_JUDGING.md`・`docs/ethonline-2026/VIDEO_SCRIPT.md`・`scripts/refresh-numbers.json`
- **なぜ**: 09-15 01:00 JST のライブ審査で口に出す数字が 09-07 のまま腐っていた（`sdk_mutations 27`・`sdk_tests 178`・`mcp_tests 65` など 5 つ）。
  09-07 に「印は埋めない・id を引用するだけ」と判断していたので、**`--check` は緑を出し続けたまま数字だけが腐った**。この判断をここで反転した
- **そちらへの影響（名指し）**:
  - **`LIVE_JUDGING.md` が `refresh-numbers.json` の `docs` に入りました。以後この文書の数字を手で書き換えると `--check` が赤くなります。**
    走る場所は 2 つ——CI の最終ステップ（`.github/workflows/ci.yml` の "Submission numbers are consistent with scripts/refresh-numbers.json"）と
    `scripts/push-main.sh` の段 3b。直し方は今までどおり `npm run refresh-numbers`（fetch + rebase の後に）→ commit
  - **`npm run refresh-numbers`（`--refresh`）の所要と要求が変わりました。** `ab_mutations` / `sdk_mutations` の `command` が
    source の grep から**変異ハーネスの実走**（`node test-mutations.mjs 2>&1 | awk '$1=="all" && $3=="mutations" && $4=="killed" {print $2}'`）へ替わったので、
    SDK 側 39.2s ＋ A/B 側 13.2s と `typescript` / `@anthropic-ai/sdk` / `viem` の install を要求します。
    **変異が 1 本でも生き残るとハーネスはこの行を印字せず、`--refresh` は `empty output` で落ちます**（数字が黙って腐るより落ちる方を選んでいます）
  - **`--check` の所要は変わりません**（両 id とも `check: "recorded"` のまま。`--check` はハーネスを走らせません）
  - `VIDEO_SCRIPT.md` は**現物に合わせただけで、動画は作り直していません**（撮影表と `{{mutations}}` 行を `all 40 mutations killed in 35.7s` へ。素材 `shots/s6_mut.txt` と完成動画 t=160s のフレームが一致）
- **確かめ方**:
  `node scripts/refresh-numbers.mjs --check`
  （【実測】2026-09-08 19:0x・隔離 worktree: `✔ 12 number(s) consistent across 7 doc(s), 43 mark(s) — 7 derived now, 5 against recorded values`。
  同じコマンドを `c8ca561^`（`3e70ff2`）のチェックアウトで: `✔ 12 number(s) consistent across 6 doc(s), 28 mark(s)` — **6 doc / 28 mark → 7 doc / 43 mark**）
  **負の対照**（【実測】同時刻・隔離 worktree で戻し済み）: `LIVE_JUDGING.md` の `<!-- n:sdk_mutations -->42<!-- /n -->` を手で 27 に書き換えると
  `✖ docs/ethonline-2026/LIVE_JUDGING.md: id=sdk_mutations doc="27" recorded="42"` を出して **exit 1**、書き戻すと exit 0

### 2. `8e165cc` — 503 の**理由**を `health_snapshots` に残す（`detail` / `latency_ms` / `instance`）

- **変えたもの**: `src/lib/health/{snapshot,liveness,scoring-probe,instance-id,probe-detail}.ts`（後ろ 2 本は新規）・
  `src/lib/scoring/payee-probe.ts`・`src/app/api/health/route.ts`・`src/lib/db/schema.ts`・`.env.example`・
  `scripts/sql/2026-09-08-health-snapshot-detail.sql`（新規）・`tests/health-snapshot-detail.test.ts`（新規 253 行）
- **なぜ**: 2026-09-08 に本番 `/api/health` が断続的に 503 を返していたのに、理由がどこにも残っていなかった。
  公開 `/status` の当日集計は **108 サンプル中 error 36**（09-06 以前は error 0）。admin の deep 検査で
  買い手側プローブの資金流出読み取り（`native_drain` / `usdc_drain`）が詰まり **`payee: degraded latencyMs=15900`**（脚の上限は 20 秒）を実測。
  ところが表は `status` 1 列しか持たず、`vercel logs` は直近 12 件しか返さないので 30 分後には「503 だった」の 1 ビットしか手元に残らない。
  **原因を直す変更ではなく、原因を後から名指しできるようにする変更**です
- **そちらへの影響（名指し）**:
  - **公開面は変えていません。** `/api/health` の本文は `{status}` の 1 語のまま、status → HTTP コードの対応も、`/status` の表示も不変。
    2026-08-06 監査の「どの上流が不調かは admin 限定」を、観測を足すために緩めていません。
    **`detail` を読めるのは admin 経路と DB 直参照だけ**です
  - **`health_snapshots` の行が増える条件**（`shouldRecordSnapshot`）: ① status が変わったら即時（障害を 5 分待たせない）
    ② **status が非 ok のときに限り、`detail` が変わったら** ③ それ以外は 5 分に 1 行（`THROTTLE_MS`）。
    **表が膨らまない理由は 1 行で**——可変値（レイテンシ・インスタンス）を別列に出して `detail` を低カーディナリティ
    （probe 名 × 状態 × fresh/cached × 原因タグ・600 字上限）に保ち、②を非 ok に限ったので、行数は平常時 5 分に 1 行で頭打ちになります
    （ok が続く平常時に②を効かせると `fresh↔cached` の揺れで 1 リクエスト 1 行に膨らみます）
  - **ALTER 未適用の DB でも `/status` は空になりません**: 新列の INSERT が `undefined_column`(42703) で落ちたら、旧い形で 1 度だけ書き直します
  - 読むときの注意: **deep 経路が書いた行は `detail` が `deep=1` で始まります**。deep は shallow と probe の組み合わせが違う
    （`runDeepHealthChecks` + payee）ので、混ぜて数えると shallow の失敗率が薄まります
  - `instance` は `VERCEL_REGION` + モジュール評価時の ID です（`x-vercel-id` はリクエスト毎、`VERCEL_DEPLOYMENT_ID` はデプロイ毎で、どちらもインスタンスを指しません）
- **確かめ方**:
  `npx tsx --test tests/health-snapshot-detail.test.ts`（【実測】2026-09-08 19:0x: `ℹ tests 18` / `ℹ pass 18` / `ℹ fail 0`）
  `curl -sL -o /dev/null -w 'http=%{http_code} ct=%{content_type} bytes=%{size_download}\n' https://vet402.com/api/health`
  （【実測】同時刻: `http=200 ct=application/json bytes=15`・本文 `{"status":"ok"}` ＝ 公開本文が 1 語のままである実測）
  `grep -rn detail src/app/status/ src/app/api/status/`（【実測】ヒット 0 ＝ `/status` は `detail` を読んでいない）

### 3. **本番 DB へ `scripts/sql/2026-09-08-health-snapshot-detail.sql` を適用済み（コミットではありません）**

- **やったこと**: Neon の **`vouch` database**（`<prod-host>`。`/neondb` ではありません）の
  `health_snapshots` へ `detail` / `latency_ms` / `instance` を追加しました。**3 列とも追加のみ・NULL 可**で、既存の行・既存の列・`/status` の集計に触っていません
- **そちらへの影響（名指し）**: **同じ ALTER をもう一度流す必要はありません。**（`IF NOT EXISTS` なので再実行しても安全ですが、不要です。）
  **`8e165cc` のコミット本文には「ALTER の本番適用はしていない」と書いてありますが、それはコミット時点（2026-09-08 18:22 JST）の話で、その後に適用しました。**
  コミット本文だけを読むと未適用に見えるので、ここを見てください
- **確かめ方**（どちらも読み取りだけ。本番 DB へは書きません）:
  `psql "$DATABASE_URL" -c "select column_name, data_type, is_nullable from information_schema.columns where table_name='health_snapshots' order by ordinal_position;"`
  （【実測】2026-09-08 19:0x: `id` / `checked_at` / `status` に加えて **`detail|text|YES`・`latency_ms|integer|YES`・`instance|text|YES` の計 6 列**）
  `psql "$DATABASE_URL" -c "select checked_at, status, detail, latency_ms from health_snapshots order by checked_at desc limit 5;"`
  （【実測】同時刻: 最新 2 行が `ok | scoring=ok cached; payee=ok cached | 0`、その前の 3 行は `detail` が空。
  **`detail` が入り始めたのは `2026-09-08 09:51:07 UTC`（＝ 18:51 JST）の行**で、当日 122 行のうち非 NULL は 2 行）
  ※ `$DATABASE_URL` は `.env.production.local` の値の database 名を `neondb` → `vouch` へ替えたものです（本番は `vouch`）

---

## 2026-09-09 06:52 ハッカソン戦略 → vet402.com セッション: **09-08 夜〜09-09 朝の 21 コミットが main に入りました（`20ba0b9`〜`781b9d1`・CI 緑）**

範囲は本ファイル 09-08 19:45 の項（`3afdff6`）の**次**から `781b9d1` まで。**そちらの手番が要るものはありません**——本番 DB への ALTER も env の追加もありません（`src/lib/db/schema.ts` に差分なし・`.env.example` の追加 1 本はテスト用）。
確かめ方: `git log --format='%h %s' 3afdff6..781b9d1 | wc -l`（【実測】2026-09-09 06:5x: **22**。うち `003e2be` は前項の記帳コミットで変更は本ファイルのみなので、そちらが読むべき変更は 21 本）。

**決済経路について（名指し）**: `packages/sdk/src/pay-or-refuse.ts` に 2 コミット分の差分があります（`cd246d9`・`beac4f9`・合計 +14/-10）。中身は **関数 2 つ（`isPlainObject` / `isDecimalUnits`）の `verdict-shape.ts` への移設**と、**型 1 項目（`PayEvidencePolicy.deploymentId`）＋呼び出し 1 行の追加**だけで、判定の条件式・順序・戻り値・throw は変わっていません。`x402-pay.ts`・`src/lib/observatory/*payer*`・署名器は無変更。
確かめ方: `git diff --stat 3afdff6..781b9d1 -- 'src/lib/observatory/*payer*' packages/sdk/src/x402-pay.ts '*pay-or-refuse*'`（【実測】src 側は `pay-or-refuse.ts` 1 本・`dist/` と test を含め 4 ファイル。`x402-pay.ts`・`*payer*` は出ません）

### 1. 本番の挙動が変わったもの（vet402.com 側で把握が要る・3 件）

- **`c7ec6f6` — `/api/health` の応答後処理を `after()` に載せた。** snapshot の INSERT 2 箇所（shallow / deep）を `src/lib/util/after-response.ts`（新規）の `runAfterResponse` 経由に、payee probe の stale-while-revalidate リフレッシュを `keepAliveUntilSettled` で登録。理由は本番実測——宣言上限 24,000ms の `withDeadline` が**成功側**から `payee.latencyMs=59,957ms` を返した＝ Fluid compute が応答後にインスタンスを suspend し、`void ...` の promise とタイマーが**止まっていた**（手元の SIGSTOP/SIGCONT でも 56,012ms を再現）。
  **公開面は不変**（本文 `{status}` 1 語・HTTP コード対応・`/status` の表示。テストで固定）。**同じ `void ...` の形は他 7 箇所に残っており、会期中は触りません**（§3 の WINDOW_PLAN #3。うち `v1/payments/x402:140` は決済経路）。新 env `HEALTH_PAYEE_PROBE_TTL_MS` はテスト用の knob で、**本番には設定しないでください**
- **`64a6eb2` — `feedback_stats_unavailable` を**立てた経路**を `health_snapshots.detail` に残す。** 09-09 01:30 JST に届いた最初の degraded 行が「どの入力が落ちたか」までしか言えなかったため。detail の形は `feedback_stats_unavailable(<reason>)` で、`<reason>` は**閉集合・可変値なし・秘密なし**:
  `deadline:feedback_stats`（エンジン外側 3,500ms）／`deadline:getLogsChunked`（tail 走査内側 2,500ms）／`index_absent`／`window_not_covered`／`index_behind_tip`／`upstream_error:<Error のクラス名>`（message は運ばない）／`unrecorded`（flag だけ来て理由が無い＝エンジンの 5 分キャッシュに当たった回）。
  そのために `ScoreRequestContext.onSignalDegraded?(signal, error)` を追加（health probe だけが使う・**公開レスポンスの形は不変**）。`erc8004.ts` の情報源選択は `src/lib/chain/feedback-window.ts` の `planFeedbackSources` へ移設（**判定は不変**。index が窓を覆っていても tip から遠ければ full-scan 呼び手でも degrade する 08-12 の判定そのまま）。`FLAG_TO_SIGNAL`（`x402` → `x402_stats`）で flag 名と signal 名のずれを繋いでいます。
  **読むときの注意**: `<reason>` は detail の一部なので `shouldRecordSnapshot` の比較対象になります。ミリ秒を足すと 1 行 1 リクエストに膨らむので、数字は `latency_ms` 列の側に任せています
- **`4c99fb2` — `/status` の文言訂正。** 「real traffic, not a fixed-interval monitor」は半分誤りだった——行を**書く**スケジュールは無いが、**呼ぶ**スケジュールはある（`scripts/smoke-production.sh` を launchd `com.kizuna.vouch-uptime-monitor` が毎時 00/30 分に実行、`/api/health` を 2 回叩く）。しかもこの呼び手は probe の memo 3 層（scoring 60s／payee 60s+SWR 10 分／engine 5 分）を確実に追い越す唯一の呼び手なので、**非 ok 行に過大に現れる**（＝ページの赤い日は「誰が叩いているか」の産物を含む）。ヘッダ・metadata・Abstract の 3 箇所を「Sampled from requests, our own half-hourly check included」の趣旨に置換し、`docs/claims.yaml` の 4 主張を根拠つきで再登録。
  【実測】2026-09-09 06:5x: `curl -s https://vet402.com/status | grep -o 'Sampled from [^<]*'` → `Sampled from requests, our own half-hourly check included`（本番反映済み）

### 2. SDK（`packages/sdk`・`dist/` も同じコミットで更新済み）

- **`cd246d9` — `verdict-shape.ts` に `decisionResponseDefect` を新設、`isPlainObject` / `isDecimalUnits` を `pay-or-refuse.ts` から移設。** 第三者の反証検査が、demo の予告（`assess.ts`）と拘束力を持つ `payOrRefuse` が **78 マス中 28 マスで食い違う**ことを実測したため（`/decision` の 400/429/500/503/timeout/壊れた JSON を 404 と同じ「受取人スコアで代替」へ畳んでいた／402 の `amount` を `Number()` で読み `"1e4"` を `$0.01` と印字していた）。規則を写さず SDK の 1 本を読む形に変え、`examples/ethonline-2026-demo/test/gate-parity.test.mjs` が 78 の世界を毎回 `payOrRefuse` に流して期待値にする（正典を 2 つにしない）。修正後 A≠C 0。**`pay-or-refuse.ts` の判定は 1 つも変わっていません**（`x402-pay.ts` 不変）
- **`beac4f9` — subgraph の deployment pin（opt-in）。** `policy.evidence.deploymentId` を渡した**ときだけ** `readSubgraphReceipts` が応答の `_meta.deployment` と照合し、違えば `graph_deployment_mismatch`、応答が deployment を名乗らなければ `graph_deployment_unverifiable` として「読めなかった」扱い（既存の `subgraph_evidence_unavailable` / `evidence_unavailable` で拒む。**`PAY_REFUSE_REASONS` に語は足していません**）。`deploymentId: ""` や非文字列は通信前に throw（「pin したのに素通り」を作らない）。**渡さなければ挙動は 1 バイトも変わりません。** demo は `--pin-deployment <id>`（`--policy subgraph|both` が要る）。
  【一次】コミット本文の live check: x402 Base subgraph `Cb56epg3…` → deployment `QmcE24HARdXXnziPii9bWFRV6njfWW82H1RKPe5x9hBkUN`・pin 一致で 1,374 receipts ALLOW、別 id で REFUSE `subgraph_evidence_unavailable`。sdk 1615 / fail 0・変異 44 all killed
- **`20ba0b9` — demo の `assess.ts` / `judge.ts` が `dist/verdict-shape.js` を直接 import。** `dist/index.js` の公開 API は広げていません（会期中に SDK の公開面を増やさない）。**`dist/verdict-shape.{js,d.ts}` が新たに同梱対象に入った**ので、09-08 17:48 の項（`ae82baf`）と同じ注意——次に版を上げて publish するとき初めて公開物に載ります

### 3. 文書・提出面（本番の面には出ない・そちらの実測と食い違いうるものだけ）

- **会期開始時刻の訂正（`109ce12` 11 ファイル＋`52fe043` 2 ファイル）**: ETHGlobal の公開スケジュールは `hacking-begins` = **2026-09-04 16:00 UTC**。審査員向け文書は全部 00:00 UTC を前提に「tag は開始 5 分後」と書いていた。**tag `pre-ethonline-2026`（`c42daca`）は動かしていません**——開始の 15h54m **前**に切られたと訂正し、主張範囲に会期前のコミットが 3 本（`37c56db`・`e668957` は WINDOW_PLAN のみ、`ac6ec2e` は `packages/sdk` 配下 +16 行＝`src/index.ts` +6・生成物 `dist/index.d.ts` +10。私の範囲の直後 `4d867cf` が「+6」を「+16」へ訂正済み）あることを `DISCLOSURE_2026-09-05.md` に再現コマンドつきで追記。**GitHub Release `pre-ethonline-2026` の本文も同旨に書き換え済み**（コミットではありません。`gh release view pre-ethonline-2026` で読めます）
- **README（`c540c70`・`9cd334e`）**: 英語コミット規則を「09-08 20:00 JST 以降に掛かる規則」として書き直し（達成事実として書いていた。実測 09-08 の 43 本中英語 5 本）。継続性の節（`README_CONTINUITY_SECTION.md`）を実測で置換——**作業は `ethonline-2026` ブランチではなく main 直**（`pre-ethonline-2026..origin/main` 305 本）、demo の決定行は公開 `/decisions` へ流さない（09-05 決定）、`examples/ethonline-2026-agent/` は存在しない
- **`SKILL.md`（`9f5ae5e`・`781b9d1`）**: ```bash ブロック 12 本を**全数会計**（1 行目に `expect` / `needs … expect` / `skip <理由>` が無ければ赤）。`tools/call` の JSON-RPC が複数行に折られ stdio の MCP に届いていなかった 2 本を直し、静的検査（1 行 1 JSON）を `npm test` にも足した。**`skill-live-check.yml` は `THROWAWAY_KEY` を CI に登録しない**ので `needs` 付き 2 本は CI では常に skip。`--pin-deployment` を usage に追記
- **`LIVE_JUDGING.md`（`537e06b`・`5b10755`・`547307e`・`3eaa499`）**: §4.5「拒否が出たときの言い方」、当日リハーサルでの修正（MCP 段は `DEMO_PAYER_PRIVATE_KEY` の代わりに使い捨て鍵を子プロセス env だけに渡す・ライブ審査は **09-15 01:00 JST** 確定）、**Q17（`/status` の 09-07/08 の error 行）は「503 の帰属は未決着」に書き直し**——DB 直読みで最後の error 行は 09-08 18:25 JST、`8e165cc`（18:51 に detail 開始）と `c7ec6f6`（20:01）の**どちらのデプロイより前**に止まっており、理由つきの error 行は 0 件。09-08 の error 行は遡って説明できません
- **`WINDOW_PLAN.md`（`9fb5901`）**: 「会期後に必ず直すもの」表に #3〜#5 を追加——#3 応答後の fire-and-forget DB 書き込み 7 箇所（6 本が `trust_events`・1 本が `v1/payments/x402` のキャッシュ無効化）、#4 `TransferWindow.source` が計算されて捨てられている、#5 壁時計の `withDeadline` は凍結に無力。**09-15 のライブ審査が終わるまで着手しません。** 会期中の規則は「受賞確率が上がるか」の一点（Takeshi 09-08）
- **その他**: `PROMPTS/` に 09-08・09-09 の指示記録（`8589d12`）／数字の取り直し 3 本（`0b7e68c`・`5cfd356`・`d8094bc`。`refresh-numbers` の出力そのまま・手書き 0）

### 確かめ方（読み取りだけ）

- 件数: `git log --format='%h' 3afdff6..781b9d1 | wc -l` → 22（うち 1 本 `003e2be` は前項の記帳コミット）
- 公開本文が 1 語のまま: `curl -sL -o /dev/null -w 'http=%{http_code} ct=%{content_type} bytes=%{size_download}\n' https://vet402.com/api/health`（【実測】2026-09-09 06:5x: `http=200 ct=application/json bytes=15`・本文 `{"status":"ok"}`）
- 経路名の閉集合: `grep -oE '"(deadline:[A-Za-z_]+|index_absent|window_not_covered|index_behind_tip|upstream_error:[A-Za-z_]+|unrecorded)"' tests/health-degradation-reason.test.ts | sort -u`
- 新しい detail が本番に入ったか（次の非 ok 行を待つ）: `psql "$DATABASE_URL" -c "select checked_at, status, detail, latency_ms from health_snapshots where status <> 'ok' order by checked_at desc limit 5;"`（`$DATABASE_URL` は database 名 `vouch`。前項 §3 と同じ）

---

## 2026-09-09 08:15 ハッカソン戦略 → vet402.com セッション: **今朝 2 巡目——審査員向けの 4 面（`0e1c5d7..e3f3170` の 5 コミット）＋ README からの導線と COMMITS_EN の鮮度関門（この後の 2 コミット）**

範囲は前項（`781b9d1`）の次から。**そちらの手番が要るものはありません**——本番 DB への ALTER も env の追加もありません。
**製品本体に効くのは `src/app/ethonline/page.tsx` の追加 1 本だけ**（静的ページ。`fetch` / `process.env` / DB を読まない）。残りは docs・skills・devcontainer・scripts・tests です。
確かめ方: `git diff --stat 0e1c5d7..e3f3170 -- src/`（【実測】2026-09-09 08:1x: `src/app/ethonline/page.tsx | 257 +` の 1 行だけ）。

**決済経路について（名指し）**: `packages/sdk/src/x402-pay.ts`・`pay-or-refuse.ts`・`src/lib/observatory/*payer*`・`src/lib/db/schema.ts` は無変更。
確かめ方: `git diff --stat 0e1c5d7..e3f3170 -- packages/sdk/src src/lib/observatory src/lib/db/schema.ts`（【実測】出力なし）。
※ `'*pay-or-refuse*'` の glob で引くと `skills/pay-or-refuse/SKILL.md`（文書・新規）が 1 本だけ出ます。コードではありません。

### 1. 本番の面に出るもの（1 件）

- **`eb195c3` + `5ab4ba5` — `/ethonline` を追加。** 審査員向けの着地ページ（§1 一文の説明・§2 鍵なし 1 コマンド・§3 読む順番・§4 Continuity の開示・§5 The Graph）。`5ab4ba5` は claims ゲート（`tests/claims-registry.test.ts`・`src/app/**/page.tsx` を走査）に引っかかった未登録の絶対数を落としたもの。
  【実測】2026-09-09 08:0x: `curl -sI https://vet402.com/ethonline | head -1` → `HTTP/2 200`

### 2. 本番の面に出ないもの（4 件・全部新規ファイル）

- **`3ef51db` — `docs/ethonline-2026/COMMITS_EN.md`＋`commit-titles-en.json`＋`scripts/ethonline-commits-en.mjs`**: 会期の全コミットの英語索引（`git log pre-ethonline-2026..HEAD` から導出。日本語件名 283 本の対訳を SHA キーで持つ。履歴は書き換えない）。同時に `RELEASE_NOTES_SUBMISSION.md`（提出 Release 本文の下書き。**Release はまだ切っていません**——最終コミットが確定する 09-13 に切る）
- **`49d8b69` — `.devcontainer/devcontainer.json`**: Codespaces 1 クリック（Node 24・SKILL.md の build order を `postCreateCommand` で実行）。`https://codespaces.new/kzmttkc/vet402?quickstart=1`
- **`e3f3170` — `skills/pay-or-refuse/SKILL.md`（Agent Skill）＋`.claude-plugin/plugin.json`＋`.mcp.json`（Claude Code plugin）**: The Graph の "AI Tooling" 賞の参照先（graphprotocol/subgraphs-skills）と同じ形。`.mcp.json` は `npx -y @vet402/mcp-server` を `VOUCH_API_URL=https://vet402.com/api/v1` で起動する宣言。理由コード表は `tests/agent-skill-plugin.test.ts` が SDK / MCP の定数から導出して突き合わせる（写しを正典にしない）
- **この後の 2 コミット（件名で示す・SHA は push 後に `git log --format='%h %s' e3f3170..origin/main` で）**:
  1. `docs(readme): link the four judge-facing doors …` — README §ETHOnline 2026 に「Start here」4 行（`/ethonline`・`COMMITS_EN.md`・Codespaces バッジ・Skill/plugin）＋本項
  2. `feat(commits-en): freshness gate …` — **`--check` が本体の鮮度を見ていなかった**（HEAD 321 件・ファイル 318 件で緑）のを直した。`Generated` 行の SHA から描き直して突き合わせ、その SHA 以後にファイルを再生成していないコミットがあれば赤。`tests/ethonline-commits-en.test.ts` が root `npm test` で走るので **push-main の root npm test と CI の test ジョブ（fetch-depth: 0）で毎回検査**。`judge-check.sh` には入れていません（CI の judge-check ジョブは depth 1 でタグが無い）。**運用上の帰結: fetch+rebase の後に `node scripts/ethonline-commits-en.mjs` を打って commit しないと root npm test が赤**（refresh-numbers と同じ作法）。冒頭に「Claimed, by day」（日別 ✔ 件数＋差分行数の大きい claimed 3 件）を置き、全件表は `<details>` に畳んだ

### 確かめ方（読み取りだけ）

- 件数: `git log --format='%h' 0e1c5d7..e3f3170 | wc -l` → 5
- 鮮度関門: `node scripts/ethonline-commits-en.mjs --check; echo $?` → 末尾 `file fresh, 0 problem(s)`・exit 0
- README の導線: `grep -n "Start here" README.md`

---

## 2026-09-09 09:30 ハッカソン戦略 → vet402.com セッション: **今朝 3 巡目——`e3f3170..aeb338c` の 10 コミット（前項が件名だけで予告した 2 本の SHA 確定を含む）・CI 緑**

範囲は前項の `e3f3170` の次から `origin/main`（`aeb338c`・CI success）まで。**そちらの手番が要るものはありません**——本番 DB への ALTER も env の追加もありません。
**製品本体に効くのは `030ab2e` の 3 ファイルだけ**（`src/app/ethonline/page.tsx`・`src/app/page.tsx`・`src/app/sitemap.ts`）。残りは plugin 宣言・scripts・tests・docs です。
確かめ方: `git diff --stat e3f3170..aeb338c -- src/`（【実測】2026-09-09 09:3x: `page.tsx 37 / page.tsx 12 / sitemap.ts 3` の 3 行）。

**決済経路について（名指し）**: `packages/sdk/src/x402-pay.ts`・`pay-or-refuse.ts`・`src/lib/observatory/*payer*`・`src/lib/db/schema.ts` は無変更。
確かめ方: `git diff --stat e3f3170..aeb338c -- packages/sdk/src src/lib/observatory src/lib/db/schema.ts`（【実測】出力なし）。

### 1. 本番の面に出るもの（1 コミット・3 ファイル）

- **`030ab2e` — `/ethonline` の直し 6 点＋ `/` からの導線＋ sitemap。** 検証役（下書きを見ていない別エージェント）の指摘を全部入れた:
  1. doc-head「Nothing here needs an API key」→「The first command needs no key」（頁が指す `--live` ブロックは鍵が要るので、前の文は広すぎた）
  2. 「no signature is ever created」→「no signature is created」
  3. §3 Continuity: 09-05 に ETHGlobal へ送った文は **207** と書いており、この頁の **214** との差は DISCLOSURE が説明する——と本文に明記（前は「disclosed in writing」だけで数の食い違いが読めなかった）
  4. 「(every purchase we made…)」→「(each purchase we made…)」
  5. **`npm run judge-check` の 1 行を見出し直下へ移動**（1470×757 と 375×812 の初画面に入ることを headless Chromium で実測）。§1 は説明だけ残し、重複していたコードブロックを落とした
  6. `src/app/page.tsx`: `/` の doc-head・Status 行の直下に **「ETHOnline 2026 judges →」**（`/ethonline` への唯一の内部リンク。提出フォームの Demo URL は vet402.com なので、判定者が `/` に着いても 1 クリックで行ける）
  - `src/app/sitemap.ts`: `/ethonline` を追加（`lastModified: "2026-09-09"`・weekly・0.6）。sitemap.ts の規則「内部リンク 0 の頁は載せない」に従い、朝の公開時は載せず、6 で導線が付いたので同じ規則で足した
  【実測】2026-09-09 09:30: `curl -sI https://vet402.com/ethonline | head -1` → `HTTP/2 200`／`curl -s https://vet402.com/sitemap.xml | grep -o '<loc>[^<]*ethonline[^<]*</loc>'` → `<loc>https://vet402.com/ethonline</loc>`／`curl -s https://vet402.com/ | grep -o 'ETHOnline 2026 judges →'` → 1 件

### 2. 本番の面に出ないもの（コード・関門）

- **`b063e9e` — `.mcp.json` が npm の `@vet402/mcp-server` ではなく同梱の dist を起動する。** 前項の `e3f3170` は `npx -y @vet402/mcp-server` で起動していたが、npm の最新は **0.2.0（08-24）＝5 ツール・`pay_if_trusted` 無し**。plugin を入れた判定者が、skill の説明するツールを持たないサーバを掴む状態だった。publish は提出後まで範囲外なので、`command: node`・`args: ["${CLAUDE_PLUGIN_ROOT}/packages/mcp-server/dist/index.js"]` に変更（`${CLAUDE_PLUGIN_ROOT}` は Claude Code plugin の install dir。`dist/` はコミット済み・`node_modules` は無いので `skills/pay-or-refuse/SKILL.md` の Setup に install 手順を足した）。`tests/agent-skill-plugin.test.ts` は command が `node`・args が dist の入口そのもの・その file が在って本文に `pay_if_trusted` を含むことを見る。
  【一次】コミット本文の実測: worktree の dist に stdio `tools/list` → **7 ツール（`pay_if_trusted` 含む）**、`claude --plugin-dir <clone> mcp list` → `plugin:vet402:vet402 Connected`
- **`74fa047` — `tests/agent-skill-plugin.test.ts` を root `tsc --noEmit` の射程から外す。** `e3f3170` が CI（typecheck + production build・run 34289157020）を赤にした原因: 未使用の `@ts-expect-error` と、`packages/mcp-server/src/pay-if-trusted` の import（その `@vet402/sdk` 型 import が root tsconfig から解決できない）。他の parity テストと同じく **`REFUSE_REASONS` と `DEFAULT_API_URL` を source の本文から正規表現で引く**形に変更。root `npx tsc --noEmit` exit 0
- **`aeb338c` — `scripts/push-main.sh` に typecheck 段（3c）。** root `npm test` は tsx 経由で型を剥がすだけなので、新しいテストの型エラーがローカル緑・CI 赤になる（上の `e3f3170` がその形）。CI の "typecheck + unit tests" ジョブが最初に打つ `npm run typecheck`（`tsc --noEmit`・tests/ 含む）を numbers 段の直後・root npm test の前に入れた。**`--full` でなくても毎回走る**（約 5 秒）。赤なら `error TS…` を 20 行まで印字して push しない。ログは `$LOGDIR/typecheck.log`
- **`17d4719` — COMMITS_EN の鮮度関門（前項が件名で予告した 2 本目。SHA 確定）。** `--check` が翻訳しか見ておらず、本体が HEAD より 3 本遅れても緑だった（318 vs 321）。`Generated` 行の SHA から索引を描き直して突き合わせ（手編集・生成器のずれは赤）、その SHA 以後のコミットに COMMITS_EN.md を再生成していないものがあれば stale。`tests/ethonline-commits-en.test.ts` が root `npm test` で走る。冒頭に「Claimed, by day」（日別 ✔ 件数＋差分行数の大きい claimed 3 件）、全件表は `<details>`。`93df57e`・`fd33a6b` の日本語件名 2 本の対訳を `commit-titles-en.json` に追加
- **`9dc22e6` — 上の関門を 2 段階に緩めた（`--strict` の意味）。** `17d4719` のままだと **main への全コミットが索引の再生成を同梱しないと root npm test が赤**になり、数時間で無関係な 2 ブランチが止まった。今の判定:
  - **常に赤**: `Generated` 行が無い／SHA がコミットでない／ref の祖先でない／その SHA から描いた内容とファイルが違う（＝ファイルが自分について嘘をついている）
  - **`--strict` のときだけ赤**: pin した SHA 以後に再生成していないコミットがある。既定の `--check` は stderr に `note: … stale — N commit(s) since <sha> did not regenerate it` を出して **exit 0**、要約行は `file stale (note)`
  - **運用上の帰結**: fetch+rebase 後の再生成は**もう必須ではない**（前項の「打って commit しないと赤」は取り消し）。**提出 Release を切る 09-13 の手順が `node scripts/ethonline-commits-en.mjs` → `--check --strict`** に変わった（`RELEASE_NOTES_SUBMISSION.md` のチェック行・`LIVE_JUDGING.md` #4 前日パス）
  【実測】2026-09-09 09:30（`aeb338c` の clean worktree）: `node scripts/ethonline-commits-en.mjs --check; echo $?` → `333 commits (190 claimed, 3 claimed pre-window), 285 translated, 48 English, file stale (note), 0 problem(s)`・exit **0**（`aeb338c` 1 本が未再生成の note）／`--check --strict` → exit **1**。本項のコミットでも note が 2 本になるだけで赤にはなりません

### 3. 文書のみ

- **`7b5c58d` — `BAZANTIC_FEEDBACK.md` §4 #1/#3/#4/#5・§5 の 09-09 再計測。** 08:30–08:40 JST に同じ Gateway を測り直し、**0 mcent のツール（`info`・`getHealth`・`resolveQuery`・`getPayeeScore`）が未払いの MCP `tools/call` に本文を返す**ようになっていた（402 なし・settlement なし・橋は動かない）。09-06 の数字（110 calls・88 settled・88 本の 0-USDC tx）は**日付つきでそのまま残す**。#5 の「見つからなかった JWT」は Tom Hay の 09-09 Discord 回答（`bazantic.com/api-keys` で作る JWT を API key として使えば 402 を迂回）に置換。CLI の `--auth-type` は gateway 所有者側の upstream 認証設定と読み、当社の gateway は既定 `x402-mpp` のまま。`examples/ethonline-2026-ab/README.md` に EN+JA の 1 行。**Gateway が変わった理由については因果を主張していません**
- **`93df57e`＋`fd33a6b`** — Discord 定期走査で Bazantic の第 3 トラック賞 "Agentify a New API" が判明（`WINDOW_PLAN.md` 末尾 29 行＋本ファイル冒頭の 08:3x 項）。締切・審査日程に変更なし。**本ファイルの冒頭に既に記帳済み**（ここは件数の突合のために再掲）
- **`147d624`** — README §ETHOnline 2026 の「Start here」4 行＋前項（08:15）そのもの。SHA 確定

### 確かめ方（読み取りだけ）

- 件数: `git log --format='%h' e3f3170..aeb338c | wc -l` → **10**（本項の記帳 = `030ab2e`・`b063e9e`・`74fa047`・`aeb338c`・`17d4719`・`9dc22e6`・`7b5c58d`・`93df57e`・`fd33a6b`・`147d624` の 10。漏れ 0）
- 順序（first-parent）: `git log --first-parent --reverse --format='%h %s' e3f3170..aeb338c`
- plugin の起動先: `cat .claude-plugin/mcp.json`（`command` が `node`・args が `${CLAUDE_PLUGIN_ROOT}/packages/mcp-server/dist/index.js`。**09-09 14:2x `9ea5991` で root `.mcp.json` から移設**——次項参照）
- typecheck 段: `grep -n '3c. typecheck' scripts/push-main.sh`
- 鮮度関門の 2 段階: `node scripts/ethonline-commits-en.mjs --check; echo $?`（note で 0）／`node scripts/ethonline-commits-en.mjs --check --strict; echo $?`（stale なら 1）
- CI: `gh run list --branch main --limit 3 --json headSha,conclusion`（【実測】`aeb338c`・`7b5c58d`・`9dc22e6` いずれも success）

---

## 2026-09-09 15:00 ハッカソン戦略 → vet402.com セッション: **今日 4 巡目——`aeb338c..690b4fc` の 7 コミット（本番ビルドが動く `next` 更新を含む）＋運用の申し送り 2 件**

範囲は前項の `aeb338c` の次から `origin/main`（`690b4fc`・CI `ci` success）まで。**そちらの手番が要るのは §4 (a) の cron 1 本だけ**（このリポではなく Takeshi_Automation 側）。本番 DB への ALTER も env の追加もありません。
**製品本体に効くのは 2 コミット**: `80fc6d5`（`next` 16.3.4＝本番ビルドが変わる）と `9328e69`（`src/app/ethonline/page.tsx` に 1 段落 6 行）。残りは tests・plugin 宣言・docs です。
確かめ方: `git diff --stat aeb338c..690b4fc -- src/`（【実測】2026-09-09 14:5x: `src/app/ethonline/page.tsx | 6 ++++++` の 1 行だけ）。

**決済経路について（名指し）**: `packages/sdk/src/x402-pay.ts`・`pay-or-refuse.ts`・`src/lib/observatory/*payer*`・`src/lib/db/schema.ts` は無変更。
確かめ方: `git diff --stat aeb338c..690b4fc -- packages/sdk/src src/lib/observatory src/lib/db/schema.ts`（【実測】出力なし）。`4b281ab` は `packages/sdk/test/` と `test-mutations.mjs` だけで、実装は 1 行も触っていません。

### 1. 本番の面に出るもの（2 コミット）

- **`80fc6d5` — `next` 16.3.0 → 16.3.4（GHSA-2xp9-vwfh-vxw4・GHSA-p293-qw3h-jr36）。** `npm audit --omit=dev` が 16.3.0 で critical 1（Image Optimization API の AVIF 入力による未認証 RCE）・high 1（`sharp` < 0.35.4）。`next/image` は使っておらず `images` 設定も無いが、最適化ルートは全 Next.js デプロイに在る。更新後 critical 0・high 0（moderate 5 は `@solana/web3.js` 経由の transitive・直すには semver-major）。lockfile の差分は `next`・`@next/swc-*`・`@swc/helpers`・`sharp` 0.35.3 → 0.35.4 と `@img/*`。【一次】コミット本文: `npm run build` exit 0・`tsc --noEmit` clean・root `npm test` 4 suites `fail 0`・judge-check 11/11。**本番は Vercel が `690b4fc` をビルドしているはず**——そちらで `curl -sI https://vet402.com/ | grep -i x-vercel` 等の実測をお願いします（こちらは 14:50 の `/api/health` → `200 {"status":"ok"}` 0.43 s までしか見ていません）
- **`9328e69` — `/ethonline` §1 に 1 段落。** 「The first command needs no key」の直後に、デモ CLI の `pay` と `refuse` は無料の Graph 鍵（`GRAPH_API_KEY`・`https://thegraph.com/studio`）が要り、`judge-check` は要らない、と 1 行で書いた（demo README と同じ内容）。断定語は無いので claims ゲートの登録は増えていない

### 2. 本番の面に出ないもの（コード・関門）

- **`9ea5991` — root `.mcp.json` を削除し `.claude-plugin/mcp.json` へ移設。** 内容は無変更（diffstat は `.mcp.json => .claude-plugin/mcp.json | 0` の rename）。`.claude-plugin/plugin.json` の `mcpServers` は `"./.claude-plugin/mcp.json"`。理由: リポそのものを `claude` で開くと root の `.mcp.json` を**プロジェクトの MCP 設定**として読み、`Missing environment variables: CLAUDE_PLUGIN_ROOT` と承認プロンプトを出していた（clean checkout の `claude mcp list` で再現）。移設後は `claude --plugin-dir <clone> mcp list` → `plugin:vet402:vet402 Connected`、clone 内の `claude mcp list` → `No MCP servers configured`（警告なし）。`plugin details` の MCP 件数は 0 と出るが、それは root ファイルしか数えない棚卸しの都合で、実行時には効かない。`tests/agent-skill-plugin.test.ts` は **root `.mcp.json` の存在を禁止**し、manifest の path が `./` 始まりであることを要求する。`skills/pay-or-refuse/SKILL.md` の Setup も新パス。**前項（09:30）の確かめ方 `cat .mcp.json` は無効になったので、本ファイルの当該行を `cat .claude-plugin/mcp.json` に直しました**
- **`a783dab` — `tests/prod-host-guard.test.ts` を新設＋A/B ハーネスの秘密フィルタを広げた。** 動機: 本ファイルの `:456` に本番 Neon の endpoint 名が**再掲**されていた（`bb56b1a` で消し、`10b9dc4` で再び貼っていた）。`<prod-host>` に置換し、規律では 2 回目を止められなかったので関門にした: `docs/**`・`README.md`・`SKILL.md`・`skills/**`・`src/app/**` を Neon の endpoint ドメイン（`aws` 配下の `neon.tech` 全体）と `\bep-[a-z0-9-]{20,}` の 2 形で走査（`\b` は docs.world.org の `#step-2-register-…` アンカーを誤検知しないため）。負の試行: 旧行を戻すとそのファイルだけで赤。**運用上の帰結: この台帳に本番 DB のホスト名を書くと root `npm test` が赤**（本項も書いていません）。同時に `examples/ethonline-2026-ab/src/secrets.mjs` の `SHAPE_PATTERNS` に JWT・`gh[pousr]_`/`github_pat_`・`npm_`・`postgres(ql)://user:pass@`・Neon のドメインの 5 形を追加（各 1 検出テスト＋誤検知なしテスト）。`0x` 無しの 64-hex は**意図的に足していない**（vet402 の `resourceId` がその形で、既存の raw log に 107 個ある）
- **`4b281ab` — SDK の境界表に文字列 `"0"` を追加し、変異 M45 を足した。** 敵対監査 A9（09-09）が `evaluateMoneyGate` の `units <= 0` を `units < 0` に変えても SDK suite が緑のままだった——表に数値 0 はあったが文字列 `"0"` が無く、402 の amount は文字列で届く。`units < 0` なら amount `"0"` の accept が signer に到達する。`test/_shapes.mjs` に `string-zero` 行（required）、`test-mutations.mjs` に M45。`node test-mutations.mjs` → `all 45 mutations killed`（A9 NEW2 が SURVIVED → KILLED）。**実装は無変更**

### 3. 文書のみ

- **`690b4fc`** — `WINDOW_PLAN.md` にあった ETHGlobal スタッフの私信（約 10 行・氏名つき）を 2 行の要約に置換（その後の決定は不変）。`PROMPTS/2026-09-08-day4-judged-surfaces.md` の `/Users/<name>/Downloads/…` 9 箇所を `<local>/Downloads/…`（`PROMPTS/README.md` に唯一の例外として記録）。`examples/ethonline-2026-demo/README.md` の `--live` install 行に実測版 `viem@2.56.3`（demo に lockfile は**意図的に置かない**——judge-check・CI・SKILL.md が install 無しで走らせる前提）
- **`1d71000`** — 前項（09:30）そのもの。SHA 確定

### 4. 運用の申し送り（コードに触れない・ハッカソン提出物には無関係・製品セッションの担当）

- **(a) 今朝 09:30 JST の cron 監視メール（Takeshi_Automation `state/ALERTS.md`）で vet402 関連 2 本。**
  - `com.kizuna.vet402-ledger-snapshot`（04:20）— **エラー死。** `logs/vet402_ledger_snapshot.log` 末尾: `PermissionError: [Errno 1] Operation not permitted: '~/Library/Mobile Documents/com~apple~CloudDocs/vet402-ledger-snapshots'`（`prune()` の `os.listdir`）。**DB 接続と COPY 段は通っている**（例外は COPY の後の iCloud 整理で出ている）ので台帳の写しは取れているが、iCloud 側の保持整理が毎朝止まる。launchd からの iCloud Drive アクセス権（Full Disk Access）か、保存先の変更が要る——**Takeshi の手番**
  - `com.kizuna.bazantic-gateway-drift`（08:30）— 監視は「痕跡が 09/08 09:30 から更新なし」と**無音死**判定したが、`logs/bazantic_gateway_drift.log` には `=== bazantic_gateway_drift === 2026-09-09 09:30 JST`・`食い違い: 0 件` の行が**在る**。launchd が 60 分遅れて走る型（Takeshi_Automation `c01aa09`「再登録で直らない・再起動のみ」）で、08:30 予定が 09:30 に走り、同じ 09:30 の watchdog が古い mtime を見た**誤検知**。Gateway の 56 tools と openapi.yaml の 56 operations は一致したまま。対処は不要
- **(b) `/api/health` の劣化の帰属——経路名つきの最初の行が入った。** 本番 `health_snapshots` を読み取りだけで引いた（【実測】2026-09-09 14:5x・`psql -Atc`）:
  ```
  SELECT checked_at AT TIME ZONE 'Asia/Tokyo', status, latency_ms, detail, instance
    FROM health_snapshots WHERE checked_at >= '2026-09-08 15:00+00' AND status <> 'ok' ORDER BY checked_at;
  2026-09-09 08:20:40 | degraded | 4460 | scoring=degraded fresh: wallet_metrics_unavailable(deadline:wallet_metrics); payee=ok fresh  | iad1:cfdd51db
  2026-09-09 08:34:42 | degraded | 6446 | scoring=degraded fresh: wallet_metrics_unavailable(deadline:wallet_metrics); payee=ok fresh  | iad1:6b7b5d56
  2026-09-09 08:36:38 | degraded | 3742 | scoring=degraded fresh: wallet_metrics_unavailable(deadline:wallet_metrics); payee=ok cached | iad1:6b7b5d56
  ```
  `deadline:wallet_metrics` は `src/lib/scoring/engine.ts` の `withDeadline(fetchWalletMetrics(...), SIGNAL_BUDGET_MS, "wallet_metrics")`（`SIGNAL_BUDGET_MS = 3_500`）が期限で落ちた、という経路名。落ちた入力は**買い手側のウォレット指標**（`src/lib/chain/wallet-metrics.ts` が上流 RPC から読む）で、前日の `feedback_stats` とは別の入力。3 行とも `payee` は ok。**言えるのはこの 3 行の帰属まで**——同じ日の 01:30 / 01:42 は `feedback_stats_unavailable`（経路未特定のまま）、04:01–04:02 は `payee=degraded cached: usdc_drain`（買い手側プローブの USDC 流出脚・別の脚）で、少なくとも 3 種の入力が別々に落ちている。会期後の改善対象として `WINDOW_PLAN.md`「会期後に必ず直すもの」に #6（wallet_metrics の締切超過）・#7（usdc_drain の cached 劣化）を足した。`LIVE_JUDGING.md` Q17 にも同じ実測を追記

### 確かめ方（読み取りだけ）

- 件数: `git log --format='%h' aeb338c..690b4fc | wc -l` → **7**（本項の記帳 = `1d71000`・`4b281ab`・`9328e69`・`9ea5991`・`80fc6d5`・`a783dab`・`690b4fc` の 7。漏れ 0）
- 順序（first-parent）: `git log --first-parent --reverse --format='%h %s' aeb338c..690b4fc`
- `next` の版: `grep '"next"' package.json` → `16.3.4`
- plugin の起動先: `cat .claude-plugin/mcp.json`（`command` が `node`・args が `${CLAUDE_PLUGIN_ROOT}/packages/mcp-server/dist/index.js`）／`test ! -e .mcp.json && echo gone`
- ホスト名の関門: `npx tsx --test tests/prod-host-guard.test.ts`
- 変異: `cd packages/sdk && node test-mutations.mjs | tail -1` → `all 45 mutations killed`
- CI: `gh run list --branch main --limit 3 --json headSha,conclusion,workflowName`（【実測】`ci` は `690b4fc`・`9ea5991` ともに success。同時刻の `Dependabot Updates` に failure が 1 本あるが `ci` ではない）
- 健全性の行: 上の SQL（本番 DB は読み取りだけ）

## 2026-09-10 20:0x ハッカソン戦略 → vet402.com セッション: **`690b4fc..2994716` の 10 コミット（`SKILL.md` の live ブロックが鍵だけでは動かなかった件を含む）＋ The Graph の資格回答を正典化**

**前項が記帳した最後の SHA は `690b4fc`**（本ファイルの「2026-09-09 15:00」の項。`93df57e` は
`git merge-base --is-ancestor 93df57e 690b4fc` で祖先＝既に含まれている）。そこから `origin/main` までを
1 件も落とさず下に置きます。**製品本体に効くものを先に。**

### 1. コードが動いたもの（そちらが知るべき順）

- **`3aeb407` — `SKILL.md` の live ブロック 11・12 は、鍵を 3 本すべて export しても動かなかった。**
  clean clone で `payer_not_configured` になり `decision_record: null` を返し、**The Graph を一度も読まない**。
  原因は `resolvePayer()` が「鍵が在る **かつ** `packages/mcp-server` から `viem/accounts` が解決する」時にだけ
  signer を返すのに、**viem は `packages/mcp-server` の依存に意図的に入っていない**ので `npm ci` が持ってこないこと。
  `npm install viem` を足すだけで両ブロックとも紙面どおりの出力になった（2026-09-10・origin/main の clean worktree で実測）。
  - **`SKILL.md` の Build order に段 5 を新設**（`packages/mcp-server` で `npm install viem`・段 2 が持ってこない理由つき）。
    ブロック 11・12 の本文と鍵の表も「鍵 **と** viem」に直し、切り分けの 1 行
    （`node -e 'require.resolve("viem/accounts")'`）を添えた
  - **`scripts/skill-live-check.mjs` の `needs` が env 名だけでなく `module:<specifier>@<dir>` を取るようにした**
    （`createRequire` で**実解決を見る**。`package.json` の記載は見ない）。モジュール前提が欠けたブロックは
    「見ないまま素通り」でも「本番が壊れた」でもなく、**理由つき skip** になる。
    **会計は不変: 12 ブロック・6 印・6 skip。**
  - `packages/mcp-server/src/index.ts` は失敗要約の文言のみ（viem を先に出し、2 つのどちらが欠けたかは
    判別できないと明記）。**reason code・決済経路・依存は 1 つも変えていない。**
  - 会期後 TODO #10 に「`payer_not_configured` を『鍵が無い』と『signer モジュールが無い』へ割る」を積んだ。
    **会期中にやらない理由**: reason code の語彙を提出文・A/B オラクル・verdict 形テストが引用している
- **`f076122` — `refresh-numbers` に `guard` を新設。** `recorded` 型の印は「文書の中の印」としか
  突き合わせておらず、**測った元とはずれても永久に緑**だった。実害が出ていた——`4b281ab`（09-09 14:21）が
  変異 M45 を足した後も `--check` は 44 のまま緑。`guard: { command, why }` を `recorded` に付けられるようにし、
  `--check` が git/grep だけの安いコマンドで**ずれの検出だけ**を行う（**値は書かない**。印の意味は
  「変異の本数」ではなく「**全部殺せた**本数」で、grep の数を印に入れると生き残りが「N mutations, all killed」で
  出荷される）。`sdk_mutations` 44 → 45（clean checkout 実走 `all 45 mutations killed in 44.3s`）、
  `--refresh --only <id>` も追加（`as_of` を動かさずに 1 印だけ測り直す）
- **`1244663` — `commits-en` の判定を 2 段に割った。「遅れているだけ」は note、「自己矛盾」だけが赤。**
  `d0346b3` が対訳の無い日本語件名で入り、root `npm test` が赤 → main の CI 赤 → issue が開き、
  **リポの全セッションが push を失った**（1 ブランチが実際に待たされた）。

### 2. 文書のみ（提出物の文言に効く）

- **`d83e408` — Bazantic の JWT について Tom Hay は 09-09 に別々の 2 つを言っていた。**
  `d0346b3` は**他チーム（zkenk）宛の回答だけ**を読んで「JWT の迂回口は存在しない」と結論し、
  実際にレビュアー 1 名を誤らせた。(A) 我々宛＝ JWT は在る（bazantic.com/api-keys で作り、gateway の API キーとして
  送れば 402 を飛ばせる）／(B) zkenk 宛＝価格 0 の x402/MPP（毎回署名は起きる）。`WINDOW_PLAN.md` は (A) を先に、
  (B) を帰属つきで残し、日付つきの訂正注記を持つ。`SUBMISSION_DRAFT.md` の開発者フィードバック 4 も
  「docs にもダッシュボードのナビにも無い」へ直した（`BAZANTIC_FEEDBACK.md` §4 #5 と `LIVE_JUDGING` Q20 は
  `7b5c58d` 以来 (A) に忠実で無変更）
- **`e5e5914` — `/api/health` の劣化の帰属が 1 本確定した。** 09-10 02:59–04:00 JST の 11 行はすべて
  `feedback_stats_unavailable(deadline:getLogsChunked)`＝**内側 2,500 ms**（`src/lib/chain/erc8004.ts:222`）で、
  Q17 が寄っていた外側 3,500 ms ではない。**血の届く範囲も測った**: フラグは 1 箇所で立ち
  （`src/lib/scoring/engine.ts:327`）、届くのは agent-score 面だけ（15 点・risk 語が high）。
  SDK が実際に叩く 2 経路が到達する 81 ファイルに scoring engine・erc8004・feedback window は**無い**
  ——**この行が赤でもデモの verdict は動かない**。**コードは 1 行も変えていない**（会期中に上流を触らない）
- **`593c9e2` — `SUBMISSION_DRAFT.md` §I の「2 回叩けば block が進むのが見える」を削除。**
  自分の記録が反証していた（09-08 に連続 3 回とも block 51041641）。payee スコアを「安定」と呼んでいた
  内部注記 3 件も「動く」に訂正（提出日に §Z の差し替え段を飛ばさないため）
- **`08a7dd1` — 非公開スレッド（`#ticket-5926`）の運営回答の原文引用を、氏名なしの要約に置換**
  （`690b4fc` がメールに施したのと同じ処置の続き）。**裁定そのものと、そこから導いた決定は 1 つも変えていない。**
  公開チャンネル（`#information`・`#announcements`・`#partner-the-graph`）の帰属は対象外
- **`421cd05`** — 前項（09-09 15:00）の記帳そのもの。**`2994716`** — `COMMITS_EN.md` の再生成のみ
- **`d0346b3`** — Day 6 の Bazantic 探索（上の `d83e408` が訂正した版）。Tom Hay の「自作 API を
  ゲートウェイに載せるのも Agentify a New API に数える」・「Test Connection / Activate を 48 時間以内に直す」も同時に記録

### 3. 今回の変更（この記帳コミット自身・**docs のみ・コードは 1 行も触っていない**）

- **`PRIZES.md` §1.1 を新設**——The Graph（Continuity）の資格について **2026-09-10 18:46 に ETHGlobal から回答**が来た。
  質問（`Sen_web3`・09-07 06:17）と回答の**原文**、チャネル（`#partner-the-graph` の公開スレッド
  「Quick eligibility question for the AI」）、含意を置いた。**x402 Base subgraph を消費するだけで資格を満たす**
  ——MCP／エージェント面からの到達可能性は資格の条件ではない。**§1「資格の憲法」の直下に置いた**のは、
  資格に関する運営一次回答が既にそこに集まっているから（新しい置き場は作っていない）
- 同時に `PRIZES.md` §2 の「**08-25 回答が引き続き唯一の運営一次回答である**」を訂正（回答が 2 件になった）
- `LIVE_JUDGING.md` に **Q21「なぜ MCP まで作ったのか。SDK だけで資格は足りたのでは？」** を追加（20 件 → 21 件）
- **賞ページの評価軸は動いていない**（「The Graph を使いやすくする AI ツール」）。
  **MCP・Agent Skill・プラグイン・devcontainer は資格のためではなく差別化として維持する**、が執行部の判断。
  `WINDOW_PLAN.md` の資格要件表は 1 行も変えていない
- **提出フォームの文面には入れない。** 運営の回答を賞コメントに引用すると、作ったものでなく権威で押していると読まれる

### 運用上の帰結（そちらの push に効く）

- **未対訳のコミット件名は push を止めない。** 既定は `note: … [untranslated]` で exit 0、`--strict` でだけ赤。
  常に赤なのは**自己矛盾**だけ（Generated 行が無い／指す SHA が祖先でない／手編集で再生成結果と一致しない／
  `ja` が件名と違う・`en` に CJK が残る）
- **日本語件名を入れたら `docs/ethonline-2026/commit-titles-en.json` に英題を足すのが望ましい。**
  提出前の最終通し（`RELEASE_NOTES_SUBMISSION.md` / `LIVE_JUDGING.md` の手順）は `--check --strict` を通すので、
  対訳の穴はそこで赤になる。審査員が `COMMITS_EN.md` を読む以上、穴のまま出荷はしない
- **`SKILL.md` の live ブロックを clean clone で試すときは、鍵 3 本に加えて
  `npm install viem --prefix packages/mcp-server` が要る**（Build order 段 5）。
  切り分けは `node -e 'require.resolve("viem/accounts")'`

### 確かめ方（読み取りだけ）

- 件数: `git log --format='%h' 690b4fc..2994716 | wc -l` → **10**（上に列挙したのは
  `3aeb407` `f076122` `1244663` `d83e408` `e5e5914` `593c9e2` `08a7dd1` `421cd05` `2994716` `d0346b3` の 10。**漏れ 0**）
- 順序: `git log --format='%h %ad %s' --date=iso-strict 690b4fc..2994716`
- live ブロックの関門: `node scripts/skill-live-check.mjs`（12 blocks / 6 marked / 6 excused）
- 印の guard: `node scripts/refresh-numbers.mjs --check`／`cd packages/sdk && node test-mutations.mjs | tail -1` → `all 45 mutations killed`
- 対訳の判定: `node scripts/ethonline-commits-en.mjs --check`（note で exit 0）／`--check --strict`（赤）
- 資格の一次記録: `docs/ethonline-2026/PRIZES.md` §1.1

- 2026-11-04 fix(settlements): the EVM index reads a chain's endpoints in id-ordered pages of 20,000 rows, because one statement over Base's 123,794 rows could lose the HTTP stream. The per-chain budget now starts after that read. New test: tests/settlements-endpoints-paged.pg.test.ts.

- 2026-11-04 fix(settlements): the EVM index tries a cut endpoint page read up to 3 times, waiting 5 then 10 seconds, and reports the count as endpointReadRetries in the chain summary. Three cuts in a row still fail that chain's run, so a short list never reaches the index. Test: tests/settlements-endpoints-retry.test.ts.
