# 3分野のやることの一覧（担当はこの一覧を上から取り、空になるまで止まらない）

> 運用の規則（11/30 10:22 オーナー「肥大化・複雑化させすぎでは」）: 担当は最大4本（堀2・SEO1・バリュエーション1）。Claude のエージェントは仕様・点検・マージだけ、実装は Cursor（cursor-agent に仕様書を渡す）、調べ物と X・ウェブの読み取りは Grok。今の6本は終わっても補充せず4本まで減らす。見回りの報告には動いている本数と各担当の使い分けを1行で。


**全体最適が常に正（11/29 オーナー）: 指示書・計画・この一覧も絶対ではない。全体最適の物を作り、取り入れない項目は理由を書く（形を変える・時期をずらす・一部だけ入れる、を探してから）。止める条件とオーナーの既決は外さない。**

**日付は目安。前倒しが基本（11/29 オーナー）。前の項目の完了を待たずに、並べられる物は並べて進める。**

印: [ ] 未着手 / [~] 担当中（担当名） / [x] 済み（PR・日付） / [承認] オーナーの承認待ち（金・外部送信・鍵）

正典は vet402/vet402 の `docs/vet402_progress/BACKLOG.md`（Takeshi_Automation の写しは同期用。2026-12-02 q-q03_backlog で main 反映分を掃除）。

## 堀
- [x] F14 pay-permissions.yml と intent.json の書き出し（#200・11/29）
- [x] F17 OpenTelemetry の span 属性と VET402_GUARD（Cursor m2）（#213・11/29）
- [ ] F13 確定障害だけを流す Webhook → バリュエーション WO-5 に統合（そちらで作る）
- [ ] F18 外部観測の3段バッジと SAFELIST → WO-17 と統合（悪い結果も同じ形式で出す）
- [x] F19 代替の売り手の提案 alternatives（#210・#221・11/29）
- [x]（Cursor m5）market.datapackvibe.com の売り手頁の詳細データ 55MB・9.7秒（キャッシュに載らない）を軽くする（請求・性能）（#217・11/29）
- [x]（Cursor m6）F15 紛争用の証拠パック（Kleros／ERC-8183 形式）（#216・11/29）
- [x] F17 の残り: VET402_GUARD の block モードで http:// を https として引き、リダイレクト先も検査（#226・11/29）
- [x] F21 売り手向け CI（公開スコアは変えない）（#224・11/29）
- [x]（Cursor m8）判定の速さ: decide の discover を host ごとにキャッシュ（#231・11/29。前 discover p50 110/p90 169.5ms・decide p50 184.1/p90 441.1ms → 後 discover p50 17/p90 25.5ms・decide p50 88.1/p90 358.6ms。ただしキャッシュ当たりは 99 回中 1 回で、下がった分は主に別要因）
- [x] 判定の遅い末尾: 返金集計で分類が要る行だけ重い列と失敗日を読む（#237・11/29。原因は refunds_stats の購入読みが全行の jsonb 要約を読んでいたこと。同じプローブ100売り手で decide p50 88.1→60.7・p90 327.7→134.1・p95 492.1→174.7ms。p95 300ms 未満に届き、索引は不要）
- [x] 判定の速さの公開データを最新に（#249・11/29。public/data/presign-latency.json を 11/29 の実測に更新し、/for/wallets が JSON から読んで出す。初めての売り手100件 14:21 UTC: 全体 p50 165.5/p90 259.6/p95 283/p99 350.6ms、判定の段 db_decide p50 63/p90 134/p95 180.4/p99 247.4ms で p95 300ms 未満。本番で確認）
- [保留] F16 正答照合（#234 を draft で保留・11/29）。理由: extensions.vet402.answer を宣言する endpoint が本番で 0 件で、照合の対象が無い。再開するときは照合を answer-check cron に移す（判定の経路は保存した結果だけを読む・購入記録の関門は緩めない）
- [x]（#239・11/29）既存の answer-check cron が challenge_402 を封筒のまま渡していて、input_echo が働いていない疑い（F16 の点検で発見）。確かめて直す
- [x]（Cursor m10）F20 の前段: 研究用データセット（版付き）と回帰用データセット。DOI はオーナー承認の後（#236・11/29。点検で2件直した: SHA256SUMS から作成時刻と live state を外して再現できる形に・凍結の無い過去月を exit 0 で黙らず exit 1 で名指し。本番に 2026-07〜09 の月次凍結が無く、2026-H2 の束は今のままでは作れない）
- [承認] MCP の比率を測るスクリプト（~/ta-wt-mcpratio・feat/mcp-runtime-ratio・3898db04）の main への取り込み: この端末から push できない。執行部も肩代わりしない取り決めで、執行部がオーナーに判断を上げた（11/29 21:15）。ブランチは消さない・書き換えない
- [x] npm の公開（11/30 06:42・オーナーのログインと確認）: @vet402/sdk 0.10.5・vet402 0.1.7。`npx vet402@0.1.7 lint` が動くことを確認。#230 マージ
- [x] docs/seller-ci.md・examples/seller-ci/README.md・docs/listings-inventory.md の「0.1.6 の次の版で出る・それまではリポから build」を「vet402 0.1.7 以降」に直す（#283・11/30 マージ。バリュエーション節と同一）
- [x]（#244・11/29）研究用データセットの期間: 束は凍結済みの連続した月だけで作る（2026-Q4・YYYY-MM..YYYY-MM・--from/--to）。凍結の無い月は名指しで exit 1。最初の束は 2026-Q4（1/1 の凍結の後）
- [承認] answer-check の過去30日分（3,946件中 3,213件が未判定のまま）を判定し直すか: 本番 DB の書き直しで公開の L2 の数が一度に動く。今は見送り、これから入る購入だけ判定（11/29 #239 の後）
- [承認] F6 対照試験・F11 影の財布・F12 再購入・F1 日次タイムスタンプ・F20 DOI
- [ ] WO-13 の続き: 網ごとに同じ行を比べる試験を assembleSellerFacts → decidePayer まで伸ばす（PR 本文の Not covered: SQL や文字列の中のトークン番地、EVM でない番地、行の分類の外にある tx・番地の形の分岐を閉じる）

## SEO・AEO・LLMO
- [~]（担当 seo-4・11/30 09:20）AI の引用 13問それぞれに答えが先にある面を用意（対応表 ai_citation/COVERAGE_1130.md・#301 で各問の FAQ 回答先を main に追加済み。seller-ci 0.1.7 表記は #283 済み）
- [x] AI の引用の点検（初回 13問・ai_citation/2026-11-29.md）と、答えの無かった問いの頁 /x402/agent-payment-safety（#195・11/29）
- [x]（#198・11/29）Bing・IndexNow に新しい頁と更新頁を送る仕組み（自分の頁の URL 通知のみ）。デプロイごとの送信は 11/9 から動いていた（HTTP 200）。売り手と ERC-8004 の sitemap も送るよう広げた。WebSearch の索引（Brave 系）は IndexNow 非対応なので、0 件の件は外からのリンクで直す
- [x]（#201・11/29）「vet402」の指名検索で VET 402（獣医学）に負けている件: 名前の検索で vet402.com が出るための頁内の手当て（Organization 構造化データ・sameAs・about）。Organization と WebSite に alternateName vet402.com、sameAs の移管済み URL を直し、/about に同じ身元のリンク。llms.txt の「PyPI: vet402-sdk」は未公開なので削除
- [x] 既存頁の網羅表（seo_pages/AUDIT_2026-11-29.md・12件）: 直した6件（#196・#202・#207）、閉じた4件（理由は網羅表に記載）、担当外1件（55MB の頁は堀へ）、対象外1件（GSC の #evidence）。11/29 本番で確かめた（担当 seo-2）
- [x]（#203・11/29）12/1 の月次レポート（/x402/report/2026-11）を検索・AI に拾わせる（構造化データ・内部リンク・llms.txt）。凍結済みの月の頁（/reports/{month}）を index 可・Dataset 付き・sitemap と llms.txt に載せた。本番で /reports/2026-10（凍結済み 9,277 行）が Dataset 付きで sitemap に出たのを確認。11月分は 12/1 の凍結で自動で同じ扱いになる。/x402/report/2026-11 は元から Article・Dataset・sitemap・llms.txt 済み
- [x]（調べ・11/29）評判頁（/x402/sellers/*）が I4 の検索の条件を満たす数を増やす筋を調べる（条件そのものは変えない）。結果 ai_citation/i4_levers_2026-11-29.md。今 1,398。増やす筋は買い直し（最大約1,600・金が動く）、板を Base 以外へ（約50・#193 の面）、売り手の名乗り（他者への案内）。SEO だけで増やす筋は無い
- [ ] 外部のリンク集への掲載: 方針は決定（11/29 オーナー「最適解の推奨で」）＝ 12/1 の月次レポート公開の後、kzmttkc から出す。12/1 に各リストを読み直し・outward_gate と humanizer を通した最終文を作り、送る前に全文をチャットでオーナーに見せて「出して」をもらってから PR を出す

- [x]（#209・11/29）旧 URL（kzmttkc/…）の掃除: package.json 7個に bugs（repository は前の PR で済み・npm の表示は次の版から）、claims.yaml、observatory-snapshot の既定を vet402/vet402-observatory-data に。11/24 の3回の失敗は YAML の構文で eb01199e で直っていた。token 無しの skip に warning を足し、手動で1回走らせて success と warning を確認。凍結のハッカソン頁（/rwa・/tokyo・/ethonline）は旧 URL のまま（転送される・テストが凍結を守る）。元の文: 各 npm パッケージの package.json の repository 欄（公開は次の版で。publish は [承認]）・docs/claims.yaml・.github/workflows/observatory-snapshot.yml（このワークフローは 11/24 から3回連続で失敗。直して Mac の代わりの週次ジョブを不要にする）。Zenodo の関連リンクは [承認]（オーナーのログイン）
- [x]（#209・gh repo edit・11/29）外からのリンクを増やす: vet402/vet402 の description（em-dash を外し何をするかを先に）と topics（agent-payments・http-402・model-context-protocol・sdk・typescript・trust-score を足し ethonline を外す）。全 SDK の README に /observatory への導線、adapter 3つに Links 節、mcp-server の homepage を /docs/mcp、keywords に vet402。MCP レジストリは下の [承認]。元の文:（WebSearch の索引 0 件の解消）: 自分で出せる面の内側だけで打てる手（GitHub の topics・description・homepage 欄、npm の keywords・homepage、MCP レジストリの説明、各 SDK の README から vet402.com への導線）を洗い出して直す
- [承認] MCP 公式レジストリの登録を `com.vet402/x402-seller-check` に改名する: 登録中の旧名（com.vet402 の vet402・1.0.0〜1.0.2）は検索で x402 に当たらず、repository も github.com/kzmttkc/vet402-plugin のまま。data/listings/mcp/server.json を新しい名前で publish し、直後に旧名の全版を deprecated にする（.well-known/mcp-registry-auth の秘密鍵が要る・外部への登録）
- [承認] Zenodo の関連リンク（isDerivedFrom が github.com/kzmttkc/vet402）を vet402/vet402 に直す・Zenodo の GitHub 連携で vet402/vet402-observatory-data が ON か確かめる（11/30 月曜の週次 Release が新版になるか）。オーナーのログインが要る
- [承認] observatory-snapshot ワークフローを本当に動かすには SNAPSHOT_REPO_TOKEN（vet402-observatory-data に書ける細かい権限のトークン）を vet402/vet402 の Actions secret に入れる（鍵の作成）。入れるまでは運用機の launchd が実行役
- [ ]（seo-1b・12/7 目安）AI の引用の測り直し 13問（初回 11/29 は 0問）。11/29 seo-3: 準備済み（手順は ai_citation/README.md のまま・#248 の記事の問いを Q14 として足し、前週比は Q1〜Q13 で出す）。#195・#201・#203 と外からのリンクの効きを見る。索引が変わるのを待つので 12/6 以降
- [ ]（seo-1b・12/14 目安・11/30 seo-3: 見え方の直しは #250 で済み。残りは頁×クエリを足した後の語の直しだけ）GSC の表示あり・クリック 0 の頁（11/23 の週: /faq 27・/impact 20・/docs/api 16 ほか）の表題・説明。今の state はサイト全体のクエリしか無く頁ごとのクエリが無いので、先に gsc_rank_weekly に頁×クエリを足す（scripts/ は執行部の持ち場 → 執行部に依頼）
- [x] 評判頁を増やす: L1 の買い直しの枠（#215・11/29）。本番の環境変数 L1_REFRESH_MAX_PER_DAY=55・L1_REFRESH_MAX_USD_PER_DAY=0.40 を 11/29 18:22 に設定（次のデプロイから有効・月 約$11.6）。[ ] 確かめ: 次の l1-purchase の実行で枠の購入が出たか・候補 SQL の所要時間・2〜3週後に GSC の売り手頁の表示
- [x]（seo-3・#248・11/29）自社の面で引用されやすい中身を増やす: /blog/do-x402-sellers-deliver-after-payment-2026-11（11/1〜11/28 の台帳: 数えた settled 3,537 のうち 3,472 が届いた＝98.2%。CSV 13:47Z 取得・同じ数を台帳 DB の読み取り SQL で照合）。BlogPosting＋isBasedOn Dataset・sitemap・llms.txt・/x402/refunds・/x402/report/2026-11・/x402/statistics からの内部リンク。本番で表示・JSON-LD・sitemap・llms.txt・3頁のリンクを確認。outward_gate は段1〜5 合格（Grok の正確さ審査 PASS）、段6 の価値の採点は X 投稿用の物差しなので使わず、Claude の独立点検役で代えた（理由 ~/Takeshi_Automation/output/1129/blog/GATE_NOTE.md）。本番の <title> が接尾辞込み 66 字だったのを #252 で 56 字に直した（本番で確認）
- [x]（seo-3・#248・11/29）12/1 の月次レポートに合わせた内部リンク（#203 で済んだ構造化データ・sitemap・llms.txt は重ねない）: /x402/report/2026-11 → /reports/2026-11（12/1 の凍結で index 可になる）と記事、/reports/2026-11 → 月次レポートと記事（MONTH_READING）、/x402/statistics → 月次レポートと記事。Solana 第1号の公開先は触っていない
- [x]（seo-3・#250・11/30）表示ありクリック 0 の頁（/faq 27 表示・順位 3.9／/impact 20・3.8／/docs/api 16・7.2、11/23 の週）の表題と説明を、見え方の範囲で直した（頁×クエリは無いので語の推測はしない。/impact の説明は登録済みの主張の文を残す形に CI で直した。本番で3頁の <title> と /docs/api の説明を確認）。[ ] 確かめ: デプロイ後 2〜3 週の GSC でこの3頁のクリック

## バリュエーション（収益化・認知）― 正典は VALUATION_HANDOFF_v2.md（11/29 16:15 オーナー承認の13決定と WO-1〜26）
決定 1〜13 は変えない。投稿・PR 提出・掲載・登録・申請・支払い・オンチェーンは全部下書きまで（T が承認し T のアカウントから）。担当: C=Claude（valuation 担当）、Cu=Cursor、G=Grok、S=Solana 特命、T=オーナー。

P0（〜12/29。期限順）
- [x]（valuation・11/29・PR #197 e7791c8・本番で 429 の本文を確認）先行分: 漏斗の実測と製品内の有料への道。成果物 valuation/FUNNEL・USAGE_SHAPE・X402_SELF_SALE・DEC1_REPORT_POSTS_DRAFT・VALUE_PAGE_PLAN。WO-1/WO-2 と重なる部分はそちらに合わせる
- [x]（valuation・11/29・PR #206 60b9129・本番の state に weeklyCallers 95（今週）と mcp・mcpHandshakes が出た）WO-1 計測: 週の固有呼び出し元数（ソルト付きハッシュ）・上位1の占有率・MCP 呼び出し数を /api/v1/observatory/state に（自社の呼び出しを除く）。仕様 11/30 → Cu → PR 12/3 → 本番 12/4 → 7日分 12/11
- [~]（特命A・11/29 下書き済み・第三者の読み PASS・公開 CSV だけで17の数字と sha256 が一致）WO-3 月次の配達レポート: 第1号 12/1 は S。作る道具 1124/solana_ai/work/p8/solana_report.py、本番の版は launchd com.kizuna.tokumei-report1 が 12/1 19:41 以降（凍結は日次 cron の 19:30 JST）に凍結 CSV から作る → T の承認 → 公開は vet402.com。pay-skills の数字は公開の一覧が無く第三者が再現できないので第1号から外した（申請文には残す）。C は雛形 12/15（固定 URL・CSV・取得時刻・分母・名指し無し・毎月1日の凍結とハッシュ）→ 雛形は valuation/WO-3_REPORT_TEMPLATE.md、再現の道具 valuation/WO-3/reproduce.py（11/30 3代目・10月で sha256 MATCH・87.2%）　【12/1 予定: 特命A が 22:07 ごろ Solana 第1号の本文のパスを送る（凍結は 19:30 JST の metrics-rollup 後）（下書き ~/Takeshi_Automation/output/1124/solana_ai/work/p8/out/SOLANA_REPORT_1_1129_1934.md）→ 公開先の頁は valuation-7 が 11/30 09:50 から前倒しで Draft PR に（数字の差し替えだけで出せる器・オーナーの「出して」の後にマージ）・告知の下書き（outward_gate・humanizer）を作ってオーナーに全文】
- [x]（valuation 3代目・PR #258 93a5a31・11/30 マージ・CI 全部 pass。既定は無効 KEYLESS_DAILY_X402。点検 FAIL 1回（締切 38 秒が 30 秒の経路に合わない）→ 12 秒に直して PASS）WO-2 匿名 1 IP 1日 100 回無料、超過は1回払い（MPP Solana・x402 Base・2000 単位）。/api/v1/check と MCP の check_x402_seller は数えない。偽の鍵・UA・Referer・MCP の偽の払いヘッダで枠を外せた抜け道を塞いだ。/api/v1/check が同じ答えを無料で返すので、収益は小さい見込み（既決どおり）。[承認] T: 公開アドレス・KEYLESS_DAILY_X402=1・scripts/sql/2026-12-01-keyless-daily-usage.sql
- [x] WO-2 の製品内表示: 料金頁は旗 ON のときだけ daily free を示す（#316・11/30）・/signup と /pricing から /commitments へ（#330・12/1）
- [~]（担当: vet402.com・11/29 MCP 漏れの分岐「大半が巡回」で前倒し。下書きは valuation/WO-4_PR_DRAFTS.md（既存）。examples/x402-before-pay は #235 で main に入った 11/29。残りは [承認] T の #4205 の行の更新・#1577 へのコメント）WO-4 AgentKit／@x402/fetch の「払う前の確認フック」PR 下書きと、x402 公式文書 Third-party utilities への1行 PR 下書き。G 調査 12/5 → Cu examples 12/10 → C 本文 12/12 → [承認] T 提出 12/16
- [x]（valuation 3代目・PR #256 0690f26・11/30 マージ・既定は無効 PAID_CHANGE_NOTIFY・CI 全部 pass）WO-5 有料の売り手変更通知（Pro/Scale・上限 sellerChangeAlertsLimit 0/50/50 を watchlist と別に数える・Q1=A/Q2=A）と無料の公開 feed GET /api/v1/observatory/changes（旗に関係なく公開・既存の公開行だけ）。点検 FAIL 1回（カーソルのミリ秒丸めで毎回最後の1行を再送）→ マイクロ秒に直して PASS。[承認] T: 旗の ON と同時に規約の有料データの節（WO-5_TERMS_DRAFT.md）と料金頁の行、scripts/sql/2026-11-30-verdict-changed.sql（注記だけ）
- [x]（valuation・11/29・valuation/WO-6_CONTACT_LEDGER.md。稼働 2 型: ①CDP Bazaar・Agentic.Market／⑨公式 MCP レジストリ・Glama。毎週月曜に更新）WO-6 型別の接点台帳（9型 × 候補・状態・一次 URL・次の手）。台帳 12/6、以後毎週月曜。G の掲載手順確認 12/12
- [x] x402 公式文書 #4205 の更新（11/29 21:25・オーナー「やって」）: vet402 の行を x402-before-pay の例へのリンクに、本文を差し替え。commit は GraphQL で署名つき（verified）。メンテナーの返事待ち
- [承認]（valuation 6代目・11/30 08:10・最終文 valuation/WO-7_PAYSH_FINAL.md・掲載ファイル valuation/WO-7/providers/vet402/check/）WO-7 pay.sh の最終文を本番の 402 と突き合わせて完成。**pay CLI は MPP で pull しか送らず、本番は push だけで pay の利用者が払えなかった**ので、pull を受ける変更を #284（既定は無効 PAID_CHECK_MPP_PULL・点検 FAIL 1回→PASS・CI 全部 pass・マージ）。RWA の口の Bazaar 文面（tags・iconUrl・pathParams を 200 を返す財布に）は #285 で本番・CDP validate valid。別の点検役は文面の直しの後も FAIL（理由は旗が OFF の1点だけ）。[承認] T: ①旗 PAID_CHECK_MPP_PULL=1 ②pay で1回 $0.002 を払って確かめる ③pay-skills の PR と Typeform（①②の後）④Bazaar の索引の 0.01 USDC の支払い1回。Glama の claim は前のまま [承認]
- [x]（valuation 3代目・PR #259・#271・11/30 マージ）WO-8 需要検証の**実装**: 受付フォーム /research/paying-sellers・既定は無効 RESEARCH_INTAKE・名前・メール・IP を保存しない・DB 不通時の文言（#271）。質問票は valuation/WO-8_INTERVIEW_KIT.md。**10人聞き取りは下行どおり中止**（下行の申し出が正典。ここに残る [承認] は SQL 適用・旗 ON・各面への導線のみ）
- [x]（valuation 6代目・11/30・オーナーの方針で聞き取りを申し出に切り替え）WO-8 の**アウトリーチ**（質問票・10人聞き取り）は中止。代わりに損の概算 valuation/WO-8_LOSS_ESTIMATE.md（月の取引額 X の約 1.8〜6.8%【推定】）と、届かなかった損を抱えるまとめ役10社への申し出 valuation/PILOT_OFFERS_1130.md（Pact・Fizzl・Nevermined・Skyfire・Crossmint・Circle・Trust Wallet・Payload・Catena・PayAI。窓口は公開の場だけ。別の点検役 PASS 3回目・票 PILOT_OFFERS_1130.review.md）。[承認] T: 送る（元のセッションが送る）
- [x]（valuation 6代目・PR #283・11/30 マージ）docs の「0.1.6 の次の版で出る・それまではリポから build」を「vet402 0.1.7 以降」に（seller-ci・examples/seller-ci・listings-inventory の npm 行を取り直し）
- [~]（valuation 3代目・11/30 第三者点検: FAIL 4件（BLOCK の規則の書き方・23件のうち22件は配達なし・L0 の時刻・lost の断定）を直し、再点検は中身 FAIL 0。合格票は数字の表が要るので公開の日に作る）WO-9 損失の事例研究 1本目 valuation/WO-9_CASE_STUDY_1.md。[承認] T 公開（12/20 目安）。公開の日に数字を取り直す（66.7 日・行数・126/23/22）。Reproduce の手順でホスト名までたどれる点の判断（推奨: 今のまま）
- [x] WO-10 GitHub の見え方（README 最初の画面に30秒の手順・examples/ に型別デモの置き場・Used by は実在が無く作らず）（#199・11/29）

- [x]（valuation 3代目・PR #260・11/30 マージ・点検 PASS）点検の小さい直し①〜③: 超過払いで記録の無い URL は課金しない・x402 の締切をルート経由で試す・古い注記・使用済みの MPP 署名は RPC の前に断る・webhook の events の上限を旗 OFF で 5 に戻す。next-step.ts:42 の文言は resources/{id}/decision 専用で、そこでは鍵ありは月の枠を使うので正しい（直さない）
- [x]（valuation 4代目・11/30）残りの小さい直し: 試験3本 #265（x402 の記録無し e2e・webhook 6件で 400・入口の時計。壊し試験で3つとも検出）／④凍結に配達の列 #264（新しい凍結の末尾に delivery・delivery_reason・payload_non_empty。既存の凍結は書き換えない。月次と研究束は凍結の列で配達を読み、全月が新形なら研究束も24列。本番へ反映済み＝11月の凍結（12/1 19:30 JST）から入る）／⑤WO-8 の DB 不通の文言と要約の届け先 #271

（オーナー 11/29 16:45「あくまで指示書が絶対ではなく全体最適を是とする」）済み（11/30 06:1x）: 有料の check を本番で有効化（オーナーが受取アドレスを指定・表2つを本番に追加・環境変数3つ・再デプロイ）。/api/v1/paid/check は 402（Base 0x6777…・$0.002 と MPP Solana）、無料の /api/v1/check は 200 のまま
済み（valuation 担当・11/29）: #197 有料への道（429 の案内・signup・/pricing の計測）、仕様一式 WO-2/WO-5/M1/M2/M4-M6（valuation/）。次に作る順: M1 → M2+M4 を1本に → WO-2 → WO-5（どれも既定は無効で作る）

特命3区域の収益化（正典 valuation/SPECIAL_SESSIONS_MONETIZATION_v3_DECISIONS.md・オーナー 11/29 16:41「全て推奨で最優先で進めてください」。v2 の 9 章の WO-M1〜M6 を v3 の訂正で読む）
- [x]（valuation 2代目・PR #219 8e52e15・11/29 マージ・既定は無効・CI の db 試験を含め全部 pass）／[承認] T: Stripe の one-time Price 2つ作成と env（STRIPE_PRICE_PACK_5・_20）、scripts/sql/2026-11-30-prepaid-credits.sql を本番に、Stripe の webhook に checkout.session.async_payment_succeeded を足す。料金頁への1行は UI/UX の U7 で WO-M1 S1 前払いの従量 $5／$20。今のキー・Billing・月の上限に足す（別の課金系を作らない）。仕様 12/2 → Cu 12/7 → [承認] T 商品作成 12/8・承認 12/9 → 本番 12/10
- [x]（valuation 3代目・PR #257 3b92567・11/30 マージ・M2+M4 を1本・CI 全部 pass）WO-M2 L1 有料の check の口 GET /api/v1/paid/check（MPP Solana と x402 Base・2000 単位・答えは /api/v1/check と同じ・/api/v1/check は無変更）。点検 FAIL 1回（打ち切りで払ったのに答え無し・署名の先取り）→ 38 秒の締切と答えの後の claim に直して PASS。[承認] T: 受取の公開アドレス（Base・Solana の USDC ATA）、MPP_SECRET_KEY・SOLANA_RPC_URL、scripts/sql/2026-11-30-paid-check.sql を env より先に、pay-skills の PR（WO-7 の形の PAY.md）
- [x]（特命A・11/29 17:0x・work/near_market のワーカー PID 29812・試験 OK）WO-M3 N1 は既存の @vet402 に「雇う前の確認」を足した（check と同じ判定・根拠・記録・/corrections）。出品の説明文の追記と Live は 11/30 の T
- [x]（valuation 3代目・PR #257 に統合・11/30）WO-M4 S2 Stripe を通さない MPP 受け取り（Solana・自前の RPC で確かめる・facilitator なし）。[承認] は上の M2 と同じ
- [承認]（待ち: Solana 助成金の採否。2026-11-30 08:29 JST にオーナーが Airtable で提出（AI・Funding 12＝本文 USD 11.64 の上限・本文 sha256 289704c4ed564fbd）。valuation/WO-M4-M6_SPEC.md に採否後の案）WO-M5 L2 週次 pay-permissions は Solana 助成金の採否の後に売り出す。それまで無料の月1回版（特命A）
- [~]（valuation・案 valuation/WO-M4-M6_SPEC.md 11/29。S4/L3 の料金頁1行は WO-14 とまとめる）WO-M6 S3 1/31（Tempo の inconclusiveSettled 209 は載せない）・N2 は WO-8 の申し出（PILOT_OFFERS）の反応・S4/L3 は料金頁に1行・2/28 に M1/M2/M3/M5 を一度に判断

- [x]（11/29 19:53 オーナー承認・元のセッションが本番に適用・3列を確認）WO-1 の残り: scripts/sql/2026-11-30-keyless-caller-calls.sql（列の追加だけ）を本番 DB に当てる（T か vet402 セッション）。当てるまで top1Share は null。7日分の値は 12/11 の報告に（valuation）

P1（〜2027-02-28）: WO-11 制度（Circle Alliance 申請文 12/20）・WO-12 精度台帳・WO-13 /trust と /for/<type>・WO-14 料金頁と価格実験・WO-15 Cloudflare Worker テンプレート・WO-16 財布向け署名前 API（堀 F14 と連携）・WO-17 バッジ（堀 F18 と統合）・WO-18 鮮度と網羅率・WO-19 Five Attacks 再現ノート・WO-20 受領証と Know Your Seller・WO-21 不履行フィードと高頻度検証・WO-22 MPP/Tempo・WO-23 週次アンカー仕様・WO-24 ERC-8004 マルチシグ手順書・WO-25 無人運転の記録・WO-26 継続運用
- [x]（valuation 4代目・11/30）WO-12 精度台帳の集計の道具 #268（公開の凍結だけで L1 の BLOCK 規則を再生。初回 10月: BLOCK の点 101・次も未配達 46・次は届いた 1・10月の中に次が無い 54。異議の処理日数は公開 API に時刻が無く出せない＝[承認] 不要の宿題: 公開の異議一覧）。公開は 2/27
- [x]（valuation 5代目・PR #275 a4f042b・11/30 マージ・本番で https://vet402.com/data/accuracy-ledger.json が 101/46/1/54 を返すのを確認）WO-12 精度台帳を公開データに（各数の定義を JSON の中に・deliveredNext＝次の購入が裏付けなかった BLOCK の点・訂正を月と段ごと・売り手名なし・llms.txt から）。#268 の Nit（method の文・使われていない loadMonthFreeze）も直した。点検 PASS。毎月の凍結の後に `npx tsx scripts/accuracy-ledger.ts --months <月,...> --out public/data` で作り直す
- [x]（valuation 4代目・11/30）WO-18 鮮度 #269（state に measurementAge・nearest-rank の分位点。網羅率は既存の coverage7d。40% は堀・SEO の測定量次第）
- [x]（valuation 4代目・11/30）WO-19 Five Attacks 再現ノート #267（docs/research/five-attacks-on-x402.md・再現スクリプト付き）。告知の下書きは G の持ち場
- [x]（valuation 4代目・11/30）WO-20 Know Your Seller #273（GET /api/v1/kys・seller record の受領証。署名鍵は既存の VET402_RECEIPT_SIGNER_KEY）
- [x]（valuation 4代目・11/30）WO-21 機械可読の配達フィード #274（#270 を main に載せ直し。GET /api/v1/observatory/delivery-feed）。R6 高頻度検証は購入の頻度＝予算の話で、測定の担当（堀）と予算の承認が要るので未着手
- [x]（valuation 5代目・PR #276 de66b74・11/30 マージ・CI 全部 pass。#272 は閉じた）WO-22 MPP の例（examples/stripe-mpp）と規格別の配達数 GET /api/v1/observatory/delivery-by-protocol。分け方を Tempo の network と、出品の L0 の dialect（購入の時刻以前で最新、無ければ購入の後で最初）に替え、証拠の列を読まない（関門は無変更）。本番の読み取りで unknown が 1,142→54、問い合わせ 0.7 秒。点検 FAIL 1回（Tempo の分岐を守る試験が無い・公開の文の書き漏れ）→ 直して PASS。比較の頁は UI/UX（データの口だけ）
- [x]（valuation 5代目・PR #279 7d6ee11・11/30 マージ・CI 全部 pass。#277 は衝突で切り直して閉じた）WO-15 Cloudflare Worker テンプレート examples/cloudflare-worker（GET /check と POST /check/presign だけを転送する読み取り専用のプロキシ・鍵も呼び手の資格も送らない・デプロイボタン・Vet402-Signed-Path で Worker 越しでも署名を検証できる＝vet402.com で GET と POST とも verify true）。点検 FAIL 1回（Worker 越しで署名が検証できない）→ 直して PASS。「402 準拠の月次統計を型別ページに」は /for/<type> が UI/UX の持ち場なので入れていない。WO-11 の Cloudflare Workers Launchpad はこのマージの後に再判定（申請は [承認]）
- [x]（valuation 5代目・PR #281 bac53d8・11/30 マージ・CI 全部 pass。#278・#280 は ci.yml の衝突で切り直して閉じた）WO-16 財布の警告画面のデモ examples/wallet-presign（POST /api/v1/check/presign → stop／caution／go。go は ALLOW かつ matching_accepts と terms_match true の accept がある時だけで、署名してよい accept を画面に出す・intent.json の網に無ければ caution・CLI と静的頁が同じ規則）。p95 の公開は #249 で済み。点検 FAIL 1回（go の条件が緩い・型の違う応答で例外・README と本文の書き違い・サンプルの理由語）→ 直して PASS
- [x]（valuation 5代目・11/30・取り入れない）WO-17 バッジ: 悪い結果も同じ形式で出すことは既存のバッジで満たしている（host バッジは結果に関係なく同じ灰色と「N of M paid calls answered」の形、payee バッジは verified／caution／flagged の3段で BLOCK を flagged に出す）。UI/UX の #246 と重ねないため新しいコードは作らない。F18 の SAFELIST は決定 2（売り手から取らない・判定を売らない）と既存の find・alternatives で足りる
- [~]（valuation 5代目・11/30・仕様）WO-14 価格実験 valuation/WO-14_PRICE_EXPERIMENT_SPEC.md（3段 1000/2000/3000 単位を既存の env X402_OVERAGE_PRICE_ATOMIC で期間ごとに・IP ごとに分けない＝中立性・読むだけの計測 SQL・決め方）。[承認] T: WO-2 の旗 ON の後、各期間の初日に値段を変える承認（3回）。料金頁は UI/UX の U7
- [x]（#282・11/30）WO-13 中立性の試験: 同じ行を12網で比べ、許す違いは名前つきの Base の例外 BASE_ONLY_SELLER_SIDE_400_422（fix-modes.ts:851・S1-1 の証拠が Base にしか無い）1つだけ。網を名指す行は種類と理由つきで固定。試験で塞げない穴は PR 本文の Not covered と堀の節の続きの行へ。/trust の文は食い違いなしで不変
- [x]（valuation 4代目・11/30・下書き）WO-11 Circle Alliance 申請文 valuation/WO-11_CIRCLE_ALLIANCE_DRAFT.md。[承認] T: 申請（窓口メールは WO-13 の後）
- [x]（valuation 4代目・11/30・仕様）WO-23 週次アンカー valuation/WO-23_WEEKLY_ANCHOR_SPEC.md（新しいオンチェーン書き込みを作らず、既存の日次 Base アンカーに週次スナップショットの sha256 を1行足す）。[承認] T: 表の SQL
- [x]（valuation 4代目・11/30・手順書）WO-24 マルチシグ valuation/WO-24_MULTISIG_RUNBOOK.md（agentId 9907・Celo・今の所有者 0x970b…0435 を実測）。[承認] T: Safe 作成と譲渡
- [x]（valuation 4代目・11/30・記録の型と10月分）WO-25 運用コスト valuation/WO-25_OPS_COST_LOG.md（10月: Vercel ¥4,856・Neon ¥11,017・購入で動いた 158.20 USDC）。12/1 夜に11月分。11/30 5代目: 測定の購入を凍結から数える道具 valuation/WO-25/ops_cost.py（10月で 158.20／197.88 USDC と一致・凍結の前は 404 で止まる）。Vercel と Neon の11月の円は請求の確定（12/1 以降）を待つ

済み・保留
- [x] 移管の手順書 HANDOVER_RUNBOOK.md・DD の回答（11/29。作り直さない）
- [保留] 秘密の入れ替え（買い手の意向書か漏れが起きたら）

## UI/UX ― 正典は UIUX_HANDOFF_v1.md（11/29 16:26 オーナー承認の D1〜D6 と WO-U1〜U12）。担当: uiux（3代目 11/30 に更新）
- [x]（uiux・PR #204・11/29・本番で75頁を全文検査し、残りは正しい用法の placeholder 2件だけ） WO-U1 実装メモの削除と全文検査（禁止語を CI に）
- [x]（uiux・#205・#211・11/29）WO-U2 Clarity の撤去。Lighthouse（mobile・本番・8頁×3回）で Best Practices 全部 100【実測 11/29 2代目】
- [x]（uiux・PR #208・11/29） WO-U3 ヘッダーと主ボタンの統一
- [x]（uiux・PR #218・11/29） WO-U4 数字の用語集
- [x]（uiux・#223・#228・#241・11/29）WO-U5 デザインの統一。幅390の高さ /observatory/state 8,560→7,493・/decisions 10,100・/docs/mcp 6,750（3つとも合格）・Lighthouse a11y 全部 100【実測】
- [x]（uiux・#238・11/29 本番）WO-U6 判定カード。ホームの結果と売り手頁の上に同じカード。本番で幅390の最初の画面に4つ（判定 325px・届いた件数 381px・取引 456px・コピー欄 588px／画面 844px）、Try an example → カード 321〜1,354ms（3回・基準 1.5秒）【実測】。試作 #212 は閉じた
- [x]（uiux・#240・11/29 本番）WO-U7 料金頁。値は WO-5 と組み替えて1つに: webhook 1/5/25・watchlist 10/50/500・score history は Pro/Scale・有料の変更通知 0/50/50 は定数だけ（WO-5 の本番で頁に出す。WO-5 の担当は `BILLING_PLANS[plan].sellerChangeAlertsLimit` を使い、watchlist の上限とは分けて数える）。上限は作成時だけ・既存の行は止めない。承認値を試験で固定。本番の料金表で6行の値を確認【実測】
- [x]（uiux・#232・11/29 本番）WO-U8 のうち頁ごとの OGP と receipt・trust バッジの文言。本番で6頁の og:image が頁ごとに別、配達ありでない売り手（1gateway.dev）は名前の無い共通画像、配達あり（2s.io）は名前と最終配達日だけ【実測】
- [x]（uiux 3代目・#246・11/30 本番）WO-U8 host バッジ: 「measurement, not a guarantee」と測定日を title・aria-label・desc に。見える文字と寸法は main と同じ（本番 /api/badge/host/2s.io.svg で desc あり・width 415）【実測】。残り: ロゴ・シンボルの案3つと類似調査（Grok の持ち場・オーナーの選定）
- [x]（uiux 3代目・#245・#254・11/30 本番）WO-U8 の追加: 配達ありでない売り手頁の og:title・og:description・twitter:* を名前の無い共通の文に（OGP 画像と同じ信号 loadSellerOgSignal）。本番で agent.pocket.network は4欄とも「Seller record on vet402」、2s.io は名前入りのまま【実測】。/trust と /for の3頁に頁ごとの OGP 画像（本番で og:image が4頁とも別の route）【実測】
- [保留・推奨で決定 11/30]（uiux・#222・#243 本番）WO-U9 ドキュメント。Quickstart と転送量 396KiB は本番済み。2列の試作（ブランチ uiux-u9-twocol-pr、HEAD af32524f）は点検 FAIL 3回目（票 output/1129/prs/u9b.review.md: 置き字の有る13端点で Request body が頁から消える・実行できない curl が残る・openapi の説明文のセミコロンと em-dash が表に出る・本文の JS の数字の誤り）。3回で止める規則により人に回す。推奨: 2列は今は出さない（A6 開発者の導入は中間採点で 10/10、Quickstart で足りている）。出すなら範囲を絞った4回目（例の有る端点だけ右列・Request body は左に常に残す・openapi の説明文を表に出す前に整える）をオーナーが承認。「3分で最初の呼び出し」の人の計測は Grok の手番【未確認】　【2列は今は出さない（元のセッションが推奨で決定）。理由: Quickstart で開発者の導入は中間採点 10/10、2列は点検3回で不合格。再開するなら範囲を絞る】
- [x]（uiux・11/29 測定・3代目 #253 11/30 本番）WO-U10 性能。主要7頁＋/trust は Lighthouse mobile で全部合格【実測 11/29】。/observatory/state の LCP: 原因は loading.tsx の骨組み（React が Suspense の中身を最初の描画の 300ms 後に出すため、本物の段落が遅れて LCP になり、CLS 0.25 も出ていた）。骨組みを外し読み取りを並列に → Lighthouse mobile 5回 2,521／2,327／2,172／2,482／2,170ms（中央値 2,327ms、前は 2,749／2,743／2,745ms）、CLS 0【実測】。U12c の後も 2,292ms・性能 98・a11y 100【実測】
- [x]（uiux・#225・#242・11/29 本番）WO-U11 /for の3頁と /trust。/trust から5頁へ1クリック・連絡先あり・MRR なし【実測】
- [x]（11/29 2代目・別の採点役）WO-U12 中間の再採点: 作り直した10軸で 89.0/100（元の 65 点とは物差しが違う）。output/1129/uiux/U12_MIDTERM_SCORE.md。最終（12/21）は Grok に元の物差しで
- [x] U12 で出た直し（3代目 11/30・4代目 11/30 に全部本番）:
  - [x]（uiux 4代目・#261・#263・#266・11/30 本番）①em-dash と we/us/our を公開頁から消し、tests/public-copy-impl-notes.test.ts の禁止語に足した。署名する文の1行目（vet402.com — …）・それを引用する文書・API の disclaimer は元のバイトのまま（試験の MACHINE_TEXT_ALLOWLIST に理由つき）。本番で em-dash の数: /decisions 0（前 396）・/observatory 0（前 4）・/observatory/state 0（前 7）・/docs/api 18（前 119。残りは理由コード表の「判定なし」の印15と署名文・disclaimer の引用3。印は監視 surface-canary が読むので残す）。we は4頁とも0【実測 11/30 03:23 JST】。点検 FAIL 2回（除外が広すぎ・llms の例外・claims の社内文・「: and」）→3回目 PASS。#261 で監視が読む印2つ（理由コード表の判定なし・記録頁の L2 なし）まで変えていたのを #263 で戻し、試験で固定。
  - [x]（#247・11/30 本番）②売り手頁: 横スクロールを表の中に閉じ込め、Listings を1頁5件に。本番 390幅で 2s.io・1gateway.dev・agent.pocket.network の scrollWidth 390＝clientWidth、2s.io の高さ 82,925→14,573px【実測】
  - [x]（#255・11/30 本番）③論文の枠を方法論の頁だけに（isPaperRoute）。本番で「[Page 1]」は /integrity・/observatory/methodology に1、他の11頁は0。390幅で頁頭は1行1項目・横のはみ出し無し【実測】。点検 FAIL 2回（/memo の頁頭・凍結面の試験の緩め・390幅で頁頭がつながる）を直して3回目で PASS。残りの紙の枠（.sheet の枠線と影）は #262（uiux 4代目）で方法論の頁だけに。本番で /faq・/decisions は枠 0px・影 none、/observatory/methodology・/integrity は 1px と影あり【実測 11/30】
  - [x]（#251・11/30 本番）④/for の文を料金頁の行に合わせた（本番で「Score lookups per month, webhook endpoints, watchlist targets and score history」）【実測】。/trust の「知財の状況」は取り入れなかった（理由は最終報告）
  - [x]（#251・11/30 本番）⑤Quickstart の3つが箱の中で折り返す（本番 /docs/api で pre-wrap 3つ）・openapi の servers は https://vet402.com だけ【実測】。data/listings/openapi.json の localhost は #262（uiux 4代目）で生成し直して 0（listings:check drift 0）【実測】

## 全軸10点（正典 TEN_OUT_OF_TEN_SPEC.md・11/30 オーナー承認の決定6つ）
制約 C1〜C9 を守る（数字は実データと時刻つき・名指ししない・Sen・Integrity の変更は changelog と同時・L1 予算はパラメータで既定は現状値か0・他者の場は下書き・測定であって保証ではない・Cookie なし）。
- [~]（担当 ten-A2・11/30 09:18 引継ぎ）A-X ベンチマーク: #315 で known-good 17件の WARN 原因を main に分解・#318 で第2 known-good セット main。**閾値を変える根本修正は未**。A-L1 R1: #319 で1 run の L0 記録を main（tier 化は未）。A-L2 約束文書と予算設定: #313 main（12/1）
- [x]（担当 ten-B2）A-L6 /stats（#311・11/30）・A-L7 配布の定義ファイル（#296・11/30）・A-Y 料金頁の契約枠（#300・11/30）・A-W4 /wallets（#298・11/30）
- [~]（担当 ten-B2）A-L5 R4 Integrity 1.3 改定文案の [承認]（実装は #326・#329 が main 12/1。旗・日付ゲート OFF 前提。改定公開と本番 ON が残り）
- [x]（#286 マージ）ERC-8004 のエージェント個別の頁（例 /erc-8004/agents/base/94639）が、同じ payTo を owner と agentWallet の2行で二重に数えている（1,124 attempts＝562 の2倍）。直す
- [x]（担当 ten-C）A-L4/A-W3 購入受領証 purchase_receipt.v1・/data/receipts/YYYY-MM-DD.jsonl・MCP get_purchase_receipts・/docs/receipts・scripts/verify-receipt.ts・日次ルートへの組み込み（#292 本番 11/30・表は 10:22 に本番へ適用＝オーナー承認・受領証は 12/01 以降の購入行から。最初の発行は 12/01 の L1 の後の3時間ごとの cron）
- [x]（担当 ten-C）A-L3 POST /api/v1/check/batch 100件・terms_match（#288 本番 11/30）
- [x]（担当 ten-C）A-L9 R1 payto_changed_unverified（rules 2026-11-30.1・宣言済みの財布でも WARN は外さない）と A-L10 endpoint.payto_changed/down/recovered/price_changed の Webhook（PAID_CHANGE_NOTIFY の後ろ・同じ event id で最大2回送り直す）（#304 本番 11/30）
- [ ] A-L10 の残り: delivery.failed（L1 の売り手側の失敗の確定から書く経路）・delivery.refunded（返金の確認の仕組みが無い。A-L8 の返金検知と合わせる）。名前は予約済みで購読には出していない
- [x]（2026-12-02）A-L4 R7 の残り: 公開鍵一覧に有効期間（valid_from/until）。未設定の日は null。署名の照合は kid のまま
- [ ] 鍵の移し替えは docs/ops/keys.md の計画のみ（[承認]）
- [ ] 受領証の scheme が null（台帳の行に記録が無い）。L1 の書き手が行に scheme を残す変更（担当の L1 ランナー側）
- [x]（担当 ten-D・11/30）A-W2 demand_shape（#289・情報のみ・vet402 自身を除く）／A-L9 R2 似せ売り手の候補（#287・API のみ・判定に入れない）／A-L8 /reliability と /api/v1/reliability（#290・state と同じ SQL 断片・既存の返金索引を再利用・6時間ごとの鮮度の監視）／A-W5 /how-verdicts-work と /security（#302・#291 は衝突で作り直して閉じた）。全部 CI 通過でマージ済み。本番で /api/v1/reliability が署名つき 200（computedAt 2026-11-30T01:24:32Z）・/erc-8004/agents/base/94639 が 562 を確認
- [保留]（担当 ten-D・11/30）A-W1 L3 正しさ（ブランチ ten-d-l3・6e289888・PR 未作成）。F16 #234 を一次の情報源との照合に組み替え、既定で無効・判定に入れない。点検5回で「正しい答えを off と言う」筋が毎回見つかり（建値・トークン・他の鎖・過去の時点など）、3回で止める規則で PR を出していない。次の手: 本番の保存行で分類だけを流す observe（書き込みなし）で、分類された件数と中身を人が見てから出す
- [ ] W2 の残り: A-L1 R2 tier 化・A-X R4 self_observed
- [ ] W3: tier_agg の L1 増（[承認] 予算）のみ（A-L8 #290・A-W2 #289・A-W5 #302・A-L9 R2 #287・/security #302 は 11/30 main 済み）
- [ ] W4〜: A-L5 盲検購入の本番有効化（#326・#329 でコード main・改定公開と旗 ON が残り）・A-W1 L3 正しさ（F16 の保留と統合）・A-L10 残り・auth-capture 判定 API の試作（P2）
