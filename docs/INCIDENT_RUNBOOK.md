# vet402 インシデント runbook

事故の最中に読む文書。**最初の 1 コマンドだけを大きく書く。** 背景や設計の理由は
各リンク先が持つ。

前提: `$ADMIN_SECRET` は Vercel の sensitive env（`vercel env pull` では読めない）。
手元に控えが無ければ Vercel ダッシュボードの Environment Variables から取る。
本番の origin は `https://vet402.com`。

---

## 1. 不正な支出を見つけたら（L1 実購入を今すぐ止める）

```bash
curl -sS -X POST https://vet402.com/api/admin/spending-halt \
  -H "Authorization: Bearer $ADMIN_SECRET" \
  -H "content-type: application/json" \
  -d '{"enabled":true,"reason":"WHY — 例: unexpected payout to 0xdead","by":"takeshi"}'
```

`{"ok":true,"enabled":true,...}` が返れば止まっている。

**到達時間**: `runtime_flags` への UPDATE 1 文なので**即時**。効き始めるのは
**次の署名から**——走行中のバッチは、次の購入に入る前と、予約の後・署名の直前の
2 箇所でこのフラグを読み直す。すでに署名済みの 1 件（EIP-3009 の authorization は
`validBefore` まで生きた金）は止まらない。1 件 $1・日次上限 $25 が最大の露出。

止まる範囲は L1 実購入の全経路（Vercel cron `/api/cron/l1-purchase`・管理リポ
launchd の `vet402_l1_extra.py` / `vet402_l1_canary.py`・`/api/v1/demo/verify`
`level=l1`）。どれも同じ `runL1Batch` を通るため、入口を数える必要はない。

### 止まったことの確認

```bash
curl -sS https://vet402.com/api/admin/spending-halt -H "Authorization: Bearer $ADMIN_SECRET"
curl -sS "https://vet402.com/api/health?deep=1" -H "Authorization: Bearer $ADMIN_SECRET" | grep -o '"spending_halt":"[a-z]*"'
```

deep health の `spending_halt` は `halted` / `off` / `unknown`。停止は**障害ではない**
ので `degraded` にはしない（「L1 が 1 件も買っていない」を調べる人が最初に見る場所）。

### 直近に何が起きたかを見る

```sql
SELECT attempted_at, status, spent_units, amount_units, pay_to, tx_hash
FROM x402_l1_purchases ORDER BY attempted_at DESC LIMIT 20;
```

**Circle Gateway の認可は停止スイッチで取り消せない。** 署名から最大 7 日と 100 秒、売り手は決済に出せる。
止めても未決済のぶんはその間動きうる。額はこの SQL で読める（購入元の残高の関門も同じ額を引いて見ている）。

```sql
SELECT status, count(*), sum(spent_units::numeric) / 1e6 AS usd
FROM x402_l1_purchases
WHERE raw_response_meta->>'circleGatewayRail' = 'true' AND status <> 'settled'
  AND attempted_at > now() - interval '7 days 100 seconds'
GROUP BY 1;
```

停止で落ちた行は `status='halted'` / `spent_units='0'`（署名していない）。
`in_flight` が残っていれば「予約は書かれたが結果が書かれなかった」——30 分後の
孤児掃除が拾うが、金が動いた可能性のある行なので個別に照合する。

### 再開

```bash
curl -sS -X POST https://vet402.com/api/admin/spending-halt \
  -H "Authorization: Bearer $ADMIN_SECRET" \
  -H "content-type: application/json" \
  -d '{"enabled":false,"reason":"照合完了・原因は◯◯","by":"takeshi"}'
```

再開の前に確認すること: 台帳に説明のつかない `settled` / `in_flight` が無いこと、
ウォレット残高が台帳の合計と合うこと、原因が塞がっている（塞がっていないなら
止めたまま直す）こと。`reason` は必須——なぜ戻したかが行に残る（`updated_at` /
`updated_by` / `reason` がそのまま履歴）。

### 第二手段（第一手段が使えないときだけ）

Vercel env `OBSERVATORY_L1_ENABLED` を `false` にして**再デプロイ**する。
これは第二手段である。理由は 2 つ:

- 再デプロイが完了するまで、既存の関数インスタンスは古い env で署名できる（数分の窓）。
- 管理リポ launchd の起動は本番 API を叩くので、デプロイの進行と競合する。

DB が読めない状況では、停止スイッチ自身が **halted 側に倒れる**（`kill-switch.ts` の
fail-closed: 表・行が無ければ通す＝未導入は現状維持、DB へ届かなければ止める）ので、
「DB 障害中に env で止める」必要は原則として無い。

関連: `src/lib/observatory/kill-switch.ts`（判定）・
`src/app/api/admin/spending-halt/route.ts`（切り替え口）・
`scripts/sql/2026-09-05-runtime-flags.sql`（DDL）。

---

## 2. 鍵が漏れた疑い（`OBSERVATORY_WALLET_PRIVATE_KEY` / `REGISTRY_OPERATOR_PRIVATE_KEY`）

**最初の 1 手**: 上の §1 で支出を止める（署名を作る側を先に黙らせる）。
そのうえで残高を新しいアドレスへ退避し、Vercel env の鍵を差し替えて再デプロイする。
鍵ごとの一覧と手順は §7。

**順番を守る**（鍵の再発行は、漏れた経路を塞いだ実測の後）: ① §1 で止める →
② 漏れた経路（ログ・リポ・共有した端末・CI の出力）を特定して塞ぐ → ③ 新しい鍵を
作る → ④ 残高を新アドレスへ移す → ⑤ Vercel env を差し替えて再デプロイ →
⑥ 旧アドレスの残高 0 と、新アドレスでの 1 件目の署名を実測 → ⑦ §1 の再開。

## 3. DB 障害（Neon が応答しない / 台帳が読めない）

**最初の 1 手**: `curl -sS "https://vet402.com/api/health?deep=1" -H "Authorization: Bearer $ADMIN_SECRET"`
で `checks.database` を見る。L1 は台帳が読めない時点で自動的に停止側へ倒れる
（予約 SQL が verdict を返せなければ購入しない）ので、支出を追加で止める操作は要らない。

## 4. 障害 issue を閉じるとき（可用性の記録・2026-09-05 CIA 監査）

`.github/workflows/uptime.yml` は `/api/health` の失敗で issue を開き、復旧で自動クローズする。
**復旧しても、原因を書かずに閉じない。** 2026-08-18 / 08-21 / 08-27 の 3 件（合計 13 時間・最長 10 時間 36 分）は
「503 degraded」の一行しか残らず、事後に原因を辿れなくなった（Vercel Hobby のログは保持が短い）。

閉じる前に、issue へコメントで **3 行**を書く（5 分以内・分からなければ「未特定」と書く）:

1. **何が落ちたか**: `curl -s -H "Authorization: Bearer $ADMIN_SECRET" "https://vet402.com/api/health?deep=1"` の `checks` で `ok` でないキー（例: `database` / `rpc` / `settlements_index`）。復旧後なら「復旧時点で全 ok・障害中の値は未取得」と書く。
2. **なぜ落ちたか（一次データの所在）**: Neon の容量／RPC の 429／Vercel のビルド失敗／cron の無音死 など。証拠の URL かログのパス。分からなければ「未特定」。
3. **再発を止めるもの**: 入れた計器・変更した閾値・手番に回した項目の名前。無ければ「無し」。

このコメントが無い issue は閉じない。次回の監査（`docs/audits/`）はこの 3 行を可用性の一次データとして読む。

---

## 5. 本番デプロイを直前の正常版へ戻す（Vercel ロールバック・2026-09-28 監査）

本番は Vercel プロジェクト `agent-trust`（`~/vouch/.vercel/repo.json`）。main への push が
そのまま本番デプロイになる。**戻すのはコードだけ**——DB・env・runtime_flags は戻らない
（DB は §6、支出は §1）。

**最初の 1 手**（直前の本番デプロイへ即時に戻す。ビルドは走らない）:

```bash
cd ~/vouch && npx vercel rollback --yes
```

特定の版へ戻すときは、正常だった版の URL を選んで渡す:

```bash
npx vercel ls agent-trust --environment production   # 本番デプロイの一覧（新しい順）。Status=Ready と Age を見る（--prod は非推奨になった）
npx vercel inspect <deployment-url>                   # 版の id・作成時刻・別名（vet402.com が付いているのが今の本番）
npx vercel api "/v13/deployments/<dpl_id>?teamId=gokaku" | python3 -c "import json,sys;m=json.load(sys.stdin)['meta'];print(m['githubCommitSha'],m['githubCommitMessage'][:80])"
                                                      # その版の commit（inspect は commit を出さない）
npx vercel rollback <deployment-url> --yes
npx vercel rollback status agent-trust               # 進行中のロールバックの有無
```

**2026-12-08 に読み取りだけで確かめたこと**（本番は戻していない）:

| 項目 | 実測 | 確かめ方 |
|---|---|---|
| `--scope` | `~/vouch`（`.vercel` でリンク済み）からは不要。別の場所からは `--scope gokaku` を付ける | `vercel ls agent-trust --environment production` を両方で実行 |
| プラン | **Pro**（Hobby ではない） | `vercel api /v2/teams/gokaku` の `billing.plan` |
| 戻せる範囲 | Pro は直前に限らず、過去の本番デプロイ（Ready）を選んで戻せる（Vercel の文書による。実行はしていない）。一覧は `vercel ls` の範囲 | 上のプランと Vercel の Instant Rollback の文書 |
| 版と commit の対応 | 12/08 14:33 JST の本番 `dpl_9xZfw3xZHHTXzg6C9ZyaKr6X1TyM` = `67cd3803`（origin/main の先頭と一致） | 上の `vercel api /v13/deployments/…` |
| 今の自動割り当て | `autoAssignCustomDomains: true`、`lastRollbackTarget: null`（ロールバック中ではない） | `vercel api "/v9/projects/agent-trust?teamId=gokaku"` |
| cron | `vercel.json` の cron は版と一緒に戻る（プロジェクトに cron 定義あり） | 同上の `crons` |

`git revert` して push する道も残す（履歴を書き換えない）。ロールバックはビルドを待たない（秒）、
revert は 1 回のビルド（直近の実測で 2〜4 分・`vercel ls` の Duration）を待つ。

### 戻ったことの確認

```bash
curl -sSL -o /dev/null -w "%{http_code}\n" https://vet402.com/
curl -sSL "https://vet402.com/api/health?deep=1" -H "Authorization: Bearer $ADMIN_SECRET"
npx vercel ls agent-trust --prod | head -5     # 本番の別名が戻した版を指していること
```

`checks` が全て `ok`、壊れていた症状を 1 つ選び、同じ curl で再現しないことを確かめる。

### 戻したあとに必ずやること

- **ロールバック中は、main への push が本番へ自動で出ない**。Vercel の Instant Rollback は
  プロジェクトの本番ドメインの自動割り当てを止める（文書の挙動。2026-12-08 の実測では今は
  `autoAssignCustomDomains: true`。戻した直後に同じ `vercel api "/v9/projects/agent-trust?teamId=gokaku"` で
  `false` と `lastRollbackTarget` が入ったことを確かめる）。直した版を出すときは
  `npx vercel promote <deployment-url> --yes` で明示的に昇格する（またはダッシュボードの
  「Undo Rollback」）。忘れると、以後の修正が本番に出ないまま「直した」と思い込む。
  昇格の後は `autoAssignCustomDomains` が `true` に戻ったことを同じ API で確かめる。
- 戻したら §10 の告知を出す（利用者に見える症状があった場合）。
- 戻した版が **DB の列を前提にしているか**を確かめる。列追加のマイグレーションは
  コードより先に当てる（§6）ので、コードだけ古い版に戻しても通常は壊れない。
  逆（新しいコードが、まだ当てていない列を読む）は 500 になる。
- cron（`vercel.json`）の定義も版と一緒に戻る。戻した版に無い cron は止まる。

---

## 6. DB 変更の戻し方（Neon・2026-09-28 監査）

本番 DB は Neon 上の `vouch`（以下の例の分岐名 `main` は【要確認: 本番の分岐名】）。マイグレーションは `scripts/sql/YYYY-MM-DD-*.sql` を
**人が psql で当てる**（冪等・`IF NOT EXISTS`）。自動のマイグレーション実行は無い。
**列を足す SQL は、その列を読むコードを出す前に当てる。**

### 6.1 列追加マイグレーションを戻す

列追加は破壊的でないので、**まずコードを戻す（§5）だけで足りることが多い**。
古いコードは新しい列を読まない。列そのものを消すのは、コードを戻したことを確かめた後、
その列を読む版を二度と出さないと決めたときだけ。

各 SQL ファイルの冒頭コメントに戻し方を書く。例（`scripts/sql/2026-09-28-record-subscription-optin.sql`）:

```bash
psql "$DATABASE_URL" <<'SQL'
BEGIN;
DROP INDEX IF EXISTS record_subscriptions_confirm_token_hash_idx;
ALTER TABLE record_subscriptions
  DROP COLUMN IF EXISTS confirm_token_hash,
  DROP COLUMN IF EXISTS confirm_sent_at,
  DROP COLUMN IF EXISTS confirmed_at,
  DROP COLUMN IF EXISTS unsubscribed_at;
COMMIT;
SQL
```

注意: `DROP COLUMN` は列の値ごと消す（戻せない）。消す前に §6.2 の分岐を 1 本作っておく。
この例では、確定済みの購読の記録（誰がいつ確認したか）が消える。

### 6.2 データが壊れたとき（Neon の分岐と巻き戻し）

**最初の 1 手**: 壊れる前の時点から、調査用の分岐を作る（本番に触らない）。

```bash
npx neonctl branches create --project-id <project-id> \
  --name incident-$(date -u +%Y%m%d-%H%M) \
  --parent "main@2026-09-28T09:00:00Z"   # 壊れる前の UTC 時刻【要確認: 時刻指定の構文は neonctl branches create --help】
npx neonctl connection-string incident-YYYYMMDD-HHMM --project-id <project-id> --database-name vouch
```

その分岐に psql でつなぎ、壊れた行を本番と突き合わせる。**部分的な修復**（壊れた
表・行だけ）は、この分岐から `pg_dump -t <table> --data-only` で取り出し、本番へ
トランザクションで戻す。L1 台帳（`x402_l1_purchases` 等）は金の記録なので、戻す前に
§1 で支出を止め、オンチェーンの tx と行を 1 件ずつ照合する。

**全体を巻き戻す**（最後の手段。指定時刻より後の書き込みが全部消える）:

```bash
npx neonctl branches restore main "^self@2026-09-28T09:00:00Z" \
  --project-id <project-id> --preserve-under-name main_before_restore_$(date -u +%Y%m%d)
```

`--preserve-under-name` で巻き戻し前の状態を別名の分岐に残す（後から、失った行を拾える）。
巻き戻しの前後で §1 の停止・再開を挟む。巻き戻しの間は接続が切れる。

- **巻き戻せる期間（history retention）**: **7日**（2026-12-08 に Neon コンソールの
  Project settings → History window で確認。スライダーは 0h〜7d の最大値 7d）。
  事故に気づくのが7日より遅ければ、この手段は無い。
- **復元の練習（2026-12-08 実施）**: Neon コンソール → Create child branch →
  「Branch data and schema from a past point in time」で 2026-12-07 12:00 JST の分岐
  `restore-drill-1208`（Auto-delete: 1 day）を作った。押してから使えるまで **1分未満**
  （03:59:21Z に開始、接続情報の画面が数秒で出た）。SQL Editor（database=vouch）で照合:
  api_keys 24・waitlist_entries 1 は本番のその時点の値と一致し、12/07 より後に作った
  client_referer_daily は分岐に無い（本番には4行）。時点どおりに戻ることを確かめた。
  **確かめていないこと**: Vercel の `DATABASE_URL` を分岐に向けて再デプロイする段（本番を
  止めるため練習しない）。その段を含む RTO の見込みは 10〜15 分（再デプロイ 4分の実測
  12/08 を足した見込み）。
  確認先: Neon コンソールの Project settings（または `npx neonctl projects get <project-id>`
  の history retention の値）。
- 巻き戻しで `DATABASE_URL` の接続先が変わるか【要確認】。変わったら Vercel env を
  差し替えて再デプロイする。
- pg テストは `*.neon.tech` を拒否する（`tests/helpers/pg-test-guard.ts`）。調査用の
  分岐にテストを向けない（テストは TRUNCATE から始まる）。

---

## 7. 署名鍵・秘密の一覧と、漏えい時の退避（2026-09-28 監査）

値はここに書かない。置き場は Vercel env（本番）か、持ち主の端末のシェルだけ。
「Vercel」列が × のものはアプリが読まない（手元のスクリプト専用）ので、Vercel に置かない。

### 7.1 資金を動かす鍵（漏れたら最優先）

| env 名 | チェーン | 用途（読む場所） | Vercel |
|---|---|---|---|
| `OBSERVATORY_WALLET_PRIVATE_KEY` | Base (eip155:8453)・Arc (eip155:5042)・Celo (eip155:42220)・Arbitrum One (eip155:42161)・Avalanche C-Chain (eip155:43114)・Tempo (MPP) の**同じ EOA** | L1 実購入（`src/lib/observatory/l1-runner.ts`・`mpp-payer.ts`） | ○ |
| `OBSERVATORY_SOLANA_SECRET_KEY` | Solana | L1 実購入（`l1-runner.ts` の `loadSolanaKeypair`） | ○ |
| `OBSERVATORY_XRPL_SEED` | XRPL (xrpl:0) | L1 実購入・RLUSD（`src/lib/observatory/xrpl402-payer.ts`） | ○ |
| `REGISTRY_OPERATOR_PRIVATE_KEY` | Base | ERC-8004 Validation Registry への書き込み（`src/lib/chain/registry-hook.ts`）。購入用とは別鍵 | ○ |
| `TOKYO_OPERATOR_PRIVATE_KEY` | Sepolia（テストネット） | /tokyo の審査ボタン W_op（`src/app/api/tokyo/_lib/env.ts`） | ○ |
| `VOUCH_PAYER_PRIVATE_KEY`（または `VET402_WALLET_FILE` が指す財布のファイル） / `VOUCH_SOLANA_PAYER_SECRET_KEY` | EVM / Solana | MCP `pay_if_trusted`・SDK `payOrRefuse` の支払い側（利用者の端末） | × |
| `RWA_ANCHOR_KEY` / `PAYER_PRIVATE_KEY` | Robinhood Chain (4663 / 46630) | `/rwa` のアンカー 1 回・手動支払い 1 回（`packages/rwa/scripts/`） | × |
| `DEMO_PAYER_PRIVATE_KEY` | EVM | `examples/ethonline-2026-demo` | × |
| `TOKYO_W_PAY_PRIVATE_KEY` / `TOKYO_K_ATST_PRIVATE_KEY` / `W_ENS_PRIVATE_KEY`（名前は `TOKYO_SELLER_OWNER_KEY_ENV` で差し替え可） | Sepolia | `examples/tokyo-2026-demo` | × |

`src/lib/chain/solana-attest.ts`（`SOLANA_ATTEST_ENABLED`）は鍵を env から読まず、
呼び手から Keypair を受け取る。2026-09-28 時点で呼び手は無い（配線したら表に足す）。

**退避の手順（上の表の ○ の鍵）**

1. §1 で支出を止める（Base・Arc・Celo・Arbitrum・Avalanche・Tempo・Solana・XRPL の L1 は同じ停止で全部止まる）。
   Registry 書き込みは Vercel env `REGISTRY_WRITES_ENABLED=false` → 再デプロイ。
   Tokyo ボタンは DB の `runtime_flags.tokyo_button_halt` を立てる。
2. 新しい鍵を**持ち主の端末で**作る（エージェントに作らせない・値をチャットや
   ログに出さない）。EVM は `cast wallet new`、Solana は `solana-keygen new`、
   XRPL は新しい family seed。
3. 旧アドレスの残高を新アドレスへ移す。EVM の EOA は Base・Arc・Celo・Arbitrum・Avalanche・Tempo で**同じ
   アドレス**なので、各チェーンの USDC / USDC.e / ガス（Arc はガスも USDC。Celo と Arbitrum と Avalanche は
   購入にガスが要らないので CELO / ETH / AVAX を置いていない。移すときはガスを先に用意する）を移す。XRPL は RLUSD を移し、新アカウントに RLUSD のトラストラインを張る
   （`scripts/xrpl-trustline.ts`）。旧アカウントの準備金は `AccountDelete` まで戻らない。
4. Vercel env を差し替え（Production・Sensitive）→ 再デプロイ →
   `api/health?deep=1` で payer 残高が新アドレスの値を指すことを確かめる。
5. 旧アドレスを前提にした設定（`OBSERVATORY_TEST_WALLETS`、自社 payTo の除外リスト、
   台帳の `payer` 列を見る集計）を grep し、新アドレスを足す。
6. §1 の再開。1 件目の署名が新アドレスから出たことを台帳の `payer` で実測する。

### 7.2 資金を直接は動かさない秘密

| env 名 | 漏れたら何ができるか | 差し替えの注意 |
|---|---|---|
| `ADMIN_SECRET` | 支出停止の解除・管理 API | 差し替え → 再デプロイ。管理リポ launchd 側の控えも更新 |
| `CRON_SECRET` | cron の手動起動（L1 購入 cron を含む） | 同上。Vercel cron は env から自動で読む |
| `API_KEY_PEPPER` | API キーのハッシュの鍵・webhook 秘密の KEK（`WEBHOOK_SECRET_KEK` 未設定時）・通知メールの配信停止トークンの鍵 | **差し替えると既存の API キーと配信停止リンクが全部無効**。先に `WEBHOOK_SECRET_KEK` / `_PREVIOUS` で webhook 秘密を包み直す |
| `WEBHOOK_SECRET_KEK` / `WEBHOOK_SECRET_KEK_PREVIOUS` | 保存済み webhook 署名秘密の復号 | 新 KEK を `WEBHOOK_SECRET_KEK`、旧を `_PREVIOUS` に置いて再封 → 旧を消す |
| `DASHBOARD_SESSION_SECRET` | ダッシュボードのセッション偽造 | 差し替えると全員ログアウト |
| `RESEND_API_KEY` | vet402 名義のメール送信 | Resend で失効 → 再発行 |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | 課金操作・webhook 偽造 | Stripe ダッシュボードで roll |
| `GRAPH_API_KEY` / `ALCHEMY_API_KEY` / `BLOCKSCOUT_API_KEY` | 従量課金の消費 | 各サービスで失効 → 再発行 |
| `DATABASE_URL` | 台帳の読み書き全部 | Neon でロールのパスワードを reset → Vercel env 差し替え → 再デプロイ |

---

## 8. 公開面と API の復旧目標（2026-11-16）

| 対象 | 目標 |
|---|---|
| 公開ページ（HTML） | 30 分以内に正常表示へ |
| 公開 API | 60 分以内に正常応答へ |

**ロールバック**: 手順と挙動は §5（CLI・ダッシュボードの **Deployments → Instant Rollback** のどちらでもよい）。
確認: `curl -sS -o /dev/null -w '%{http_code}\n' https://vet402.com/api/health` が `200`。

**障害告知**: §10 の経路（/status の「Incidents and recoveries」）。

---

## 9. データベースを戻す

**Neon の point-in-time restore（オーナーが Neon 画面と psql で実行する）**

1. Neon コンソール → 対象プロジェクト → **Branches** → **Restore**（または past point からブランチを作成）
2. 戻したい時刻（UTC）を選び、復元用ブランチを作成する（本番ブランチは触らない）
3. 新ブランチの **Connection string**（`DATABASE_URL`）を Vercel の本番 env に一時的に差し替え → 再デプロイ（または Neon で本番ブランチをスワップする運用なら、その手順に従う）
4. 確認: `curl -sS -o /dev/null -w '%{http_code}\n' https://vet402.com/api/health` が `200`
5. 障害原因を切り分けたあと、接続先を元のブランチ／URL に戻す。復元用ブランチは保持期間のあと削除する

**注意**: 接続先の差し替えはオーナー作業。走行中のデプロイと cron が同時に古い DB に書き込まないよう、必要なら §1 の支出停止と併用する。

---

## 10. 障害の告知（2026-12-08 監査 F）

**経路は 1 つ**: `src/lib/health/incident-notices.ts` の `INCIDENT_NOTICES` に 1 件足し、main へ入れる
（デプロイは push）。https://vet402.com/status の section 2「Incidents and recoveries」に出る。
外部の status サービスは使わない（新しい契約をしない）。/status の 30 日の行（health_snapshots）は
機械が書く「いつ赤かったか」、告知は人が書く「何が使えなかったか・直ったか・何をすればよいか」。

**告知する線**（どれか 1 つ）:

- `/api/health` の error（HTTP 503）が 5 分以上続いた
- degraded（`{"status":"warn"}`・HTTP 200）が 30 分以上続いた
- 判定の API（`/api/v1/resources/{id}/decision` 等）や支払いの面が、利用者から見て使えなかった
- §5 のロールバック・§9 の DB の戻しをした

短い赤（5 分未満の error・30 分未満の degraded）は告知しない。行に残るので足りる。

**書き方**（英語・主語は vet402・we は使わない。試験 `tests/status-incident-notices.test.ts` が形を確かめる）:

1. 気づいたら 15 分以内に `state: "investigating"` で 1 件（`resolvedAt: null`）。何が使えないかと、呼び手が何をすればよいか（再試行・待つ）を 1〜2 文。
2. 原因が分かったら `identified`、直して様子を見ている間は `monitoring` を `updates` の末尾に足す（古い順）。
3. 戻ったら `resolved` を足し、`resolvedAt` に復旧時刻（ISO UTC）を入れる。最後の状態と `resolvedAt` が食い違うと試験が落ちる。
4. 復旧から 90 日で頁から自然に消える（一覧からは消さない）。
5. 原因の 3 行は §4 の issue コメントに書く。告知に内部の原因（鍵名・上流の社名・アドレス）は書かない。

**限界**: 告知はデプロイで出るので、Vercel そのもの（ビルドか配信）が止まっているときは出せない。
そのときは X（x.com/vet402_com・サイトのフッターと同じ）で知らせる（文面は担当が用意し、投稿はオーナーが行う）。

---

## 11. 記録: 2026-12-08 07:05 JST の health 失敗（原因特定済み・障害ではない）

**症状**: Mac の毎時監視 `~/Takeshi_Automation/scripts/uptime_hourly.py` が 07:05 JST に
`vet402.com/api/health` を fail と記録（`state/uptime_hourly.json`:
`HTTP 200 だが本文に ['"status":"ok"'] が無い`）。06:05 と 08:05 は ok。同じ時刻の
`uptime-cron`（毎時 0 分・30 分）は health ok で、その節は /sellers の初バイト超過の通知だった。

**原因**（一次データ 2 つが一致）:

1. `health_snapshots`（本番 DB・読み取り専用）: 2026-12-07 22:05:11Z `degraded`・3815ms・
   `scoring=degraded fresh: wallet_metrics_unavailable(deadline:wallet_metrics)`。22:05:16Z も同じ（cached）。
   22:08:08Z に ok へ戻る。22:16:47Z と 22:19:29Z にも degraded が 1 回ずつ（同じ wallet_metrics・payee 側）。
2. Vercel のログ（`vercel logs --scope gokaku -p agent-trust -e production --since 2026-12-07T22:00:00Z --until 2026-12-07T22:10:00Z`）:
   - 22:05:08Z `log-scan-failover: primary refused eth_getLogs … code=-32011 "request limit reached"`（主 RPC の枠切れ・次の読み先へ切替）
   - 22:05:11Z `score_signal_degraded: wallet_metrics: deadline_exceeded:wallet_metrics:3500ms` → `scoring_probe degraded`
   - 22:05:16Z `wallet_metrics_alchemy: alchemy_timeout` と `wallet_metrics_unavailable …: blockscout_http_403`

つまり、scoring の probe が使うウォレットの履歴の読み（Alchemy が時間切れ、代わりの Blockscout が 403）が
3.5 秒の予算を超え、probe が degraded になった。`/api/health` は設計どおり **HTTP 200 `{"status":"warn"}`** を返した
（2026-12-01 の liveness.ts の写像: degraded は warn・HTTP 503 は error だけ）。監視側は本文に `"status":"ok"` が
あることだけを合格にしていたので、warn を fail と数えた。**利用者から見た停止は無い**（HTTP は 200、3 分で ok）。

**直すもの**:

- 監視側（`uptime_hourly.py`・執行部のリポ）: `"status":"warn"` を fail ではなく「劣化」として分けて記録する。
  HTTP 503 か `"status":"error"` だけを fail にする（/status の section 5 の定義と同じ）。
- 原因を残す計器は既にある: `health_snapshots.detail`（どの probe・どの読み・なぜ）と Vercel のログ。
  ただし Vercel のログは保持が短いので、degraded/error を見たら**その日のうちに**上の 2 つを読む。
  `health_snapshots` は DB に残るので、ログが消えた後も「どの読みが死んだか」までは辿れる。

## 12. MPP の先払いを返金するとき（2026-12-23）

`mpp_unused_prepaid` の行は、判定を返せなかった先払い（鍵なし超過の MPP と GET /api/v1/paid/check の MPP push）。着金が期限内で返金前の行が残っているときだけ、同じ支払いで判定を1回受け取れる（その時に行は消える）。`payment_landed_late` の行は、同じ取引が再び期限内になることはないので判定には交換できない。`transfer_checked_mismatch` の行（額は足りたが、支払い条件どおりの額の指示が無い取引。額は実際に受け取った値）も、判定には交換できない。行を押さえてから返金する。
返金と判定の両方を渡さないために、**送金の前に**行を押さえる。順番を変えない。

1. 押さえる。**1 行返った時だけ**先へ進む。0 行なら送金しない（判定に使われて行が消えたか、もう返金の手続きに入っている）。

   ```sql
   UPDATE mpp_unused_prepaid SET refunded_at = now()
   WHERE signature = '<取引の署名>' AND refunded_at IS NULL AND refund_tx IS NULL
   RETURNING signature, payer, amount_atomic, reason;
   ```

2. 0 行だった時は、`x402_overage_payments` の `tx` に同じ署名があるかを見る。あれば判定を返した支払いなので、返金の対象ではない。
3. `payer` へ `amount_atomic` を送る（送金はオーナーだけが行う）。`payer` が `unknown` か空の行は、コードが送り主を読めなかった支払い。
   本人からの連絡と、`signature` の取引をチェーンで開いて読んだ USDC の送り主が合うのを確かめてから扱う。合わなければ送らない。
4. 送った取引を `refund_tx` に書く。`refunded_at` を NULL に戻してよいのは、`refund_tx` が空で、返金の送金が無いことを
   チェーン（送る側の財布の履歴）で確かめた時だけ。分からなければ戻さない（戻すと、返金した支払いで判定も出る）。
