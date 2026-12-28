/**
 * Tool-error sanitizer, extracted from index.ts (2026-08-22) so it can be
 * tested without importing index.ts — that module calls `main()` at load and
 * would connect a stdio transport inside the test process. Behaviour is
 * unchanged; only the file it lives in moved.
 */
import { VouchApiError } from "./api-client.js";
import { KEYLESS_DAILY_LIMIT_HINT } from "./pro-keyless-hint.js";
// Every error code the vet402 API can return for the endpoints this MCP server calls
// (agents/:id/score, wallets/:address/score, payees/:address/score, payments/x402).
// Keep in sync with src/app/api/v1/* and docs/openapi.yaml ErrorResponse.error enum.
export const KNOWN_ERROR_CODES = new Set([
    "invalid_request",
    "invalid_agent_id",
    "invalid_wallet_address",
    "invalid_tx_hash",
    "attestation_unverifiable",
    "missing_api_key",
    "invalid_api_key",
    "auth_unavailable",
    "rate_limit_exceeded",
    // Key-less per-IP window on /decision (src/lib/api/public-route.ts, 2026-09-07).
    // The model's right move differs from request_failed: wait, then retry.
    "rate_limited",
    // The free keyless calls of one UTC day (402 or 429). The next step is a key, or the next day.
    "keyless_daily_limit",
    "scoring_unavailable",
    "payment_ingest_unavailable",
    // /resolve が 503 のときの語（src/app/api/v1/resolve/route.ts）。
    "resolve_unavailable",
    // 2026-09-29 監査 5 周目（SDK で組み込む開発者）: カタログに無い id（404）と /resolve が受けない q（400）。
    // request_failed に潰すと障害に見える。下の KNOWN_ERROR_EXPLANATIONS の固定文を添えて返す。
    "not_found",
    "invalid_query",
    // A network name /resolve and /decision do not know (400).
    "invalid_network",
    // fetchDecision が通信の前に投げる呼び手の誤り（api-client.ts）。
    "invalid_resource_id",
    "payer_required",
    // GET /api/v1/diagnose（鍵なしの 402 読み取り）。
    "invalid_url",
    "invalid_method",
    "unsafe_target",
    "temporarily_unavailable",
]);
/**
 * 既知の語に添える固定の説明（上流の文字列は使わない）。サーバが `reason` を返したときはそちらを優先する。
 * 語は変えない（先頭の語で分岐する呼び手がいる）——`<code>: <説明>` の形。
 */
export const KNOWN_ERROR_EXPLANATIONS = {
    not_found: "not in the catalog — vet402 has no record for this resource id (not in the catalog is not an ALLOW)",
    invalid_query: "url must be an absolute https URL — vet402's /resolve did not accept the query (a domain, address, payee_id or tx hash also works)",
    invalid_resource_id: "resourceId must be 64 lowercase hex characters — or pass the URL that answers 402 as url",
    invalid_network: "network must be a CAIP-2 id or a name such as base or solana",
    keyless_daily_limit: KEYLESS_DAILY_LIMIT_HINT,
    payer_required: "role=payee needs payer (chain:address, or a bare 0x / base58 address)",
    invalid_url: "url must be an absolute https URL",
    invalid_method: "method must be GET or POST",
    unsafe_target: "vet402 refused this URL because it is not a public address",
    temporarily_unavailable: "vet402 could not answer right now. Try again later",
};
/**
 * 呼び出し側の誤りで、**メッセージを我々自身のコードが組み立てる**もの（SDK の
 * `assertEvidencePolicy` / `assertOverridePolicy` と MCP の `assertPolicy`）。上流の文字列を
 * 含まないので、そのまま通してよい。`request_failed` に潰すと、呼び手（モデル）は
 * 「床を書き忘れた」のか「上流が落ちた」のか区別できず、直す場所が分からない。
 */
export const CALLER_ERROR_PREFIXES = [
    "invalid_policy:",
    "invalid_evidence_policy:",
    // check_resource_decision の入力（resourceId か url か）。文言は resource-decision.ts が組み立てる。
    "invalid_target:",
];
/** Stable code returned when the trust lookup never answered. */
export const LOOKUP_TIMEOUT_MESSAGE = "lookup_timeout: the trust lookup did not answer in time — the payee was NOT checked";
/**
 * Turn an arbitrary thrown value into a string the model may see.
 *
 * Allow-list by design: anything not on the known-code list collapses to
 * `request_failed`, so an upstream stack trace or a URL with a key in it can
 * never reach the transcript.
 */
export function sanitizeToolError(error) {
    if (!(error instanceof Error))
        return "request_failed";
    // A timed-out lookup, named rather than flattened into "request_failed"
    // (2026-08-22, when api-client gained AbortSignal.timeout). The model's
    // correct move differs: "request_failed" reads as a bad request it should
    // stop repeating, while a timeout is an upstream that may answer on retry.
    // Either way the payee was NOT vetted — fail closed, do not pay. The return
    // value is a fixed literal, so nothing from the error object leaks.
    if (error.name === "TimeoutError" || error.name === "AbortError") {
        return LOOKUP_TIMEOUT_MESSAGE;
    }
    if (CALLER_ERROR_PREFIXES.some((prefix) => error.message.startsWith(prefix)))
        return error.message;
    if (!KNOWN_ERROR_CODES.has(error.message))
        return "request_failed";
    const reason = (error instanceof VouchApiError ? error.reason : undefined) ?? KNOWN_ERROR_EXPLANATIONS[error.message];
    return reason ? `${error.message}: ${reason}` : error.message;
}
