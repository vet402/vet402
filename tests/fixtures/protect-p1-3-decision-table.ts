/** Machine-readable copy of tests/fixtures/protect-p1-3-decision-table.md. Same row IDs. */

export type ProtectP13DecisionRow = {
  id: string;
  input_summary: string;
  available: string;
  mode: string;
  protect_reason_code: string;
  protect_error_code: string;
  retryable: string;
  action_kind: string;
  next_reason_code: string;
  sdk_call: string;
  fee_estimate_basis: string;
  fee: string;
  rationale: string;
};

export type ProtectP13SpecGap = {
  id: string;
  missing: string;
  chosen: string;
  reason: string;
};

export const PROTECT_P13_DECISION_TABLE: readonly ProtectP13DecisionRow[] = [
  {
    "id": "R01",
    "input_summary": "本体判定 `BLOCK`。登録 有/無/台帳読めない、カタログ 内/外、金額 既知/不明/未検証、額の帯すべて、`forceSingleOrder` 両方、`sessionEconomicOk` 両方のすべて",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`score_blocked`",
    "protect_error_code": "`E_SCORE_BLOCK`",
    "retryable": "false",
    "action_kind": "`abort`",
    "next_reason_code": "`score_blocked`",
    "sdk_call": "無",
    "fee_estimate_basis": "金額既知なら `single_order_exact`（`<0.5` でも単発の式）。不明または未検証なら `unknown_price`",
    "fee": "既知なら `batchFeeFor`。不明または未検証なら null",
    "rationale": "402: 「`BLOCK`（Protect 登録有無を問わない）」available false、`score_blocked`、`E_SCORE_BLOCK`、`abort`。414: `score_blocked` は再試行不可。手数料は (a)③ 361 と (c) 406〜407。`BLOCK` かつ金額既知の手数料根拠は `SPEC_GAP`。選んだ値は上記。理由は額が取れているのに `unknown_price` と書かないため"
  },
  {
    "id": "R02",
    "input_summary": "本体判定 `ALLOW`/`WARN`/`null`、カタログ 外。登録・金額・帯・旗のすべて",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`not_in_catalog`",
    "protect_error_code": "null",
    "retryable": "false",
    "action_kind": "`abort`",
    "next_reason_code": "`not_in_catalog`",
    "sdk_call": "無",
    "fee_estimate_basis": "R01 と同じ金額規則",
    "fee": "R01 と同じ",
    "rationale": "`SPEC_GAP`。§3.3 にカタログ外の行が無い。(e) 443〜452 の8値にも無い。選んだ値: `not_in_catalog`、`abort`、再試行不可。理由: 未掲載を未登録や WARN や BLOCK と言わない。標準 x402 も出さない。一覧外なので (d) 414 のフェイルクローズで再試行不可"
  },
  {
    "id": "R03",
    "input_summary": "本体判定 `null`、カタログ 内。登録・金額・帯・旗のすべて",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`recommendation_unavailable`",
    "protect_error_code": "null",
    "retryable": "false",
    "action_kind": "`abort`",
    "next_reason_code": "`recommendation_unavailable`",
    "sdk_call": "無",
    "fee_estimate_basis": "R01 と同じ金額規則",
    "fee": "R01 と同じ",
    "rationale": "`SPEC_GAP`。S1〜S6 は判定が `ALLOW`/`WARN`/`BLOCK` の行だけ（398〜403）。選んだ値: `recommendation_unavailable`、`abort`。理由: 判定が無いことを WARN や未登録や BLOCK と言わない。支払い指示は出さない。`retryable` は (d) 414: `recommendation_unavailable` は一覧に無いので `false`（フェイルクローズ）"
  },
  {
    "id": "R04",
    "input_summary": "本体判定 `ALLOW`/`WARN`、カタログ 内、登録 台帳読めない。金額・帯・旗のすべて",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`bridge_unavailable`",
    "protect_error_code": "null",
    "retryable": "true",
    "action_kind": "`abort`",
    "next_reason_code": "`bridge_unavailable`",
    "sdk_call": "無",
    "fee_estimate_basis": "R01 と同じ金額規則",
    "fee": "R01 と同じ",
    "rationale": "(d) 413: エラー側 `reason_code` に `bridge_unavailable`。(d) 414: 一時的障害として `retryable: true`。`protect.reason_code` にこの値を載せることは (e) 443〜452 に無く `SPEC_GAP`。選んだ値: `protect.reason_code` も `bridge_unavailable`。理由: 台帳が読めないことを未登録と言わない。`session_uneconomic` や `score_blocked` にもしない。`next_action` と食い違わせない。S2 の `call_standard_x402` は出さない"
  },
  {
    "id": "R05",
    "input_summary": "本体判定 `ALLOW`、カタログ 内、登録 無。金額 既知/不明/未検証、帯・旗のすべて",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`seller_not_registered`",
    "protect_error_code": "null",
    "retryable": "false",
    "action_kind": "`call_standard_x402`",
    "next_reason_code": "`seller_not_registered`",
    "sdk_call": "無",
    "fee_estimate_basis": "金額既知なら `single_order_exact`（`<0.5` でも単発の式。mode が null で session-batch も束ね提案も出さない）。不明または未検証は `unknown_price`",
    "fee": "既知なら `batchFeeFor`。不明または未検証は null",
    "rationale": "399: 「`ALLOW` + Protect 未登録」available false、`seller_not_registered`、`call_standard_x402`（Protect 登録済代替を併記）。414: 再試行不可。S2 は金額を条件にしていないので、不明・未検証・帯・旗のすべてに同じ行を使う。金額不明時の手数料は 361。手数料根拠は 68行。`<0.5` でも session-batch を出さず束ねも提案しないので `single_order_exact` と `batchFeeFor`"
  },
  {
    "id": "R06",
    "input_summary": "本体判定 `WARN`、カタログ 内、登録 無。金額・帯・旗のすべて",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`warn_unprotected`",
    "protect_error_code": "null",
    "retryable": "false",
    "action_kind": "`select_alternative`",
    "next_reason_code": "`warn_unprotected`",
    "sdk_call": "無",
    "fee_estimate_basis": "R05 と同じ",
    "fee": "R05 と同じ",
    "rationale": "401: 「`WARN` + Protect 未登録」available false、`warn_unprotected`、`select_alternative`（`protect_supported: true` 優先）。414: 再試行不可。S4 も金額を条件にしていない"
  },
  {
    "id": "R07",
    "input_summary": "本体判定 `ALLOW`、カタログ 内、登録 有、金額 不明。帯は無視。旗のすべて",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`amount_unknown`",
    "protect_error_code": "null",
    "retryable": "false",
    "action_kind": "`abort`",
    "next_reason_code": "`amount_unknown`",
    "sdk_call": "無",
    "fee_estimate_basis": "`unknown_price`",
    "fee": "null",
    "rationale": "361: 取得不能なら手数料 null、`fee_estimate_basis: \"unknown_price\"`。available と reason と next_action は `SPEC_GAP`。選んだ値: available false、`amount_unknown`、`abort`、`sdk_call` 無。理由: 額が無いと (a)2 の3区分（363〜365）のどれにも入らず、S1 の経済性 OK も言えない。`below_single_min` や `session_uneconomic` や `score_blocked` にしない。`retryable` は (d) 414: `amount_unknown` は一覧に無いので `false`"
  },
  {
    "id": "R08",
    "input_summary": "本体判定 `WARN`、カタログ 内、登録 有、金額 不明。帯は無視。旗のすべて",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`amount_unknown`",
    "protect_error_code": "null",
    "retryable": "false",
    "action_kind": "`abort`",
    "next_reason_code": "`amount_unknown`",
    "sdk_call": "無",
    "fee_estimate_basis": "`unknown_price`",
    "fee": "null",
    "rationale": "R07 と同じ。S3 も経済性 OK が条件（400）。`retryable` は (d) 414 で一覧外のため `false`"
  },
  {
    "id": "R09",
    "input_summary": "本体判定 `ALLOW`、カタログ 内、登録 有、金額 未検証。帯は無視。旗のすべて",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`amount_unverified`",
    "protect_error_code": "null",
    "retryable": "false",
    "action_kind": "`abort`",
    "next_reason_code": "`amount_unverified`",
    "sdk_call": "無",
    "fee_estimate_basis": "`unknown_price`",
    "fee": "null",
    "rationale": "`SPEC_GAP`。仕様に「未検証」は無い。(a)② 360 はライブ 402 の `maxAmountRequired` を金額源にするが、当該計画の額として使えない場合の出力は書いていない。選んだ値: R07 と同じ形で reason だけ `amount_unverified`。理由: 未検証の額で Protect も標準 x402 も勧めない。`session_uneconomic` はガス上振れ（403）であり、再試行可の意味も違う。`retryable` は (d) 414: `amount_unverified` は一覧に無いので `false`"
  },
  {
    "id": "R10",
    "input_summary": "本体判定 `WARN`、カタログ 内、登録 有、金額 未検証。帯は無視。旗のすべて",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`amount_unverified`",
    "protect_error_code": "null",
    "retryable": "false",
    "action_kind": "`abort`",
    "next_reason_code": "`amount_unverified`",
    "sdk_call": "無",
    "fee_estimate_basis": "`unknown_price`",
    "fee": "null",
    "rationale": "R09 と同じ。`SPEC_GAP`。仕様に「未検証」は無い。(a)② 360 はライブ 402 の `maxAmountRequired` を金額源にするが、当該計画の額として使えない場合の出力は書いていない。選んだ値: R07 と同じ形で reason だけ `amount_unverified`。理由: 未検証の額で Protect も標準 x402 も勧めない。`session_uneconomic` はガス上振れ（403）であり、再試行可の意味も違う。`retryable` は (d) 414 で一覧外のため `false`"
  },
  {
    "id": "R11",
    "input_summary": "本体判定 `ALLOW`、カタログ 内、登録 有、金額 既知、帯 `>5`。`forceSingleOrder` 両方、`sessionEconomicOk` 両方",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`above_lite_max`",
    "protect_error_code": "null",
    "retryable": "false",
    "action_kind": "`call_standard_x402`",
    "next_reason_code": "`above_lite_max`",
    "sdk_call": "無",
    "fee_estimate_basis": "`single_order_exact`",
    "fee": "`batchFeeFor`",
    "rationale": "365: 「`amount_usd > 5.00`」は S6 `above_lite_max`（available false）。403: S6、`protect_error_code` は `above_lite_max` だけ `null`。414: 再試行不可。403 の次手は「session-batch 束ね提案または `call_standard_x402`」。束ね予算の上限は (e) 467 で `\"5.000000\"` なので、`>5` では束ねられない。選んだ次手は `call_standard_x402`。`WARN` ではないので S4 にはしない。lite 上限とガス上振れが同時のときは上限を先にする。理由は上限超過が決定的で、再試行しても額が変わらないため。この優先は `SPEC_GAP`"
  },
  {
    "id": "R12",
    "input_summary": "本体判定 `WARN`、カタログ 内、登録 有、金額 既知、帯 `>5`。旗のすべて",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`above_lite_max`",
    "protect_error_code": "null",
    "retryable": "false",
    "action_kind": "`select_alternative`",
    "next_reason_code": "`above_lite_max`",
    "sdk_call": "無",
    "fee_estimate_basis": "`single_order_exact`",
    "fee": "`batchFeeFor`",
    "rationale": "365 と 403 は R11 と同じ。S6 の次手に `select_alternative` は無く `SPEC_GAP`。選んだ値: `select_alternative`。理由: `WARN` を標準 x402 へ送ると S4 の「代替を選べ」と食い違う。支払い指示は出さない"
  },
  {
    "id": "R13",
    "input_summary": "本体判定 `ALLOW`、カタログ 内、登録 有、金額 既知、帯 `<0.5`、`forceSingleOrder=true`。`sessionEconomicOk` 両方",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`below_single_min`",
    "protect_error_code": "`E_BELOW_SINGLE_MIN`",
    "retryable": "false",
    "action_kind": "`call_standard_x402`",
    "next_reason_code": "`below_single_min`",
    "sdk_call": "無",
    "fee_estimate_basis": "`single_order_exact`",
    "fee": "`batchFeeFor`",
    "rationale": "364: 「単発強制時のみ S6 `below_single_min`」。403: `E_BELOW_SINGLE_MIN`。414: 再試行不可。次手は 403 の二択のうち、単発強制なので束ね提案を出さない。`available=false` なので `sdk_call` は出さない。手数料根拠は `SPEC_GAP`（上記「手数料の書き方」）。`sessionEconomicOk=false` が同時でも `below_single_min` を先にする。理由は呼び手が単発を強制しており、束ねの経済性より先に単発下限が効くため。この優先は `SPEC_GAP`"
  },
  {
    "id": "R14",
    "input_summary": "本体判定 `WARN`、カタログ 内、登録 有、金額 既知、帯 `<0.5`、`forceSingleOrder=true`。`sessionEconomicOk` 両方",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`below_single_min`",
    "protect_error_code": "`E_BELOW_SINGLE_MIN`",
    "retryable": "false",
    "action_kind": "`select_alternative`",
    "next_reason_code": "`below_single_min`",
    "sdk_call": "無",
    "fee_estimate_basis": "`single_order_exact`",
    "fee": "`batchFeeFor`",
    "rationale": "R13 と同じ S6。次手だけ `WARN` なので `select_alternative`。`SPEC_GAP` の理由は R12 と同じ"
  },
  {
    "id": "R15",
    "input_summary": "本体判定 `ALLOW`、カタログ 内、登録 有、金額 既知、帯 `<0.5`、`forceSingleOrder=false`、`sessionEconomicOk=false`",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`session_uneconomic`",
    "protect_error_code": "`E_SESSION_UNECONOMIC`",
    "retryable": "true",
    "action_kind": "`call_standard_x402`",
    "next_reason_code": "`session_uneconomic`",
    "sdk_call": "無",
    "fee_estimate_basis": "`single_order_exact`",
    "fee": "`batchFeeFor`",
    "rationale": "403: 「ガス上振れ」は S6 `session_uneconomic`、`E_SESSION_UNECONOMIC`。414: 再試行可。入力名 `sessionEconomicOk` は仕様に無く `SPEC_GAP`。次手は 403 の `call_standard_x402`。再試行可なので、呼び手は後で Protect をやり直せる。手数料根拠は 68行。mode が null で session-batch も束ね提案も出さないので、`<0.5` でも `single_order_exact` と `batchFeeFor`"
  },
  {
    "id": "R16",
    "input_summary": "本体判定 `WARN`、カタログ 内、登録 有、金額 既知、帯 `<0.5`、`forceSingleOrder=false`、`sessionEconomicOk=false`",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`session_uneconomic`",
    "protect_error_code": "`E_SESSION_UNECONOMIC`",
    "retryable": "true",
    "action_kind": "`select_alternative`",
    "next_reason_code": "`session_uneconomic`",
    "sdk_call": "無",
    "fee_estimate_basis": "`single_order_exact`",
    "fee": "`batchFeeFor`",
    "rationale": "R15 と同じ S6。次手は `WARN` なので `select_alternative`。`SPEC_GAP`。手数料根拠は 68行。mode が null で session-batch も束ね提案も出さないので、`<0.5` でも `single_order_exact` と `batchFeeFor`"
  },
  {
    "id": "R17",
    "input_summary": "本体判定 `ALLOW`、カタログ 内、登録 有、金額 既知、帯 `0.5〜5`、`sessionEconomicOk=false`。`forceSingleOrder` 両方",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`session_uneconomic`",
    "protect_error_code": "`E_SESSION_UNECONOMIC`",
    "retryable": "true",
    "action_kind": "`call_standard_x402`",
    "next_reason_code": "`session_uneconomic`",
    "sdk_call": "無",
    "fee_estimate_basis": "`single_order_exact`",
    "fee": "`batchFeeFor`",
    "rationale": "403 と 414 は R15 と同じ。`0.5〜5` の mode は single-order（363）だが、S6 は mode を限定していない。`sessionEconomicOk=false` をこの帯にも当てることは `SPEC_GAP`。選んだ理由: ガス上振れは単発でも Protect の経済性を崩し得る"
  },
  {
    "id": "R18",
    "input_summary": "本体判定 `WARN`、カタログ 内、登録 有、金額 既知、帯 `0.5〜5`、`sessionEconomicOk=false`。`forceSingleOrder` 両方",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`session_uneconomic`",
    "protect_error_code": "`E_SESSION_UNECONOMIC`",
    "retryable": "true",
    "action_kind": "`select_alternative`",
    "next_reason_code": "`session_uneconomic`",
    "sdk_call": "無",
    "fee_estimate_basis": "`single_order_exact`",
    "fee": "`batchFeeFor`",
    "rationale": "R17 と同じ。次手は `WARN` なので `select_alternative`。`SPEC_GAP`"
  },
  {
    "id": "R19",
    "input_summary": "本体判定 `ALLOW`、カタログ 内、登録 有、金額 既知、帯 `<0.5`、`forceSingleOrder=false`、`sessionEconomicOk=true`",
    "available": "true",
    "mode": "`session-batch`",
    "protect_reason_code": "`eligible`",
    "protect_error_code": "null",
    "retryable": "n/a",
    "action_kind": "`call_sdk_protect_pay`",
    "next_reason_code": "`eligible`",
    "sdk_call": "有（mode `session-batch`）",
    "fee_estimate_basis": "`session_batch_1usd_target`",
    "fee": "`\"0.010000\"`",
    "rationale": "364: `0 < amount_usd < 0.50` は `mode: \"session-batch\"`、`fee_estimate_basis: \"session_batch_1usd_target\"`、手数料 `\"0.010000\"`。398: S1 available true、`eligible`、`call_sdk_protect_pay`。mode が `\"single-order\"` / `\"session-batch\"` の両方を許す（398）ので、帯で 364 を使う"
  },
  {
    "id": "R20",
    "input_summary": "本体判定 `WARN`、カタログ 内、登録 有、金額 既知、帯 `<0.5`、`forceSingleOrder=false`、`sessionEconomicOk=true`",
    "available": "true",
    "mode": "`session-batch`",
    "protect_reason_code": "`warn_use_escrow`",
    "protect_error_code": "null",
    "retryable": "n/a",
    "action_kind": "`call_sdk_protect_pay`",
    "next_reason_code": "`warn_use_escrow`",
    "sdk_call": "有（mode `session-batch`）",
    "fee_estimate_basis": "`session_batch_1usd_target`",
    "fee": "`\"0.010000\"`",
    "rationale": "364 は R19 と同じ。400: S3 available true、`warn_use_escrow`、`call_sdk_protect_pay`（天井 `FR-P-08` 適用明記）"
  },
  {
    "id": "R21",
    "input_summary": "本体判定 `ALLOW`、カタログ 内、登録 有、金額 既知、帯 `0.5〜5`、`sessionEconomicOk=true`。`forceSingleOrder` 両方",
    "available": "true",
    "mode": "`single-order`",
    "protect_reason_code": "`eligible`",
    "protect_error_code": "null",
    "retryable": "n/a",
    "action_kind": "`call_sdk_protect_pay`",
    "next_reason_code": "`eligible`",
    "sdk_call": "有（mode `single-order`）",
    "fee_estimate_basis": "`single_order_exact`",
    "fee": "`batchFeeFor`",
    "rationale": "363: `0.50 <= amount_usd <= 5.00` は `mode: \"single-order\"`、`fee_estimate_basis: \"single_order_exact\"`、`batchFeeFor`。398: S1。`forceSingleOrder=true` でもこの帯はもともと単発なので出力は同じ"
  },
  {
    "id": "R22",
    "input_summary": "本体判定 `WARN`、カタログ 内、登録 有、金額 既知、帯 `0.5〜5`、`sessionEconomicOk=true`。`forceSingleOrder` 両方",
    "available": "true",
    "mode": "`single-order`",
    "protect_reason_code": "`warn_use_escrow`",
    "protect_error_code": "null",
    "retryable": "n/a",
    "action_kind": "`call_sdk_protect_pay`",
    "next_reason_code": "`warn_use_escrow`",
    "sdk_call": "有（mode `single-order`）",
    "fee_estimate_basis": "`single_order_exact`",
    "fee": "`batchFeeFor`",
    "rationale": "363 は R21 と同じ。400: S3"
  },
  {
    "id": "R23",
    "input_summary": "本体判定が `ALLOW` / `WARN` / `BLOCK` / `null` のいずれでもない。カタログ 内。登録・金額・帯・旗のすべて",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`recommendation_unavailable`",
    "protect_error_code": "null",
    "retryable": "false",
    "action_kind": "`abort`",
    "next_reason_code": "`recommendation_unavailable`",
    "sdk_call": "無",
    "fee_estimate_basis": "R01 と同じ金額規則",
    "fee": "R01 と同じ",
    "rationale": "`SPEC_GAP`。S1〜S6（398〜403）は判定が4値の行だけ。最終行を S3 成功と兼ねない。選んだ値: R03 と同じ `recommendation_unavailable`、`abort`、`sdk_call` 無。理由: 未知の判定を WARN 登録済の Protect 支払いにしない。(d) 414: 一覧外なので `retryable=false`"
  },
  {
    "id": "R24",
    "input_summary": "本体判定 `ALLOW`/`WARN`、カタログ 内、既知額が 0 以下または非有限。登録・帯・旗のすべて。`BLOCK` とカタログ外と判定欠測は先の行",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`invalid_amount_usd`",
    "protect_error_code": "null",
    "retryable": "false",
    "action_kind": "`abort`",
    "next_reason_code": "`invalid_amount_usd`",
    "sdk_call": "無",
    "fee_estimate_basis": "`unknown_price`",
    "fee": "null",
    "rationale": "(a') 369: `amount_usd <= 0` は MCP エラー `invalid_amount_usd`。(a) 364 の session-batch は `0 < amount_usd < 0.50`。選んだ値: available false、`protect.reason_code` も `invalid_amount_usd`、`next_action` は `invalid_amount_usd` と `abort`、支払い指示なし。`protect_error_code` は `E_BELOW_SINGLE_MIN` にしない。`below_single_min` は `0 < 額 < 0.50` かつ単発強制の S6 であり、0 以下には使わない。`SPEC_GAP`: 計画関数は MCP エラーを直接返せず、ライブ 402 と `suggested_max_usd` の 0 以下も同じ扱いにする。検証済み価格が 0 以下なら呼び出し側の額で置き換えない閉じ方"
  },
  {
    "id": "R25",
    "input_summary": "本体判定 `ALLOW`/`WARN`、カタログ 内、登録 有、ライブ 402 取得が throw。金額は直接額が無い。帯は無視。旗のすべて。`BLOCK` とカタログ外と判定欠測と不正額と台帳読めないと未登録は先の行",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`live_quote_unavailable`",
    "protect_error_code": "null",
    "retryable": "false",
    "action_kind": "`abort`",
    "next_reason_code": "`live_quote_unavailable`",
    "sdk_call": "無",
    "fee_estimate_basis": "`unknown_price`",
    "fee": "null",
    "rationale": "`SPEC_GAP`。§3.3 にライブ 402 取得失敗の行が無い。(e) 443〜452 の8値にも無い。選んだ値: `live_quote_unavailable`、`abort`、`retryable=false`、支払い指示なし。理由: 台帳は読めたのに売り手の 402 だけ取れないことを `bridge_unavailable` と言わない。金額不明の `amount_unknown` にもしない。評価順は登録有の直後、金額不明より前。`retryable` は §3.3(d) 414: 再試行可は `session_uneconomic` と `bridge_unavailable` だけ。一覧に無い `live_quote_unavailable` は `false`。`retry_after_seconds` も付けない"
  },
  {
    "id": "R26",
    "input_summary": "本体判定 `ALLOW`/`WARN`、カタログ 内、呼び出し額または既知額が `1e9` 超。登録・帯・旗のすべて。`BLOCK` とカタログ外と判定欠測は先の行",
    "available": "false",
    "mode": "null",
    "protect_reason_code": "`invalid_amount_usd`",
    "protect_error_code": "null",
    "retryable": "false",
    "action_kind": "`abort`",
    "next_reason_code": "`invalid_amount_usd`",
    "sdk_call": "無",
    "fee_estimate_basis": "`unknown_price`",
    "fee": "null",
    "rationale": "(a') : 呼び出し額は正の有限かつ `1e9` 以下。`1e9` 超は MCP エラー `invalid_amount_usd`。選んだ値: available false、`protect.reason_code` も `invalid_amount_usd`、`next_action` は `invalid_amount_usd` と `abort`、支払い指示なし。`above_lite_max` と `call_standard_x402` にはしない。`SPEC_GAP`: 計画関数は MCP エラーを直接返せず、同じ不正額として閉じる"
  }
];

export const PROTECT_P13_SPEC_GAPS: readonly ProtectP13SpecGap[] = [
  {
    "id": "G1",
    "missing": "カタログ外の行と `protect.reason_code`",
    "chosen": "R02。`not_in_catalog`、`abort`、再試行不可",
    "reason": "未掲載を S2/S4/S5 の既存コードにすると、未登録・WARN・BLOCK のどれかを偽る"
  },
  {
    "id": "G2",
    "missing": "本体判定 `null` の行",
    "chosen": "R03。`recommendation_unavailable`、`abort`、`retryable=false`",
    "reason": "判定欠測を WARN や未登録や BLOCK と言わない。(d) 414 の一覧外なので再試行不可"
  },
  {
    "id": "G3",
    "missing": "台帳読めないときの `protect.reason_code`",
    "chosen": "R04。`bridge_unavailable`、`abort`、`retryable=true`",
    "reason": "(d) はエラー側だけこの値を持つ。(e) の8値に無い。未登録ともガス不経済とも BLOCK とも言わない"
  },
  {
    "id": "G4",
    "missing": "金額不明のときの available / reason / next_action",
    "chosen": "R07/R08。`amount_unknown`、`abort`、手数料は仕様どおり `unknown_price`",
    "reason": "(a)③ は手数料欄だけ。S1/S3 の経済性 OK を金額無しで立てない"
  },
  {
    "id": "G5",
    "missing": "金額未検証",
    "chosen": "R09/R10。`amount_unverified`、`abort`、`unknown_price`、`retryable=false`",
    "reason": "仕様に語が無い。未検証額で払わせない。`session_uneconomic` にしない。(d) 414 の一覧外なので再試行不可"
  },
  {
    "id": "G6",
    "missing": "(e) の8値と、(d) の7値と、正直な reason の衝突",
    "chosen": "G1〜G5 と R24 と R25 の reason は8値の外に出し、公開契約の `protect.reason_code` 一覧に足す",
    "reason": "8値に押し込むと、金額不明・台帳不能・カタログ外・ライブ 402 取得失敗を偽の行列コードで返す。公開契約と実装は同じ一覧から作る"
  },
  {
    "id": "G7",
    "missing": "`available=false` かつ金額既知の手数料",
    "chosen": "既知なら計算する。不明・未検証だけ `unknown_price`",
    "reason": "(a)③ は取得不能のときだけ `unknown_price`"
  },
  {
    "id": "G8",
    "missing": "`BLOCK` かつ金額既知の手数料根拠",
    "chosen": "`single_order_exact` と `batchFeeFor`。額 `0` は既知ではなく不正額なので `unknown_price`",
    "reason": "正の有限額が取れているときだけ計算する。`0` は R24 の不正額であり、`BLOCK` でも既知額の手数料にしない"
  },
  {
    "id": "G9",
    "missing": "`<0.5` かつ単発強制の手数料根拠",
    "chosen": "`single_order_exact`",
    "reason": "呼び手が単発を強制している"
  },
  {
    "id": "G10",
    "missing": "S6 の次手が二択で、`WARN` の次手が無い",
    "chosen": "`ALLOW` は `call_standard_x402`。`WARN` は `select_alternative`。`>5` では束ねない",
    "reason": "支払い指示を1つにする。`WARN` を標準 x402 に送らない"
  },
  {
    "id": "G11",
    "missing": "`forceSingleOrder` かつ `<0.5` かつ `available=false` の次手",
    "chosen": "`sdk_call` 無。`ALLOW` は標準 x402、`WARN` は代替選択",
    "reason": "仕様は S6 とだけ書く。`available=false` で `protect_pay` を出さない"
  },
  {
    "id": "G12",
    "missing": "`sessionEconomicOk` という入力名",
    "chosen": "false を S6 のガス上振れとして扱う",
    "reason": "S6 403 の「ガス上振れ」に対応する入力名が仕様に無い"
  },
  {
    "id": "G13",
    "missing": "`0.5〜5` の single-order にガス上振れを当てるか",
    "chosen": "当てる（R17/R18）",
    "reason": "S6 は mode を限定していない"
  },
  {
    "id": "G14",
    "missing": "S6 の複数条件が同時のときの優先",
    "chosen": "`>5` を先、次に単発下限、次にガス上振れ",
    "reason": "決定的な拒否を、再試行可の経済性より先にする"
  },
  {
    "id": "G15",
    "missing": "金額不明・未検証・判定欠測の `retryable`",
    "chosen": "false",
    "reason": "(d) 414: 再試行可は `session_uneconomic` と `bridge_unavailable` だけ。一覧にない値は `retryable: false`（フェイルクローズ）。`live_quote_unavailable` も一覧に無いので `false`"
  },
  {
    "id": "G16",
    "missing": "`next_action.reason_code` の値",
    "chosen": "常に `protect.reason_code` と同じ",
    "reason": "§3.3(b) は next_action の kind だけを書き、reason の一致は書いていない。この表の規則で揃える"
  },
  {
    "id": "G17",
    "missing": "カタログ内判定 `null` とカタログ外の区別",
    "chosen": "R03 と R02 で reason を分ける",
    "reason": "掲載済みなのに `not_in_catalog` と言わない"
  },
  {
    "id": "G18",
    "missing": "登録無かつ金額不明の S2/S4",
    "chosen": "仕様どおり S2/S4 のまま。標準 x402 または代替選択",
    "reason": "S2/S4 は金額を条件にしていない。登録有の金額不明（R07〜R10）とは分ける"
  },
  {
    "id": "G19",
    "missing": "登録無かつ金額既知で S2/S4 と S6 が同時に真になる優先",
    "chosen": "評価順 7/8 で S2/S4 を先にする（R05/R06）。S6 には入れない",
    "reason": "S2/S4 は金額を条件にしていない。未登録の `$6`（`above_lite_max`）や、未登録で単発強制の `$0.20`（`below_single_min`）を S6 にすると、未登録を上限超過や単発下限と言い換える。仕様はこの同時成立の優先を書いていない"
  },
  {
    "id": "G20",
    "missing": "計画の `pay_to` か `network` が無いときのライブ 402 額",
    "chosen": "まず使える行に絞る（USDC、正の有限額、`payTo` と `network` が揃う）。0 円・負・非有限・形の壊れた行は一意性を数える前に捨てる。手元のキーで絞った使える行を、`payTo`・`network`・USD 額の組で数える。同じ組の重複は1件。組が1つならその額を既知にする。同じ `payTo`・`network` の正の額が2つ以上違えば未検証。同じ USD でも `payTo` か `network` が違う組が複数なら未検証。両方のキーがあって食い違う行は採用しない。使える行が無く一致する 0 円行だけなら R24",
    "reason": "(a)② 360 はライブ 402 を金額源にする。照合キー欠落を不一致と同じ未検証にすると、検証済み価格が無い登録売り手が支払い経路に入れない。USD 額だけが一意でも受取人か鎖が一意でなければ払わせない。0 円行は支払い額ではないので、正の一意額と並べても一意性を崩さない"
  },
  {
    "id": "G21",
    "missing": "判定が4値以外、またはどの行にも当たらない入力",
    "chosen": "R23。`recommendation_unavailable`、`abort`、`retryable=false`",
    "reason": "最終 return を S3 成功と兼ねない。未知判定で Protect 支払いを出さない"
  },
  {
    "id": "G22",
    "missing": "ライブ 402 取得が throw したとき",
    "chosen": "R25。`protect.reason_code` も `next_action.reason_code` も `live_quote_unavailable`、`abort`、`retryable=false`。評価順は登録有の直後、金額不明より前",
    "reason": "構造化せずに落とさない。台帳が読めたのに売り手の 402 だけ取れないことを `bridge_unavailable` と言わない。§3.3(d) 414: 再試行可は `session_uneconomic` と `bridge_unavailable` だけ。一覧に無いので `retryable=false`、`retry_after_seconds` も付けない。本体判定 `BLOCK` は取得より前に決める"
  },
  {
    "id": "G23",
    "missing": "既知額が 0 以下または非有限",
    "chosen": "R24。`abort`、支払いなし、`protect.reason_code` と `next_action.reason_code` は `invalid_amount_usd`",
    "reason": "(a') 369 は呼び出し元 `amount_usd` の MCP エラー。`suggested_max_usd` とライブ 402 の 0 以下は同じ不正額として支払い指示を出さない。`below_single_min` にしない。検証済み価格が 0 以下なら呼び出し側の額で置き換えない閉じ方"
  },
  {
    "id": "G24",
    "missing": "ライブ 402 本文が 256 KiB を超える",
    "chosen": "ストリームを読みながら数え、超えたらそこで止めて読めない扱い。金額不明、支払いなし",
    "reason": "巨大本文を全部文字列化しない。読めない 402 で Protect 支払いを出さない"
  },
  {
    "id": "G25",
    "missing": "呼び出し額が `1e9` 超",
    "chosen": "R26。`abort`、支払いなし、`protect.reason_code` と `next_action.reason_code` は `invalid_amount_usd`",
    "reason": "(a') は `1e9` 超を `invalid_amount_usd` で拒否する。`above_lite_max` と標準 x402 にはしない"
  },
  {
    "id": "G26",
    "missing": "代替検索の `query` に載せるホスト",
    "chosen": "`URL` として読め、ホストが長さ 3〜80 のときだけ載せる。読めない URL は `query` を付けない",
    "reason": "双方向制御文字をホストに含む文字列は `URL` 構築が失敗し、`query` には入らない。生の計画 URL は載せない"
  }
];
