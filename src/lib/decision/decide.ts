// ============================================================
// §9.1 /decision の本体。facts と recommendation は同じ文書に同居する。
// facts を省略してスコアだけ返すモードは存在しない（buildDecision の型が facts を必須にする）。
//
//   role=payer  Resource について売り手事実 → decidePayer
//   role=payee  その Resource で支払ってきた payer について買い手事実 → decidePayee
//
// score ブロックは移行期間の併記（deprecated: true）。役割 payer で payTo が EVM の
// ときだけ既存の payee エンジン（キャッシュ 5 分）から取り、失敗しても判定は落とさない。
// 2026-09-29.3（監査 6 周目）: 同じ応答に recommendation と score.recommendation が並び、BLOCK と ALLOW で
// 食い違って読めた。SDK（packages/sdk の payOrRefuse）と MCP（pay_if_trusted・check_resource_decision）は
// 判定の score を読まない（recommendation・reason_codes・degraded だけ）ので、既定の応答から外し、
// `?include_score=1` のときだけ返す（presentDecision）。返すときも superseded_by: "recommendation" と
// 「判定には使わない」旨を載せる。
// registry ブロックは §11 の書き込み状態（anchored | pending | off）。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { runDbMissTimingPhase, sliceWithApp, timedDbExecute } from "@/lib/db/miss-timing";
import { logAndSwallowSafe } from "@/lib/util/log-safe";
import { isRegistryWritesEnabled } from "@/lib/chain/registry";
import type { LruCache } from "@/lib/util/lru-cache";
import { DECISION_CACHE_TTL_MS, decisionCache } from "./cache";
import { lookupCallerHash } from "./lookup-caller";
import { rowsOf } from "@/lib/settlements/upsert";
import { L0_SIBLING_READING_NOTE, l2EvidenceOf, loadSellerFacts, type SellerFactsLoaded } from "./seller-facts";
import { loadBuyerFacts } from "./buyer-facts";
import { decidePayer, decidePayee, l1BasisOf, type L1Basis, type Recommendation, type PayerOptions } from "./rules";
import { l2ExampleMismatchAt } from "./rules-version";
import { publicRulesVersion } from "./rules-version-public";
import {
  attachSellerRefundsToDecision,
  prefetchSellerRefundStats,
  sellerHostOfCanonicalUrl,
  type DecisionHostRefunds,
} from "./seller-refunds";
import type { RefundStats } from "@/lib/sellers/refunds";
import { redactSellerFactsForPublic } from "@/lib/decision/per-listing-settlement-public";
import { perListingSettlementReadable } from "@/lib/decision/shared-listing-payee";
import { judge } from "@/lib/answer/judge";
import { evidenceAgeOf, explainReasons, type EvidenceAge, type ReasonExplanation } from "./reason-explain";
import { isSpendingHalted } from "@/lib/observatory/kill-switch";
import { assertEvidenceContract, vet402Evidence } from "./evidence";
import type { BuyerFacts, Evidence, Freshness, NotAttemptedReason, SellerFacts, VerifiedPayTo, VerifiedTerms } from "./types";
import type { NetworkTerms, OtherNetworkDelivery } from "./network-terms";
import type { CallerPolicy } from "./caller-policy";
import type { VerdictAlternative } from "@/lib/alternatives/types";
import { payToFlagsForPayer, type PayToFlag } from "@/lib/payto-flags/ofac-sdn";
import { withPayToSanctionsBlock } from "@/lib/decision/payto-sanctions-enforce";

export const DECISION_DISCLAIMER =
  "Scores are opinions; L0–L2 are measurement records. This is not credit assessment, KYC, sanctions screening, or certification.";

export { DECISION_CACHE_TTL_MS, invalidateDecisionCache } from "./cache";

export type DecisionSubject = {
  type: "resource";
  id: string | null;
  endpoint_id: string;
  observatory_id: string;
  canonical_url: string;
  method: string;
};

export type RegistryStatus = { status: "anchored" | "pending" | "off"; tx_hash: string | null };

export type DecisionResult = {
  /** 最後の配達の鮮度（role=payer）。先頭キーに置く。payee は null。 */
  evidence_age: EvidenceAge | null;
  subject: DecisionSubject;
  role: "payer" | "payee";
  payer: string | null;
  recommendation: Recommendation;
  reason_codes: string[];
  reasons: ReasonExplanation[];
  facts: SellerFacts | BuyerFacts;
  /**
   * 2026-09-05: vet402 自身が L1 の支出を止めているか（runtime_flags.l1_spending_halt）。
   * **全体の状態であって subject の状態ではない**ので facts の外に置く。true の間は
   * L1 の事実が更新されないので、読み手はこの文書の L1 を「今日の観測」として
   * 扱ってはいけない。DB を読めなかったときも true（fail-closed・金の関門と同じ倒れ方）。
   */
  spending_halted: boolean;
  /**
   * `reason_codes` に `l1_not_attempted` が載っているときだけ立つ下位コード。
   * 判別できないときは null——確かめていない理由を埋めない。
   */
  not_attempted_reason: NotAttemptedReason | null;
  freshness: Freshness;
  /**
   * 2026-09-29.2: 判定が L1 について読んだ数と時刻（role=payer のとき。payee は null）。
   * 数えた試行・数えなかった試行（l1_inconclusive はこれが n_attempts に等しいとき）・支払い済み未配達・
   * 最後の試行／署名／配達の時刻と経過日数・鮮度の上限（fresh_days）。facts の形は変えずに外へ置く。
   */
  l1_basis: L1Basis | null;
  /**
   * 2026-12-08.1: 窓の中で、お金が動いて vet402 が結果を見届けなかった試行の数（202 Accepted・HTTP の答えなし・売り手の側でない）。
   * 判定（recommendation・reason_codes）には使わない数で、l1_basis の形は変えずに外へ置く（足すだけ）。role=payee は null。
   * /check の delivery.result_unseen はこの値。届いた率の分母から外す（売り手を誤って非難しない）。
   */
  l1_result_unseen: number | null;
  /**
   * 2026-09-29 監査 5 周目（高）: vet402 が最後に配達を確かめた購入で払った条件（role=payer・無ければ null。payee は null）。
   * 呼び手は受け取った 402 の payTo・asset・network・scheme がこれと違う、または額がこれを超えるなら払わない。
   * ALLOW は「この条件で届いた」事実で、別の受取先・別の額への支払いを保証しない。
   */
  verified_terms: VerifiedTerms | null;
  /**
   * x402_endpoints.pay_to for protect registration lookup (server-internal). Same value on payer and payee.
   * Not sent on REST/MCP/SDK public responses (presentDecision omits it). Payment uses verified_terms.
   */
  catalog_pay_to: string | null;
  /**
   * 2026-12-30: 網ごとの、最後に届いた購入（role=payer・新しい順・サーバの中だけ。presentDecision が外す）。
   * 網か出品の id を指定した問いは、ここからその網の条件を選ぶ（network-terms.ts）。前の形で保存した判定には無い。
   */
  terms_by_network?: NetworkTerms[];
  /** 2026-12-30: 網を名指しした問いで、もっと新しい配達が別の網にある時だけ（/decision の route が付ける）。 */
  other_network_delivery?: OtherNetworkDelivery;
  /** 記録の判定。網を名指しした問いで、その網の配達が無い ALLOW を WARN にして出した時だけ載る（2026-12-30.2）。 */
  listing_recommendation?: Recommendation | null;
  /**
   * 2026-11-22: vet402 が払って配達を確かめた受取先を網ごとに（role=payer・(network, pay_to) ごとに最新・新しい順・最大 10）。
   * 受け取った 402 の network と payTo の組がここに無ければ、その網の受取先は vet402 が確かめていない。
   * 無ければ []。payee は常に []。XRPL は verified_terms と同じ理由で載せない。
   */
  verified_pay_to_by_network: VerifiedPayTo[];
  /**
   * 2026-12-07（observe のみ）: この文書に載る payTo（verified_terms・verified_pay_to_by_network・facts.payees）のうち、
   * OFAC SDN の公開一覧に暗号資産の宛先として載っているもの。どの一覧・出所 URL・取得日を 1 件ずつ。無ければ []。payee は常に []。
   * 空でないとき recommendation は BLOCK（pay_to_on_public_sanctions_list）。届いた数は変えない。
   */
  pay_to_flags: PayToFlag[];
  evidence: Evidence[];
  /**
   * 2026-09-29.3: `?include_score=1` のときだけ応答に載る（キーごと無いのが既定）。移行期の 0–100 の受取人スコアで、
   * 判定（recommendation）の根拠ではない。superseded_by は常に "recommendation"。
   */
  score?: DecisionScore | null;
  degraded: boolean;
  policy: "allow_only";
  /**
   * 2026-09-07（ETHOnline / WINDOW_PLAN §16.3）: 呼び手が `amount_usd` / `max_per_tx_usd` /
   * `min_l1_deliveries` を名乗ったときだけ付く、**呼び手の policy をサーバが当てた結果**。
   * 語は SDK の PayRefuseReason と同じ（./caller-policy.ts）。クエリが無ければ**キーごと無い**
   * （応答は従来と完全一致）。`recommendation` とは別欄で、判定を書き換えない。
   */
  caller_policy?: CallerPolicy;
  /**
   * 2026-11-17 (J4): この出品の売り手ホストについて、payTo をまたいで足した返金集計。
   * 読めなければ null（判定は変えない）。payee ロールは常に null。
   */
  refunds?: DecisionHostRefunds | null;
  rules_version: string;
  registry: RegistryStatus;
  scoredAt: string;
  cacheExpiresAt: string;
  disclaimer: string;
  /**
   * Since 2026-11-29 (F19). Up to three ALLOW listings for the same use with delivery in the window.
   * Filled on the HTTP route for role=payer when recommendation is WARN or BLOCK. Otherwise [].
   */
  alternatives: VerdictAlternative[];
  /**
   * Since 2026-12-06 (SAFE_PAY A2). sha256 of the listing's declared input shape only (method, query and
   * body field names, types, required). Same value as inputShapeHash on each alternative. null when the
   * listing declares no readable input or no query/body field, and always null for role=payee.
   */
  inputShapeHash: string | null;
  /**
   * 2026-12-24.2: この出品に L0 が無く、兄弟の読み取りを使ったときの説明（英語）。それ以外は null。
   */
  l0_sibling_reading_note?: string | null;
  /** network で名指しされたチェーンに出品が無い 200 だけが true で持つ（/decision の route が作る）。decide() は付けない。 */
  network_unmatched?: boolean;
  /**
   * サーバ内部。presentDecision が落とす。true のときだけ掲載単位の外部決済件数を公開 facts に載せる。
   * false またはキー無し（payee ロール）では載せない。
   */
  per_listing_settlement_readable?: boolean;
  /** サーバ内部。presentDecision が落とす。true のとき共有掲載の説明文を出す。null は件数だけ出さない。 */
  shared_listing_payee?: boolean | null;
};

export type { DecisionHostRefunds } from "./seller-refunds";

/** 移行期の受取人スコア（判定には使わない）。 */
export type DecisionScore = {
  trustScore: number | null;
  recommendation: Recommendation | null;
  deprecated: true;
  superseded_by: "recommendation";
  note: string;
};

export const DECISION_SCORE_NOTE =
  "Not used for the decision. This is the transitional 0-100 payee score; the decision is the top-level recommendation and reason_codes.";

/**
 * 応答の形（2026-09-29.3）: 既定は score をキーごと外す。`include_score=1` のときだけ残す。
 * キャッシュと冪等の保存は score 付きの全体で持ち、配る直前にここを通す。
 */
export function presentDecision<T extends DecisionResult>(result: T, opts: { includeScore: boolean }): T {
  const { catalog_pay_to: _catalog, terms_by_network: _byNetwork, ...withoutCatalog } = result;
  void _catalog;
  void _byNetwork;
  let body: T = withoutCatalog as T;
  if (!opts.includeScore) {
    const { score: _omit, ...rest } = body;
    void _omit;
    body = rest as T;
  }
  const readable = body.per_listing_settlement_readable === true;
  if (body.role === "payer" && !readable && body.facts && "settlement_30d_real" in body.facts) {
    body = { ...body, facts: redactSellerFactsForPublic(body.facts as SellerFacts) };
  }
  const { per_listing_settlement_readable: _readable, shared_listing_payee: _shared, ...publicBody } = body;
  void _readable;
  void _shared;
  return publicBody as T;
}

export type BuildInput =
  | {
      role: "payer";
      subject: DecisionSubject;
      facts: SellerFacts;
      options: PayerOptions;
      score: { trustScore: number; recommendation: Recommendation } | null;
      registry: RegistryStatus;
      /**
       * 省略可能にしてあるのは既存のフィクスチャを壊さないためだけで、**本番の
       * 呼び手は必ず渡す**（tests/l1-freshness.test.ts が decide() のソースで固定する）。
       * 省略＝false は「止まっていない」という主張になる。
       */
      spendingHalted?: boolean;
      /** 判別できたときだけ渡す。渡さなければ null のまま（理由を作らない）。 */
      notAttemptedReason?: NotAttemptedReason | null;
      /** 最後に配達を確かめた購入の条件（seller-facts verifiedTermsOf）。省略は null。 */
      verifiedTerms?: VerifiedTerms | null;
      /** 2026-12-30: 網ごとの最後の購入（seller-facts termsByNetwork）。 */
      termsByNetwork?: NetworkTerms[];
      /** 2026-11-22: 配達を確かめた受取先を網ごとに（seller-facts verifiedPayToByNetworkOf）。省略は []。 */
      verifiedPayToByNetwork?: VerifiedPayTo[];
      /** 2026-09-29.3: L2 を決めた応答の Content-Type（seller-facts l2ContentTypeOf）。省略時は evidence に載せない。 */
      l2ContentType?: string | null;
      /** 2026-11-02.2: L2 を決めた購入の ID（seller-facts l2PurchaseIdOf）。省略時は facts.l1.last_purchase_id。 */
      l2PurchaseId?: string | null;
      /** 2026-12-06: seller-facts inputShapeHash. Omitted means null. */
      inputShapeHash?: string | null;
      /** 2026-12-16: 根拠が兄弟行の購入を指すときの、その行の id（seller-facts siblingEvidenceEndpointIds）。省略は自分の id。 */
      siblingEvidenceEndpointIds?: { verifiedTerms: string | null; lastPurchase: string | null; l2: string | null };
      /** 2026-12-24.2: L0 を兄弟のプローブから読んだ（seller-facts）。 */
      l0FromSibling?: boolean;
      l0SiblingEndpointId?: string | null;
      now?: Date;
    }
  | {
      role: "payee";
      subject: DecisionSubject;
      payer: string;
      facts: BuyerFacts;
      operatorBlacklist: boolean;
      registry: RegistryStatus;
      spendingHalted?: boolean;
      now?: Date;
    };

/** 純関数。facts は必須引数——省略する経路が型として存在しない（§9.1・§15）。 */
export function buildDecision(input: BuildInput): DecisionResult {
  const now = input.now ?? new Date();
  const base = {
    subject: input.subject,
    policy: "allow_only" as const,
    rules_version: publicRulesVersion(now),
    registry: input.registry,
    spending_halted: input.spendingHalted === true,
    scoredAt: now.toISOString(),
    cacheExpiresAt: new Date(now.getTime() + DECISION_CACHE_TTL_MS).toISOString(),
    disclaimer: DECISION_DISCLAIMER,
  };
  if (input.role === "payer") {
    // 鮮度の基準時刻は文書の scoredAt と同じ（呼び手が now を渡していなければ）。
    const options: PayerOptions = { ...input.options, now: input.options.now ?? now };
    const d = decidePayer(input.facts, options);
    const f = input.facts;
    // 行はすべて **我々自身の台帳の観測**なので source: "vet402" を刻む。
    // このサーバは The Graph を引かない（呼び手が自分の鍵で引き、payOrRefuse が
    // 同じ配列へ source: "subgraph" の行を足す）。我々の鍵で代理して引くと
    // 「あなたは vet402 を信じなくてよい」という主張が成立しなくなる。
    const l0EvidenceId = input.l0SiblingEndpointId ?? input.subject.observatory_id;
    const evidence: Evidence[] = [vet402Evidence({ level: "L0", url: `https://vet402.com/observatory/e/${l0EvidenceId}` })];
    if (f.l1.last_purchase_id) {
      evidence.push(
        vet402Evidence({
          level: "L1",
          purchase_id: f.l1.last_purchase_id,
          url: `https://vet402.com/api/v1/observatory/endpoints/${input.siblingEvidenceEndpointIds?.lastPurchase ?? input.subject.observatory_id}/purchases`,
        }),
      );
    }
    const l2Evidence = l2EvidenceOf(
      f,
      input.siblingEvidenceEndpointIds?.l2 ?? input.subject.observatory_id,
      input.l2ContentType,
      input.l2PurchaseId,
    );
    if (l2Evidence) evidence.push(l2Evidence);
    // 配る直前に 1 回だけ検査する（源を名乗らない行・合算した行を外へ出さない）。
    assertEvidenceContract(evidence);
    const l1_basis = l1BasisOf(f, options);
    const timeline = options.l1Timeline;
    const evidence_age = evidenceAgeOf(
      l1_basis,
      { reason_codes: d.reason_codes },
      {
        in_window: timeline?.awaiting_confirmation_in_window ?? 0,
        since_last_delivery: timeline?.awaiting_confirmation_since_last_delivery ?? 0,
        newest_at: timeline?.newest_awaiting_confirmation_at ?? null,
      },
    );
    const pay_to_flags = payToFlagsForPayer(input);
    const blocked = withPayToSanctionsBlock({
      recommendation: d.recommendation,
      reason_codes: d.reason_codes,
      pay_to_flags,
    });
    const reasons = explainReasons({
      codes: blocked.reason_codes,
      role: "payer",
      basis: l1_basis,
      observatoryId: input.subject.observatory_id,
      verifiedTerms: input.verifiedTerms ?? null,
      verifiedTermsObservatoryId: input.siblingEvidenceEndpointIds?.verifiedTerms ?? null,
      l2: f.l2,
      // l2EvidenceOf と同じ読み方: 省略（undefined）のときだけ last_purchase_id。null は「L2 を決めた購入が無い」で、別の購入を付けない。
      l2PurchaseId: input.l2PurchaseId === undefined ? f.l1.last_purchase_id : input.l2PurchaseId,
      l2ObservatoryId: input.siblingEvidenceEndpointIds?.l2 ?? null,
      // 2026-12-10（D2 S4・D16）: l0_fail の文は記録された落ち方から。
      l0: f.l0,
      l2ConformBinaryMedia: options.l2ConformBinaryMedia === true,
    });
    return {
      evidence_age,
      ...base,
      role: "payer",
      payer: null,
      ...(input.termsByNetwork?.length ? { terms_by_network: input.termsByNetwork } : {}),
      recommendation: blocked.recommendation,
      reason_codes: blocked.reason_codes,
      reasons,
      facts: f,
      // 下位コードは `l1_not_attempted` が実際に載っているときだけ。既に試行がある
      // 相手に「停止していたから」を付けると、我々の都合で過去の記録を塗り替えることになる。
      not_attempted_reason: d.reason_codes.includes("l1_not_attempted")
        ? input.notAttemptedReason ?? null
        : null,
      freshness: { l0: f.l0.observed_at, l1: f.l1.observed_at, l2: f.l2.observed_at },
      l1_basis,
      l1_result_unseen: options.l1Timeline?.n_paid_result_unseen ?? 0,
      verified_terms: input.verifiedTerms ?? null,
      catalog_pay_to: null,
      verified_pay_to_by_network: input.verifiedPayToByNetwork ? input.verifiedPayToByNetwork.map((v) => ({ ...v })) : [],
      pay_to_flags,
      evidence,
      score: input.score ? { ...input.score, deprecated: true, superseded_by: "recommendation", note: DECISION_SCORE_NOTE } : null,
      // 2026-09-29 監査 7 周目: L0 が unverified（未プローブ・測れていない）は WARN。測れていない入力なので degraded は立てる
      // （require_vet402_allow=false の呼び手も払わない）。売り手への判定ではない。
      degraded: f.l0.status === "unverified",
      alternatives: [],
      inputShapeHash: input.inputShapeHash ?? null,
      l0_sibling_reading_note: input.l0FromSibling === true ? L0_SIBLING_READING_NOTE : null,
    };
  }
  const d = decidePayee(input.facts, { now, operatorBlacklist: input.operatorBlacklist });
  const reasons = explainReasons({
    codes: d.reason_codes,
    role: "payee",
    basis: null,
    observatoryId: input.subject.observatory_id,
    verifiedTerms: null,
    l2: null,
    l2PurchaseId: null,
  });
  return {
    evidence_age: null,
    ...base,
    role: "payee",
    payer: input.payer,
    recommendation: d.recommendation,
    reason_codes: d.reason_codes,
    reasons,
    facts: input.facts,
    // role=payee の facts は買い手の記録なので、L1 未実施の概念が無い。
    not_attempted_reason: null,
    freshness: { l0: null, l1: input.facts.last_seen, l2: null },
    l1_basis: null,
    l1_result_unseen: null,
    verified_terms: null,
    catalog_pay_to: null,
    verified_pay_to_by_network: [],
    pay_to_flags: [],
    evidence: [],
    score: null,
    degraded: input.facts.sybil.unavailable.length > 0,
    alternatives: [],
    inputShapeHash: null,
    l0_sibling_reading_note: null,
  };
}

// 本体は ./cache（書き込み側が循環なしに invalidate できるよう分離）。
const cache = decisionCache as LruCache<string, { result: DecisionResult; expiresAt: number }>;

async function registryStatusFor(observatoryId: string): Promise<RegistryStatus> {
  if (!isRegistryWritesEnabled()) return { status: "off", tx_hash: null };
  const db = getDb();
  if (!db) return { status: "pending", tx_hash: null };
  const rows = rowsOf<{ tx_hash: string | null; status: string }>(
    await timedDbExecute(() =>
      db.execute(sql`
      SELECT tx_hash, status FROM registry_writes WHERE endpoint_id = ${observatoryId}::uuid
      ORDER BY created_at DESC, tx_hash DESC NULLS LAST, id DESC LIMIT 1
    `),
    ),
  );
  const r = rows[0];
  if (!r) return { status: "pending", tx_hash: null };
  return { status: r.tx_hash ? "anchored" : "pending", tx_hash: r.tx_hash };
}

function subjectOf(loaded: SellerFactsLoaded): DecisionSubject {
  return {
    type: "resource",
    id: loaded.endpoint.resourceId,
    endpoint_id: loaded.endpoint.endpointHash ?? loaded.endpoint.id,
    observatory_id: loaded.endpoint.id,
    canonical_url: loaded.endpoint.canonicalUrl,
    method: loaded.endpoint.method,
  };
}

/**
 * §7.4: 問い合わせ回数を endpoint × UTC 日で加算（単文・失敗しても判定は落とさないが、理由はログに出す）。
 *
 * 2026-09-29 監査 5 周目（高）: **同じ呼び手は endpoint × UTC 日で 1 回だけ**数える。以前は呼び出しごとに 1 を
 * 足していて、鍵なしの 10 回/分/IP の枠で同じ出品を 5 回叩けば「問い合わせ多」（C2・L1 の最優先枠）に入れた。
 * decision_lookup_callers へ (endpoint, day, 呼び手の HMAC) を ON CONFLICT DO NOTHING で入れ、入ったときだけ
 * decision_lookups.n を 1 増やす——同じ 1 文なので、同時の 2 回が両方数えられることは無い（主キーの衝突で片方が待つ）。
 * 呼び手の材料は lookup-caller.ts（鍵 id か IP の /64）。材料が無い呼び出しは数えない（昇格させない側に倒す）。
 */
export function recordDecisionLookup(observatoryId: string, callerMaterial: string | null | undefined): Promise<void> {
  const db = getDb();
  if (!db || !callerMaterial) return Promise.resolve();
  const day = new Date().toISOString().slice(0, 10);
  const callerHash = lookupCallerHash(callerMaterial, day);
  return db
    .execute(
      sql`WITH seen AS (
            INSERT INTO decision_lookup_callers (endpoint_id, day, caller_hash)
            VALUES (${observatoryId}::uuid, ${day}, ${callerHash})
            ON CONFLICT (endpoint_id, day, caller_hash) DO NOTHING
            RETURNING endpoint_id, day
          )
          INSERT INTO decision_lookups (endpoint_id, day, n)
          SELECT endpoint_id, day, 1 FROM seen
          ON CONFLICT (endpoint_id, day) DO UPDATE SET n = decision_lookups.n + 1`,
    )
    .then(() => undefined)
    .catch(logAndSwallowSafe("decision.record_lookup"));
}

/**
 * 「なぜ一度も買っていないか」を **判別できるときだけ** 答える（2026-09-05）。
 *
 * 材料は 2 つしかない: いま支出を止めているか（全体）と、その相手への最終試行が
 * どの status で終わったか（台帳の事実）。どちらでも説明が付かないときは null——
 * 「まだ順番が回っていない」は我々が確かめていないので書かない。
 */
function notAttemptedReasonOf(halted: boolean, lastAttemptStatus: string | null): NotAttemptedReason | null {
  if (halted || lastAttemptStatus === "halted") return "spending_halted";
  if (lastAttemptStatus === "no_eligible_accept") return "no_eligible_accept";
  return null;
}

export type DecideRequest = (
  | {
      role: "payer";
      observatoryId: string;
      callerDialect?: "v1" | "v2";
      allowWithoutL1?: boolean;
      operatorBlacklist: boolean;
      /**
       * 2026-10-28（MCP の入口）: true なら移行期の受取人スコア（scorePayeeWallet）を読まずに score を null にする。
       * スコアは RPC・Blockscout・Alchemy へ出て十数秒かかることがあり、判定（recommendation）には使わない。
       * MCP の route は外へ出ない約束なので必ず true で呼ぶ。既存の HTTP の route は渡さない（動きは変わらない）。
       */
      skipScore?: boolean;
    }
  | { role: "payee"; observatoryId: string; payerId: string; operatorBlacklist: boolean }
) & {
  /** 問い合わせを数える単位（lookup-caller.ts lookupCallerMaterial）。無ければ数えない。判定とキャッシュには使わない。 */
  callerMaterial?: string | null;
  /** presign/check の cache miss 計測用。判定・キャッシュには使わない。 */
  missTiming?: import("@/lib/api/check-seller-miss-timing").CheckSellerMissTimingMs;
};

export async function decide(req: DecideRequest): Promise<DecisionResult | null> {
  void recordDecisionLookup(req.observatoryId, req.callerMaterial);
  const baseKey =
    req.role === "payer"
      ? // skipScore はキーに入れる（score の有無が違う文書を同じキーで配らない）。false のときのキーは従来と同じ形。
        `${req.observatoryId}|payer|${req.callerDialect ?? "-"}|${req.allowWithoutL1 ? 1 : 0}|${req.operatorBlacklist ? 1 : 0}${req.skipScore ? "|noscore" : ""}`
      : `${req.observatoryId}|payee|${req.payerId}|${req.operatorBlacklist ? 1 : 0}`;
  // 停止フラグは応答に焼き込んだうえで 5 分キャッシュされるので、**キーに入れる**。
  // 入れないと「止めた直後の 5 分間、止めていないと答える」文書が配られる。
  // 読むのは 1 行の SELECT（kill-switch.ts の設計どおり無視できる往復）。
  const halt = await isSpendingHalted();
  const key = `${baseKey}|${halt.halted ? 1 : 0}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.result;

  // registry は売り手の読みと重ねて読み始める（2026-11-28 依頼 W）。失敗は「読んだ所で投げる」ため、
  // 結果を包んで保持する（読む前に他が投げても未処理の reject にしない。出品が無ければ待たずに null）。
  const tRegistryStart = req.missTiming ? performance.now() : 0;
  const registryP: Promise<{ ok: true; value: RegistryStatus } | { ok: false; error: unknown }> = req.missTiming
    ? runDbMissTimingPhase("decide_registry", () => registryStatusFor(req.observatoryId))
        .then(({ value, slice }) => {
          req.missTiming!.db_decide_registry_total = performance.now() - tRegistryStart;
          req.missTiming!.db_decide_registry_q = slice.q;
          req.missTiming!.db_decide_registry_qn = slice.qn;
          return { ok: true as const, value };
        })
        .catch((error: unknown) => ({ ok: false as const, error }))
    : registryStatusFor(req.observatoryId).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
  const registryOf = async (): Promise<RegistryStatus> => {
    const r = await registryP;
    if (!r.ok) throw r.error;
    return r.value;
  };
  const tOutcomes = req.missTiming ? performance.now() : 0;
  // 2026-12-16: 判定だけ、同じ resource_id で pay_to・network が同じ兄弟行の購入も L1 に数える（L2 はこの行だけ）。
  const loaded = await loadSellerFacts(req.observatoryId, { includeSiblingPurchases: true });
  if (req.missTiming) req.missTiming.db_outcomes = performance.now() - tOutcomes;
  if (!loaded) return null;
  const subject = subjectOf(loaded);

  const finishDecide = async (): Promise<DecisionResult> => {
    const refundsHost =
      req.role === "payer" ? sellerHostOfCanonicalUrl(loaded.endpoint.canonicalUrl) : null;
    let refundsP: Promise<RefundStats | null> | null = null;
    if (req.role === "payer" && refundsHost) {
      refundsP = prefetchSellerRefundStats(loaded.endpoint.canonicalUrl, req.missTiming);
    }
    const waitRegistryOf = async (): Promise<RegistryStatus> => {
      const tWait = req.missTiming ? performance.now() : 0;
      const registry = await registryOf();
      if (req.missTiming) req.missTiming.db_decide_registry_wait = performance.now() - tWait;
      return registry;
    };
    const catalogPayTo = loaded.endpoint.payTo ?? null;
    if (req.role === "payer") {
      let score: { trustScore: number; recommendation: Recommendation } | null = null;
      const payTo = loaded.endpoint.payTo;
      if (!req.skipScore && payTo && /^0x[0-9a-fA-F]{40}$/.test(payTo)) {
        try {
          const { scorePayeeWallet } = await import("@/lib/scoring/payee-engine");
          const s = await scorePayeeWallet(payTo);
          score = { trustScore: s.score, recommendation: s.recommendation };
        } catch {
          score = null; // 移行用の併記が取れなくても判定は落とさない
        }
      }
      const registry = await waitRegistryOf();
      const tBuild = req.missTiming ? performance.now() : 0;
      // 版の門（l2ExampleMismatchAt）と、答えに刻む rules_version・scoredAt を同じ時刻で決める。
      const now = new Date();
      const built = buildDecision({
        role: "payer",
        now,
        subject,
        spendingHalted: halt.halted,
        facts: loaded.facts,
        options: {
          callerDialect: req.callerDialect,
          allowWithoutL1: req.allowWithoutL1,
          operatorBlacklist: req.operatorBlacklist,
          // 2026-09-29: /sellers と同じ規則で、売り手の不履行として数えない試行（vet402 の側・保留・課金なし）。
          l1NotCounted: loaded.l1NotCounted,
          // 2026-09-29 再監査: l0 が unverified のとき、何が測れなかったかの下位コードを添える（判定は変えない）。
          l0UnverifiedCause: loaded.l0UnverifiedCause ?? null,
          // 2026-09-29.2: 支払い済み未配達・最新の試行・鮮度の材料。渡さないと facts から保守的に作る（本番は必ず渡す）。
          l1Timeline: loaded.l1Timeline,
          l2ConformNoRequiredKeys: loaded.l2ConformNoRequiredKeys,
          l2ConformBinaryMedia: loaded.l2ConformBinaryMedia,
          l2ExampleMismatch: l2ExampleMismatchAt(loaded.l2ExampleMismatch, now),
          paytoChange: loaded.paytoChange ?? null,
        },
        score,
        registry,
        notAttemptedReason: notAttemptedReasonOf(halt.halted, loaded.lastAttempt.status),
        verifiedTerms: loaded.verifiedTerms ?? null,
        termsByNetwork: loaded.termsByNetwork,
        verifiedPayToByNetwork: loaded.verifiedPayToByNetwork ?? [],
        l2ContentType: loaded.l2ContentType,
        l2PurchaseId: loaded.l2PurchaseId,
        inputShapeHash: loaded.inputShapeHash ?? null,
        siblingEvidenceEndpointIds: loaded.siblingEvidenceEndpointIds,
        l0FromSibling: loaded.l0FromSibling,
        l0SiblingEndpointId: loaded.l0SiblingEndpointId ?? null,
      });
      if (req.missTiming) req.missTiming.db_decide_build = performance.now() - tBuild;
      // 2026-12-10（D2 S4）: 判定と層が矛盾しないかを毎回検査する（試験では例外、本番は log と層の格下げだけ）。
      // 答えの本文は変えない（judge は recommendation・reason_codes を書き換えない）。
      judge(built);
      if (refundsP && req.missTiming) {
        const tRefundsWait = performance.now();
        await refundsP;
        req.missTiming.db_decide_refunds_wait = performance.now() - tRefundsWait;
      }
      return attachSellerRefundsToDecision(
        {
          ...built,
          catalog_pay_to: catalogPayTo,
          per_listing_settlement_readable: perListingSettlementReadable(loaded.sharedListingPayee ?? null),
          shared_listing_payee: loaded.sharedListingPayee ?? null,
        },
        loaded.endpoint.canonicalUrl,
        undefined,
        refundsP,
      );
    }
    const facts = await loadBuyerFacts(req.payerId);
    const registry = await waitRegistryOf();
    const tBuild = req.missTiming ? performance.now() : 0;
    const built = buildDecision({
      role: "payee",
      subject,
      payer: req.payerId,
      facts,
      operatorBlacklist: req.operatorBlacklist,
      registry,
      spendingHalted: halt.halted,
    });
    if (req.missTiming) req.missTiming.db_decide_build = performance.now() - tBuild;
    return attachSellerRefundsToDecision(
      { ...built, catalog_pay_to: catalogPayTo },
      loaded.endpoint.canonicalUrl,
    );
  };

  let result: DecisionResult;
  if (req.missTiming) {
    const tDecideRest = performance.now();
    const { value, slice } = await runDbMissTimingPhase("decide", finishDecide);
    result = value;
    const wall = performance.now() - tDecideRest;
    req.missTiming.db_decide = wall;
    const s = sliceWithApp(slice, wall);
    req.missTiming.db_decide_conn = s.conn;
    req.missTiming.db_decide_q = s.q;
    req.missTiming.db_decide_qn = s.qn;
    req.missTiming.db_decide_app = s.app;
  } else {
    result = await finishDecide();
  }
  cache.set(key, { result, expiresAt: Date.now() + DECISION_CACHE_TTL_MS });
  return result;
}
