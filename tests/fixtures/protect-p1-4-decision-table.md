# P1-4 find / discovery / funnel 決定表

出典は P1-3 と同じ正典 `spec_v2.2.md`（リポジトリ外。P1-3 決定表と同じ参照）の §3.1(c)・§3.3(b) S4・§3.4(b)(c) の該当文のみ。実装コードは読んでいない。

## 最も怪しい前提の確認

前提: 「決定表 I03 が正解であり、`call_standard_x402` の本文は `pay_original: false` のままである。」

確認: 表 I03・不変条件試験・`funnelOnlySafePayPlanBody` は、両フラグ on のとき `call_standard_x402` でも本文を `pay_original: false` にし、標準の x402 手順を外していた。`next_action` は標準支払いを指すのに本文は払うな、と割れる（p14_grok_next 中1）。I03 を `pay_original: true`・標準手順・本文 `sdk_call: null` に直す。`abort` は従来どおり `pay_original: false`・`sdk_call: null`。

## 仕様引用（節ごと）

### §3.1(c)（P1-3 公開契約・find 順位）

- 「`qualified` な seller に対し、find / check の順位の第2キーを `protect_adjusted_lower_bound` とする（第1キーは既存の適合度または Wilson 下限）。」
- 「`PROTECT_RANKING_BLEND_ENABLED` の既定は `true`。」→ **SPEC_GAP G1**: 実装は意図的に既定 `false`（blend off 時は新フィルタを 400 で拒否）。

### §3.3(b) S4（P1-3 決定表 R06 と同じ出典 spec_v2.2.md L401）

- 「`WARN` + Protect 未登録」→ `select_alternative`（**`protect_supported: true` 優先**）。未登録を検索から除外する条件ではない。

### §3.4(b)（`capability-tags.ts` 先頭コメント・openapi find 説明と一致）

- `protect_supported=true` は署名付き Protect registry と listing の host・pay_to の両一致で絞り込む。
- `capability_tags` は制御語彙（最大5）での絞り込み。未知タグは `invalid_capability_tag`。
- blend フラグ off のとき、上記パラメータの**実効フィルタ**は受け付けない（400 `protect_ranking_blend_disabled`）。

### §3.4(c)（agent card・`trust-layer-p1-4-p14rq` low4）

- 全 funnel フラグ off: version `2026-12-12`、skills は `find` / `check` / `safe_pay_plan`（Protect 支払い文言なし）。
- funnel on: version `2026-12-18`、`safe_pay_plan` は Protect 経路を述べる。`agent_trust_profile` は `AGENT_TRUST_PROFILE_ENABLED` のときだけ追加。

## 入力の軸

| 軸 | 値 |
|---|---|
| `VET402_PROTECT_PAY_FUNNEL_ENABLED` | on / off |
| `SAFE_PAY_PLAN_PROTECT_ENABLED` | on / off |
| `PROTECT_RANKING_BLEND_ENABLED` | on / off（**既定 off = G1**） |
| find / MCP `protect_supported` | 無 / false / true |
| `capability_tags` | 無 / 空 / 有効 / 未知 |
| 判定（check / plan） | ALLOW / WARN / BLOCK / カタログ外 |
| Protect 登録 | 有 / 無 |
| タグ表 DB | 有 / 無 |

## 決定表（find / discovery / 応答）

| 行 | 入力（要約） | find 順位 | find 絞り込み | find 応答フィールド | check/plan next_action | 代替 find mcp_args | agent card | 根拠 |
|---|---|---|---|---|---|---|---|---|
| D01 | 3フラグすべて off、plain find | Wilson のみ | 無 | レガシー（protect 欄無し） | legacy 文字列 / plan に next_action 無し | N/A | §3.4(c) off 形 | G1・§3.4(c) |
| D02 | blend off、`protect_supported=true` | N/A | N/A | 400 `protect_ranking_blend_disabled` | N/A | MCP も同 reason | 変更無し | §3.4(b)・G1 |
| D03 | blend off、非空 `capability_tags`（正/未知問わず） | N/A | N/A | 400 `protect_ranking_blend_disabled`（**タグ検証より先**） | N/A | 同上 | 変更無し | §3.4(b)・p14_r_s 低7 |
| D04 | blend on、plain find（フィルタ無し） | SQL 母集団を **FIND_DISCOVERY_FILTER_POOL_SIZE（100）** に広げてから fit → **protect_adjusted_lower_bound** → protect_supported タイブレーク → Wilson | 無 | P1-4 欄を付与。タグ表が有れば `capability_tags` に登録タグ。タグ表が無ければ 503 にせず `capability_tags` は null と理由（偽の `[]` は返さない） | funnel 両方 on なら構造化 | `{ query }` のみ（**protect_supported を付けない**） | funnel に応じる | §3.1(c)・S4・p14_r_s 中3/中4・p14_grok_next 高1・中4 |
| D05 | blend on、`protect_supported=true` のみ | 同 D04 | registry host+pay_to 一致のみ | 200。タグ表が有れば登録タグ。タグ表が無くても 503 にせず `capability_tags` は null と理由 | N/A | フィルタ時のみ true | N/A | §3.4(b)・p14_r_s 中5・p14_grok_next 高1 |
| D06 | blend on、`capability_tags` 有効、タグ表無し | N/A | N/A | 503 `capability_tags_unavailable` | N/A | 同左 | N/A | §3.4(b) |
| D07 | blend on、フィルタ有り、タグ表有り | D04 と同順位 | tags ∧ 任意で protect_supported | 200 + capability_tags 列 | N/A | フィルタ入力を反映 | N/A | §3.4(b) |
| D08 | funnel 両方 on、plan BLOCK | N/A | N/A | N/A | `abort` / `score_blocked`、next.sdk_call null | N/A | funnel on 形 | §3.3 S5 |
| D09 | funnel 両方 on、plan カタログ外 | N/A | N/A | N/A | `abort` / `not_in_catalog` | N/A | N/A | P1-3 R02 |
| D10 | funnel 両方 on、plan `abort` 系すべて | N/A | N/A | **本文 sdk_call null、pay_original false** | next と一致 | N/A | N/A | p14_r_s 高1・不変条件 |
| D11 | funnel 両方 on、plan `call_sdk_protect_pay` | N/A | N/A | 本文 `sdk_call: "protect_pay"`、pay_original false | next と一致 | N/A | N/A | 仕様どおり単一指示 |
| D12 | funnel 両方 on、WARN 未登録 | N/A | N/A | N/A | check `select_alternative` | mcp_args は **query のみ**（登録者優先は find 順位） | N/A | §3.3 S4・p14_r_s 中4 |
| D13 | blend on、funnel off only | find は D04 | 同左 | 同左 | check/plan **legacy**（main 同等） | query のみ | off card | trust-layer-active |
| D14 | funnel on、blend off | find は D01 | D02/D03 拒否 | レガシー | 構造化 next_action | protect_supported を付けない | safe_pay_plan 非 Protect 文言 | G1 |
| D15 | funnel 両方 on、check の金額解決が throw、verified `$9` | N/A | N/A | N/A | 検証済み額へ戻し S6 `above_lite_max`。`call_sdk_protect_pay` にしない | N/A | N/A | p14_grok_next 中（check 金額） |
| D16 | funnel 両方 on、check の金額解決が throw、検証済み額なし | N/A | N/A | N/A | Protect 支払いを勧めない（`call_sdk_protect_pay` にしない） | N/A | N/A | p14_grok_next 中（check 金額） |
| D17 | funnel 両方 on、plan `call_standard_x402` | N/A | N/A | **本文 pay_original true、標準の x402 手順を残す、sdk_call null** | next と一致 | N/A | N/A | p14_grok_next 中1 |
| D18 | funnel 両方 on、check の金額解決が null、verified `$9` | N/A | N/A | N/A | throw と同じく検証済み額へ戻し S6 `above_lite_max`。`call_sdk_protect_pay` にしない | N/A | N/A | p14_grok_next 中2 |
| D19 | funnel 両方 on、check の金額解決が null、検証済み額なし | N/A | N/A | N/A | Protect 支払いを勧めない（`call_sdk_protect_pay` にしない） | N/A | N/A | p14_grok_next 中2 |
| D20 | funnel 両方 on、`loadProtectRegistryForSellers` が throw | N/A | N/A | N/A | check は ALLOW/WARN/BLOCK を返す。未登録として続行し `call_sdk_protect_pay` にしない。503 にしない | N/A | N/A | p14_grok_next 中3 |
| D20_SEC3D | D20+§3.3(d): registry unavailable・ALLOW・金額既知 | N/A | N/A | N/A | safe_pay_plan は中止しない。`call_standard_x402`・pay_original true・reason_code bridge_unavailable・retryable・30s。seller_not_registered にしない。check は protect_registration unavailable | N/A | N/A | p14_r_y high1 D20+§3.3(d) |

## safe_pay_plan / check 本文と next_action（不変条件）

| 行 | next_action.action_kind | 本文 pay_original | 本文 sdk_call |
|---|---|---|---|
| I01 | `abort` | false | null |
| I02 | `select_alternative` | false | null |
| I03 | `call_standard_x402` | true | null |
| I04 | `call_mcp_tool` | false | null |
| I05 | `call_sdk_protect_pay` | false | `"protect_pay"` |

## SPEC_GAP 一覧

| ID | 仕様に無いこと | 選んだ値 | 理由 |
|---|---|---|---|
| G1 | `PROTECT_RANKING_BLEND_ENABLED` 既定 true | 既定 **false**。off 時は D02/D03 | 既存 find/check/支払いを動かさない。コードは変えない（依頼どおり） |
| G2 | blend on でタグ表が無いとき capability_tags 列 | 読めないときは `capability_tags` を null と理由。偽の `[]` は返さない。503 は **tags フィルタ時だけ** | プレーン find と protect_supported のみで 503 にしない（p14_r_s 中5・p14_grok_next 高1） |
| G3 | S4 の「優先」の MCP 表現 | find 順位の protect_supported タイブレーク。mcp_args に `protect_supported` を付けない | 未登録を検索から落とさない（p14_r_s 中4） |
| G4 | blend off かつ未知タグ | D03: blend 拒否を先に返す | 文書どおり off は `invalid_query` 系（低7） |
| G5 | plain find（blend on）の P1-4 欄 | D04: フィルタ無しでも欄を付与 | §3.1(c) の順位を常に掛ける（p14_r_s 中3） |
| G6 | blend on の find で SQL `LIMIT` の外側にいる売り手 | 母集団は 100 まで広げる。LIMIT の外は順位で拾えない | Wilson 順の SQL 上限より下は、protect_adjusted_lower_bound が高くても結果に出ない（p14_grok_next 中4 の残り） |

## p14_r_s 指摘との対応

| 指摘 | 行 |
|---|---|
| 高1 中止なのに protect_pay | D10・I01 |
| 中2 既定 off | G1（コード据え置き） |
| 中3 plain find に順位無し | D04・G5 |
| 中4 代替検索が登録者のみ | D12・G3 |
| 中5 protect_supported のみで 503 | D05・G2 |
| 中6 agent card | D01・§3.4(c) |
| 低7 off で invalid_tag が先 | D03・G4 |

## p14_grok_next 指摘との対応

| 指摘 | 行 |
|---|---|
| 高1 ブレンド on の find が付与タグを空配列で返す | D04・D05・G2 |
| 中 ブレンド既定 off | G1（コード据え置き） |
| 中 check が金額解決の例外を価格不明に落とす | D15・D16 |
| 中1 標準支払いなのに本文の手順が消える | D17・I03 |
| 中2 金額解決が null だと検証済み額へ戻らない | D18・D19 |
| 中3 登録照合の例外が check ごと落ちる | D20 |
| 中4 ブレンド順位の母集団が Wilson の SQL 上限の内側だけ | D04・G6 |
| 低 OpenAPI の出る条件 | D04 |
| 低 カード試験の slice | D01 |