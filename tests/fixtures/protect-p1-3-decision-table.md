# P1-3 `safe_pay_plan` Protect 決定表

出典は仕様 `spec_v2.2.md` の §3.3（355〜475行）だけ。本実装のコードは読んでいない。
この表は実装前の正とする。仕様に無い欄は `SPEC_GAP` と書き、選んだ値と理由を同じ行に書く。

## 最も怪しい前提の確認

前提: 「§3.3 だけを読めば、決済経路の全入力組み合わせが一意に決まる。」

確認結果: 成り立たない。§3.3(b) の6行（398〜403）は `ALLOW` / `WARN` / `BLOCK` と登録有無と経済性だけを書く。次は表に無い。

- 本体判定 `null`
- カタログ内 / 外
- 登録台帳が読めない（(d) 413 にエラー側の `bridge_unavailable` だけがある）
- 金額が不明、または未検証（(a)③ 361 は手数料欄だけ）
- `forceSingleOrder`（(a) 364 に「単発強制時のみ S6」とあるだけ）
- `sessionEconomicOk`（S6 の「ガス上振れ」403 に相当するが、入力名は無い）

§3.3(e) の `protect.reason_code` は8値（443〜452）。(d) の再試行一覧は7値（414）。この外側の入力に既存コードを当てると、売り手評価か支払い指示がずれる。だから表で先に固定する。

## 入力の軸

| 軸 | 値 |
|---|---|
| 本体判定 | `ALLOW` / `WARN` / `BLOCK` / `null` |
| 登録 | 有 / 無 / 台帳読めない |
| カタログ | 内 / 外 |
| 金額 | 既知 / 不明 / 未検証 |
| 額の帯 | `<0.5` / `0.5〜5` / `>5`（金額が既知のときだけ意味がある。不明と未検証では帯は無視する） |
| `forceSingleOrder` | true / false |
| `sessionEconomicOk` | true / false |

「金額 既知」は (a)①②（359〜360）で USD 額が取れた状態。「不明」は (a)③（361）で①②とも取れない状態。「未検証」は額の候補はあるが、当該計画の額として採用できない状態。未検証は仕様に語が無い。

ライブ 402 を金額源にするとき（(a)② 360）: まず使える行に絞る。使える行は USDC で、額が正の有限、`payTo` と `network` が揃う行。0 円・負・非有限・形の壊れた行は、一意性を数える前に捨てる。計画の `pay_to` と `network` が両方あるときは、両方一致する使える行だけを採用する。片方でも無いときは、手元のキーで絞った使える行を見る。採用候補は `payTo`・`network`・USD 額の組で数える。同じ組の重複行は1件として扱う。組が1つならその額を既知とする。使える行のうち、同じ `payTo`・`network` の正の額が2つ以上違えば一意でない（未検証）。同じ USD 額でも `payTo` か `network` が違う組が複数あれば一意でない。使える行が無く、一致する 0 円行だけがあるときは R24 の不正額とする。

額の帯の境界は (a)2（363〜365）。`0.50` と `5.00` は `0.5〜5` に入れる。呼び出し元の `amount_usd <= 0` は (a') 369 の MCP エラー `invalid_amount_usd` で拒否する。呼び出し額が `1e9` を超えるときも (a') の `invalid_amount_usd` とし、この表の R26 で支払いなしにする。`suggested_max_usd` とライブ 402 の既知額が 0 以下または非有限のときは、この表の R24 で支払いなしにする。

## 評価の順

上から見て、最初に当たった行だけを使う。

1. 本体判定 `BLOCK` → S5。カタログ・登録・金額・旗は見ない。
2. カタログ外 → 支払いなし。
3. 本体判定 `null` → 支払いなし。
4. 本体判定が `ALLOW` / `WARN` / `BLOCK` / `null` のいずれでもない → 支払いなし。S3 にしない。
5. 既知額が 0 以下または非有限、または呼び出し額が `1e9` 超 → 支払いなし。台帳もライブ 402 も、直接額が不正なら読まない。
6. 登録が台帳読めない → 支払いなし。未登録とは言わない。ライブ 402 は取りに行かない。
7. 登録無かつ `ALLOW` → S2。ライブ 402 は取りに行かない。
8. 登録無かつ `WARN` → S4。ライブ 402 は取りに行かない。
9. 登録有かつライブ 402 取得が throw → 支払いなし。`bridge_unavailable` にしない。
10. 登録有かつ金額が不明または未検証 → 支払いなし。
11. 登録有かつ金額既知 `>5` → S6 `above_lite_max`。
12. 登録有かつ金額既知 `<0.5` かつ `forceSingleOrder=true` → S6 `below_single_min`。
13. 登録有かつ金額既知かつ `sessionEconomicOk=false` → S6 `session_uneconomic`。
14. 残り（登録有、`ALLOW`/`WARN`、金額既知、経済性 OK、lite 上限内）→ S1 または S3。どの行にも当たらない入力は S3 にせず、支払いなしの専用行へ落とす。

## 選び方（仕様に無いときの規則）

- `score_blocked` と `E_SCORE_BLOCK` は本体判定 `BLOCK` のときだけ。
- 登録の有無が分からないときに `seller_not_registered` と言わない。
- `available=false` なら `sdk_call` を出さない。
- `protect.reason_code` と `next_action.reason_code` を同じ値にする。仕様 §3.3(e) の8値では足りない理由は、この表の SPEC_GAP の値を公開契約の一覧に足して使う。
- `retryable` は仕様 §3.3(d) 414 に従う。再試行可は `session_uneconomic` と `bridge_unavailable` だけ。一覧に無い `reason_code` は `retryable=false`。`live_quote_unavailable` は一覧に無いので `retryable=false`。
- 支払い指示は同時に1種類まで。`abort` と `select_alternative` は支払い指示に数えない。
- 金額が既知なら、`available=false` でも手数料を計算する。(a)③ は取得不能のときだけ `unknown_price` とする。

## 手数料の書き方

- 金額が不明または未検証: `fee_estimate_basis=unknown_price`、手数料 `null`。(a)③ 361。
- 金額既知かつ `<0.5` かつ Protect を session-batch で出す、または束ね提案をする: `session_batch_1usd_target`、手数料 `"0.010000"`。(a) 364。
- 金額既知かつそれ以外: `single_order_exact`、手数料は (c) 406〜407 の `batchFeeFor`。`available=false` でも同じ。
- `forceSingleOrder=true` かつ `<0.5`: 仕様は S6 とだけ書く。選んだ根拠は `single_order_exact`。理由は単発強制なので、束ねの参考手数料を正にしない。`SPEC_GAP`。

`retryable` は `available=false` のときの `E_PROTECT_UNAVAILABLE` 用。(d) 414。`available=true` の行は `n/a`。

## 決定表

列の意味は依頼どおり。根拠列は仕様の行番号と短い引用、または `SPEC_GAP`。

| 行 | 入力（まとめた範囲） | available | mode | protect.reason_code | protect_error_code | retryable | next_action.action_kind | next_action.reason_code | sdk_call | fee_estimate_basis | 手数料 | 根拠 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| R01 | 本体判定 `BLOCK`。登録 有/無/台帳読めない、カタログ 内/外、金額 既知/不明/未検証、額の帯すべて、`forceSingleOrder` 両方、`sessionEconomicOk` 両方のすべて | false | null | `score_blocked` | `E_SCORE_BLOCK` | false | `abort` | `score_blocked` | 無 | 金額既知なら `single_order_exact`（`<0.5` でも単発の式）。不明または未検証なら `unknown_price` | 既知なら `batchFeeFor`。不明または未検証なら null | 402: 「`BLOCK`（Protect 登録有無を問わない）」available false、`score_blocked`、`E_SCORE_BLOCK`、`abort`。414: `score_blocked` は再試行不可。手数料は (a)③ 361 と (c) 406〜407。`BLOCK` かつ金額既知の手数料根拠は `SPEC_GAP`。選んだ値は上記。理由は額が取れているのに `unknown_price` と書かないため |
| R02 | 本体判定 `ALLOW`/`WARN`/`null`、カタログ 外。登録・金額・帯・旗のすべて | false | null | `not_in_catalog` | null | false | `abort` | `not_in_catalog` | 無 | R01 と同じ金額規則 | R01 と同じ | `SPEC_GAP`。§3.3 にカタログ外の行が無い。(e) 443〜452 の8値にも無い。選んだ値: `not_in_catalog`、`abort`、再試行不可。理由: 未掲載を未登録や WARN や BLOCK と言わない。標準 x402 も出さない。一覧外なので (d) 414 のフェイルクローズで再試行不可 |
| R03 | 本体判定 `null`、カタログ 内。登録・金額・帯・旗のすべて | false | null | `recommendation_unavailable` | null | false | `abort` | `recommendation_unavailable` | 無 | R01 と同じ金額規則 | R01 と同じ | `SPEC_GAP`。S1〜S6 は判定が `ALLOW`/`WARN`/`BLOCK` の行だけ（398〜403）。選んだ値: `recommendation_unavailable`、`abort`。理由: 判定が無いことを WARN や未登録や BLOCK と言わない。支払い指示は出さない。`retryable` は (d) 414: `recommendation_unavailable` は一覧に無いので `false`（フェイルクローズ） |
| R04 | 本体判定 `ALLOW`/`WARN`、カタログ 内、登録 台帳読めない。金額・帯・旗のすべて | false | null | `bridge_unavailable` | null | true | `abort` | `bridge_unavailable` | 無 | R01 と同じ金額規則 | R01 と同じ | (d) 413: エラー側 `reason_code` に `bridge_unavailable`。(d) 414: 一時的障害として `retryable: true`。`protect.reason_code` にこの値を載せることは (e) 443〜452 に無く `SPEC_GAP`。選んだ値: `protect.reason_code` も `bridge_unavailable`。理由: 台帳が読めないことを未登録と言わない。`session_uneconomic` や `score_blocked` にもしない。`next_action` と食い違わせない。S2 の `call_standard_x402` は出さない |
| R05 | 本体判定 `ALLOW`、カタログ 内、登録 無。金額 既知/不明/未検証、帯・旗のすべて | false | null | `seller_not_registered` | null | false | `call_standard_x402` | `seller_not_registered` | 無 | 金額既知なら `single_order_exact`（`<0.5` でも単発の式。mode が null で session-batch も束ね提案も出さない）。不明または未検証は `unknown_price` | 既知なら `batchFeeFor`。不明または未検証は null | 399: 「`ALLOW` + Protect 未登録」available false、`seller_not_registered`、`call_standard_x402`（Protect 登録済代替を併記）。414: 再試行不可。S2 は金額を条件にしていないので、不明・未検証・帯・旗のすべてに同じ行を使う。金額不明時の手数料は 361。手数料根拠は 68行。`<0.5` でも session-batch を出さず束ねも提案しないので `single_order_exact` と `batchFeeFor` |
| R06 | 本体判定 `WARN`、カタログ 内、登録 無。金額・帯・旗のすべて | false | null | `warn_unprotected` | null | false | `select_alternative` | `warn_unprotected` | 無 | R05 と同じ | R05 と同じ | 401: 「`WARN` + Protect 未登録」available false、`warn_unprotected`、`select_alternative`（`protect_supported: true` 優先）。414: 再試行不可。S4 も金額を条件にしていない |
| R07 | 本体判定 `ALLOW`、カタログ 内、登録 有、金額 不明。帯は無視。旗のすべて | false | null | `amount_unknown` | null | false | `abort` | `amount_unknown` | 無 | `unknown_price` | null | 361: 取得不能なら手数料 null、`fee_estimate_basis: "unknown_price"`。available と reason と next_action は `SPEC_GAP`。選んだ値: available false、`amount_unknown`、`abort`、`sdk_call` 無。理由: 額が無いと (a)2 の3区分（363〜365）のどれにも入らず、S1 の経済性 OK も言えない。`below_single_min` や `session_uneconomic` や `score_blocked` にしない。`retryable` は (d) 414: `amount_unknown` は一覧に無いので `false` |
| R08 | 本体判定 `WARN`、カタログ 内、登録 有、金額 不明。帯は無視。旗のすべて | false | null | `amount_unknown` | null | false | `abort` | `amount_unknown` | 無 | `unknown_price` | null | R07 と同じ。S3 も経済性 OK が条件（400）。`retryable` は (d) 414 で一覧外のため `false` |
| R09 | 本体判定 `ALLOW`、カタログ 内、登録 有、金額 未検証。帯は無視。旗のすべて | false | null | `amount_unverified` | null | false | `abort` | `amount_unverified` | 無 | `unknown_price` | null | `SPEC_GAP`。仕様に「未検証」は無い。(a)② 360 はライブ 402 の `maxAmountRequired` を金額源にするが、当該計画の額として使えない場合の出力は書いていない。選んだ値: R07 と同じ形で reason だけ `amount_unverified`。理由: 未検証の額で Protect も標準 x402 も勧めない。`session_uneconomic` はガス上振れ（403）であり、再試行可の意味も違う。`retryable` は (d) 414: `amount_unverified` は一覧に無いので `false` |
| R10 | 本体判定 `WARN`、カタログ 内、登録 有、金額 未検証。帯は無視。旗のすべて | false | null | `amount_unverified` | null | false | `abort` | `amount_unverified` | 無 | `unknown_price` | null | R09 と同じ。`SPEC_GAP`。仕様に「未検証」は無い。(a)② 360 はライブ 402 の `maxAmountRequired` を金額源にするが、当該計画の額として使えない場合の出力は書いていない。選んだ値: R07 と同じ形で reason だけ `amount_unverified`。理由: 未検証の額で Protect も標準 x402 も勧めない。`session_uneconomic` はガス上振れ（403）であり、再試行可の意味も違う。`retryable` は (d) 414 で一覧外のため `false` |
| R11 | 本体判定 `ALLOW`、カタログ 内、登録 有、金額 既知、帯 `>5`。`forceSingleOrder` 両方、`sessionEconomicOk` 両方 | false | null | `above_lite_max` | null | false | `call_standard_x402` | `above_lite_max` | 無 | `single_order_exact` | `batchFeeFor` | 365: 「`amount_usd > 5.00`」は S6 `above_lite_max`（available false）。403: S6、`protect_error_code` は `above_lite_max` だけ `null`。414: 再試行不可。403 の次手は「session-batch 束ね提案または `call_standard_x402`」。束ね予算の上限は (e) 467 で `"5.000000"` なので、`>5` では束ねられない。選んだ次手は `call_standard_x402`。`WARN` ではないので S4 にはしない。lite 上限とガス上振れが同時のときは上限を先にする。理由は上限超過が決定的で、再試行しても額が変わらないため。この優先は `SPEC_GAP` |
| R12 | 本体判定 `WARN`、カタログ 内、登録 有、金額 既知、帯 `>5`。旗のすべて | false | null | `above_lite_max` | null | false | `select_alternative` | `above_lite_max` | 無 | `single_order_exact` | `batchFeeFor` | 365 と 403 は R11 と同じ。S6 の次手に `select_alternative` は無く `SPEC_GAP`。選んだ値: `select_alternative`。理由: `WARN` を標準 x402 へ送ると S4 の「代替を選べ」と食い違う。支払い指示は出さない |
| R13 | 本体判定 `ALLOW`、カタログ 内、登録 有、金額 既知、帯 `<0.5`、`forceSingleOrder=true`。`sessionEconomicOk` 両方 | false | null | `below_single_min` | `E_BELOW_SINGLE_MIN` | false | `call_standard_x402` | `below_single_min` | 無 | `single_order_exact` | `batchFeeFor` | 364: 「単発強制時のみ S6 `below_single_min`」。403: `E_BELOW_SINGLE_MIN`。414: 再試行不可。次手は 403 の二択のうち、単発強制なので束ね提案を出さない。`available=false` なので `sdk_call` は出さない。手数料根拠は `SPEC_GAP`（上記「手数料の書き方」）。`sessionEconomicOk=false` が同時でも `below_single_min` を先にする。理由は呼び手が単発を強制しており、束ねの経済性より先に単発下限が効くため。この優先は `SPEC_GAP` |
| R14 | 本体判定 `WARN`、カタログ 内、登録 有、金額 既知、帯 `<0.5`、`forceSingleOrder=true`。`sessionEconomicOk` 両方 | false | null | `below_single_min` | `E_BELOW_SINGLE_MIN` | false | `select_alternative` | `below_single_min` | 無 | `single_order_exact` | `batchFeeFor` | R13 と同じ S6。次手だけ `WARN` なので `select_alternative`。`SPEC_GAP` の理由は R12 と同じ |
| R15 | 本体判定 `ALLOW`、カタログ 内、登録 有、金額 既知、帯 `<0.5`、`forceSingleOrder=false`、`sessionEconomicOk=false` | false | null | `session_uneconomic` | `E_SESSION_UNECONOMIC` | true | `call_standard_x402` | `session_uneconomic` | 無 | `single_order_exact` | `batchFeeFor` | 403: 「ガス上振れ」は S6 `session_uneconomic`、`E_SESSION_UNECONOMIC`。414: 再試行可。入力名 `sessionEconomicOk` は仕様に無く `SPEC_GAP`。次手は 403 の `call_standard_x402`。再試行可なので、呼び手は後で Protect をやり直せる。手数料根拠は 68行。mode が null で session-batch も束ね提案も出さないので、`<0.5` でも `single_order_exact` と `batchFeeFor` |
| R16 | 本体判定 `WARN`、カタログ 内、登録 有、金額 既知、帯 `<0.5`、`forceSingleOrder=false`、`sessionEconomicOk=false` | false | null | `session_uneconomic` | `E_SESSION_UNECONOMIC` | true | `select_alternative` | `session_uneconomic` | 無 | `single_order_exact` | `batchFeeFor` | R15 と同じ S6。次手は `WARN` なので `select_alternative`。`SPEC_GAP`。手数料根拠は 68行。mode が null で session-batch も束ね提案も出さないので、`<0.5` でも `single_order_exact` と `batchFeeFor` |
| R17 | 本体判定 `ALLOW`、カタログ 内、登録 有、金額 既知、帯 `0.5〜5`、`sessionEconomicOk=false`。`forceSingleOrder` 両方 | false | null | `session_uneconomic` | `E_SESSION_UNECONOMIC` | true | `call_standard_x402` | `session_uneconomic` | 無 | `single_order_exact` | `batchFeeFor` | 403 と 414 は R15 と同じ。`0.5〜5` の mode は single-order（363）だが、S6 は mode を限定していない。`sessionEconomicOk=false` をこの帯にも当てることは `SPEC_GAP`。選んだ理由: ガス上振れは単発でも Protect の経済性を崩し得る |
| R18 | 本体判定 `WARN`、カタログ 内、登録 有、金額 既知、帯 `0.5〜5`、`sessionEconomicOk=false`。`forceSingleOrder` 両方 | false | null | `session_uneconomic` | `E_SESSION_UNECONOMIC` | true | `select_alternative` | `session_uneconomic` | 無 | `single_order_exact` | `batchFeeFor` | R17 と同じ。次手は `WARN` なので `select_alternative`。`SPEC_GAP` |
| R19 | 本体判定 `ALLOW`、カタログ 内、登録 有、金額 既知、帯 `<0.5`、`forceSingleOrder=false`、`sessionEconomicOk=true` | true | `session-batch` | `eligible` | null | n/a | `call_sdk_protect_pay` | `eligible` | 有（mode `session-batch`） | `session_batch_1usd_target` | `"0.010000"` | 364: `0 < amount_usd < 0.50` は `mode: "session-batch"`、`fee_estimate_basis: "session_batch_1usd_target"`、手数料 `"0.010000"`。398: S1 available true、`eligible`、`call_sdk_protect_pay`。mode が `"single-order"` / `"session-batch"` の両方を許す（398）ので、帯で 364 を使う |
| R20 | 本体判定 `WARN`、カタログ 内、登録 有、金額 既知、帯 `<0.5`、`forceSingleOrder=false`、`sessionEconomicOk=true` | true | `session-batch` | `warn_use_escrow` | null | n/a | `call_sdk_protect_pay` | `warn_use_escrow` | 有（mode `session-batch`） | `session_batch_1usd_target` | `"0.010000"` | 364 は R19 と同じ。400: S3 available true、`warn_use_escrow`、`call_sdk_protect_pay`（天井 `FR-P-08` 適用明記） |
| R21 | 本体判定 `ALLOW`、カタログ 内、登録 有、金額 既知、帯 `0.5〜5`、`sessionEconomicOk=true`。`forceSingleOrder` 両方 | true | `single-order` | `eligible` | null | n/a | `call_sdk_protect_pay` | `eligible` | 有（mode `single-order`） | `single_order_exact` | `batchFeeFor` | 363: `0.50 <= amount_usd <= 5.00` は `mode: "single-order"`、`fee_estimate_basis: "single_order_exact"`、`batchFeeFor`。398: S1。`forceSingleOrder=true` でもこの帯はもともと単発なので出力は同じ |
| R22 | 本体判定 `WARN`、カタログ 内、登録 有、金額 既知、帯 `0.5〜5`、`sessionEconomicOk=true`。`forceSingleOrder` 両方 | true | `single-order` | `warn_use_escrow` | null | n/a | `call_sdk_protect_pay` | `warn_use_escrow` | 有（mode `single-order`） | `single_order_exact` | `batchFeeFor` | 363 は R21 と同じ。400: S3 |
| R23 | 本体判定が `ALLOW` / `WARN` / `BLOCK` / `null` のいずれでもない。カタログ 内。登録・金額・帯・旗のすべて | false | null | `recommendation_unavailable` | null | false | `abort` | `recommendation_unavailable` | 無 | R01 と同じ金額規則 | R01 と同じ | `SPEC_GAP`。S1〜S6（398〜403）は判定が4値の行だけ。最終行を S3 成功と兼ねない。選んだ値: R03 と同じ `recommendation_unavailable`、`abort`、`sdk_call` 無。理由: 未知の判定を WARN 登録済の Protect 支払いにしない。(d) 414: 一覧外なので `retryable=false` |
| R24 | 本体判定 `ALLOW`/`WARN`、カタログ 内、既知額が 0 以下または非有限。登録・帯・旗のすべて。`BLOCK` とカタログ外と判定欠測は先の行 | false | null | `invalid_amount_usd` | null | false | `abort` | `invalid_amount_usd` | 無 | `unknown_price` | null | (a') 369: `amount_usd <= 0` は MCP エラー `invalid_amount_usd`。(a) 364 の session-batch は `0 < amount_usd < 0.50`。選んだ値: available false、`protect.reason_code` も `invalid_amount_usd`、`next_action` は `invalid_amount_usd` と `abort`、支払い指示なし。`protect_error_code` は `E_BELOW_SINGLE_MIN` にしない。`below_single_min` は `0 < 額 < 0.50` かつ単発強制の S6 であり、0 以下には使わない。`SPEC_GAP`: 計画関数は MCP エラーを直接返せず、ライブ 402 と `suggested_max_usd` の 0 以下も同じ扱いにする。検証済み価格が 0 以下なら呼び出し側の額で置き換えない閉じ方 |
| R25 | 本体判定 `ALLOW`/`WARN`、カタログ 内、登録 有、ライブ 402 取得が throw。金額は直接額が無い。帯は無視。旗のすべて。`BLOCK` とカタログ外と判定欠測と不正額と台帳読めないと未登録は先の行 | false | null | `live_quote_unavailable` | null | false | `abort` | `live_quote_unavailable` | 無 | `unknown_price` | null | `SPEC_GAP`。§3.3 にライブ 402 取得失敗の行が無い。(e) 443〜452 の8値にも無い。選んだ値: `live_quote_unavailable`、`abort`、`retryable=false`、支払い指示なし。理由: 台帳は読めたのに売り手の 402 だけ取れないことを `bridge_unavailable` と言わない。金額不明の `amount_unknown` にもしない。評価順は登録有の直後、金額不明より前。`retryable` は §3.3(d) 414: 再試行可は `session_uneconomic` と `bridge_unavailable` だけ。一覧に無い `live_quote_unavailable` は `false`。`retry_after_seconds` も付けない |
| R26 | 本体判定 `ALLOW`/`WARN`、カタログ 内、呼び出し額または既知額が `1e9` 超。登録・帯・旗のすべて。`BLOCK` とカタログ外と判定欠測は先の行 | false | null | `invalid_amount_usd` | null | false | `abort` | `invalid_amount_usd` | 無 | `unknown_price` | null | (a') : 呼び出し額は正の有限かつ `1e9` 以下。`1e9` 超は MCP エラー `invalid_amount_usd`。選んだ値: available false、`protect.reason_code` も `invalid_amount_usd`、`next_action` は `invalid_amount_usd` と `abort`、支払い指示なし。`above_lite_max` と `call_standard_x402` にはしない。`SPEC_GAP`: 計画関数は MCP エラーを直接返せず、同じ不正額として閉じる |

S2 の「Protect 登録済代替を併記」（399）と S4 の「`protect_supported: true` 優先」（401）は、`action_kind` を増やさない付記とする。支払い指示は R05 なら `call_standard_x402` だけ、R06 なら出さない。

## 組み合わせの網羅

評価の順で、どの入力も R01〜R23 のどれか1行に入る。

- `BLOCK` は他軸をすべて R01 にまとめた。
- 非 `BLOCK` かつカタログ外は R02。
- カタログ内かつ判定 `null` は R03。台帳読めないより先に判定欠測を見る。どちらも支払いを出さない。
- カタログ内かつ判定が4値以外は R23。S3 にしない。
- カタログ内、判定 `ALLOW`/`WARN`、既知額が 0 以下または非有限は R24。台帳より先に返す。
- カタログ内、判定 `ALLOW`/`WARN`、呼び出し額または既知額が `1e9` 超は R26。台帳より先に返す。
- カタログ内、判定 `ALLOW`/`WARN`、台帳読めないは R04。ライブ 402 取得より先に返す。
- カタログ内、登録無、`ALLOW` は金額と旗をすべて R05。`WARN` は R06。ライブ 402 は取りに行かない。
- カタログ内、登録有、ライブ 402 取得が throw は R25。金額不明より先に返す。
- カタログ内、登録有、金額不明は R07/R08。未検証は R09/R10。
- カタログ内、登録有、金額既知は、帯と旗で R11〜R22。
- 上のどれにも入らない入力は R23。

件数の検算（参考）: 金額が不明または未検証のとき、帯は無視する。判定4 × 登録3 × カタログ2 × 金額2 × 旗2 × 旗2 = 192。金額既知のときは帯3を掛ける。判定4 × 登録3 × カタログ2 × 金額1 × 帯3 × 旗2 × 旗2 = 288。合計 480。判定が4値以外の入力は R23 にまとめる。この表は 480 件と R23 を 23 行にまとめた。

## SPEC_GAP 一覧

| ID | 仕様に無いこと | 選んだ値 | 理由 |
|---|---|---|---|
| G1 | カタログ外の行と `protect.reason_code` | R02。`not_in_catalog`、`abort`、再試行不可 | 未掲載を S2/S4/S5 の既存コードにすると、未登録・WARN・BLOCK のどれかを偽る |
| G2 | 本体判定 `null` の行 | R03。`recommendation_unavailable`、`abort`、`retryable=false` | 判定欠測を WARN や未登録や BLOCK と言わない。(d) 414 の一覧外なので再試行不可 |
| G3 | 台帳読めないときの `protect.reason_code` | R04。`bridge_unavailable`、`abort`、`retryable=true` | (d) はエラー側だけこの値を持つ。(e) の8値に無い。未登録ともガス不経済とも BLOCK とも言わない |
| G4 | 金額不明のときの available / reason / next_action | R07/R08。`amount_unknown`、`abort`、手数料は仕様どおり `unknown_price` | (a)③ は手数料欄だけ。S1/S3 の経済性 OK を金額無しで立てない |
| G5 | 金額未検証 | R09/R10。`amount_unverified`、`abort`、`unknown_price`、`retryable=false` | 仕様に語が無い。未検証額で払わせない。`session_uneconomic` にしない。(d) 414 の一覧外なので再試行不可 |
| G6 | (e) の8値と、(d) の7値と、正直な reason の衝突 | G1〜G5 と R24 と R25 の reason は8値の外に出し、公開契約の `protect.reason_code` 一覧に足す | 8値に押し込むと、金額不明・台帳不能・カタログ外・ライブ 402 取得失敗を偽の行列コードで返す。公開契約と実装は同じ一覧から作る |
| G7 | `available=false` かつ金額既知の手数料 | 既知なら計算する。不明・未検証だけ `unknown_price` | (a)③ は取得不能のときだけ `unknown_price` |
| G8 | `BLOCK` かつ金額既知の手数料根拠 | `single_order_exact` と `batchFeeFor`。額 `0` は既知ではなく不正額なので `unknown_price` | 正の有限額が取れているときだけ計算する。`0` は R24 の不正額であり、`BLOCK` でも既知額の手数料にしない |
| G9 | `<0.5` かつ単発強制の手数料根拠 | `single_order_exact` | 呼び手が単発を強制している |
| G10 | S6 の次手が二択で、`WARN` の次手が無い | `ALLOW` は `call_standard_x402`。`WARN` は `select_alternative`。`>5` では束ねない | 支払い指示を1つにする。`WARN` を標準 x402 に送らない |
| G11 | `forceSingleOrder` かつ `<0.5` かつ `available=false` の次手 | `sdk_call` 無。`ALLOW` は標準 x402、`WARN` は代替選択 | 仕様は S6 とだけ書く。`available=false` で `protect_pay` を出さない |
| G12 | `sessionEconomicOk` という入力名 | false を S6 のガス上振れとして扱う | S6 403 の「ガス上振れ」に対応する入力名が仕様に無い |
| G13 | `0.5〜5` の single-order にガス上振れを当てるか | 当てる（R17/R18） | S6 は mode を限定していない |
| G14 | S6 の複数条件が同時のときの優先 | `>5` を先、次に単発下限、次にガス上振れ | 決定的な拒否を、再試行可の経済性より先にする |
| G15 | 金額不明・未検証・判定欠測の `retryable` | false | (d) 414: 再試行可は `session_uneconomic` と `bridge_unavailable` だけ。一覧にない値は `retryable: false`（フェイルクローズ）。`live_quote_unavailable` も一覧に無いので `false` |
| G16 | `next_action.reason_code` の値 | 常に `protect.reason_code` と同じ | §3.3(b) は next_action の kind だけを書き、reason の一致は書いていない。この表の規則で揃える |
| G17 | カタログ内判定 `null` とカタログ外の区別 | R03 と R02 で reason を分ける | 掲載済みなのに `not_in_catalog` と言わない |
| G18 | 登録無かつ金額不明の S2/S4 | 仕様どおり S2/S4 のまま。標準 x402 または代替選択 | S2/S4 は金額を条件にしていない。登録有の金額不明（R07〜R10）とは分ける |
| G19 | 登録無かつ金額既知で S2/S4 と S6 が同時に真になる優先 | 評価順 7/8 で S2/S4 を先にする（R05/R06）。S6 には入れない | S2/S4 は金額を条件にしていない。未登録の `$6`（`above_lite_max`）や、未登録で単発強制の `$0.20`（`below_single_min`）を S6 にすると、未登録を上限超過や単発下限と言い換える。仕様はこの同時成立の優先を書いていない |
| G20 | 計画の `pay_to` か `network` が無いときのライブ 402 額 | まず使える行に絞る（USDC、正の有限額、`payTo` と `network` が揃う）。0 円・負・非有限・形の壊れた行は一意性を数える前に捨てる。手元のキーで絞った使える行を、`payTo`・`network`・USD 額の組で数える。同じ組の重複は1件。組が1つならその額を既知にする。同じ `payTo`・`network` の正の額が2つ以上違えば未検証。同じ USD でも `payTo` か `network` が違う組が複数なら未検証。両方のキーがあって食い違う行は採用しない。使える行が無く一致する 0 円行だけなら R24 | (a)② 360 はライブ 402 を金額源にする。照合キー欠落を不一致と同じ未検証にすると、検証済み価格が無い登録売り手が支払い経路に入れない。USD 額だけが一意でも受取人か鎖が一意でなければ払わせない。0 円行は支払い額ではないので、正の一意額と並べても一意性を崩さない |
| G21 | 判定が4値以外、またはどの行にも当たらない入力 | R23。`recommendation_unavailable`、`abort`、`retryable=false` | 最終 return を S3 成功と兼ねない。未知判定で Protect 支払いを出さない |
| G22 | ライブ 402 取得が throw したとき | R25。`protect.reason_code` も `next_action.reason_code` も `live_quote_unavailable`、`abort`、`retryable=false`。評価順は登録有の直後、金額不明より前 | 構造化せずに落とさない。台帳が読めたのに売り手の 402 だけ取れないことを `bridge_unavailable` と言わない。§3.3(d) 414: 再試行可は `session_uneconomic` と `bridge_unavailable` だけ。一覧に無いので `retryable=false`、`retry_after_seconds` も付けない。本体判定 `BLOCK` は取得より前に決める |
| G23 | 既知額が 0 以下または非有限 | R24。`abort`、支払いなし、`protect.reason_code` と `next_action.reason_code` は `invalid_amount_usd` | (a') 369 は呼び出し元 `amount_usd` の MCP エラー。`suggested_max_usd` とライブ 402 の 0 以下は同じ不正額として支払い指示を出さない。`below_single_min` にしない。検証済み価格が 0 以下なら呼び出し側の額で置き換えない閉じ方 |
| G24 | ライブ 402 本文が 256 KiB を超える | ストリームを読みながら数え、超えたらそこで止めて読めない扱い。金額不明、支払いなし | 巨大本文を全部文字列化しない。読めない 402 で Protect 支払いを出さない |
| G25 | 呼び出し額が `1e9` 超 | R26。`abort`、支払いなし、`protect.reason_code` と `next_action.reason_code` は `invalid_amount_usd` | (a') は `1e9` 超を `invalid_amount_usd` で拒否する。`above_lite_max` と標準 x402 にはしない |
| G26 | 代替検索の `query` に載せるホスト | `URL` として読め、ホストが長さ 3〜80 のときだけ載せる。読めない URL は `query` を付けない | 双方向制御文字をホストに含む文字列は `URL` 構築が失敗し、`query` には入らない。生の計画 URL は載せない |

## r1〜r5 の点検の高と、この表の行

`p13fix_r_*.out` として残っているのは `p13fix_r_h4.out` と `p13fix_r_h5.out`。r1〜r3 はファイル名が `p13fix_grok.out`、`p13fix_grok_r2.out`。r3 の独立点検本文は `p13fix_grok_next.out` が後から r5 本文で上書きされている。r3 の高の中身は、当時の作業指示 `P13H4.md` と報告 `P13H4.out` が引用した3件で対応させる。

### r1 `p13fix_grok.out`

| 指摘 | 内容 | この表で正しく扱う行 |
|---|---|---|
| 高1 | カタログ外を `seller_not_registered` とし、表を読む呼び手が標準 x402 する | R02。`not_in_catalog` と `abort`。S2 にしない |
| 高3 | 金額不明を `below_single_min` とする | R07/R08。`amount_unknown` と `unknown_price`。S6 下限にしない。WARN 未登録の金額不明は R06 のまま |

（当時すでに塞がっていた高2・高4は、それぞれ R04 と R09 の金額未検証側で維持する。）

### r2 `p13fix_grok_r2.out`

高は 0。前回高1〜4 は閉じたと判定。中の再発防止として、判定 `null` かつカタログ内は R03（`not_in_catalog` に畳まない）。金額未検証の `retryable` は R09/R10 で false（G15、(d) 414）。

### r3（本文ファイルは上書き。高3件は P13H4 時点の引用）

| 指摘 | 内容 | この表で正しく扱う行 |
|---|---|---|
| 高 | レジストリ不能を未登録と返す | R04。`bridge_unavailable`。`seller_not_registered` にしない |
| 高 | カタログ外と判定不能を `warn_unprotected` と返す | R02 と R03。S4 にしない |
| 高 | 金額不明を `session_uneconomic` と返す | R07〜R10。ガス上振れにしない |

### r4 `p13fix_r_h4.out`

| 指摘 | 内容 | この表で正しく扱う行 |
|---|---|---|
| 高1 | 非 BLOCK を `score_blocked` とする（カタログ外、判定 null、金額 null の登録済、台帳不能） | `score_blocked` は R01 だけ。カタログ外は R02。判定 null は R03。台帳不能は R04。登録済の金額 null は R07〜R10 |
| 中1 | 単発強制かつ `$0.50` 未満で `available=false` なのに `call_sdk_protect_pay` | R13/R14。`sdk_call` 無。支払い指示は1つ |

### r5 `p13fix_r_h5.out`（完了条件の 1〜6）

| 番号 | 重大度 | 内容 | この表で正しく扱う行 |
|---|---|---|---|
| 1 | 高 | レジストリ停止を「売り手未登録」と公開する | R04。ALLOW・登録は台帳読めない・金額 2 USD 相当（帯 `0.5〜5`）。`protect.reason_code` は `bridge_unavailable`。`seller_not_registered` ではない。`next_action` も同じ reason。`abort`。再試行可。S2 の標準 x402 は出ない |
| 2 | 高 | 金額未検証を `session_uneconomic` として返す | R09 と R10。ALLOW/WARN・登録有・金額未検証。`session_uneconomic` ではない。`unknown_price`。`abort`。`sdk_call` 無。表の呼び手が標準 x402 に進むこともない |
| 3 | 高 | カタログ外・判定なしを `warn_unprotected` と公開する | カタログ外は R02。カタログ内・判定なしは R03。どちらも `warn_unprotected` ではない。`abort`。ALLOW 登録済でも S4 にしない |
| 4 | 中 | ライブ 402 は network と payTo が両方そろった行だけを金額にする。ピン欠けは金額 null になり、当時は高2のコードに落ちた | 金額が取れなければ「金額 不明」または「未検証」。登録有 ALLOW/WARN なら R07〜R10。`session_uneconomic` にしない。不一致額は採用しない、は金額軸の入力側の話で、この表は採用後の値が不明または未検証になった行を固定する |
| 5 | 低 | 金額が分かっている中止でも手数料根拠が `unknown_price` | R02 など金額既知の中止行。手数料根拠は `single_order_exact` または `<0.5` の規則。`unknown_price` は金額が不明または未検証のときだけ（R07〜R10、および R01 の金額無し） |
| 6 | 低 | テスト名は `amount_unverified` を retryable と言い、断言は false | R09/R10 の `retryable` は false（G15）。(d) 414 の「一覧にない値は false」に合わせる |

## この表を実装が破ったときの見え方

- 非 BLOCK で `score_blocked` または `E_SCORE_BLOCK` が出る → R01 以外の行の失敗。
- 台帳読めないのに `seller_not_registered` → R04 の失敗。
- 金額不明または未検証なのに `session_uneconomic` または `below_single_min` または available true → R07〜R10 の失敗。
- カタログ外または判定 null なのに `warn_unprotected` または `seller_not_registered` → R02/R03 の失敗。
- `available=false` なのに `sdk_call` がある → 全 false 行の失敗。
- `protect.reason_code` と `next_action.reason_code` が違う → 全行の失敗。
- `protect.reason_code` が公開契約の一覧の外 → 全行の失敗。
- 既知額 0 以下または非有限なのに支払い指示が出る、または `below_single_min` になる → R24 の失敗。
- 呼び出し額が `1e9` 超なのに `above_lite_max` または標準 x402 になる → R26 の失敗。
- 台帳が読めたのにライブ 402 取得失敗を `bridge_unavailable` にする → R25 の失敗。
- 同じ USD 額でも `payTo` か `network` が違うライブ 402 行を既知額にする → 金額軸の失敗（R09/R10）。
- 同じ `payTo`・`network` の 0 円行が、正の一意額の Protect 支払いを止める → 金額軸の失敗（使える行に絞る前の一意性）。
- 金額既知の中止なのに `unknown_price` → G7 の失敗。
- 判定が4値以外なのに `warn_use_escrow` または `call_sdk_protect_pay` → R23 の失敗。
- 一覧外の reason で `retryable=true` → (d) 414 と G15 の失敗。
- 256 KiB を超えるライブ 402 本文を全部読んで額を採用する → G24 の失敗。
