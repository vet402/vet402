# vet402 公開 SLO 案（下書き）

**状態:** 社内のみ。頁・OpenAPI・llms.txt には載せない。  
**前提:** 2026-12-01 マージの #324（`livenessHttpStatus`・`/status` キャッシュ・MCP）以降の実装と計測。  
**コード変更:** なし（本ファイルだけ）。

---

## 1. 何を約束するか（3 本柱）

| 柱 | 向き | 公開の計器（案） |
| --- | --- | --- |
| **可用性** | 判定 API と死活が「答える」割合 | `GET /api/health` の HTTP 結果と `/status` の `health_snapshots` 集計 |
| **判定の応答時間 p95** | キーレス判定が遅すぎない | `GET /api/v1/check`（および同一決定を返す `decision`）のハンドラ内時間 |
| **データの鮮度** | 台帳・索引がチェーンから遅れすぎない | `/status` §2 の settlements index と（別系統として）観測所の C1/C2 |

各柱は「保証」ではなく、**既に公開している state か、これから載せる計測ファイルから読む**形にする（`common.md` の公開英文の決まり）。

---

## 2. いまの作り（#324 後）

### 2.1 `GET /api/health`（浅い経路）

- 両方の probe（scoring・payee）を並行実行し、悪い方を採用（`src/lib/health/liveness.ts`）。
- **HTTP:** `error` のみ **503**。`ok` と `degraded` は **200**（2026-12-01 より前は `degraded` も 503 だった）。
- **JSON 本文（匿名）:** `ok` / `warn`（`degraded` の対応）/ `error` のみ。詳細は載せない。
- **内部の `health_snapshots`:** 語語彙は従来どおり `ok` | `degraded` | `error`。`detail` / `latency_ms` / `instance` を任意で保存（最大 5 分に 1 行、status 変化時は即時）。

参照: `src/app/api/health/route.ts`, `src/lib/health/snapshot.ts`, `tests/health-liveness-status.test.ts`.

### 2.2 `/status`

- データ源は **`health_snapshots` のみ**（cron は書かない。`/api/health` 呼び出しがサンプルになる）。
- 直近 7 日・30 日を UTC 日単位で集計。欠測日は「ok ではない」と明記。
- **現在**は最終行が 45 分超古いと `stale`（`STATUS_STALE_AFTER_MS`）。
- §2 はチェーン別の settlements index 鮮度（鮮度は **status の ok/degraded を変えない**）。
- §4（公開）: degraded → HTTP 200・本文 `warn`、error → 503。

参照: `src/app/status/page.tsx`, `docs/handoffs/changes/2026-12-01-health.md`.

---

## 3. 柱 A: 可用性（案）

### 3.1 定義（2 層を分けて公開する）

| 層 | 意味 | 成功の定義（案） |
| --- | --- | --- |
| **HTTP 死活** | 合成監視が「落ちている」と見なすか | 応答が **HTTP 200 または 429**（レート制限は可用性低下だが 503 とは別扱いにするかは要確認）。**503 は失敗**。 |
| **Probe の健全性** | 判定に使う入力が揃っているか | `health_snapshots.status = ok`。`degraded` は **警告**（#324 後も `/status` に残る）。`error` は **障害**。 |

#324 の意図: 上流が遅いだけの `degraded` で HTTP 503 にしない。SLO 文面でも **「HTTP が 200 でも warn のときがある」** と書く。

### 3.2 実測（公開 curl・2026-12-01 20:24 JST 頃・東京から）

```text
curl -sS -w "%{http_code} %{time_total}\n" https://vet402.com/api/health
→ 5 回: 200 0.28–1.27 s（1 回目のみ ~1.27 s、以降 ~0.28 s）
本文: {"status":"ok"}
```

### 3.3 実測（公開 `/status`・2026-12-01 11:25 UTC 時点の頁）

- **直近 7 日:** 960 サンプル中 **degraded 48（5.0%）**、**error 2**。
- **HTTP 死活だけ数えると:** \((960 - 2) / 960 = 99.79\%\)（7 日間、サンプル加重）。
- **Probe が ok のみ成功とするなら:** \((960 - 48 - 2) / 960 = 94.79\%\)（同じ窓）。

30 日分の合算は頁の日次表から同様に集計可能（本下書き時点では 7 日行のみを根拠にした）。

### 3.4 提案する目標値

| 指標 | 提案目標 | 根拠 |
| --- | --- | --- |
| 月次 **HTTP 非 503 率**（`/api/health`） | **≥ 99.9%** | `src/lib/scoring/l0-accuracy.ts` の `decision_availability_monthly_pct` 目標と一致。現状 7 日実測 99.79% でわずかに下。 |
| 月次 **error サンプル率**（snapshots） | **< 0.5%** | 直近 7 日 0.21%。余裕を見て上限案。 |
| **degraded 率** | 目標は置かず、**`/status` にそのまま掲示** | 入力遅延は構造的（半時間毎の自前監視が memo を踏み抜く）。改善 KRI として 7 日 degraded 率を追う。 |

### 3.5 公開英文の一文（案・we / em dash / semicolon なし）

> vet402 publishes monthly uptime for `GET /api/health` as the share of responses that are not HTTP 503, measured from the same samples shown on `/status`. A response may be HTTP 200 with body `warn` when an input was slow, and that case is not counted as HTTP down but appears as `degraded` in the status history.

---

## 4. 柱 B: 判定の応答時間 p95（案）

### 4.1 スコープ

- **キーレス判定:** `GET /api/v1/check?url=`（SDK・SpendGuard が使うのと同じ決定本体）。
- **計測の中身:** ハンドラ内の DB 決定時間（presign 計測と同じ **Server-Timing `db_decide`**）を第一指標とする。ネットワーク込みの往復は別系列。

### 4.2 実測

| ソース | 日付 | p95 | 備考 |
| --- | --- | --- | --- |
| `public/data/presign-latency.json`・`distinct_sellers`・`decide_ms` | 2026-11-29 | **180.4 ms**（n=99） | 公開 JSON。`target_p95_decide_ms`: **300**。 |
| 同上・`server_ms` | 2026-11-29 | **283 ms** | 初回 distinct seller の handler 全体。 |
| 同上・`wall_ms` | 2026-11-29 | **625.5 ms** | クライアント往復（ネットワーク込み）。 |
| `curl` 10 回・`GET /api/v1/check?url=`（1gateway.dev） | 2026-12-01 JST | 温まり後 **~0.27 s**、初回 **~0.64 s** | 壁時計のみ。Server-Timing は本 curl では未取得。 |
| `src/lib/scoring/l0-accuracy.ts` | コード上の目標 | **200 ms**（`decision_p95_ms_cache_hit`） | `/api/v1/accuracy` の `slo.unmeasured` に入っており **未掲載**。 |

### 4.3 提案する目標値

| 指標 | 提案目標 | 根拠 |
| --- | --- | --- |
| **p95 `db_decide`（cache hit / coalesced 読み）** | **≤ 300 ms** | 公開 presign 系列ですでに 180.4 ms で達成。目標 300 は JSON に既存。 |
| **p95 handler `server_ms`（初回 distinct seller）** | **≤ 500 ms** | 実測 p95 283 ms。余裕を見た公開上限案。 |
| **p95 壁時計（単一リージョン外部監視）** | **掲載は任意、上限 800 ms 案** | 実測 wall p95 625 ms。リージョン依存が大きいので SLO 本文では handler 指標を主とする。 |

運用: 月 1 回 `presign-latency-probe` 相当の distinct seller 系列を更新し、頁は JSON から読む（既存の `/for/wallets` パターン）。`decision_p95_ms_cache_hit` は同じ系列を流用して `unmeasured` から外すのが自然。

### 4.4 公開英文の一文（案）

> vet402 publishes p95 decision time inside the API handler (`db_decide` from Server-Timing) for the first check of distinct sellers, updated from `public/data/presign-latency.json`. The draft target is 300 ms at p95 for that series.

---

## 5. 柱 C: データの鮮度（案）

### 5.1 定義（2 系統）

| 系統 | 何の鮮度か | いまの公開 |
| --- | --- | --- |
| **Settlements index** | チェーン上の新ブロックに対し、索引の checkpoint がどれだけ遅れているか | `/status` §2（分単位の behind） |
| **観測所 C1/C2** | アクティブ endpoint の L0/L1 再測定の遅れ | `GET /api/v1/accuracy` の `slo`（目標 100% / 36h・48h） |

鮮度 lag は **可用性の degraded/error とは独立**（頁が明記）。

### 5.2 実測

| ソース | 値（2026-12-01） |
| --- | --- |
| `/status` §2・Base | 索引最終保存 09:58 UTC、**89 min** behind newest block（頁表示 11:25 UTC 時点） |
| `/status` §2・複数 L2 | **112–113 min** behind（Arc, Celo, Arbitrum, BNB, Tempo など） |
| `GET /api/v1/accuracy`・`slo` | `c1_l0_within_36h_pct`: **3.2%**（目標 100%）、`c2_l1_within_48h_pct`: **1.9%**（目標 100%） |
| `l1_probe_error_rate_pct` | **0%**（7 日、目標 5% 以下） |

### 5.3 提案する目標値

| 指標 | 提案目標 | 根拠 |
| --- | --- | --- |
| **Base settlements index lag** | **≤ 4 h** behind tip（p95 of daily worst を月次評価） | 実測 ~1.5 h。インデクサ遅延と §1 status を混同しない。 |
| **C1 / C2（観測所）** | 既存目標 **100%** を維持しつつ、**達成できていないことは accuracy にそのまま出す** | 現状 3% 台。SLO を公開するなら「目標と実測の差」を隠さない。 |
| **L1 probe error rate** | **≤ 5%**（7 日） | コード目標どおり。実測 0%。 |

`health_snapshots` の `latency_ms` は probe 実行時間の記録であり、索引 lag そのものではない（混同注意）。

### 5.4 公開英文の一文（案）

> vet402 publishes settlements index lag by chain on `/status` as hours and minutes behind the newest block. Observatory freshness rates for L0 and L1 probes appear in `GET /api/v1/accuracy` under `slo`.

---

## 6. 公開に載せる前のギャップ

1. **`decision_p95_ms_cache_hit` と `decision_availability_monthly_pct`** は accuracy API に目標だけあり、実測は `unmeasured`（`l0-accuracy.ts` コメントどおり）。
2. **HTTP 可用性の月次集計**は `health_snapshots` から導出可能だが、頁には 7 日 degraded 率のみ。月次 HTTP 率の行を足すか、別 JSON にするか要設計。
3. **429 の扱い**（可用性成功に含めるか）を運用で固定する必要がある。
4. **多地域**の wall p95 は 1 リージョン curl だけでは足りない。

---

## 7. 関連ファイル（読み取りのみで本草案を作成）

- `src/lib/health/liveness.ts`, `src/lib/health/snapshot.ts`, `src/app/api/health/route.ts`, `src/app/status/page.tsx`
- `docs/handoffs/changes/2026-12-01-health.md`
- `public/data/presign-latency.json`, `src/lib/scoring/l0-accuracy.ts`
- 公開実測: `https://vet402.com/api/health`, `https://vet402.com/status`, `https://vet402.com/api/v1/accuracy`

---

## 8. 改訂履歴

| 日付 | 内容 |
| --- | --- |
| 2026-12-02 | 初版（q05_slo worktree、コード変更なし） |