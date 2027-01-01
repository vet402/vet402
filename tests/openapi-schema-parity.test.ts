// ============================================================
// vet402 — openapi ↔ 実装 ↔ SDK の *スキーマ* パリティ (2026-08-22)
//
// WHY THIS EXISTS. tests/openapi-route-parity.test.ts はパスの網羅だけを検査
// する。だから「エンドポイントは載っているが、応答スキーマにフィールドが
// 足りない」という欠落は素通りした。実際に素通りしたのがこれ:
//
//   docs/openapi.yaml の PayeeScoreResult に `degraded` と
//   `signalsUnavailable` が無かった (2026-08-22 監査で発見)。
//
// この2つは SpendGuard (packages/sdk/src/spend-guard.ts) と TrustGate
// (packages/middleware/src/core.ts) と Python SDK が **金を止める根拠その
// もの**。仕様書だけを見て自作したクライアントは、この2つを知らないまま
// `recommendation` だけで判断し、fail-OPEN する。パスが載っているだけでは
// 契約は守られない。
//
// HOW IT CHECKS. 「手で維持する正典のフィールド一覧」を下の SURFACES に1箇所
// だけ置き、OpenAPI・実装の型・各パッケージの型がすべてそれと一致することを
// 検査する。比較は **構造的** に行う:
//   - TypeScript 側は TypeScript コンパイラ API で AST を歩く。ソース本文への
//     正規表現照合ではないので、整形・コメント・改行の変更で偽陰性にならない。
//   - YAML 側はインデント構造を辿る最小リーダ (このファイル内)。openapi.yaml
//     が使う範囲のマッピングしか解さないが、抽出器が壊れたら空集合を返して
//     **静かに緑になる** のが最悪なので、下の "抽出器そのものの健全性" テスト
//     が既知のフィールドの実在を先に確かめる。
//
// NOT CHECKED HERE (意図的):
//   - packages/middleware の ScoreResponse は「ゲートが読む分だけ」の意図的な
//     部分型なので完全一致は求めない。ただし fail-closed の根拠2つを持つこと
//     は下で別途検査する。
//   - packages/python-sdk はスコア本体を dict のまま扱う設計 (spend_guard.py
//     の PayeeScoreResult = Dict[str, Any]) なので、突合できる型が無い。
//     こちらは packages/python-sdk/tests/ の振る舞いテストが受け持つ。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const ROOT = process.cwd();

// ------------------------------------------------------------------
// 正典: この一覧が OpenAPI・実装・SDK 3者の共通の答えである。
// フィールドを増やすときは実装と同時にここを直す。ここを直さずに実装だけ
// 増やしても、ここを直して実装を直し忘れても、下のテストが落ちる。
// ------------------------------------------------------------------
type Surface = {
  label: string;
  /** components.schemas 配下のパス (末尾は properties を含む) */
  spec: string[];
  /** [ソースファイル, 型名から辿るプロパティ列] */
  impl: Array<[string, string[]]>;
  fields: string[];
  /**
   * 凍結中のパッケージがまだ持っていないフィールド（ソースファイル → フィールド）。理由を必ず書く。
   * その実装だけ比較から外すが、**本当に無いこと**も検査する——凍結が解けて型に足したら、
   * ここを消さない限り赤になる（例外が居残らない）。
   */
  pendingImpl?: Record<string, { fields: string[]; why: string }>;
  /** 公開 OpenAPI に無いがサーバ内部の型だけが持つ欄（presentDecision 等で配信前に落とす）。 */
  internalImpl?: Record<string, { fields: string[]; why: string }>;
};

const SURFACES: Surface[] = [
  {
    // 製品定義書 §9.1（2026-09-02）: /decision の応答。facts と recommendation が
    // 同じ文書に同居することを 4 面（実装・OpenAPI・SDK・MCP）で固定する。
    label: "DecisionResult",
    spec: ["DecisionResult", "properties"],
    impl: [
      ["src/lib/decision/decide.ts", ["DecisionResult"]],
      ["packages/sdk/src/index.ts", ["DecisionResult"]],
      ["packages/mcp-server/src/api-client.ts", ["DecisionResult"]],
    ],
    fields: [
      "evidence_age",
      "subject",
      "role",
      "payer",
      "recommendation",
      "reason_codes",
      "reasons",
      // --- facts を省く経路は無い（§9.1・§15）。消したら仕様違反 ---
      "facts",
      // -----------------------------------------------------------
      // 2026-09-05: 我々自身の支出停止と、その下位コード。停止中は L1 の事実が
      // 更新されないので、これを出さない応答は「新鮮さを装う」ことになる。
      "spending_halted",
      "not_attempted_reason",
      "freshness",
      "evidence",
      "score",
      "degraded",
      "policy",
      "rules_version",
      "registry",
      "scoredAt",
      "cacheExpiresAt",
      "disclaimer",
      // 2026-09-07 ETHOnline / WINDOW_PLAN §16.3: 呼び手の policy（amount_usd / max_per_tx_usd /
      // min_l1_deliveries）を受けたときだけ付く。語は SDK の PayRefuseReason と同じ。
      // クエリが無い応答には**存在しない**（従来と完全一致）ので openapi でも required にしない。
      "caller_policy",
      // 2026-09-29.2: 判定が L1 について読んだ数と時刻（数えた／数えなかった試行・支払い済み未配達・
      // 最後の試行／署名／配達と経過日数）。role=payee では null。
      "l1_basis",
      // 2026-12-08.1: 窓の中で、お金が動いて vet402 が結果を見届けなかった試行の数（判定には使わない・届いた率の分母から外す数）。payee は null。
      "l1_result_unseen",
      // 2026-09-29 監査 5 周目（高）: vet402 が最後に配達を確かめた購入で払った条件（payTo・asset・額・network・
      // scheme・時刻）。呼び手が受け取った 402 と照合する材料。role=payee と未配達では null。
      "verified_terms",
      "refunds",
      // 2026-11-22: vet402 が払って配達を確かめた受取先を網ごとに。402 の (network, payTo) がここに無ければ
      // その網の受取先は未確認（SDK の payee_unverified_on_rail と同じ穴をサーバの応答でも見せる）。payee は []。
      "verified_pay_to_by_network",
      // 2026-12-07（observe のみ）: 載っている payTo が OFAC SDN の公開一覧に当たったか。判定は読まない。payee は []。
      "pay_to_flags",
      "alternatives",
      // 2026-12-06 (SAFE_PAY A2): 入力の形だけのハッシュ。safePay が代わりの売り手へ自動で払う前に、
      // alternatives[].inputShapeHash と一致するかを見る。role=payee と宣言なしは null。
      "inputShapeHash",
      // 2026-12-24.2: この掲載に L0 が無く、同じ URL の別の掲載の読み取りを使った時の1文。それ以外は null。
      "l0_sibling_reading_note",
      // 2026-12-26: network で名指しされたチェーンに出品が無い 200 だけが持つ（SDK 0.15.0 が読む）。
      "network_unmatched",
      // 2026-12-30: network で名指しした網と違う網に、もっと新しい配達がある 200 だけが持つ。
      "other_network_delivery",
      // 2026-12-30.2: 網の決まりで ALLOW を WARN にして出した 200 だけが持つ、記録の判定。
      "listing_recommendation",
    ],
    pendingImpl: {
      "packages/sdk/src/index.ts": {
        fields: ["l1_basis", "reasons", "evidence_age", "refunds", "pay_to_flags", "l1_result_unseen", "l0_sibling_reading_note", "other_network_delivery", "listing_recommendation"],
        why: "SDK は凍結中（2026-09-29）。応答の未知のキーは型に無いだけで実行時はそのまま透過する（reason_codes も文字列のまま通す）。凍結が解けたら型に足してこの例外を消す。inputShapeHash は 2026-12-06 に SDK 0.10.9 の型へ足した。",
      },
      "packages/mcp-server/src/api-client.ts": {
        fields: ["l1_basis", "verified_terms", "reasons", "evidence_age", "verified_pay_to_by_network", "pay_to_flags", "l1_result_unseen", "l0_sibling_reading_note", "other_network_delivery", "listing_recommendation"],
        why: "2026-09-29.2 の判定規則の変更は src/lib/decision の担当範囲で、MCP の型は別担当。実行時は応答をそのまま受ける。型に足したらこの例外を消す。",
      },
    },
    internalImpl: {
      "src/lib/decision/decide.ts": {
        fields: ["catalog_pay_to", "terms_by_network", "per_listing_settlement_readable", "shared_listing_payee"],
        why: "decide() の戻りだけ。REST/MCP/SDK の公開応答は presentDecision が除外する。protect 登録照合と共有掲載の公開赤化の内部材料。",
      },
    },
  },
  {
    label: "CheckSellerDocument.alternatives",
    spec: ["VerdictAlternative", "properties"],
    impl: [["src/lib/alternatives/types.ts", ["VerdictAlternative"]]],
    fields: ["host", "resourceUrl", "network", "deliveredCount", "lastDeliveredAt", "inputShapeHash"],
  },
  {
    label: "SafePayProtectBlockV1",
    spec: ["SafePayProtectBlockV1", "properties"],
    impl: [["src/lib/protect/safe-pay-plan-protect.ts", ["SafePayProtectBlock"]]],
    fields: [
      "available",
      "mode",
      "reason_code",
      "protect_error_code",
      "fee_payer",
      "fee_estimate_basis",
      "fee_base_units",
      "fee_estimate_usd",
      "session_batch_1usd_fee_usd",
      "session_budget_min_usd",
      "session_budget_max_usd",
      "sdk_package",
      "sdk_method",
    ],
  },
  {
    label: "SafePayPlanNextActionV1",
    spec: ["SafePayPlanNextActionV1", "properties"],
    impl: [["src/lib/protect/safe-pay-plan-protect.ts", ["SafePayNextAction"]]],
    fields: ["action_kind", "mcp_tool", "mcp_args", "sdk_call", "protect_recommended", "reason_code"],
  },
  {
    // 呼び手の policy をサーバが当てた結果。`applied` は何を当てたか、`verdict` と `reason_codes` は
    // SDK と同じ語、`not_evaluated` はサーバが**見ていない**床（subgraph は呼び手の鍵でしか読めない）。
    label: "CallerPolicy",
    spec: ["CallerPolicy", "properties"],
    impl: [
      ["src/lib/decision/caller-policy.ts", ["CallerPolicy"]],
      ["packages/sdk/src/index.ts", ["CallerPolicy"]],
      ["packages/mcp-server/src/api-client.ts", ["CallerPolicy"]],
    ],
    fields: ["applied", "verdict", "reason_codes", "not_evaluated"],
  },
  {
    label: "CallerPolicy.applied",
    spec: ["CallerPolicy", "properties", "applied", "properties"],
    impl: [
      ["src/lib/decision/caller-policy.ts", ["CallerPolicy", "applied"]],
      ["packages/sdk/src/index.ts", ["CallerPolicy", "applied"]],
      ["packages/mcp-server/src/api-client.ts", ["CallerPolicy", "applied"]],
    ],
    // 2026-09-07 後段: `require_vet402_allow`（既定 true）で SDK の既定（WARN は拒否）を HTTP でも鏡写しにした。
    fields: ["amount_usd", "max_per_tx_usd", "min_l1_deliveries", "require_vet402_allow"],
  },
  // ------------------------------------------------------------------
  // 2026-09-02 敵対的監査 P1-2: 新規ルート（§7.3 / §9.1）の 200 応答が仕様書に
  // 「{ … } の説明文」としてしか無く、SellerFacts 等が SURFACES の外だった。
  // 実装の型 ⇔ openapi ⇔ SDK 型の 3 面で固定する。
  // ------------------------------------------------------------------
  {
    label: "SellerFacts",
    spec: ["SellerFacts", "properties"],
    impl: [
      ["src/lib/decision/types.ts", ["SellerFacts"]],
      ["packages/sdk/src/index.ts", ["SellerFacts"]],
    ],
    fields: [
      "l0",
      "l1",
      "l2",
      "availability_7d",
      "availability_30d",
      "offer_stability",
      "payees",
      "settlement_30d_real",
      "settlement_30d_raw",
      // vet402 自身の測定購入。分母から外して開示する（2026-09-02 exa.ai の誤 BLOCK）。
      "settlement_30d_test",
      "settlement_30d_measurement",
      "unique_payers_30d_real",
      "wash_dominated",
      "demand_shape",
    ],
  },
  {
    label: "DemandShape",
    spec: ["DemandShape", "properties"],
    impl: [
      ["src/lib/decision/types.ts", ["DemandShape"]],
      ["packages/sdk/src/index.ts", ["DemandShape"]],
    ],
    fields: [
      "window_days",
      "distinct_payers",
      "settlements",
      "top_payer_amount_share",
      "hhi",
      "repeat_payer_share",
      "excluded_vet402_settlements",
      "basis",
      "note",
    ],
  },
  {
    label: "SellerFacts.l1",
    spec: ["SellerFacts", "properties", "l1", "properties"],
    impl: [
      ["src/lib/decision/types.ts", ["SellerFacts", "l1"]],
      ["packages/sdk/src/index.ts", ["SellerFacts", "l1"]],
    ],
    fields: [
      "n_delivered",
      "n_settled",
      "n_attempts",
      // 2026-09-08: settled だが 4xx（我々の要求の形）。n_attempts に含めるが判定は保留。
      "n_inconclusive",
      // 旧名（n_inconclusive と同値・deprecated）。互換のため残す。
      "n_probe_error",
      "p50_ms",
      "p95_ms",
      "last_purchase_id",
      "observed_at",
      // 2026-09-05: 最後に「試した」時刻。observed_at（最後に払った時刻）と別物で、
      // 署名前に終わった試行でも立つ。未試行・停止・陳腐化の区別がこれで付く。
      "last_attempt_at",
    ],
  },
  {
    label: "SellerFacts.l2",
    spec: ["SellerFacts", "properties", "l2", "properties"],
    impl: [
      ["src/lib/decision/types.ts", ["SellerFacts", "l2"]],
      ["packages/sdk/src/index.ts", ["SellerFacts", "l2"]],
    ],
    // §6.3（2026-09-02 監査 P1-11）: mismatch の根拠——宣言・応答・差分のハッシュと欠落キー。
    fields: ["status", "declaration_hash", "response_hash", "diff_hash", "missing_keys", "observed_at"],
  },
  {
    // ETHOnline 2026 / WINDOW_PLAN §2 #3: evidence の 1 行は **どの台帳が答えたか** を
    // 自分で名乗る。payOrRefuse は同じ配列に vet402 の行と The Graph subgraph の行を
    // 混ぜて返すので、行の形が 4 面（実装・OpenAPI・SDK 型・MCP スキーマ）で 1 つで
    // なければ、読み手は源を区別できないまま 2 つの台帳の観測を 1 つの束として読む。
    label: "Evidence",
    spec: ["Evidence", "properties"],
    impl: [
      ["src/lib/decision/types.ts", ["Evidence"]],
      ["packages/sdk/src/index.ts", ["Evidence"]],
      ["packages/mcp-server/src/api-client.ts", ["Evidence"]],
    ],
    fields: [
      "level",
      // 源の名前。これが無い行は「2 つの台帳のどちらの観測か」を言えない。
      "source",
      "purchase_id",
      "observation_id",
      "url",
      // §6.3 L2 の根拠ハッシュ。
      "declaration_hash",
      "response_hash",
      "diff_hash",
      "missing_keys",
      // 2026-09-29.3（監査 6 周目）: L2 の不一致の中身（記録してあるもの）。missing_keys が空の不一致は unexplained。
      "mismatch_kind",
      "content_type",
      // --- source: "subgraph" の行だけが持つ、live を読んだことの証跡（§15）---
      "subgraphId",
      "block",
      "deployment",
      "queriedAt",
      // その源が知っている件数。**源をまたいで足さない**（D16）。
      "receipts",
    ],
    pendingImpl: {
      "packages/sdk/src/index.ts": {
        fields: ["mismatch_kind", "content_type"],
        why: "SDK は凍結中（2026-09-29）。L2 の evidence 行は応答をそのまま透過する（型に無いだけ）。凍結が解けたら型に足してこの例外を消す。",
      },
      "packages/mcp-server/src/api-client.ts": {
        fields: ["mismatch_kind", "content_type"],
        why: "2026-09-29.3 の判定の変更は src/lib/decision の担当範囲で、MCP の型は別担当。実行時は応答をそのまま受ける。型に足したらこの例外を消す。",
      },
    },
  },
  {
    label: "BuyerFacts",
    spec: ["BuyerFacts", "properties"],
    impl: [
      ["src/lib/decision/types.ts", ["BuyerFacts"]],
      ["packages/sdk/src/index.ts", ["BuyerFacts"]],
    ],
    fields: [
      "settled_count_30d",
      "unique_payees_30d",
      "short_interval_payment_rate",
      "retry_burst_rate",
      "sybil",
      "erc8004",
      "first_seen",
      "last_seen",
    ],
  },
  {
    label: "CensusSummary",
    spec: ["CensusSummary", "properties"],
    impl: [
      ["src/lib/settlements/census.ts", ["CensusSummary"]],
      ["packages/sdk/src/index.ts", ["CensusSummary"]],
    ],
    fields: [
      "chain",
      "window",
      "settlements_raw",
      "settlements_real",
      "wash",
      "attribution",
      "unique_payers_raw",
      "unique_payers_real",
      "unique_payees_real",
      "endpoints_with_real_settlement",
      "by_source",
      // 2026-09-05: 索引がいつから存在するか。window は求めた期間であって
      // 持っている期間ではない（本番は Base 13 日 / Solana 46 日）。
      "indexed_since",
      "definition",
      "disclaimer",
      "retrievedAt",
    ],
  },
  {
    label: "CensusSummary.indexed_since",
    spec: ["CensusSummary", "properties", "indexed_since", "properties"],
    impl: [
      ["src/lib/settlements/census.ts", ["CensusSummary", "indexed_since"]],
      ["packages/sdk/src/index.ts", ["CensusSummary", "indexed_since"]],
    ],
    fields: [
      "all",
      "byChain",
      "all_chains_since",
      "window_requested_days",
      "window_covered_days",
      "window_fully_covered",
      "note",
    ],
  },
  {
    label: "ResolveResult",
    spec: ["ResolveResult", "properties"],
    impl: [
      ["src/lib/resolve/lookup.ts", ["ResolveResult"]],
      ["packages/sdk/src/index.ts", ["ResolveResult"]],
    ],
    fields: ["query", "resource", "endpoints", "payees", "settlement", "settlement_not_found", "not_found", "method_fallback", "network_unmatched", "exact_match", "note", "disclaimer"],
    pendingImpl: {
      "packages/sdk/src/index.ts": {
        // 2026-12-16: method_fallback も同じ扱い（SDK の判定は resource だけを読み、method_fallback では払わない）。
        // 2026-12-30: network_unmatched も同じ扱い（SDK は decision の network_unmatched を読んで止まる）。
        fields: ["not_found", "method_fallback", "network_unmatched", "exact_match", "note"],
        why:
          "2026-09-29 再監査（DX）でサーバに not_found を足したが、packages/sdk は Tokyo の審査中で凍結。" +
          "SDK の resolve は JSON をそのまま返すので実行時には届く。凍結が解けたら型に足してここを消す",
      },
    },
  },
  {
    label: "EndpointRef",
    spec: ["EndpointRef", "properties"],
    impl: [
      ["src/lib/resolve/lookup.ts", ["EndpointRef"]],
      ["packages/sdk/src/index.ts", ["EndpointRef"]],
    ],
    fields: [
      "endpoint_id",
      "resource_id",
      "observatory_id",
      "canonical_url",
      "method",
      "payee_id",
      "catalog_status",
      "first_seen",
      "last_seen",
    ],
  },
  {
    label: "SettlementRef",
    spec: ["SettlementRef", "properties"],
    impl: [
      ["src/lib/resolve/lookup.ts", ["SettlementRef"]],
      ["packages/sdk/src/index.ts", ["SettlementRef"]],
    ],
    fields: [
      "purchase_id",
      "chain",
      "tx_hash",
      "payer_id",
      "payee_id",
      "amount",
      "asset",
      "block_time",
      "block_time_source",
      "attribution",
      "wash_flag",
      "resource_id",
      "endpoint_id",
    ],
  },
  {
    label: "CorrectionRow",
    spec: ["CorrectionRow", "properties"],
    impl: [["src/lib/observatory/corrections.ts", ["CorrectionRow"]]],
    fields: ["id", "subject_type", "subject_id", "level", "before", "after", "reason", "dispute_id", "created_at", "settlement_path"],
  },
  {
    label: "L0Accuracy",
    spec: ["L0Accuracy", "properties"],
    impl: [["src/lib/scoring/l0-accuracy.ts", ["L0Accuracy"]]],
    fields: [
      "window_days",
      "published_fail",
      "false_fail",
      "false_fail_rate",
      "published_pass",
      "false_pass",
      "false_pass_rate",
      "min_sample",
      "slo",
    ],
  },
  {
    label: "SloSnapshot",
    spec: ["SloSnapshot", "properties"],
    impl: [["src/lib/scoring/l0-accuracy.ts", ["SloSnapshot"]]],
    fields: [
      "l1_probe_error_rate_pct",
      // 2026-09-29: 率の分子・分母と同じ 7 日の保留件数（/accuracy が 3 つの似た数を区別して書くため）。
      "l1_7d",
      "c1_l0_within_36h_pct",
      "c2_l1_within_48h_pct",
      "reverse_lookup_confirmed_within_60s_pct",
      "published_failure_evidence_complete_pct",
      "unmeasured",
      "targets",
    ],
  },
  {
    label: "CoverageWeekly",
    spec: ["CoverageWeekly", "properties"],
    impl: [["src/lib/observatory/coverage-report.ts", ["CoverageWeekly"]]],
    fields: [
      "window_days",
      "listed",
      "l0_measured",
      "l0_measured_pct",
      "l1_measured",
      "l1_measured_pct",
      "real_settlements",
      "raw_settlements",
      "definition",
    ],
  },
  {
    label: "PayeeScoreResult",
    spec: ["PayeeScoreResult", "properties"],
    impl: [
      ["src/lib/scoring/payee-engine.ts", ["PayeeScoreResult"]],
      ["packages/sdk/src/index.ts", ["PayeeScoreResult"]],
      ["packages/mcp-server/src/api-client.ts", ["PayeeScoreResult"]],
    ],
    fields: [
      "payee",
      "score",
      "recommendation",
      "dataDepth",
      // --- 金を止める2つ。消したら fail-OPEN になる (冒頭コメント参照) ---
      "degraded",
      "signalsUnavailable",
      // -------------------------------------------------------------
      "signals",
      "scoredAt",
      "cacheExpiresAt",
      "disclaimer",
    ],
  },
  {
    label: "PayeeSignals",
    spec: ["PayeeSignals", "properties"],
    impl: [
      ["src/lib/scoring/payee-engine.ts", ["PayeeScoreResult", "signals"]],
      ["packages/sdk/src/index.ts", ["PayeeScoreResult", "signals"]],
      ["packages/mcp-server/src/api-client.ts", ["PayeeScoreResult", "signals"]],
    ],
    fields: ["receiving", "walletHealth", "drainPattern", "outcomeHistory", "flags"],
  },
  {
    label: "PayeeSignals.receiving",
    spec: ["PayeeSignals", "properties", "receiving", "properties"],
    impl: [
      ["src/lib/scoring/payee-engine.ts", ["PayeeScoreResult", "signals", "receiving"]],
      ["packages/sdk/src/index.ts", ["PayeeScoreResult", "signals", "receiving"]],
      ["packages/mcp-server/src/api-client.ts", ["PayeeScoreResult", "signals", "receiving"]],
    ],
    fields: [
      "paymentCount",
      "uniqueDays",
      "distinctPayers",
      "score",
      "l1DeliveryCount",
      "l1DistinctBuyers",
      // 2026-08-26: 「我々が実費で払って届かなかった」記録。最終スコアの天井に
      // 効かせている以上、根拠を公開面へ出す。
      "l1Settled",
      "l1PaidNeverSettled",
      "l1NonSettlingDays",
      "l1PendingVerification",
      "l1NonDeliveryReason",
    ],
  },
  {
    label: "PayeeSignals.walletHealth",
    spec: ["PayeeSignals", "properties", "walletHealth", "properties"],
    impl: [
      ["src/lib/scoring/payee-engine.ts", ["PayeeScoreResult", "signals", "walletHealth"]],
      ["packages/sdk/src/index.ts", ["PayeeScoreResult", "signals", "walletHealth"]],
      ["packages/mcp-server/src/api-client.ts", ["PayeeScoreResult", "signals", "walletHealth"]],
    ],
    fields: ["ageDays", "txCount", "isBurner", "score"],
  },
  {
    label: "PayeeSignals.drainPattern",
    spec: ["PayeeSignals", "properties", "drainPattern", "properties"],
    impl: [
      ["src/lib/scoring/payee-engine.ts", ["PayeeScoreResult", "signals", "drainPattern"]],
      ["packages/sdk/src/index.ts", ["PayeeScoreResult", "signals", "drainPattern"]],
      ["packages/mcp-server/src/api-client.ts", ["PayeeScoreResult", "signals", "drainPattern"]],
    ],
    fields: [
      "detected",
      "drainRatio",
      "outgoingCount",
      "incomingCount",
      "score",
      // 読めなかった資産レグ。非空 = drain の視界が部分的、という開示。
      "unmeasured",
    ],
  },
  {
    label: "PayeeSignals.outcomeHistory",
    spec: ["PayeeSignals", "properties", "outcomeHistory", "properties"],
    impl: [
      ["src/lib/scoring/payee-engine.ts", ["PayeeScoreResult", "signals", "outcomeHistory"]],
      ["packages/sdk/src/index.ts", ["PayeeScoreResult", "signals", "outcomeHistory"]],
      ["packages/mcp-server/src/api-client.ts", ["PayeeScoreResult", "signals", "outcomeHistory"]],
    ],
    fields: ["types", "adjustment"],
  },
  {
    label: "TrustSignals.x402",
    spec: ["TrustSignals", "properties", "x402", "properties"],
    impl: [
      ["src/lib/scoring/types.ts", ["TrustSignals", "x402"]],
      ["packages/sdk/src/index.ts", ["TrustScoreResult", "signals", "x402"]],
      ["packages/mcp-server/src/api-client.ts", ["TrustScoreResult", "signals", "x402"]],
    ],
    fields: [
      "paymentCount",
      "uniqueDays",
      "score",
      // 2026-08-14 の L1 観測購買。エンジンが返しているのに SDK 型が狭かった。
      "l1PurchaseCount",
      "l1DistinctSellers",
    ],
  },
  {
    label: "PriceReferenceV1",
    spec: ["PriceReferenceV1", "properties"],
    impl: [["src/lib/price-reference/types.ts", ["PriceReferenceV1"]]],
    fields: [
      "type",
      "input",
      "status",
      "listings_n",
      "distinct_settled_30d",
      "price_usd",
      "delivered_rate_30d",
      "effective_price_median_usd",
      "delivered_per_dollar",
      "protect_pass_rate_30d",
      "signature_envelope",
    ],
  },
];

/**
 * 常に応答本文に載るフィールド (OpenAPI の required にも入るべきもの)。
 * PayeeScoreResult は実装 (payee-engine.ts の result リテラル) が全項目を
 * 無条件に組み立てるので、10項目すべてが required。
 */
const PAYEE_SCORE_RESULT_REQUIRED = SURFACES.find((s) => s.label === "PayeeScoreResult")!.fields;

/**
 * fail-closed の根拠フィールド。SURFACES を誰かが雑に編集しても、これだけは
 * 独立に落ちるように二重化してある。middleware は意図的な部分型なので
 * 「含むこと」だけを見る。
 */
const FAIL_CLOSED_FIELDS = ["degraded", "signalsUnavailable"] as const;

// ------------------------------------------------------------------
// YAML 最小リーダ (インデント構造を辿る。openapi.yaml が使う範囲のみ)
// ------------------------------------------------------------------
const indentOf = (line: string) => line.length - line.trimStart().length;

function minIndent(lines: string[]): number {
  let m = Number.POSITIVE_INFINITY;
  for (const l of lines) {
    if (l.trim() === "" || l.trimStart().startsWith("#")) continue;
    m = Math.min(m, indentOf(l));
  }
  return m;
}

/** `key:` の直下のブロック (その行より深いインデントの連続行) を返す。 */
function subBlock(lines: string[], key: string): string[] | null {
  const ind = minIndent(lines);
  const start = lines.findIndex(
    (l) => indentOf(l) === ind && new RegExp(`^\\s*${key}:`).test(l),
  );
  if (start === -1) return null;
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (l.trim() === "") {
      out.push(l);
      continue;
    }
    if (indentOf(l) <= ind) break;
    out.push(l);
  }
  return out;
}

function blockAtPath(lines: string[], path: string[]): string[] | null {
  let cur: string[] | null = lines;
  for (const key of path) {
    if (cur === null) return null;
    cur = subBlock(cur, key);
  }
  return cur;
}

/** ブロック直下のマッピングキー名 (`foo:` / `foo: { … }` の両方)。 */
function childKeys(lines: string[]): string[] {
  const ind = minIndent(lines);
  const out: string[] = [];
  for (const l of lines) {
    if (indentOf(l) !== ind) continue;
    const m = /^\s*([A-Za-z0-9_]+):/.exec(l);
    if (m) out.push(m[1]);
  }
  return out;
}

/** ブロックリスト (`- foo`) とインラインリスト (`[a, b]`) の両方を読む。 */
function scalarList(lines: string[]): string[] {
  const ind = minIndent(lines);
  const items: string[] = [];
  for (const l of lines) {
    if (indentOf(l) !== ind) continue;
    const m = /^\s*-\s*(\S+)\s*$/.exec(l);
    if (m) items.push(m[1]);
  }
  return items;
}

function specSchemas(): string[] {
  const spec = readFileSync(join(ROOT, "docs/openapi.yaml"), "utf8").split("\n");
  const schemas = blockAtPath(spec, ["components", "schemas"]);
  assert.ok(schemas, "components.schemas がスペックから読めない — 抽出器が壊れている");
  return schemas;
}

// ------------------------------------------------------------------
// TypeScript AST リーダ (型エイリアスのメンバ名を構造的に取り出す)
// ------------------------------------------------------------------
const sourceCache = new Map<string, ts.SourceFile>();

function sourceOf(rel: string): ts.SourceFile {
  const cached = sourceCache.get(rel);
  if (cached) return cached;
  const sf = ts.createSourceFile(
    rel,
    readFileSync(join(ROOT, rel), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  sourceCache.set(rel, sf);
  return sf;
}

function aliasType(sf: ts.SourceFile, name: string): ts.TypeNode | null {
  for (const st of sf.statements) {
    if (ts.isTypeAliasDeclaration(st) && st.name.text === name) return st.type;
  }
  return null;
}

/** インライン型リテラルも、同ファイル内の別エイリアスへの参照も、同じに扱う。 */
function resolveLiteral(sf: ts.SourceFile, node: ts.TypeNode | undefined | null): ts.TypeLiteralNode | null {
  if (!node) return null;
  if (ts.isTypeLiteralNode(node)) return node;
  if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
    return resolveLiteral(sf, aliasType(sf, node.typeName.text));
  }
  return null;
}

/** `["PayeeScoreResult", "signals", "receiving"]` → そのオブジェクトのメンバ名。 */
function membersAtPath(rel: string, path: string[]): string[] | null {
  const sf = sourceOf(rel);
  let node = resolveLiteral(sf, aliasType(sf, path[0]));
  for (const seg of path.slice(1)) {
    if (!node) return null;
    const member = node.members.find(
      (m) => ts.isPropertySignature(m) && m.name.getText(sf) === seg,
    ) as ts.PropertySignature | undefined;
    if (!member) return null;
    node = resolveLiteral(sf, member.type);
  }
  if (!node) return null;
  return node.members.filter(ts.isPropertySignature).map((m) => m.name.getText(sf));
}

const sorted = (xs: string[]) => [...xs].sort();

// ------------------------------------------------------------------
// 抽出器そのものの健全性 — 空集合を返して静かに緑になるのを防ぐ
// ------------------------------------------------------------------
test("抽出器が実際にスキーマと型を読めている (空集合で緑にならない)", () => {
  const schemas = specSchemas();
  assert.ok(
    childKeys(schemas).length >= 20,
    `components.schemas のスキーマ数が少なすぎる (${childKeys(schemas).length}) — YAML リーダが壊れている`,
  );
  const props = blockAtPath(schemas, ["PayeeScoreResult", "properties"]);
  assert.ok(props, "PayeeScoreResult.properties が読めない");
  assert.ok(childKeys(props).includes("payee"), "既知のフィールド payee すら読めていない");

  const impl = membersAtPath("src/lib/scoring/payee-engine.ts", ["PayeeScoreResult"]);
  assert.ok(impl && impl.includes("payee"), "実装の PayeeScoreResult を AST から読めていない");

  const nested = membersAtPath("packages/sdk/src/index.ts", [
    "PayeeScoreResult",
    "signals",
    "receiving",
  ]);
  assert.ok(
    nested && nested.includes("paymentCount"),
    "入れ子 (signals.receiving) を AST から辿れていない",
  );
});

// ------------------------------------------------------------------
// 本体
// ------------------------------------------------------------------
for (const surface of SURFACES) {
  test(`openapi の ${surface.label} が正典のフィールド一覧と一致する`, () => {
    const block = blockAtPath(specSchemas(), surface.spec);
    assert.ok(block, `docs/openapi.yaml に ${surface.spec.join(".")} が無い`);
    assert.deepEqual(
      sorted(childKeys(block)),
      sorted(surface.fields),
      `docs/openapi.yaml の ${surface.label} が実装と食い違っている。` +
        "仕様書だけを見て書かれたクライアントは、ここに無いフィールドを読まない。",
    );
  });

  for (const [rel, path] of surface.impl) {
    test(`${rel} の ${path.join(".")} が正典のフィールド一覧と一致する`, () => {
      const members = membersAtPath(rel, path);
      assert.ok(members, `${rel} に型 ${path.join(".")} が見つからない`);
      const pending = surface.pendingImpl?.[rel];
      if (pending) {
        assert.ok(pending.why.length > 0, "pendingImpl には理由が要る");
        for (const f of pending.fields) {
          assert.ok(!members.includes(f), `${rel} は ${f} を持った: pendingImpl の例外を消す`);
        }
      }
      const internal = surface.internalImpl?.[rel];
      if (internal) {
        assert.ok(internal.why.length > 0, "internalImpl には理由が要る");
      }
      let expected = pending ? surface.fields.filter((f) => !pending.fields.includes(f)) : [...surface.fields];
      if (internal) expected = [...expected, ...internal.fields];
      assert.deepEqual(
        sorted(members),
        sorted(expected),
        `${rel} の ${surface.label} が正典と食い違っている。` +
          "型が API 応答より狭いと、そのフィールドを読む理由が利用者に伝わらない。",
      );
    });
  }
}

test("PayeeScoreResult の全フィールドが openapi の required に入っている", () => {
  // 実装 (payee-engine.ts の result リテラル) は10項目すべてを無条件に組み立てる。
  // optional にすると「来ないこともある」と読まれ、degraded 未検査の言い訳になる。
  const required = blockAtPath(specSchemas(), ["PayeeScoreResult", "required"]);
  assert.ok(required, "PayeeScoreResult.required が読めない");
  assert.deepEqual(sorted(scalarList(required)), sorted(PAYEE_SCORE_RESULT_REQUIRED));
});

test("fail-closed の根拠フィールドが仕様書・実装・全パッケージに在る", () => {
  const specProps = childKeys(blockAtPath(specSchemas(), ["PayeeScoreResult", "properties"])!);
  const specRequired = scalarList(blockAtPath(specSchemas(), ["PayeeScoreResult", "required"])!);

  for (const field of FAIL_CLOSED_FIELDS) {
    assert.ok(
      specProps.includes(field),
      `docs/openapi.yaml の PayeeScoreResult に ${field} が無い。` +
        "これが無いと、仕様書だけを見て自作したクライアントは fail-OPEN する。",
    );
    assert.ok(
      specRequired.includes(field),
      `docs/openapi.yaml の PayeeScoreResult.required に ${field} が無い。` +
        "optional だと「無いこともある」と読まれ、検査しない実装が正当化される。",
    );

    for (const rel of [
      "src/lib/scoring/payee-engine.ts",
      "packages/sdk/src/index.ts",
      "packages/mcp-server/src/api-client.ts",
    ]) {
      const members = membersAtPath(rel, ["PayeeScoreResult"]);
      assert.ok(
        members?.includes(field),
        `${rel} の PayeeScoreResult に ${field} が無い`,
      );
    }

    // middleware の ScoreResponse は「ゲートが読む分だけ」の意図的な部分型。
    // 完全一致は求めないが、金を止める根拠2つを落としたら fail-OPEN するので
    // ここだけは含有を検査する。
    const gateFields = membersAtPath("packages/middleware/src/core.ts", ["ScoreResponse"]);
    assert.ok(
      gateFields?.includes(field),
      `packages/middleware/src/core.ts の ScoreResponse に ${field} が無い — ` +
        "TrustGate がその根拠でブロックできなくなる",
    );
  }
});

test("AccuracyReport が l0 / slo / coverageWeekly を持ち、それぞれの schema を参照する", () => {
  const props = blockAtPath(specSchemas(), ["AccuracyReport", "properties"]);
  assert.ok(props, "AccuracyReport.properties が読めない");
  const keys = childKeys(props);
  for (const [key, ref] of [
    ["l0", "L0Accuracy"],
    ["slo", "SloSnapshot"],
    ["coverageWeekly", "CoverageWeekly"],
  ] as const) {
    assert.ok(keys.includes(key), `AccuracyReport に ${key} が無い（実装は返している）`);
    const block = subBlock(props, key)!.join("\n");
    assert.ok(block.includes(`#/components/schemas/${ref}`), `AccuracyReport.${key} が ${ref} を参照していない`);
  }
});

test("DecisionResult.facts は SellerFacts | BuyerFacts を参照する（Record 扱いにしない）", () => {
  const props = blockAtPath(specSchemas(), ["DecisionResult", "properties"]);
  assert.ok(props, "DecisionResult.properties が読めない");
  const facts = subBlock(props, "facts")!.join("\n");
  assert.ok(facts.includes("#/components/schemas/SellerFacts"), "DecisionResult.facts が SellerFacts を参照していない");
  assert.ok(facts.includes("#/components/schemas/BuyerFacts"), "DecisionResult.facts が BuyerFacts を参照していない");
});

test("新規ルートの 200 が components の schema を参照する（説明文だけで済ませない）", () => {
  const spec = readFileSync(join(ROOT, "docs/openapi.yaml"), "utf8");
  for (const [path, ref] of [
    ["/api/v1/resolve:", "ResolveResult"],
    ["/api/v1/resources/{resourceId}:", "ResourceResponse"],
    ["/api/v1/endpoints/{endpointId}:", "EndpointResponse"],
    ["/api/v1/payees/{address}/endpoints:", "PayeeEndpointsResponse"],
    ["/api/v1/endpoints/{endpointId}/payees:", "EndpointPayeesResponse"],
    ["/api/v1/observatory/endpoints/{id}/facts:", "EndpointFactsResponse"],
    ["/api/v1/census/summary:", "CensusSummary"],
    ["/api/v1/observatory/corrections:", "CorrectionsResponse"],
  ] as const) {
    const start = spec.indexOf(`\n  ${path}`);
    assert.ok(start !== -1, `${path} が paths に無い`);
    const next = spec.indexOf("\n  /api/", start + 1);
    const block = spec.slice(start, next === -1 ? undefined : next);
    assert.ok(block.includes(`#/components/schemas/${ref}`), `${path} の 200 が ${ref} を参照していない`);
  }
});

test("payOrRefuse の行（PayEvidenceRow）は Evidence の部分集合——同じ配列に混ざる行の形が割れない", () => {
  // payOrRefuse は /decision の行（source: vet402）と The Graph から読んだ行
  // （source: subgraph）を **1 つの配列**に入れて返す。片方だけにフィールドが
  // 増えると、同じ配列の中で行の形が 2 通りになり、読み手は「その行に何が
  // 載りうるか」を源ごとに覚えなければならなくなる。ここで包含を固定しておく。
  const row = membersAtPath("packages/sdk/src/pay-or-refuse.ts", ["PayEvidenceRow"]);
  const canon = membersAtPath("packages/sdk/src/index.ts", ["Evidence"]);
  assert.ok(row && row.includes("source"), "PayEvidenceRow を AST から読めていない");
  assert.ok(canon && canon.includes("source"), "Evidence を AST から読めていない");
  const extra = row.filter((f) => !canon.includes(f));
  assert.deepEqual(extra, [], "PayEvidenceRow にしか無いフィールド（Evidence 側にも足す）");
});
