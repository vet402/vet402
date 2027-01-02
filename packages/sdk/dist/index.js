import { KEYLESS_DECISION_PER_MINUTE } from "./keyless-copy.js";
import { SpendGuard } from "./spend-guard.js";
import { clientIdentityHeaders } from "./user-agent.js";
import { hostFromUrl, primaryReasonCode, recordVet402SpanAttributes } from "./vet402-otel.js";
export { SpendGuard, DEFAULT_MAX_SCORE_AGE_MS, DECISION_FRESHNESS_SKEW_MS, } from "./spend-guard.js";
// ETHOnline 2026（会期中の新規・WINDOW_PLAN §2）。判定のあと、条件を全部通したときだけ払う。
// テストは dist から読む（rootDir: src / outDir: dist）ので、ここから re-export する。
export { payOrRefuse, spendLedgerRequestKey, isDecisionStale, readDemoDecisions, readL1Decisions, appendDecision, DEFAULT_DECISION_STORE, BASE_CHAIN, BASE_CHAIN_ID, BASE_USDC, DEFAULT_MAX_PER_TX_USD, PAY_REFUSE_REASONS, 
// 2026-09-15: Solana（SVM exact）。payee が base58 なら svm の署名者で払う。web3.js は ALLOW でだけ読む。
SOLANA_MAINNET, SOLANA_USDC, svmAccountFromKeypair, } from "./pay-or-refuse.js";
// pay(): the standard path. Checks the seller with vet402, then pays through payOrRefuse.
export { pay, DEFAULT_PAID_RESPONSE_TIMEOUT_MS, } from "./pay.js";
// safePay(): pay(), and when vet402 stops the payment, a seller with the same input shape. Plus the
// delivery check, the buyer-signed receipt and a refund request the caller can send.
export { safePay, wrapFetchWithSafePay, SafePayError, DEFAULT_SAFE_PAY_MAX_ATTEMPTS, DEFAULT_SAFE_PAY_CHECK_TIMEOUT_MS, DEFAULT_SAFE_PAY_CONFIRMATION_TIMEOUT_MS, } from "./safe-pay.js";
// findAndPay(): read the free find list, then safePay each row until an answer arrives.
// safePay's own fallback and its stop-after-sign rule are unchanged.
export { findAndPay, createFindAndPaySignatureStore, DEFAULT_FIND_AND_PAY_MAX_CANDIDATES, } from "./find-and-pay.js";
export { quoteFindAndBuy, buyFindAndBuy, createFindBuyQuoteStore, createSessionSpendReserve, resolveMaxPerTxUsd, shouldTryNextFindBuyCandidate, } from "./find-and-buy.js";
export { createFilePaymentJournal } from "./file-payment-journal.js";
export { createFileSpendLedger } from "./file-spend-ledger.js";
export { SpendLedgerRefusal, spendLedgerCallStart, APPROVAL_HOLD_TTL_MS, approvalHoldExpiresAtMs, LEDGER_VERSION, ledgerRawTextImpliesRulesSeen, spendRulesAreActive, ledgerInfraShouldBlockWhenRulesOptional, classifyLedgerPeekWhenRulesOptional, ledgerTestnetForNetwork, } from "./spend-ledger.js";
export { DEFAULT_PAYMENT_RPC_URLS, findEarlierPayment, paymentRequestKey, siblingRequestKeys, } from "./payment-guard.js";
export { acknowledgePayment, recordAnswerSavedPath, } from "./acknowledge-payment.js";
export { isLocalHost } from "./local-host.js";
export { findBuyJobKeySha256 } from "./find-buy-job.js";
export { beginAnswerAckClearing, waitBeforeReadingPaymentStores } from "./answer-ack-clearing.js";
export { createMemoryPaymentJournal, AUTHORIZATION_USED_TOPIC, AUTHORIZATION_STATE_SELECTOR, } from "./safe-pay-journal.js";
export { signSafePayReceipt, verifySafePayReceipt, sha256Hex, SAFE_PAY_RECEIPT_DOMAIN, SAFE_PAY_RECEIPT_TYPES, SAFE_PAY_RECEIPT_PRIMARY_TYPE, ERC1271_MAGIC_VALUE, } from "./safe-pay-receipt.js";
export { judgeDelivery, readDeclaredOutput, decodePaymentRequired, contentTypeMatches, shapeMismatch, } from "./safe-pay-delivery.js";
export { createVet402Fetch, MAX_REQUEST_BODY_BYTES, Vet402RefusedError, Vet402PayFailedError, } from "./vet402-fetch.js";
export { sellerLint, sellerLintExitCode, sellerLintReasonCodes, SELLER_LINT_BODY_CAP_BYTES, SELLER_LINT_TIMEOUT_MS, } from "./seller-lint.js";
// x402 auth-capture（E4・2026-11-11）。届かなかった hold を期限後に**買い手の財布が**取り戻す関数と、エスクローの状態の読み。
// このモジュールは実行時の import を持たない（署名と @x402/evm は payOrRefuse の ALLOW ブランチでだけ読む）。
export { reclaimAuthCapture, readAuthCaptureState, outcomeFromState, AUTH_CAPTURE_SCHEME, AUTH_CAPTURE_ESCROW_V1_1, AUTH_CAPTURE_EIP3009_COLLECTOR_V1_1, AUTH_CAPTURE_SPEC_URL, MAX_CAPTURE_WINDOW_SECONDS, DEFAULT_DELIVERY_TIMEOUT_MS, } from "./auth-capture.js";
/** Reads a rules file the way a payment does: the same shape and the same file permissions. */
export { loadSpendRulesFile } from "./spend-rules-file.js";
// 手元の支出の決まり（2026-11-08）。vet402 には渡さない。判定の正は test/p1-spend-rules-acceptance.test.mjs。
export { evaluateSpendRules, isAllowHostEntryValid, SPEND_RULE_REFUSALS, } from "./spend-rules.js";
// resolve → decision → 手元の記録 → 決まり → 通ったときだけ payOrRefuse。
export { payChecked } from "./pay-checked.js";
// D2。同じ DecisionStore を、公開 export と同じ列名の CSV にする。支払いの関門とは別。
export { exportLocalPurchaseCsv, LOCAL_PURCHASE_EXPORT_COLUMNS } from "./local-purchase-export.js";
/**
 * 第2の証拠源（The Graph の x402 Base subgraph）。呼び手が自分の鍵で自分で引ける形で
 * 公開する——「あなたは vet402 を信じなくてよい」を、道具として渡せなければ主張にならない。
 */
export { readSubgraphReceipts, redactGraphKey, GRAPH_KEY_PLACEHOLDER, X402_BASE_SUBGRAPH_ID, GRAPH_GATEWAY_ORIGIN, GRAPH_USER_AGENT, DEFAULT_GRAPH_TIMEOUT_MS, } from "./subgraph-evidence.js";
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
export function payeeVerdictFastAllows(verdict, nowMs = Date.now()) {
    if (verdict.status !== "hit")
        return false;
    if (verdict.recommendation !== "ALLOW")
        return false;
    const expiresMs = Date.parse(verdict.cacheExpiresAt);
    if (Number.isNaN(expiresMs))
        return false;
    return nowMs < expiresMs;
}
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
export class VouchApiError extends Error {
    code;
    status;
    constructor(code, status) {
        super(code);
        this.name = "VouchApiError";
        this.code = code;
        this.status = status;
    }
}
const WALLET_RE = /^0x[a-fA-F0-9]{40}$/;
const TX_HASH_RE = /^0x[a-fA-F0-9]{64}$/;
const AGENT_ID_RE = /^\d+$/;
export class VouchClient {
    apiUrl;
    apiKey;
    fetchFn;
    timeoutMs;
    constructor(options) {
        const apiUrl = options.apiUrl ?? DEFAULT_API_URL;
        if (typeof apiUrl !== "string" || apiUrl.trim() === "") {
            throw new Error("invalid_api_url: apiUrl must be a non-empty URL string " +
                `(e.g. "${DEFAULT_API_URL}") — omit it to use the hosted API`);
        }
        if (options.apiKey !== undefined && typeof options.apiKey !== "string") {
            throw new Error(`invalid_api_key: apiKey must be a string when given. Create one at https://vet402.com/dashboard/keys, or omit it to read /decision key-less (${KEYLESS_DECISION_PER_MINUTE}/min per IP)`);
        }
        const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
            // Infinity is rejected as well: "no timeout" is the bug this option
            // exists to close, and AbortSignal.timeout(Infinity) throws anyway.
            throw new Error("invalid_timeout_ms: timeoutMs must be a positive, finite number of " +
                `milliseconds (default ${DEFAULT_REQUEST_TIMEOUT_MS})`);
        }
        this.apiUrl = apiUrl.replace(/\/$/, "");
        // Blank counts as absent: `Bearer ` (empty) is not a credential either.
        this.apiKey = options.apiKey !== undefined && options.apiKey.trim() !== "" ? options.apiKey : undefined;
        this.fetchFn = options.fetch ?? fetch;
        this.timeoutMs = timeoutMs;
    }
    getAgentScore(agentId, wallet) {
        assertAgentId(agentId);
        if (wallet)
            assertWallet(wallet);
        const query = wallet ? `?wallet=${encodeURIComponent(wallet)}` : "";
        return this.request(`/agents/${agentId}/score${query}`);
    }
    getWalletScore(wallet) {
        assertWallet(wallet);
        return this.request(`/wallets/${wallet}/score`);
    }
    /**
     * Buyer-side lookup: "should my agent pay this wallet?" — scores the
     * payment *recipient* (settlement receiving history, wallet health,
     * exit-scam-shaped outflow, outcome labels).
     */
    getPayeeScore(payee) {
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
    getPayeeVerdictFast(payee) {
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
    getDecision(resourceId, query = {}) {
        if (!/^[0-9a-f]{64}$/.test(resourceId))
            throw new Error("invalid_resource_id");
        const role = query.role ?? "payer";
        if (role === "payee" && !query.payer)
            throw new Error("payer_required");
        const qs = new URLSearchParams({ role });
        if (query.payer)
            qs.set("payer", query.payer);
        if (query.callerDialect)
            qs.set("caller_dialect", query.callerDialect);
        if (query.allowWithoutL1)
            qs.set("allow_without_l1", "true");
        if (query.amountUsd !== undefined)
            qs.set("amount_usd", String(query.amountUsd));
        if (query.maxPerTxUsd !== undefined)
            qs.set("max_per_tx_usd", String(query.maxPerTxUsd));
        if (query.minL1Deliveries !== undefined)
            qs.set("min_l1_deliveries", String(query.minL1Deliveries));
        if (query.requireVet402Allow !== undefined)
            qs.set("require_vet402_allow", String(query.requireVet402Allow));
        const started = performance.now();
        return this.request(`/resources/${resourceId}/decision?${qs.toString()}`, query.idempotencyKey ? { headers: { "Idempotency-Key": query.idempotencyKey } } : undefined).then((result) => {
            const host = typeof result.subject?.canonical_url === "string"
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
    resolve(q) {
        if (typeof q !== "string" || q.trim().length === 0)
            throw new Error("invalid_query");
        return this.request(`/resolve?q=${encodeURIComponent(q.trim())}`);
    }
    createSpendGuard(policy) {
        return new SpendGuard(policy, (payee) => this.getPayeeScore(payee));
    }
    batchScore(agents) {
        if (!Array.isArray(agents) || agents.length === 0) {
            throw new Error("invalid_batch");
        }
        return this.request("/scores/batch", {
            method: "POST",
            body: JSON.stringify({ agents }),
        });
    }
    attestX402Payment(attestation) {
        assertWallet(attestation.wallet);
        if (!TX_HASH_RE.test(attestation.txHash)) {
            throw new Error("invalid_tx_hash");
        }
        return this.request("/payments/x402", {
            method: "POST",
            body: JSON.stringify(attestation),
        });
    }
    async request(path, init) {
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
        let data;
        try {
            data = await response.json();
        }
        catch {
            if (response.ok) {
                // 2xx かつ非 JSON = 我々の JSON API ではない何か（多くは URL 設定ミスで
                // HTML ページを引いている）。空成功に化けさせない。
                throw new VouchApiError("vouch_non_json_response", response.status);
            }
            data = {};
        }
        if (!response.ok) {
            const code = typeof data === "object" && data && "error" in data
                ? String(data.error)
                : `vouch_api_error_${response.status}`;
            throw new VouchApiError(code, response.status);
        }
        return data;
    }
}
function assertAgentId(agentId) {
    if (!AGENT_ID_RE.test(agentId))
        throw new Error("invalid_agent_id");
}
function assertWallet(wallet) {
    if (!WALLET_RE.test(wallet))
        throw new Error("invalid_wallet_address");
}
export function createVouchClient(options = {}) {
    return new VouchClient(options);
}
export { createVet402ReadHook, getVet402ReadSnapshot, getVet402LocalRecords, getVet402ReadResult, } from "./vet402-read-hook.js";
export { recordVet402SpanAttributes, hostFromUrl, primaryReasonCode, } from "./vet402-otel.js";
export { checkVet402Resource, } from "./vet402-resource-check.js";
export { vet402AfterPay, Vet402AfterPayError, vet402AfterPayWallet, vet402RefundBasis, } from "./after-pay.js";
export { vet402BeforePay, Vet402BeforePayRefused, BEFORE_PAY_MESSAGE_MAX, } from "./before-pay.js";
export { vet402BeforePaymentHook, vet402OnPaymentRequested, } from "./before-payment.js";
export { createFileUnboughtLedger } from "./file-unbought-ledger.js";
export { vet402BeforeSign } from "./before-sign.js";
export { installVet402Guard, maybeInstallVet402GuardFromEnv, isVet402GuardEnabled, Vet402GuardBlockedError, } from "./vet402-guard.js";
import { maybeInstallVet402GuardFromEnv } from "./vet402-guard.js";
maybeInstallVet402GuardFromEnv();
export { BALANCE_CHECK_MS, BALANCE_UNCHECKED } from "./wallet-balance.js";
