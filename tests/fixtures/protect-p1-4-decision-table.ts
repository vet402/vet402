/** Machine-readable copy of tests/fixtures/protect-p1-4-decision-table.md. Same row IDs. */

export type ProtectP14DecisionRow = {
  id: string;
  input_summary: string;
  find_ranking: string;
  find_filter: string;
  find_response: string;
  next_action: string;
  alt_mcp_args: string;
  agent_card: string;
  rationale: string;
};

export type ProtectP14InvariantRow = {
  id: string;
  action_kind: string;
  pay_original: string;
  body_sdk_call: string;
};

export type ProtectP14SpecGap = {
  id: string;
  missing: string;
  chosen: string;
  reason: string;
};

export const PROTECT_P14_DECISION_TABLE: readonly ProtectP14DecisionRow[] = [
  {
    id: "D01",
    input_summary: "3フラグすべて off、plain find",
    find_ranking: "Wilson のみ",
    find_filter: "無",
    find_response: "レガシー（protect 欄無し）",
    next_action: "legacy 文字列 / plan に next_action 無し",
    alt_mcp_args: "N/A",
    agent_card: "§3.4(c) off 形",
    rationale: "G1・§3.4(c)",
  },
  {
    id: "D02",
    input_summary: "blend off、`protect_supported=true`",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "400 `protect_ranking_blend_disabled`",
    next_action: "N/A",
    alt_mcp_args: "MCP も同 reason",
    agent_card: "変更無し",
    rationale: "§3.4(b)・G1",
  },
  {
    id: "D03",
    input_summary: "blend off、非空 `capability_tags`（正/未知問わず）",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "400 `protect_ranking_blend_disabled`（**タグ検証より先**）",
    next_action: "N/A",
    alt_mcp_args: "同上",
    agent_card: "変更無し",
    rationale: "§3.4(b)・p14_r_s 低7",
  },
  {
    id: "D04",
    input_summary: "blend on、plain find（フィルタ無し）",
    find_ranking: "SQL 母集団を **FIND_DISCOVERY_FILTER_POOL_SIZE（100）** に広げてから fit → **protect_adjusted_lower_bound** → protect_supported タイブレーク → Wilson",
    find_filter: "無",
    find_response: "P1-4 欄を付与。タグ表が有れば `capability_tags` に登録タグ。タグ表が無ければ 503 にせず `capability_tags` は null と理由（偽の `[]` は返さない）",
    next_action: "funnel 両方 on なら構造化",
    alt_mcp_args: "`{ query }` のみ（**protect_supported を付けない**）",
    agent_card: "funnel に応じる",
    rationale: "§3.1(c)・S4・p14_r_s 中3/中4・p14_grok_next 高1・中4",
  },
  {
    id: "D05",
    input_summary: "blend on、`protect_supported=true` のみ",
    find_ranking: "同 D04",
    find_filter: "registry host+pay_to 一致のみ",
    find_response: "200。タグ表が有れば登録タグ。タグ表が無くても 503 にせず `capability_tags` は null と理由",
    next_action: "N/A",
    alt_mcp_args: "フィルタ時のみ true",
    agent_card: "N/A",
    rationale: "§3.4(b)・p14_r_s 中5・p14_grok_next 高1",
  },
  {
    id: "D06",
    input_summary: "blend on、`capability_tags` 有効、タグ表無し",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "503 `capability_tags_unavailable`",
    next_action: "N/A",
    alt_mcp_args: "同左",
    agent_card: "N/A",
    rationale: "§3.4(b)",
  },
  {
    id: "D07",
    input_summary: "blend on、フィルタ有り、タグ表有り",
    find_ranking: "D04 と同順位",
    find_filter: "tags ∧ 任意で protect_supported",
    find_response: "200 + capability_tags 列",
    next_action: "N/A",
    alt_mcp_args: "フィルタ入力を反映",
    agent_card: "N/A",
    rationale: "§3.4(b)",
  },
  {
    id: "D08",
    input_summary: "funnel 両方 on、plan BLOCK",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "N/A",
    next_action: "`abort` / `score_blocked`、next.sdk_call null",
    alt_mcp_args: "N/A",
    agent_card: "funnel on 形",
    rationale: "§3.3 S5",
  },
  {
    id: "D09",
    input_summary: "funnel 両方 on、plan カタログ外",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "N/A",
    next_action: "`abort` / `not_in_catalog`",
    alt_mcp_args: "N/A",
    agent_card: "N/A",
    rationale: "P1-3 R02",
  },
  {
    id: "D10",
    input_summary: "funnel 両方 on、plan `abort` 系すべて",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "**本文 sdk_call null、pay_original false**",
    next_action: "next と一致",
    alt_mcp_args: "N/A",
    agent_card: "N/A",
    rationale: "p14_r_s 高1・不変条件",
  },
  {
    id: "D11",
    input_summary: "funnel 両方 on、plan `call_sdk_protect_pay`",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "本文 `sdk_call: \"protect_pay\"`、pay_original false",
    next_action: "next と一致",
    alt_mcp_args: "N/A",
    agent_card: "N/A",
    rationale: "仕様どおり単一指示",
  },
  {
    id: "D12",
    input_summary: "funnel 両方 on、WARN 未登録",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "N/A",
    next_action: "check `select_alternative`",
    alt_mcp_args: "mcp_args は **query のみ**（登録者優先は find 順位）",
    agent_card: "N/A",
    rationale: "§3.3 S4・p14_r_s 中4",
  },
  {
    id: "D13",
    input_summary: "blend on、funnel off only",
    find_ranking: "find は D04",
    find_filter: "同左",
    find_response: "同左",
    next_action: "check/plan **legacy**（main 同等）",
    alt_mcp_args: "query のみ",
    agent_card: "off card",
    rationale: "trust-layer-active",
  },
  {
    id: "D14",
    input_summary: "funnel on、blend off",
    find_ranking: "find は D01",
    find_filter: "D02/D03 拒否",
    find_response: "レガシー",
    next_action: "構造化 next_action",
    alt_mcp_args: "protect_supported を付けない",
    agent_card: "safe_pay_plan 非 Protect 文言",
    rationale: "G1",
  },
  {
    id: "D15",
    input_summary: "funnel 両方 on、check の金額解決が throw、verified `$9`",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "N/A",
    next_action: "検証済み額へ戻し S6 `above_lite_max`。`call_sdk_protect_pay` にしない",
    alt_mcp_args: "N/A",
    agent_card: "N/A",
    rationale: "p14_grok_next 中（check 金額）",
  },
  {
    id: "D16",
    input_summary: "funnel 両方 on、check の金額解決が throw、検証済み額なし",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "N/A",
    next_action: "Protect 支払いを勧めない（`call_sdk_protect_pay` にしない）",
    alt_mcp_args: "N/A",
    agent_card: "N/A",
    rationale: "p14_grok_next 中（check 金額）",
  },
  {
    id: "D17",
    input_summary: "funnel 両方 on、plan `call_standard_x402`",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "**本文 pay_original true、標準の x402 手順を残す、sdk_call null**",
    next_action: "next と一致",
    alt_mcp_args: "N/A",
    agent_card: "N/A",
    rationale: "p14_grok_next 中1",
  },
  {
    id: "D18",
    input_summary: "funnel 両方 on、check の金額解決が null、verified `$9`",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "N/A",
    next_action: "throw と同じく検証済み額へ戻し S6 `above_lite_max`。`call_sdk_protect_pay` にしない",
    alt_mcp_args: "N/A",
    agent_card: "N/A",
    rationale: "p14_grok_next 中2",
  },
  {
    id: "D19",
    input_summary: "funnel 両方 on、check の金額解決が null、検証済み額なし",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "N/A",
    next_action: "Protect 支払いを勧めない（`call_sdk_protect_pay` にしない）",
    alt_mcp_args: "N/A",
    agent_card: "N/A",
    rationale: "p14_grok_next 中2",
  },
  {
    id: "D20",
    input_summary: "funnel 両方 on、`loadProtectRegistryForSellers` が throw",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "N/A",
    next_action: "check は ALLOW/WARN/BLOCK を返す。未登録として続行し `call_sdk_protect_pay` にしない。503 にしない",
    alt_mcp_args: "N/A",
    agent_card: "N/A",
    rationale: "p14_grok_next 中3",
  },
  {
    id: "D20_SEC3D",
    input_summary: "D20+§3.3(d): registry unavailable・ALLOW・金額既知",
    find_ranking: "N/A",
    find_filter: "N/A",
    find_response: "N/A",
    next_action:
      "safe_pay_plan は中止しない。`call_standard_x402`・pay_original true・reason_code bridge_unavailable・retryable・30s。seller_not_registered にしない。check は protect_registration unavailable",
    alt_mcp_args: "N/A",
    agent_card: "N/A",
    rationale: "p14_r_y high1 D20+§3.3(d)",
  },
];

export const PROTECT_P14_INVARIANT_TABLE: readonly ProtectP14InvariantRow[] = [
  { id: "I01", action_kind: "`abort`", pay_original: "false", body_sdk_call: "null" },
  { id: "I02", action_kind: "`select_alternative`", pay_original: "false", body_sdk_call: "null" },
  { id: "I03", action_kind: "`call_standard_x402`", pay_original: "true", body_sdk_call: "null" },
  { id: "I04", action_kind: "`call_mcp_tool`", pay_original: "false", body_sdk_call: "null" },
  { id: "I05", action_kind: "`call_sdk_protect_pay`", pay_original: "false", body_sdk_call: "`\"protect_pay\"`" },
];

export const PROTECT_P14_SPEC_GAPS: readonly ProtectP14SpecGap[] = [
  {
    id: "G1",
    missing: "`PROTECT_RANKING_BLEND_ENABLED` 既定 true",
    chosen: "既定 **false**。off 時は D02/D03",
    reason: "既存 find/check/支払いを動かさない。コードは変えない（依頼どおり）",
  },
  {
    id: "G2",
    missing: "blend on でタグ表が無いとき capability_tags 列",
    chosen: "読めないときは `capability_tags` を null と理由。偽の `[]` は返さない。503 は **tags フィルタ時だけ**",
    reason: "プレーン find と protect_supported のみで 503 にしない（p14_r_s 中5・p14_grok_next 高1）",
  },
  {
    id: "G3",
    missing: "S4 の「優先」の MCP 表現",
    chosen: "find 順位の protect_supported タイブレーク。mcp_args に `protect_supported` を付けない",
    reason: "未登録を検索から落とさない（p14_r_s 中4）",
  },
  {
    id: "G4",
    missing: "blend off かつ未知タグ",
    chosen: "D03: blend 拒否を先に返す",
    reason: "文書どおり off は `invalid_query` 系（低7）",
  },
  {
    id: "G5",
    missing: "plain find（blend on）の P1-4 欄",
    chosen: "D04: フィルタ無しでも欄を付与",
    reason: "§3.1(c) の順位を常に掛ける（p14_r_s 中3）",
  },
  {
    id: "G6",
    missing: "blend on の find で SQL `LIMIT` の外側にいる売り手",
    chosen: "母集団は 100 まで広げる。LIMIT の外は順位で拾えない",
    reason: "Wilson 順の SQL 上限より下は、protect_adjusted_lower_bound が高くても結果に出ない（p14_grok_next 中4 の残り）",
  },
];