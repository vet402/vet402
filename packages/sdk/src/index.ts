import { KEYLESS_DECISION_PER_MINUTE } from "./keyless-copy.js";
import { SpendGuard, type SpendGuardPolicy } from "./spend-guard.js";
import { clientIdentityHeaders } from "./user-agent.js";
import { hostFromUrl, primaryReasonCode, recordVet402SpanAttributes } from "./vet402-otel.js";

export {
  SpendGuard,
  DEFAULT_MAX_SCORE_AGE_MS,
  DECISION_FRESHNESS_SKEW_MS,
  type SpendGuardPolicy,
  type SpendGuardTrustPolicy,
  type SpendEvaluateInput,
  type SpendDenyReason,
  type SpendDecision,
  type SpendApprovalPrompt,
  type SpendApprovalHandler,
} from "./spend-guard.js";

// ETHOnline 2026（会期中の新規・WINDOW_PLAN §2）。判定のあと、条件を全部通したときだけ払う。
// テストは dist から読む（rootDir: src / outDir: dist）ので、ここから re-export する。
export {
  payOrRefuse,
  spendLedgerRequestKey,
  isDecisionStale,
  readDemoDecisions,
  readL1Decisions,
  appendDecision,
  DEFAULT_DECISION_STORE,
  BASE_CHAIN,
  BASE_CHAIN_ID,
  BASE_USDC,
  DEFAULT_MAX_PER_TX_USD,
  PAY_REFUSE_REASONS,
  // 2026-09-15: Solana（SVM exact）。payee が base58 なら svm の署名者で払う。web3.js は ALLOW でだけ読む。
  SOLANA_MAINNET,
  SOLANA_USDC,
  svmAccountFromKeypair,
  type PayRail,
  type SvmPayOptions,
  type SvmPayerAccount,
  type SvmTransactionLike,
  type SvmKeypairLike,
  type PayOrRefuseBaseInput,
  type PayOrRefuseInput,
  // 2026-09-26（ETHGlobal Tokyo B6）: 名前で払う呼び方（段 2.5・ENSIP-29）。型だけ——実装は payeeName を渡したときだけ動的 import。
  type PayOrRefusePayeeInput,
  type PayOrRefuseNamedPayeeInput,
  type EnsGateInput,
  type PayEnsEvidence,
  type PayOrRefuseResult,
  // 0.7.1: 再試行の前に確かめるための控え（結果の `receipt`）。
  type PayReceipt,
  type PayDecisionRecord,
  type PayPolicy,
  type PayEvidencePolicy,
  type PayEvidenceRow,
  type PayEvidenceSource,
  type PayRefuseReason,
  type PayerAccount,
  type X402Accept,
  type X402Settlement,
  type StoredDecision,
  type DecisionStoreOptions,
  type Eip3009Authorization,
} from "./pay-or-refuse.js";

// pay(): the standard path. Checks the seller with vet402, then pays through payOrRefuse.
export {
  pay,
  DEFAULT_PAID_RESPONSE_TIMEOUT_MS,
  type PayOptions,
  type PayResult,
  type PayStatus,
} from "./pay.js";
// safePay(): pay(), and when vet402 stops the payment, a seller with the same input shape. Plus the
// delivery check, the buyer-signed receipt and a refund request the caller can send.
export {
  safePay,
  wrapFetchWithSafePay,
  SafePayError,
  DEFAULT_SAFE_PAY_MAX_ATTEMPTS,
  DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS,
  DEFAULT_SAFE_PAY_CONFIRMATION_TIMEOUT_MS,
  type SafePayOptions,
  type SafePayResult,
  type SafePayStatus,
  type SafePayAttempt,
  type SafePayAttemptOutcome,
  type SafePayCandidate,
  type SafePayRefundRequest,
} from "./safe-pay.js";
// findAndPay(): read the free find list, then safePay each row until an answer arrives.
// safePay's own fallback and its stop-after-sign rule are unchanged.
export {
  findAndPay,
  createFindAndPaySignatureStore,
  DEFAULT_FIND_AND_PAY_MAX_CANDIDATES,
  type FindAndPaySource,
  type FindAndPayOptions,
  type FindAndPayResult,
  type FindAndPayStatus,
  type FindAndPayUndelivered,
  type FindAndPayEvidence,
  type FindAndPaySignatureStore,
  type FindAndPaySignedRecord,
  type FindAndPaySignatureOutcome,
} from "./find-and-pay.js";
export {
  quoteFindAndBuy,
  buyFindAndBuy,
  createFindBuyQuoteStore,
  createSessionSpendReserve,
  resolveMaxPerTxUsd,
  shouldTryNextFindBuyCandidate,
  type FindAndBuyOptions,
  type FindAndBuyQuoteOptions,
  type FindAndBuyQuoteResult,
  type FindAndBuyResult,
  type FindBuyQuoteStore,
  type FindBuySource,
  type SessionSpendReserve,
  type FindLeftOut,
} from "./find-and-buy.js";
export { createFilePaymentJournal } from "./file-payment-journal.js";
export { createFileSpendLedger, type CreateFileSpendLedgerOptions } from "./file-spend-ledger.js";
export {
  SpendLedgerRefusal,
  spendLedgerCallStart,
  type SpendLedger,
  type SpendLedgerCallStart,
  type SpendLedgerRow,
  type SpendLedgerFailureCode,
  type ApprovalHoldInput,
  APPROVAL_HOLD_TTL_MS,
  approvalHoldExpiresAtMs,
  LEDGER_VERSION,
  ledgerRawTextImpliesRulesSeen,
  spendRulesAreActive,
  ledgerInfraShouldBlockWhenRulesOptional,
  classifyLedgerPeekWhenRulesOptional,
  type LedgerPeekWhenRulesOptional,
  ledgerTestnetForNetwork,
} from "./spend-ledger.js";
export {
  DEFAULT_PAYMENT_RPC_URLS,
  findEarlierPayment,
  paymentRequestKey,
  siblingRequestKeys,
  type EarlierPaymentQuery,
  type EarlierPaymentReport,
  type PaymentRequest,
  type PaymentRpcUrls,
  type PaymentState,
  type SiblingRequest,
} from "./payment-guard.js";
export {
  acknowledgePayment,
  recordAnswerSavedPath,
  type AcknowledgePaymentInput,
  type RecordAnswerSavedPathInput,
} from "./acknowledge-payment.js";
export { isLocalHost } from "./local-host.js";
export { findBuyJobKeySha256 } from "./find-buy-job.js";
export { beginAnswerAckClearing, waitBeforeReadingPaymentStores } from "./answer-ack-clearing.js";
export { type SellerRequestBody } from "./seller-request.js";
export {
  createMemoryPaymentJournal,
  AUTHORIZATION_USED_TOPIC,
  AUTHORIZATION_STATE_SELECTOR,
  type SafePayJournal,
  type SafePayJournalRecord,
  type SafePayConfirmation,
} from "./safe-pay-journal.js";
export {
  signSafePayReceipt,
  verifySafePayReceipt,
  sha256Hex,
  SAFE_PAY_RECEIPT_DOMAIN,
  SAFE_PAY_RECEIPT_TYPES,
  SAFE_PAY_RECEIPT_PRIMARY_TYPE,
  ERC1271_MAGIC_VALUE,
  type SafePayReceipt,
  type SafePayReceiptMessage,
  type SafePayReceiptVerification,
  type VerifySafePayReceiptOptions,
} from "./safe-pay-receipt.js";
export {
  judgeDelivery,
  readDeclaredOutput,
  decodePaymentRequired,
  contentTypeMatches,
  shapeMismatch,
  type SafePayDelivery,
  type DeclaredOutput,
} from "./safe-pay-delivery.js";
export {
  createVet402Fetch,
  MAX_REQUEST_BODY_BYTES,
  Vet402RefusedError,
  Vet402PayFailedError,
  type Vet402AbortError,
} from "./vet402-fetch.js";

export {
  sellerLint,
  sellerLintExitCode,
  sellerLintReasonCodes,
  SELLER_LINT_BODY_CAP_BYTES,
  SELLER_LINT_TIMEOUT_MS,
  type SellerLintOptions,
  type SellerLintDeclaration,
  type SellerLintResult,
  type SellerLintDialect,
} from "./seller-lint.js";

// x402 auth-capture（E4・2026-11-11）。届かなかった hold を期限後に**買い手の財布が**取り戻す関数と、エスクローの状態の読み。
// このモジュールは実行時の import を持たない（署名と @x402/evm は payOrRefuse の ALLOW ブランチでだけ読む）。
export {
  reclaimAuthCapture,
  readAuthCaptureState,
  outcomeFromState,
  AUTH_CAPTURE_SCHEME,
  AUTH_CAPTURE_ESCROW_V1_1,
  AUTH_CAPTURE_EIP3009_COLLECTOR_V1_1,
  AUTH_CAPTURE_SPEC_URL,
  MAX_CAPTURE_WINDOW_SECONDS,
  DEFAULT_DELIVERY_TIMEOUT_MS,
  type AuthCaptureOptions,
  type AuthCaptureReceipt,
  type AuthCaptureOutcome,
  type AuthCapturePaymentInfo,
  type AuthCaptureStateReader,
  type AuthCaptureDeliveryFailure,
  type AuthCaptureRecovery,
} from "./auth-capture.js";

/** Reads a rules file the way a payment does: the same shape and the same file permissions. */
export { loadSpendRulesFile, type SpendRulesFileLoadResult } from "./spend-rules-file.js";
// 手元の支出の決まり（2026-11-08）。vet402 には渡さない。判定の正は test/p1-spend-rules-acceptance.test.mjs。
export {
  evaluateSpendRules,
  isAllowHostEntryValid,
  SPEND_RULE_REFUSALS,
  type SpendRules,
  type SpendIntent,
  type SpendRecord,
  type SpendRuleDecision,
  type SpendRuleRefusal,
} from "./spend-rules.js";

// resolve → decision → 手元の記録 → 決まり → 通ったときだけ payOrRefuse。
export { payChecked, type PayCheckedInput, type PayCheckedResult } from "./pay-checked.js";

// D2。同じ DecisionStore を、公開 export と同じ列名の CSV にする。支払いの関門とは別。
export { exportLocalPurchaseCsv, LOCAL_PURCHASE_EXPORT_COLUMNS } from "./local-purchase-export.js";

/**
 * 第2の証拠源（The Graph の x402 Base subgraph）。呼び手が自分の鍵で自分で引ける形で
 * 公開する——「あなたは vet402 を信じなくてよい」を、道具として渡せなければ主張にならない。
 */
export {
  readSubgraphReceipts,
  redactGraphKey,
  GRAPH_KEY_PLACEHOLDER,
  X402_BASE_SUBGRAPH_ID,
  GRAPH_GATEWAY_ORIGIN,
  GRAPH_USER_AGENT,
  DEFAULT_GRAPH_TIMEOUT_MS,
  type SubgraphReceipts,
  type SubgraphUnavailable,
  type SubgraphReadResult,
  type ReadSubgraphReceiptsInput,
} from "./subgraph-evidence.js";

export type Recommendation = "ALLOW" | "WARN" | "BLOCK";

export type TrustScoreResult = {
  agentId: string;
  wallet: string | null;
  trustScore: number;
  recommendation: Recommendation;
  signals: {
    identity: { registered: boolean; hasMetadataUri: boolean };
    reputation: { feedbackCount: number; avgScore: number; onChainAvgScore: number };
    wallet: { ageDays: number; txCount: number; isBurner: boolean };
    /**
     * The highest-weighted axis. vet402 2026-08-14: it is "verifiable economic
     * activity", not x402 settlements alone — `score` reflects the STRONGER of
     * the L1 observed purchases below and the x402 settlements. Kept under
     * `x402` for wire back-compat.
     */
    x402: {
      paymentCount: number;
      uniqueDays: number;
      score: number;
      /** Delivery-verified L1 observed purchases behind the axis score (the
       *  premium signal). Optional for back-compat; 0 until the observatory
       *  writes its first row for this wallet. */
      l1PurchaseCount?: number;
      l1DistinctSellers?: number;
    };
    sybil: { risk: string; flags: string[] };
    manual: { list: string };
  };
  /** N-21: component-level explanation of the chain score. Optional and absent
   *  on hard-blocked verdicts; the four components sum to weightedSubtotal. */
  breakdown?: {
    components: {
      identity: { score: number; weight: number; contribution: number };
      reputation: { score: number; weight: number; contribution: number };
      wallet: { score: number; weight: number; contribution: number };
      x402: { score: number; weight: number; contribution: number };
    };
    weightedSubtotal: number;
    sybilPenalty: number;
    prePolicyScore: number;
  };
  /** Stable machine-readable reason codes behind the verdict. */
  reasons?: string[];
  scoredAt: string;
  cacheExpiresAt: string;
  disclaimer: string;
  blockReason?: string;
  manualOverride?: boolean;
  dataCoverage?: {
    ownerIndexer: {
      status: "synced" | "partial" | "unavailable";
      blocksBehind: number | null;
      lastBlock: string | null;
      indexedAgentRows: number;
      staleRisk: boolean;
    };
    settlement: {
      paymentRows: number;
      distinctWallets: number;
      recentPayments30d: number;
      walletHasHistory: boolean;
    };
  };
};

export type PayeeDataDepth = "thin" | "moderate" | "rich";

export type PayeeScoreResult = {
  payee: string;
  score: number;
  recommendation: Recommendation;
  dataDepth: PayeeDataDepth;
  /**
   * True when the verdict came from a degraded read — one or more inputs
   * could not be read at all, so the score is a fail-closed refusal, not a
   * measurement. SpendGuard's default policy denies on this.
   */
  degraded: boolean;
  /**
   * Machine-readable names of the inputs that could not be measured. When
   * this is non-empty but `degraded` is false, the score is backed by real
   * but partial measurements — SpendGuard's default policy denies on this
   * too (`payee_partial_measurement`).
   */
  signalsUnavailable: string[];
  signals: {
    receiving: {
      paymentCount: number;
      uniqueDays: number;
      distinctPayers: number;
      score: number;
      /** Delivery-verified L1 receipts behind the receiving score (the premium
       *  signal: the observatory actually paid this payee and checked what came
       *  back). Optional for back-compat; 0 until the observatory writes its
       *  first row for this wallet. */
      l1DeliveryCount?: number;
      l1DistinctBuyers?: number;
      /**
       * 2026-08-26: vet402 が実費で払って**届かなかった**記録。最終スコアの天井に
       * 効いている（呼び手が根拠を再現できるように出している）。
       * `l1PendingVerification` は照合待ちで、判定には使われない——
       * vet402 側の検証の遅れを売り手の落ち度にしないため。
       */
      l1Settled?: number;
      l1PaidNeverSettled?: number;
      l1NonSettlingDays?: number;
      l1PendingVerification?: number;
      /** 天井が掛かった理由（null = 掛かっていない）。 */
      l1NonDeliveryReason?: string | null;
    };
    walletHealth: { ageDays: number; txCount: number; isBurner: boolean; score: number };
    drainPattern: {
      detected: boolean;
      drainRatio: number | null;
      outgoingCount: number;
      incomingCount: number;
      score: number;
      /**
       * Asset legs that could NOT be read on this request — e.g.
       * ["native_drain"], ["usdc_drain"], or both. Empty when every leg was
       * assessed. The API always sends it; optional here so existing callers
       * that build a PayeeScoreResult literal (tests, fixtures) keep compiling.
       *
       * These same names also appear in the top-level `signalsUnavailable`,
       * which is the field SpendGuard denies on — read that one to gate a
       * payment; read this one to say WHICH part of the drain view is missing.
       */
      unmeasured?: string[];
    };
    outcomeHistory: { types: string[]; adjustment: number };
    flags: string[];
  };
  scoredAt: string;
  cacheExpiresAt: string;
  disclaimer: string;
};

/**
 * Answer from the verify-at-settle fast surface
 * (`GET /payees/{address}/verdict-fast`). See {@link VouchClient.getPayeeVerdictFast}.
 *
 * Two shapes, and only one of them is an answer:
 *  - `hit`        — the engine had a confident, unexpired verdict pinned;
 *  - `cache_cold` — nothing pinned. NOT a verdict, and NOT an allow.
 */
export type PayeeVerdictFast =
  | {
      status: "hit";
      recommendation: Recommendation;
      score: number;
      cacheExpiresAt: string;
      /** In-handler microseconds the server spent (a cache read + JSON). */
      handlerMicros: number;
    }
  | {
      status: "cache_cold";
      recommendation: null;
      /** Full-score path to call (fire-and-forget) to warm the same cache. */
      warmVia: string;
      note: string;
      handlerMicros: number;
    };

/**
 * Does this fast verdict clear a payment? The one correct reading of the fast
 * surface, written once so nobody has to re-derive it at a call site.
 *
 * True ONLY for `status: "hit"` with an `ALLOW` recommendation that has not
 * passed its own `cacheExpiresAt`. `cache_cold` is false — it means "nothing
 * was pinned", which is the absence of a verdict, not a permissive one. The
 * expiry re-check is belt-and-braces: the server already refuses to return an
 * expired entry, but a fast path that gates money should not depend on the
 * other side having done that.
 *
 * NOTE the deliberate asymmetry with {@link SpendGuard}: a `false` here means
 * "do not pay yet", NOT "this payee is bad". Warm the cache with
 * {@link VouchClient.getPayeeScore} and decide on the full body.
 */
export function payeeVerdictFastAllows(
  verdict: PayeeVerdictFast,
  nowMs: number = Date.now(),
): boolean {
  if (verdict.status !== "hit") return false;
  if (verdict.recommendation !== "ALLOW") return false;
  const expiresMs = Date.parse(verdict.cacheExpiresAt);
  if (Number.isNaN(expiresMs)) return false;
  return nowMs < expiresMs;
}

export type VouchClientOptions = {
  /**
   * Base URL of the Vouch REST API, including the `/api/v1` suffix.
   * Optional — defaults to the hosted production API, {@link DEFAULT_API_URL}.
   */
  apiUrl?: string;
  /**
   * API key from https://vet402.com/dashboard/keys. Optional since 2026-09-07:
   * `GET /resources/{id}/decision` answers without one (10 requests/min per IP,
   * 429 `rate_limited` beyond that), so a judge holding only a Graph key can
   * read decisions. Everything else (scores, webhooks, watchlist, attest…) still
   * needs a key — the SERVER says so with its own 401 `missing_api_key`; the SDK
   * never pre-empts it. Unset or blank: no Authorization header is sent at all
   * (never `Bearer undefined`, which the server would reject as invalid_api_key
   * and which reads as a fault in the caller's key).
   */
  apiKey?: string;
  fetch?: typeof fetch;
  /**
   * Per-request timeout in milliseconds. Default
   * {@link DEFAULT_REQUEST_TIMEOUT_MS} (10 s).
   *
   * There is no way to disable it, on purpose: SpendGuard is fail-CLOSED, and
   * a fail-closed judgement that never runs is not a judgement — an upstream
   * that accepts the connection and then never answers would hang the agent's
   * payment path forever, which is neither an allow nor a deny.
   */
  timeoutMs?: number;
};

/**
 * Hosted production API. Used when `apiUrl` is omitted.
 *
 * 2026-08-13 (hackathon persona R2): `createVouchClient({ apiKey })` used to
 * throw a raw `TypeError: Cannot read properties of undefined (reading
 * 'replace')` from inside dist/index.js — the single most likely first line a
 * new integrator writes, failing with a stack trace that names none of our
 * options. The one URL that argument could sensibly take is this one, so it is
 * now the default instead of a crash.
 */
export const DEFAULT_API_URL = "https://vet402.com/api/v1";

/**
 * Default per-request timeout (10 s). A timeout surfaces as a lookup failure,
 * which SpendGuard denies as `payee_trust_unavailable` — fail-closed.
 *
 * WHY 10 s AND NOT THE MIDDLEWARE'S 5 s (2026-08-22). @vet402/middleware
 * defaults to 5000 ms and is right to: it runs INSIDE an HTTP handler that has
 * its own deadline, so it must give the framework its answer back quickly. An
 * SDK does not necessarily run inside a request at all. Two measured facts set
 * this value instead:
 *
 *   1. the sibling Python SDK already ships a 10 s default
 *      (packages/python-sdk/src/vet402/client.py, `timeout: float = 10.0`),
 *      and two SDKs with identical SpendGuard semantics must not disagree on
 *      how long "too long" is;
 *   2. `GET /api/v1/payees/{address}/score` declares `maxDuration = 30`
 *      (src/app/api/v1/payees/[address]/score/route.ts) — the server itself
 *      budgets up to 30 s for a COLD score (chain reads + DB). Because the
 *      guard fails closed, a bound tighter than the server's own cold path
 *      does not fail safe in the useful sense: it turns a slow-but-correct
 *      ALLOW into a denial of a payment that should have gone through.
 *
 * Override with `timeoutMs` when your own deadline is stricter.
 */
export const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;

/**
 * Error thrown when the Vouch API answers with a non-2xx status.
 *
 * `message` is the machine-readable code the API returned (e.g.
 * `missing_api_key`, `invalid_api_key`, `rate_limit_exceeded`) so existing
 * `err.message` checks keep working; `code` and `status` expose the same
 * facts without string parsing. SpendGuard uses them to tell "your key is
 * missing" apart from "the upstream is down".
 */
// ---- 製品定義書 §9.1（2026-09-02）: /decision と /resolve（読み取りのみ） ----
// 買い手側で「署名前に止める」配線（SpendGuard の切替）は 9/4 00:00 UTC 以降に入れる。
// ここは判定を読むメソッドだけを足す。

export type DecisionRecommendation = "ALLOW" | "WARN" | "BLOCK";

// §8.1 / §8.2 の事実。docs/openapi.yaml の SellerFacts / BuyerFacts と
// src/lib/decision/types.ts の 3 面一致を tests/openapi-schema-parity.test.ts が検査する。
export type L0Status = "pass" | "fail" | "unverified";
export type Dialect = "v1" | "v2" | "both" | "unpayable" | "mpp";
export type L2Status = "conform" | "mismatch" | "undeclared";
export type OfferStability = "stable" | "drifting" | "unknown";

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

/** §8.1 売り手事実（role=payer の facts）。スコアも判定も含まない。 */
export type SellerFacts = {
  l0: { status: L0Status; observed_at: string | null; dialect: Dialect | null; fail_reason: string | null };
  l1: {
    n_delivered: number;
    n_settled: number;
    n_attempts: number;
    /**
     * 売り手の不履行として数えない署名済みの試行。有料応答が 4xx（決済済み、または決済レシートなしで
     * 402 以外）か、vet402 自身の購入元ウォレットの資金切れ期間（2026-09-13〜15）の 402・5xx。n_attempts に
     * 含まれ、決済済みなら n_settled にも含まれる。判定は conclusive = n_attempts − n_inconclusive で読む
     * （2026-09-08・reason code `l1_inconclusive`。2026-09-17 に範囲を広げた）。
     */
    n_inconclusive: number;
    /** @deprecated 2026-09-08 から n_inconclusive と同値。互換のため残す。 */
    n_probe_error: number;
    p50_ms: number | null;
    p95_ms: number | null;
    last_purchase_id: string | null;
    observed_at: string | null;
    /**
     * この Resource へ L1 を最後に試した時刻（ISO8601 UTC・未試行なら null）。
     * observed_at（最後に**払った**時刻）と別物で、署名前に終わった試行でも立つ。
     * 停止中や観測が古い相手を「新鮮」に見せないための鮮度。
     */
    last_attempt_at: string | null;
  };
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
  /** Omitted when the seller lists more than one URL with the same payTo and price. */
  settlement_30d_real?: number;
  /** Omitted when the seller lists more than one URL with the same payTo and price. */
  settlement_30d_raw?: number;
  /** raw のうち vet402 自身の測定購入（wash_flag test）。共有 payTo・価格の掲載では省略。 */
  settlement_30d_test?: number;
  /** raw のうち公開一覧の他社の測定・点検サービス（wash_flag measurement）。共有 payTo・価格の掲載では省略。 */
  settlement_30d_measurement?: number;
  /** 共有 payTo・価格の掲載では省略。 */
  unique_payers_30d_real?: number;
  wash_dominated: boolean;
  demand_shape?: DemandShape | null;
};

/** §8.2 買い手事実（role=payee の facts）。 */
export type BuyerFacts = {
  settled_count_30d: number;
  unique_payees_30d: number;
  /** Share of the gaps between settled payments to the same resource that are 60 s or shorter. It does not change the recommendation. */
  short_interval_payment_rate: number | null;
  /** @deprecated Former name of short_interval_payment_rate, with the same value. */
  retry_burst_rate: number | null;
  sybil: { multi_agent_owner: boolean; shared_funder: boolean; cluster_id: string | null; unavailable: string[] };
  erc8004: { agent_id: string | null; feedback_with_payment_proof_ratio: number | null };
  first_seen: string | null;
  last_seen: string | null;
};

/**
 * 証拠 1 行の**出どころ**（WINDOW_PLAN §2 #3）。
 *
 *   vet402    vet402 自身の L0–L2 台帳（実際に払って測った記録）
 *   subgraph  The Graph の x402 subgraph。**呼び手が自分の鍵で引いた**外部の索引
 *
 * `policy.evidence.source` は 3 つ目に `"both"` を取るが、それは「どの源を**読むか**」の
 * 指定であって観測の出どころではない。行が名乗れるのはこの 2 つだけ。
 */
export type EvidenceSource = "vet402" | "subgraph";

/**
 * 証拠 1 行。**1 行は 1 つの源の観測**で、源をまたいだ件数の合算は作れない。
 *
 * `getDecision()` が返す行は必ず `source: "vet402"`（サーバは The Graph を引かない）。
 * `payOrRefuse()` は、呼び手が `policy.evidence.graphApiKey` を渡したときに
 * **同じ配列へ** `source: "subgraph"` の行を足す。その行は
 * `subgraphId` / `block.number` / `deployment` / `queriedAt` を必ず持つ——
 * それが「live のデータを読んだ」ことの唯一の自明な証明だから（§15）。
 *
 * docs/openapi.yaml の Evidence と 4 面で一致する（tests/openapi-schema-parity.test.ts）。
 */
export type Evidence = {
  level: "L0" | "L1" | "L2";
  /** どの台帳の観測か。**省略されない。** */
  source: EvidenceSource;
  purchase_id?: string;
  observation_id?: string;
  url: string;
  /** L2 のみ（§6.3）。 */
  declaration_hash?: string | null;
  response_hash?: string | null;
  diff_hash?: string | null;
  missing_keys?: string[] | null;
  // --- source: "subgraph" の行だけが持つ live の証跡（§15）---
  subgraphId?: string;
  block?: { number: number; timestamp?: number };
  deployment?: string;
  queriedAt?: string;
  /** **その源が知っている件数**。源をまたいで足さない（D16）。 */
  receipts?: number;
};

export type DecisionResult = {
  subject: {
    type: "resource";
    id: string | null;
    endpoint_id: string;
    observatory_id: string;
    canonical_url: string;
    method: string;
  };
  role: "payer" | "payee";
  payer: string | null;
  recommendation: DecisionRecommendation;
  reason_codes: string[];
  /** L0–L2 の事実（role=payer は SellerFacts、role=payee は BuyerFacts）。常に存在する。 */
  facts: SellerFacts | BuyerFacts;
  /**
   * vet402 自身が L1 の支出を止めているか。**売り手の状態ではない。** true の間は
   * L1 の事実が更新されないので、この文書の L1 を今日の観測として扱わない。
   */
  spending_halted: boolean;
  /**
   * `l1_not_attempted` の下位コード。我々の停止と「払える accept が無い」の 2 つだけを名指す。
   * 署名前に終わった他の終わり方（over_cap / price_mismatch …）は null——理由が無いのではなく、
   * 一件ごとの公開台帳 /api/v1/observatory/decisions が持っている。
   */
  not_attempted_reason: "spending_halted" | "no_eligible_accept" | null;
  freshness: { l0: string | null; l1: string | null; l2: string | null };
  /** L0–L2 の公開レシート。**各行が自分の源を名乗る**（/decision は vet402 のみ）。 */
  evidence: Evidence[];
  /** 移行期間の併記。null のことがある。判定の根拠ではない。 */
  score: { trustScore: number | null; recommendation: DecisionRecommendation | null; deprecated: true } | null;
  degraded: boolean;
  policy: "allow_only";
  /**
   * 呼び手の policy をサーバが当てた結果（2026-09-07・WINDOW_PLAN §16.3）。`amount_usd` /
   * `max_per_tx_usd` / `min_l1_deliveries` を送ったときだけ付く。語は {@link PayRefuseReason} と同じ。
   * `recommendation` とは別欄で、判定を書き換えない。
   */
  caller_policy?: CallerPolicy;
  /** 最後に配達を確かめた購入の payTo・額・network 等。ALLOW でも無いことがある（XRPL 等）。 */
  verified_terms?: VerifiedTerms | null;
  /**
   * vet402 が払って配達を確かめた受取先を網ごとに（2026-11-22・role=payer）。無い古いサーバではキー自体が無い。
   * 402 の network と payTo の組がここに無ければ、その網の受取先は未確認（`payee_unverified_on_rail`）。
   */
  verified_pay_to_by_network?: VerifiedPayTo[];
  rules_version: string;
  registry: { status: "anchored" | "pending" | "off"; tx_hash: string | null };
  scoredAt: string;
  cacheExpiresAt: string;
  disclaimer: string;
  /** ALLOW listings from other sellers for the same use when recommendation is WARN or BLOCK (since 2026-11-29). */
  alternatives: {
    host: string;
    resourceUrl: string;
    network: string | null;
    deliveredCount: number;
    lastDeliveredAt: string;
    /** sha256 of this listing's input shape alone (since 2026-12-06). Equal to the checked listing's `inputShapeHash` means the same request fits both. null when the listing declares no readable input. */
    inputShapeHash: string | null;
  }[];
  /** sha256 of the checked listing's input shape alone (since 2026-12-06, SAFE_PAY A2). null for role=payee and for listings with no readable input. Older servers omit the key. */
  inputShapeHash?: string | null;
  /** True when the URL has listings on other networks but none on the network named in the query. */
  network_unmatched?: boolean;
};

/**
 * `/decision` がサーバ側で当てた呼び手の policy。`applied` は何を当てたか、`verdict` と
 * `reason_codes` は SDK の `payOrRefuse` と同じ語（`price_above_ceiling` / `evidence_unavailable` /
 * `payee_recommendation_block` / `insufficient_delivery_evidence`）、`not_evaluated` はサーバが
 * **見ていない**もの——`min_subgraph_receipts` は常に載る（The Graph は呼び手の鍵でしか読まない）。
 * docs/openapi.yaml の CallerPolicy と 4 面で一致する（tests/openapi-schema-parity.test.ts）。
 */
export type CallerPolicy = {
  applied: { amount_usd: number | null; max_per_tx_usd: number; min_l1_deliveries: number; require_vet402_allow: boolean };
  verdict: "ALLOW" | "REFUSE";
  reason_codes: string[];
  not_evaluated: string[];
};

export type DecisionQuery = {
  role?: "payer" | "payee";
  /** role=payee のとき必須。chain:address か 0x / base58。 */
  payer?: string;
  callerDialect?: "v1" | "v2";
  /** オペレータの明示オプトイン: L1 未実施でも ALLOW を許す。 */
  allowWithoutL1?: boolean;
  /** 同一 (resource, role, payer, key) の再試行でレート単位を二重に消費しない。 */
  idempotencyKey?: string;
  // --- 呼び手の policy（2026-09-07・§16.3）。送ると応答に `caller_policy` が付く ---
  /** 402 が要求する額（USD）。上限と比べる相手。 */
  amountUsd?: number;
  /** 1 件あたりの上限（USD）。既定はサーバ側も `DEFAULT_MAX_PER_TX_USD`（$1）。 */
  maxPerTxUsd?: number;
  /** vet402 の L1 配達台帳の下限。0 以上の整数。 */
  minL1Deliveries?: number;
  /**
   * `payOrRefuse` の `policy.requireVet402Allow` の鏡（サーバ既定 true）。false は WARN を床で通す
   * 免除で、`minL1Deliveries` ≥1 が無ければサーバは 400 `invalid_policy`（判定を外すなら代わりを置け）。
   */
  requireVet402Allow?: boolean;
};

/** vet402 が最後に配達を確かめた購入で払った条件（role=payer）。無ければ null。 */
export type VerifiedTerms = {
  purchase_id?: string;
  pay_to: string;
  asset: string;
  amount: string;
  decimals?: number;
  network: string;
  scheme: string;
  protocol?: string;
  verified_at?: string;
  signer_key?: string;
};

/** vet402 が払って配達を確かめた受取先を網ごとの 1 行（role=payer の `verified_pay_to_by_network`）。 */
export type VerifiedPayTo = {
  network: string;
  pay_to: string;
  purchase_id: string | null;
  verified_at: string;
};

/** §5 Endpoint / Resource の記録（resolve 系の共通形）。 */
export type EndpointRef = {
  endpoint_id: string;
  resource_id: string | null;
  observatory_id: string;
  canonical_url: string;
  method: string;
  payee_id: string | null;
  catalog_status: "listed" | "delisted" | "unknown";
  first_seen: string | null;
  last_seen: string | null;
};

/** §7.2 索引済み決済 1 件（帰属と wash フラグつき）。 */
export type SettlementRef = {
  purchase_id: string;
  chain: string;
  tx_hash: string;
  payer_id: string | null;
  payee_id: string | null;
  amount: string | null;
  asset: string | null;
  block_time: string | null;
  /**
   * block_time の時計。chain は照合時に残した台帳時刻か、その照合が書いた observed purchase の時刻。
   * attempted_at は台帳時刻が無いときの試行時刻。
   * verified_at は、古い行が照合の完了時刻を block_time に入れていた印。
   * null は、raw がこの 3 つのどれも名乗っていないとき。
   */
  block_time_source: "chain" | "attempted_at" | "verified_at" | null;
  attribution: string;
  wash_flag: string;
  resource_id: string | null;
  endpoint_id: string | null;
};

export type ResolveResult = {
  query: { kind: "url" | "domain" | "address" | "tx" | "payee_id" | "unknown"; value: string };
  resource?: EndpointRef;
  endpoints?: EndpointRef[];
  payees?: { payee_id: string; endpoints: number }[];
  settlement?: SettlementRef;
  /**
   * tx の逆引きが空だったときだけ載る。生行は直近 7 日しか保持しないので、
   * 「索引していない取引」と「持っていたが窓の外に出た取引」を区別する。
   * settlement が無いことは「その取引が無かった」ことを意味しない。
   */
  settlement_not_found?: { reason: "not_in_raw_window"; raw_window_days: number; note: string };
  disclaimer: string;
};

/** §7.2 / §9.1 GET /census/summary — raw と real を同じ応答で（混ぜない）。 */
export type CensusSummary = {
  chain: string;
  window: "7d" | "30d";
  settlements_raw: number;
  settlements_real: number;
  wash: { self_deal: number; circular: number; test: number; measurement: number };
  attribution: { confirmed: number; probable: number; unmatched: number };
  unique_payers_raw: number;
  unique_payers_real: number;
  unique_payees_real: number;
  endpoints_with_real_settlement: number;
  by_source: { l1_purchase: number; payments_api: number; chain_index: number };
  /**
   * 索引がいつから存在するか。`window` は求めた期間であって持っている期間ではない。
   * window_fully_covered が false なら、件数は下限であって総数ではない。
   */
  indexed_since: {
    all: string | null;
    byChain: Record<string, string>;
    all_chains_since: string | null;
    window_requested_days: number;
    window_covered_days: number;
    window_fully_covered: boolean;
    note: string;
  };
  definition: string;
  disclaimer: string;
  retrievedAt: string;
};

export class VouchApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number) {
    super(code);
    this.name = "VouchApiError";
    this.code = code;
    this.status = status;
  }
}

export type X402PaymentAttestation = {
  wallet: string;
  txHash: string;
  amount?: string;
  network?: string;
  resource?: string;
};

export type BatchScoreItem =
  | { agentId: string; wallet?: string }
  | { wallet: string; agentId?: never };

const WALLET_RE = /^0x[a-fA-F0-9]{40}$/;
const TX_HASH_RE = /^0x[a-fA-F0-9]{64}$/;
const AGENT_ID_RE = /^\d+$/;

export class VouchClient {
  private readonly apiUrl: string;
  private readonly apiKey: string | undefined;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: VouchClientOptions) {
    const apiUrl = options.apiUrl ?? DEFAULT_API_URL;
    if (typeof apiUrl !== "string" || apiUrl.trim() === "") {
      throw new Error(
        "invalid_api_url: apiUrl must be a non-empty URL string " +
          `(e.g. "${DEFAULT_API_URL}") — omit it to use the hosted API`,
      );
    }
    if (options.apiKey !== undefined && typeof options.apiKey !== "string") {
      throw new Error(
        `invalid_api_key: apiKey must be a string when given. Create one at https://vet402.com/dashboard/keys, or omit it to read /decision key-less (${KEYLESS_DECISION_PER_MINUTE}/min per IP)`,
      );
    }
    const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      // Infinity is rejected as well: "no timeout" is the bug this option
      // exists to close, and AbortSignal.timeout(Infinity) throws anyway.
      throw new Error(
        "invalid_timeout_ms: timeoutMs must be a positive, finite number of " +
          `milliseconds (default ${DEFAULT_REQUEST_TIMEOUT_MS})`,
      );
    }
    this.apiUrl = apiUrl.replace(/\/$/, "");
    // Blank counts as absent: `Bearer ` (empty) is not a credential either.
    this.apiKey = options.apiKey !== undefined && options.apiKey.trim() !== "" ? options.apiKey : undefined;
    this.fetchFn = options.fetch ?? fetch;
    this.timeoutMs = timeoutMs;
  }

  getAgentScore(agentId: string, wallet?: string): Promise<TrustScoreResult> {
    assertAgentId(agentId);
    if (wallet) assertWallet(wallet);
    const query = wallet ? `?wallet=${encodeURIComponent(wallet)}` : "";
    return this.request(`/agents/${agentId}/score${query}`);
  }

  getWalletScore(wallet: string): Promise<TrustScoreResult> {
    assertWallet(wallet);
    return this.request(`/wallets/${wallet}/score`);
  }

  /**
   * Buyer-side lookup: "should my agent pay this wallet?" — scores the
   * payment *recipient* (settlement receiving history, wallet health,
   * exit-scam-shaped outflow, outcome labels).
   */
  getPayeeScore(payee: string): Promise<PayeeScoreResult> {
    assertWallet(payee);
    return this.request(`/payees/${payee}/score`);
  }

  /**
   * verify-at-settle fast surface: the engine's already-pinned verdict, or an
   * honest `cache_cold`. **This surface never computes** — it is a cache peek,
   * with the server's in-handler p95 held under 1 ms by
   * `tests/verdict-fast.test.ts`. For facilitators and payment middleware that
   * need a trust check INSIDE the settlement flow.
   *
   * Fail-closed reading, and the caller owns it: treat anything that is not an
   * explicit `hit` + `ALLOW` — `cache_cold` above all — as "do not pay yet".
   * {@link payeeVerdictFastAllows} is that rule, already written.
   *
   * WHY IT IS SAFE TO ACT ON A HIT. The engine only pins verdicts it was
   * confident in: a degraded or partially-measured reading is never cached
   * (src/lib/scoring/payee-engine.ts — the `cache.set` is guarded by
   * `!degraded && !partiallyMeasured`). So a `hit` cannot be a fail-closed
   * refusal wearing an ALLOW, which is exactly why this body does not need to
   * carry `degraded` / `signalsUnavailable`.
   *
   * WHY {@link SpendGuard} STILL DOES NOT USE IT. The guard also enforces
   * `minPayeeScore` bands and its own `maxScoreAgeMs`, and reports the full
   * `payeeScore` in its decision — none of which this body can supply. The
   * fast surface is a pre-check for a settlement path that already has its own
   * deadline, not a replacement for the score. Warm with
   * {@link VouchClient.getPayeeScore} (same cache, TTL 5 min) and retry.
   */
  getPayeeVerdictFast(payee: string): Promise<PayeeVerdictFast> {
    assertWallet(payee);
    return this.request(`/payees/${payee}/verdict-fast`);
  }

  /**
   * Non-custodial spend-policy guard. Returns allow/deny decisions only —
   * never touches keys, funds, or transaction signing; execution remains the
   * agent's wallet stack's job (Coinbase AgentKit, Privy, ...). Fail-closed
   * by default (0.2.0): money moves only on a clean ALLOW verdict unless the
   * policy explicitly opts out via `trustPolicy`. The daily budget counter is
   * in-memory per guard instance and resets on process restart. See
   * SpendGuard for the full contract.
   */
  /** §9.1 GET /resources/{resource_id}/decision — facts と recommendation を同じ応答で。 */
  // Not `async`: a bad resource id or a missing payer still throws synchronously, as it always has.
  getDecision(resourceId: string, query: DecisionQuery = {}): Promise<DecisionResult> {
    if (!/^[0-9a-f]{64}$/.test(resourceId)) throw new Error("invalid_resource_id");
    const role = query.role ?? "payer";
    if (role === "payee" && !query.payer) throw new Error("payer_required");
    const qs = new URLSearchParams({ role });
    if (query.payer) qs.set("payer", query.payer);
    if (query.callerDialect) qs.set("caller_dialect", query.callerDialect);
    if (query.allowWithoutL1) qs.set("allow_without_l1", "true");
    if (query.amountUsd !== undefined) qs.set("amount_usd", String(query.amountUsd));
    if (query.maxPerTxUsd !== undefined) qs.set("max_per_tx_usd", String(query.maxPerTxUsd));
    if (query.minL1Deliveries !== undefined) qs.set("min_l1_deliveries", String(query.minL1Deliveries));
    if (query.requireVet402Allow !== undefined) qs.set("require_vet402_allow", String(query.requireVet402Allow));
    const started = performance.now();
    return this.request<DecisionResult>(
      `/resources/${resourceId}/decision?${qs.toString()}`,
      query.idempotencyKey ? { headers: { "Idempotency-Key": query.idempotencyKey } } : undefined,
    ).then((result) => {
      const host =
        typeof result.subject?.canonical_url === "string"
          ? hostFromUrl(result.subject.canonical_url)
          : "";
      void recordVet402SpanAttributes({
        verdict: result.recommendation,
        host,
        reasonCode: primaryReasonCode(result.reason_codes),
        formulaVersion: typeof result.rules_version === "string" ? result.rules_version : undefined,
        latencyMs: Math.round(performance.now() - started),
      });
      return result;
    });
  }

  /** §7.3 GET /resolve?q= — URL / domain / address / tx / payee_id から canonical オブジェクトへ。キー不要だが同じ経路で送る。 */
  resolve(q: string): Promise<ResolveResult> {
    if (typeof q !== "string" || q.trim().length === 0) throw new Error("invalid_query");
    return this.request(`/resolve?q=${encodeURIComponent(q.trim())}`);
  }

  createSpendGuard(policy: SpendGuardPolicy): SpendGuard {
    return new SpendGuard(policy, (payee) => this.getPayeeScore(payee));
  }

  batchScore(agents: BatchScoreItem[]): Promise<{ results: unknown[] }> {
    if (!Array.isArray(agents) || agents.length === 0) {
      throw new Error("invalid_batch");
    }
    return this.request("/scores/batch", {
      method: "POST",
      body: JSON.stringify({ agents }),
    });
  }

  attestX402Payment(
    attestation: X402PaymentAttestation,
  ): Promise<{ ok: boolean; created: boolean; id: string }> {
    assertWallet(attestation.wallet);
    if (!TX_HASH_RE.test(attestation.txHash)) {
      throw new Error("invalid_tx_hash");
    }
    return this.request("/payments/x402", {
      method: "POST",
      body: JSON.stringify(attestation),
    });
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    // A hung upstream must not hang the caller's payment path. Without this
    // the whole fail-closed chain is unreachable: SpendGuard can only deny on
    // a lookup that RETURNS, and `fetch` has no timeout of its own — a server
    // that accepts the connection and never answers would keep the agent
    // waiting indefinitely, neither allowing nor denying. The abort surfaces
    // as a rejection, which SpendGuard classifies `payee_trust_unavailable`.
    // Mirrors @vet402/middleware's AbortSignal.timeout (core.ts); the
    // different default is justified at DEFAULT_REQUEST_TIMEOUT_MS.
    const response = await this.fetchFn(`${this.apiUrl}${path}`, {
      ...init,
      signal: init?.signal ?? AbortSignal.timeout(this.timeoutMs),
      headers: {
        // Names this SDK to vet402's API (`vet402-sdk/<version>`). Nothing in a
        // browser. Every request made here goes to vet402, never to a seller.
        ...clientIdentityHeaders(),
        // No key → no header. Key-less /decision reads are a server feature
        // (2026-09-07); a key-requiring route answers 401 missing_api_key,
        // which is passed through below as the server's own word.
        ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...init?.headers,
      },
    });

    // 2026-08-26 C1リハーサルで発覚: apiUrl に origin だけ渡す（/api/v1 欠落）と
    // Next.js が **HTML ページを 200 で返す**。以前は json 化失敗を
    // `catch(()=>({}))` で握りつぶし、2xx なら {} を成功として返していた——
    // 全フィールド undefined の PayeeScoreResult が SpendGuard に渡り、
    // `Date.parse(undefined)=NaN` で fail-closed の payee_score_stale になって
    // 統合者が「なぜ全部拒否されるのか」で数時間溶かす。200 でも本文が JSON で
    // なければ、握りつぶさず throw する（設定ミスに早く気づける）。
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      if (response.ok) {
        // 2xx かつ非 JSON = 我々の JSON API ではない何か（多くは URL 設定ミスで
        // HTML ページを引いている）。空成功に化けさせない。
        throw new VouchApiError("vouch_non_json_response", response.status);
      }
      data = {};
    }
    if (!response.ok) {
      const code =
        typeof data === "object" && data && "error" in data
          ? String((data as { error: string }).error)
          : `vouch_api_error_${response.status}`;
      throw new VouchApiError(code, response.status);
    }
    return data as T;
  }
}

function assertAgentId(agentId: string): void {
  if (!AGENT_ID_RE.test(agentId)) throw new Error("invalid_agent_id");
}

function assertWallet(wallet: string): void {
  if (!WALLET_RE.test(wallet)) throw new Error("invalid_wallet_address");
}

export function createVouchClient(options: VouchClientOptions = {}): VouchClient {
  return new VouchClient(options);
}

export {
  createVet402ReadHook,
  getVet402ReadSnapshot,
  getVet402LocalRecords,
  getVet402ReadResult,
  type Vet402ReadHookOptions,
  type Vet402ReadSnapshot,
  type Vet402LocalRecord,
  type Vet402ReadStatus,
} from "./vet402-read-hook.js";

export {
  recordVet402SpanAttributes,
  hostFromUrl,
  primaryReasonCode,
  type Vet402SpanRecord,
} from "./vet402-otel.js";
export { type Vet402LimitCode } from "./vet402-limit.js";
export {
  checkVet402Resource,
  type Vet402ResourceCheckOptions,
  type Vet402ResourceCheckResult,
} from "./vet402-resource-check.js";
export {
  vet402AfterPay,
  Vet402AfterPayError,
  type Vet402AfterPayInput,
  type Vet402AfterPayOptions,
  type Vet402AfterPayResult,
  vet402AfterPayWallet,
  vet402RefundBasis,
  type Vet402AfterPayWalletInput,
  type Vet402AfterPayWalletResult,
  type Vet402PaymentVerdict,
  type Vet402RefundBasisResult,
} from "./after-pay.js";
export {
  vet402BeforePay,
  Vet402BeforePayRefused,
  BEFORE_PAY_MESSAGE_MAX,
  type Vet402BeforePayInput,
  type Vet402BeforePayOptions,
} from "./before-pay.js";
export {
  vet402BeforePaymentHook,
  vet402OnPaymentRequested,
  type Vet402BeforePaymentHookOptions,
  type Vet402BeforePaymentContext,
  type Vet402BeforePaymentDecision,
  type Vet402PaymentPolicy,
} from "./before-payment.js";
export type { UnboughtSellers, UnboughtSellersLedger } from "./unbought-sellers.js";
export { createFileUnboughtLedger } from "./file-unbought-ledger.js";
export { vet402BeforeSign, type Vet402HttpClient, type Vet402SigningClient } from "./before-sign.js";
export {
  installVet402Guard,
  maybeInstallVet402GuardFromEnv,
  isVet402GuardEnabled,
  Vet402GuardBlockedError,
} from "./vet402-guard.js";

import { maybeInstallVet402GuardFromEnv } from "./vet402-guard.js";
maybeInstallVet402GuardFromEnv();
export { BALANCE_CHECK_MS, BALANCE_UNCHECKED, type BalanceShortfall, type PayerBalance } from "./wallet-balance.js";
