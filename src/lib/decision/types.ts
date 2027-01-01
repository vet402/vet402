// ============================================================
// §8 双方信用の「事実」。信用はスコアではない。先に事実、あとで判定。
// L0–L2 は測定記録。trustScore をここに入れてはならない（§8.3）。
// ============================================================

export type L0Status = "pass" | "fail" | "unverified";
export type Dialect = "v1" | "v2" | "both" | "unpayable" | "mpp";
/**
 * not_checked（2026-09-29 監査 7 周目）: 出品は出力の宣言を持つが、直近の配達を宣言と照合できていない（配達が無い・本文を
 * 読み切れなかった・照合の前の行）。判定は WARN（l2_not_checked）。宣言の無い出品だけが undeclared。
 */
export const L2_STATUSES = ["conform", "mismatch", "undeclared", "not_checked"] as const;
export type L2Status = (typeof L2_STATUSES)[number];
export type OfferStability = "stable" | "drifting" | "unknown";

/** 需要の形（情報のみ。判定・スコアには使わない）。 */
export type DemandShape = {
  window_days: number;
  distinct_payers: number;
  settlements: number;
  top_payer_amount_share: number | null;
  hhi: number | null;
  repeat_payer_share: number | null;
  excluded_vet402_settlements: number;
  basis: "amount" | "count";
  note: "The shape of demand, not a finding of fraud.";
};

/**
 * `l1_not_attempted` の下位コード（2026-09-05・追加のみ。既存の reason_codes は変えない）。
 *
 * **実際に判別できる値しか置かない。** 「まだ順番が回っていない」は我々が確かめて
 * いないので語彙に入れない——確かめていない理由を書くのは、停止や欠測を
 * 売り手の落ち度に見せるのと同じ種類の嘘になる。
 *
 *   spending_halted    vet402 自身が支出を止めている（runtime_flags.l1_spending_halt が
 *                      立っている、またはこの相手の最終試行が `halted` で終わっている）。
 *                      **我々の状態であって売り手の状態ではない。**
 *   no_eligible_accept 壁が機械的に払える accept を出さなかったので署名に至らなかった
 *                      （台帳の status = 'no_eligible_accept'）。
 *
 * ここに無い署名前の終わり方（over_cap / price_mismatch / payto_mismatch …）は
 * null になる。「理由が無い」ではなく「この 2 語では言わない」——それらは既に
 * 公開の決定台帳（/api/v1/observatory/decisions・refused_* の語彙）が持っている。
 * 2026-09-05 本番: 一度も署名していない endpoint 30 件の最終 status は
 * no_eligible_accept 13 / over_cap 13 / price_mismatch 2 / no_402 1 / payto_mismatch 1。
 */
export type NotAttemptedReason = "spending_halted" | "no_eligible_accept";

/** §8.1 売り手事実（Resource / Endpoint / Payee）。 */
export type SellerFacts = {
  l0: { status: L0Status; observed_at: string | null; dialect: Dialect | null; fail_reason: string | null };
  l1: {
    n_delivered: number;
    n_settled: number;
    n_attempts: number;
    /**
     * 2026-09-08: 決済は確定したが有料応答が HTTP 4xx——我々のリクエスト（例: POST に
     * `{}`・API キー無し）の形で説明がつくので、配達の判定を**保留**にした行の数。
     * n_attempts / n_settled には**数える**（金は動いた。/purchases の inconclusiveCount と
     * 同じ集合）。売り手の不履行には数えない（rules.ts は conclusive = n_attempts −
     * n_inconclusive で BLOCK / never_delivered を読む）。
     */
    n_inconclusive: number;
    /**
     * @deprecated 2026-09-08 から n_inconclusive と同値。以前は「n_attempts に数えない
     * こちら側の失敗」だったが、同じ行を /purchases が attempt として数えており、
     * 「金が 10 回動いた」相手が「未試行」と公開されていた。互換のため残す。
     */
    n_probe_error: number;
    p50_ms: number | null;
    p95_ms: number | null;
    last_purchase_id: string | null;
    observed_at: string | null;
    /**
     * 2026-09-05: この Resource に対して L1 を **最後に試した** 時刻（ISO8601 UTC・
     * 一度も試していなければ null）。observed_at（最後に**払った**時刻）と別物で、
     * 署名前に終わった試行（no_eligible_accept / over_cap / halted …）でも立つ。
     *
     * WHY: 09-05 の実行時キルスイッチ以降、停止中は L1 の事実が更新されない。
     * この 1 つが無いと、読み手は「まだ測っていない」「我々が止めていて測れない」
     * 「昔測ったきり古い」を区別できず、全部 n_attempts = 0 として同じ顔で読む。
     * 鮮度を出さないことは、新鮮さを装うことと同じになる。
     * 窓は 30 日に切らない——切ると 31 日前の試行が「一度も無い」と読める。
     */
    last_attempt_at: string | null;
  };
  /**
   * §6.3（2026-09-02 監査 P1-11）: mismatch の公開には宣言ハッシュ・応答ハッシュ・差分ハッシュ
   * （欠落キーの機械可読差分の sha256）を付ける。生の有料コンテンツは出さない。
   * response_hash は conform でも出す（第三者が同じ本文から再計算できる）。diff_hash / missing_keys
   * は mismatch のときだけ。詳細の無い旧行は null（捏造しない）。
   */
  l2: {
    status: L2Status;
    declaration_hash: string | null;
    response_hash: string | null;
    diff_hash: string | null;
    missing_keys: string[] | null;
    observed_at: string | null;
  };
  availability_7d: number | null;
  availability_30d: number | null;
  offer_stability: OfferStability;
  payees: string[];
  /** 判定では常に数える。公開で共有 payTo・価格の掲載のときは載せない。 */
  settlement_30d_real: number;
  settlement_30d_raw: number;
  /** raw のうち vet402 自身の測定購入（wash_flag test）。分母から外して開示する。 */
  settlement_30d_test: number;
  /**
   * raw のうち、公開一覧の他社の測定・点検サービス（wash_flag measurement）。
   * test とは別に数える。real からも wash_dominated の分母からも外す。
   */
  settlement_30d_measurement: number;
  unique_payers_30d_real: number;
  /**
   * 実需決済がほぼ無いのに掲載だけ厚い（§8.3 BLOCK 条件）。分母は第三者の raw
   * （raw − test − measurement）。自社の測定購入や、公開一覧の他社の測定を分母に入れると、
   * 測られた店ほど BLOCK に近づく
   * （2026-09-02 本番実測: exa.ai が L1 10 件で wash_dominated → BLOCK になっていた）。
   */
  wash_dominated: boolean;
  /** 直近 window_days の実需（wash_flag none）の集中度。判定には使わない。 */
  demand_shape?: DemandShape | null;
};

/** §8.2 買い手事実（Payer / Agent）。 */
export type BuyerFacts = {
  settled_count_30d: number;
  unique_payees_30d: number;
  /** 同じ resource への決済済みの支払いの間隔のうち、60 秒以内の割合。データ 0 なら null。判定には使わない（2026-11-02.3）。 */
  short_interval_payment_rate: number | null;
  /** @deprecated short_interval_payment_rate の古い名前。同じ値。決済済みの行はリトライを表さない。 */
  retry_burst_rate: number | null;
  sybil: { multi_agent_owner: boolean; shared_funder: boolean; cluster_id: string | null; unavailable: string[] };
  erc8004: { agent_id: string | null; feedback_with_payment_proof_ratio: number | null };
  first_seen: string | null;
  last_seen: string | null;
};

export type Freshness = { l0: string | null; l1: string | null; l2: string | null };

/**
 * 2026-09-29 監査 5 周目（高）: vet402 が**最後に配達を確かめた購入**で実際に払った条件（role=payer）。
 * 配達 = facts.l1.n_delivered と同じ述語（settled・2xx・非空）。呼び手はこれと自分が受け取った 402 を照合し、
 * payTo・asset・network・scheme が違う、または額がこれを超えるなら払わない——ALLOW は「この条件で届いた」
 * 事実であって、別の受取先・別の額への支払いを保証しない（判定の持ち越し・偽装の対策）。
 * 例外（SDK 0.10.4）: network が払う網と違う時は、`verified_pay_to_by_network` があれば 402 の (network, payTo) が
 * そこに無いと払わない（無ければ従来どおり facts.payees）。両方が SDK の表の USDC（6 桁）なら、額だけをこれと比べて払う。
 */
export type VerifiedTerms = {
  /** 公開台帳の購入 id（facts.l1.last_purchase_id と同じ形 `<CAIP-2>:<tx>`）。tx の無い行は null。 */
  purchase_id: string | null;
  /** 払った受取先。EVM は小文字、Solana の base58・XRPL の r アドレスは原文。 */
  pay_to: string;
  /** 払った資産（EVM・Solana は契約／mint、XRPL は RLUSD の通貨コード hex）。 */
  asset: string;
  /**
   * 払った額（台帳の 6 桁の単位の整数文字列）。資産の基本単位とは限らない: USD1（BNB Chain・18 桁）は 10^12 倍、
   * Stellar の USDC（7 桁）は 10 倍して 402 の額と比べる。値は変えない（呼び手が decimals: 6 に固定している・2026-11-02 監査 H2）。
   */
  amount: string;
  /** amount の小数桁（台帳は全チェーンで 6）。資産の桁ではない。 */
  decimals: 6;
  /** CAIP-2（例: eip155:8453）。 */
  network: string;
  /** x402 は "exact"、MPP（Tempo）は "charge"。 */
  scheme: "exact" | "charge";
  protocol: "x402" | "mpp";
  /** その購入の時刻（配達を確かめた試行・ISO 8601 UTC）。 */
  verified_at: string;
};

/**
 * 2026-11-22: vet402 が払って配達を確かめた受取先を、網ごとに（role=payer の verified_pay_to_by_network の 1 行）。
 * 配達の述語は verified_terms と同じ（settled・2xx・非空）。(network, pay_to) の組ごとに最新の 1 行。
 * 受け取った 402 の network と payTo の組がこの一覧に無ければ、その網の受取先は vet402 が確かめていない
 * （SDK の payee_unverified_on_rail と同じ穴を、SDK を使わない呼び手にも見せる）。XRPL は verified_terms と同じ理由で載せない。
 */
export type VerifiedPayTo = {
  /** CAIP-2（例: eip155:8453）。 */
  network: string;
  /** 払った受取先。EVM は小文字、Solana の base58 などは原文。 */
  pay_to: string;
  /** 公開台帳の購入 id（`<CAIP-2>:<tx>`）。tx の無い行は null。 */
  purchase_id: string | null;
  /** その組で最後に配達を確かめた試行の時刻（ISO 8601 UTC）。 */
  verified_at: string;
};

/**
 * 証拠 1 行の**出どころ**（2026-09-05・WINDOW_PLAN §2 #3）。
 *
 *   vet402    我々自身の L0–L2 台帳。実際に払って測った記録
 *   subgraph  The Graph の x402 subgraph。**呼び手が自分の鍵で引いた**外部の索引
 *
 * SDK の `policy.evidence.source` は 3 つ目に `"both"` を取るが、それは
 * 「どの源を**読むか**」の指定であって、観測の出どころではない。行が名乗れるのは
 * この 2 つだけ——`"both"` の行は 2 つの台帳を 1 行に合算したものになる（D16 が禁じる形）。
 */
export type EvidenceSource = "vet402" | "subgraph";

/**
 * 証拠 1 行。**1 行は 1 つの源の観測**であり、源をまたいだ合算はここでは作れない。
 * 検査は src/lib/decision/evidence.ts の assertEvidenceContract が持つ。
 *
 * `/decision` と `/observatory/endpoints/{id}/facts` が出す行は必ず `source: "vet402"`。
 * `source: "subgraph"` の行は、呼び手が自分の Graph API キーで引いたときに
 * `payOrRefuse`（packages/sdk）が**同じ配列へ足す**——だから行の形は 1 つでなければ
 * ならず、この型が 4 面（実装 / OpenAPI / SDK 型 / MCP スキーマ）の正典になる。
 */
export type Evidence = {
  level: "L0" | "L1" | "L2";
  /** どの台帳の観測か。**省略できない**——名乗らない行は源を区別できない。 */
  source: EvidenceSource;
  purchase_id?: string;
  observation_id?: string;
  url: string;
  /** L2 のみ（§6.3）: 宣言・応答・差分のハッシュと欠落キー。 */
  declaration_hash?: string | null;
  response_hash?: string | null;
  diff_hash?: string | null;
  missing_keys?: string[] | null;
  /**
   * 2026-09-29.3（L2・mismatch のときだけ）: 不一致の中身として記録してあるもの。
   *   missing_keys  宣言の必須キーが応答に無かった（missing_keys に名前がある）。BLOCK の根拠になる。
   *                 402 の見本にあるだけのキーなら WARN（l2_example_mismatch・2026-12-30.1）
   *   unexplained   記録に欠けたキーが無い（何が違ったかを示せない）。判定は WARN（l2_mismatch_unexplained）
   */
  mismatch_kind?: "missing_keys" | "unexplained" | null;
  /** 2026-09-29.3（L2・mismatch のときだけ）: その応答の Content-Type（記録があれば・短く切る）。 */
  content_type?: string | null;
  // --- ここから下は source: "subgraph" の行だけが持つ（§15）---
  /** 引いた subgraph（分散ネットワークの ID）。 */
  subgraphId?: string;
  /**
   * 読んだ時点のブロック。**`block.number` と `deployment` が
   * 「live のデータを読んだ」ことの唯一の自明な証明**（WINDOW_PLAN §15）。
   */
  block?: { number: number; timestamp?: number };
  /** 読んだ deployment のハッシュ（同じ subgraph の別バージョンと区別できる）。 */
  deployment?: string;
  /** 引いた時刻（ISO8601 UTC）。動く数字なので、いつの数かを行が持つ。 */
  queriedAt?: string;
  /**
   * **その源が知っている件数**。行ごとに別々に持ち、源をまたいで足さない（D16）。
   * 自社台帳の「配達件数」と subgraph の「受領件数」は別のことを数えた別の数である。
   */
  receipts?: number;
};
