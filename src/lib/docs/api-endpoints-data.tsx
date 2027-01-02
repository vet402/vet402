import { OFFER_VERDICT_NOTE } from "@/lib/answer-summary/offer-verdict";
import { SELLER_HOST_LIMIT } from "@/lib/diagnose/host-limit";
import { NO_RECORD_STEP } from "@/lib/decision/verdict-next-step";
import type { ReactNode } from "react";
import { AFTER_PAY_DO_RULE } from "@/lib/answer-summary/summary";
import { PRESIGN_CODES_TEXT } from "@/lib/api/presign-codes";
import { PRESIGN_CALL_HOW, presignCall } from "@/lib/answer-summary/presign-call";
import { DELIVERY_CSV_BODY_BYTES_NOTE, DELIVERY_CSV_COLUMNS, DELIVERY_CSV_HEADER_NOTES, DELIVERY_CSV_WHOSE_PURCHASES } from "@/lib/observatory/delivery-export";
import { DELIVERY_VALUE_DEFINITIONS } from "@/lib/observatory/delivery-values";
import { DELIVERY_FEED_PAGE_SIZE } from "@/lib/delivery/sellers-feed";
import {
  DECISION_KEYLESS_LIMIT_SINCE,
  PAYMENT_PROOF_RPC_TIMEOUT_MS,
  keylessDecisionPerMinute,
  keylessDiagnosePerMinute,
  keylessAfterPayPerMinute,
  keylessPaymentProofPerMinute,
  keylessResolvePerMinute,
} from "@/lib/api/keyless-limits";
import { EXPORT_CONCURRENCY_NOTE } from "@/lib/api/export-guard";
import { FIND_LIMIT_MAX } from "@/lib/find/rank";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL, KEYLESS_DAILY_MCP_LIMIT } from "@/lib/keyless-daily/config";
import { proUsdcClientCapNote } from "@/lib/billing/pro-usdc-copy";
import { sellerPlanClientCapNote, sellerPlanClientCapSnippet } from "@/lib/billing/seller-plan-copy";
import { rwaUsdgLaneClosedNote, rwaUsdgLaneOpen } from "@/lib/rwa-usdg-lane";
import { rwaUsdgApproveSnippet, rwaUsdgClientNote, rwaUsdgClientSnippet } from "@/lib/rwa-paid-copy";
import { EOA_ONLY_NOTE } from "@/lib/x402/next-step";
import { decisionRulesTextAt, methodLimitText } from "@/lib/decision/rules-text";
import { inviteRequired } from "@/lib/dashboard/signup-core";
import { mcpCheckRateLimitedNextStep } from "@/lib/api/next-step";
import { mcpBucketCapPhrase } from "@/lib/mcp/public-limits";
import { SITE_URL } from "@/lib/site-url";
import {
  PRICE_REFERENCE_MIN_DISTINCT_SETTLED_30D,
  PRICE_REFERENCE_MIN_DISTINCT_SETTLED_USD_30D,
  PRICE_REFERENCE_MIN_LISTINGS_N,
  PRICE_REFERENCE_MIN_USD_READABLE_LISTINGS,
} from "@/lib/price-reference/aggregate";
import { MCP_DOCS_CONNECT_CURSOR } from "@/lib/docs/mcp-page-text";
import {
  API_DOCS_PRIMARY_INTEGRATION_LEAD,
  PUBLIC_SCORE_DEPRECATED_ENDPOINT_LEAD,
} from "@/lib/scoring/public-score-ui-copy";
import { BILLING_PLANS } from "@/lib/billing/plans";
import {
  PRIORITY_RETEST_FREE_PATH,
  PRIORITY_RETEST_PAUSED,
  priorityRetestPriceAtomic,
  priorityRetestPriceLabel,
} from "@/lib/observatory/priority-retest-price";

const fmtPlan = (n: number) => new Intl.NumberFormat("en", { useGrouping: true }).format(n);
const webhookCaps = `Free ${fmtPlan(BILLING_PLANS.free.webhookLimit)}, Pro ${fmtPlan(BILLING_PLANS.pro.webhookLimit)}, Scale ${fmtPlan(BILLING_PLANS.scale.webhookLimit)} per key`;
const watchlistCaps = `Free ${fmtPlan(BILLING_PLANS.free.watchlistLimit)}, Pro ${fmtPlan(BILLING_PLANS.pro.watchlistLimit)}, Scale ${fmtPlan(BILLING_PLANS.scale.watchlistLimit)} per key`;
// Extracted from src/app/docs/api/page.tsx for client-side endpoint reference (UX3 performance).

/**
 * 有料の優先測り直しのカードの文（2026-12-09）。PRIORITY_RETEST_PAUSED（priority-retest-price.ts の 1 か所）で、止めている間は
 * 止まっている文、再開したら再開後の文。試験は両方を引数で描く。
 */
export function priorityRetestApiNote(paused: boolean = PRIORITY_RETEST_PAUSED): string {
  if (paused) {
    return `Paused. While vet402 fixes how it schedules the purchase, every POST answers 503 priority_retest_paused with charged false, and no payment is taken. GET /api/v1/sellers/priority-retest?id= still reads the status of a past request. Paying does not buy a better verdict. The new purchase can move it either way. The free re-measure request stays at ${PRIORITY_RETEST_FREE_PATH}. 10 requests per minute per IP.`;
  }
  return `Paid priority re-measure of one catalogued listing. vet402 runs L0, a free check of the 402 answer, on the first hourly run after the paid request, then tries L1, a real paid purchase, on the hourly runs after L0, for up to 24 hours (until l1_due_at). The daily budget, the per-seller cap, the spending stop or a failed L0 can hold a purchase back. A POST without PAYMENT-SIGNATURE gets the 402 terms. With a signed payment, vet402 first checks the spending stop, the daily budget, the per-seller cap and whether its L1 run would pick the listing now, and refuses with charged false (503 spending_halted, purchase_budget_exhausted, seller_daily_cap_reached or temporarily_unavailable, or 422 listing_not_purchasable) when one of them blocks the purchase or cannot be read. The request reaches status done only when a paid L1 attempt made for this request is recorded. With none by l1_due_at it closes as expired, and a listing that leaves the catalog after payment, or a payment vet402 could not record or confirm, closes it as refused. For an expired or refused request, the operator returns the same amount of USDC by hand to the wallet that paid, within 7 days of the paid request. Read the status with GET /api/v1/sellers/priority-retest?id= and the id from the 200 answer. Price ${priorityRetestPriceLabel()} (amount ${priorityRetestPriceAtomic()}) on Base (eip155:8453), scheme exact, paid over x402 to the same receiver as /api/v1/paid/check. Steps: POST the body without PAYMENT-SIGNATURE and read the 402 terms, sign accepts[0], then POST the same body again with PAYMENT-SIGNATURE. One transaction buys one request (a repeat answers 409 payment_already_used). A URL outside the catalog answers 404 and a listing with an open request answers 409 already_queued, both before any payment, also when two requests for one listing arrive at the same time. Paying does not buy a better verdict. The new purchase can move it either way. The free re-measure request stays at ${PRIORITY_RETEST_FREE_PATH}. 10 requests per minute per IP.`;
}

export type ApiDocEndpoint = {
  method: "GET" | "POST" | "DELETE";
  path: string;
  // 2026-09-07 ETHOnline (F13): a note may carry a link. Only /decision uses it, once.
  note: ReactNode;
  request?: string;
  response: string;
  /** Visible heading above the response frame. Defaults to "Response". */
  responseHeading?: string;
  /** Sentence under that heading. */
  responseNote?: string;
  /** Marks the transitional 0–100 score routes in the endpoints table. */
  deprecatedScore?: true;
  /** Leads with the primary integration sentence before the note. */
  primaryIntegration?: true;
};

export function apiDocEndpoints(at: Date = new Date()): ApiDocEndpoint[] {
  const decisionRulesText = decisionRulesTextAt(at);
  const methodLimitCopy = methodLimitText(at);
  const mcpCheckRateNext = mcpCheckRateLimitedNextStep();
  return [
  {
    method: "GET",
    path: "/api/v1/agents/:agentId/score",
    deprecatedScore: true,
    note: `${PUBLIC_SCORE_DEPRECATED_ENDPOINT_LEAD} Score by ERC-8004 agent ID. Pass ?wallet=0x... to verify the agent's registered wallet.`,
    response: `{
  "agentId": "42",
  "wallet": "0x1234...",
  "trustScore": 78,
  "recommendation": "ALLOW",
  "signals": { "identity": {...}, "reputation": {...}, "wallet": {...}, "x402": {...}, "sybil": {...}, "manual": {...} },
  "breakdown": {
    "components": {
      "identity":   { "score": 100, "weight": 0.05, "contribution": 6.25 },
      "reputation": { "score": 66,  "weight": 0.10, "contribution": 8.25 },
      "wallet":     { "score": 75,  "weight": 0.25, "contribution": 23.44 },
      "x402":       { "score": 83,  "weight": 0.40, "contribution": 41.5 }
    },
    "weightedSubtotal": 79,
    "sybilPenalty": 0,
    "prePolicyScore": 79
  },
  "scoredAt": "2026-07-14T00:00:00Z",
  "cacheExpiresAt": "2026-07-14T00:05:00Z",
  "disclaimer": "Scores are informational only and do not constitute a guarantee, credit assessment, or investment advice."
}`,
  },
  {
    method: "GET",
    path: "/api/v1/wallets/:address/score",
    deprecatedScore: true,
    note: `${PUBLIC_SCORE_DEPRECATED_ENDPOINT_LEAD} Score by wallet address.`,
    response: `{
  "agentId": "0",
  "wallet": "0x1234...",
  "trustScore": 61,
  "recommendation": "WARN",
  "signals": { ... },
  "scoredAt": "2026-07-14T00:00:00Z",
  "cacheExpiresAt": "2026-07-14T00:05:00Z",
  "disclaimer": "Scores are informational only and do not constitute a guarantee, credit assessment, or investment advice."
}`,
  },
  {
    // 2026-08-13 [M6]: 買い手側の主要エンドポイントが docs のどこにも無く、
    // /payee/:address が出している数字の出所を読者が辿れなかった。
    method: "GET",
    path: "/api/v1/payees/:address/score",
    deprecatedScore: true,
    note: `${PUBLIC_SCORE_DEPRECATED_ENDPOINT_LEAD} Buyer-side screening: should my agent pay this wallet? Never 404s for an unfamiliar wallet: a wallet with no history returns 200 with dataDepth \"thin\" so you can weigh the confidence yourself. See Payee score below for the composition.`,
    response: `{
  "payee": "0x1234...",
  "score": 52,
  "recommendation": "WARN",
  "dataDepth": "thin",
  "degraded": false,
  "signals": { "receiving": {...}, "walletHealth": {...}, "drainPattern": {...}, "outcomeHistory": {...}, "flags": [...] },
  "scoredAt": "2026-08-13T00:00:00Z",
  "cacheExpiresAt": "2026-08-13T00:05:00Z",
  "disclaimer": "Scores are informational only … it is not an identity or legal-standing check."
}`,
  },
  {
    method: "POST",
    path: "/api/v1/scores/batch",
    deprecatedScore: true,
    note: `${PUBLIC_SCORE_DEPRECATED_ENDPOINT_LEAD} Score up to 25 agents in a single request.`,
    request: `{
  "agents": [
    { "agentId": "1" },
    { "agentId": "2", "wallet": "0x..." }
  ]
}`,
    response: `{
  "results": [
    { "agentId": "1", "trustScore": 78, "recommendation": "ALLOW", ... },
    { "agentId": "2", "error": "invalid_agent_id" }
  ]
}`,
  },
  {
    method: "POST",
    path: "/api/v1/payments/x402",
    note: "Attest an x402 payment settlement after payment verification. Idempotent on txHash.",
    request: `{
  "wallet": "0xpayer...",
  "txHash": "0xabc...",
  "amount": "1000000",
  "network": "base",
  "resource": "/api/premium/data"
}`,
    response: `// 201 Created (first attestation)
// 200 OK (already recorded, idempotent replay on txHash)
{
  "ok": true,
  "created": true,
  "id": "b3f1...",
  "wallet": "0xpayer...",
  "txHash": "0xabc..."
}`,
  },
  {
    method: "GET",
    path: "/api/v1/agents/:agentId/history",
    note: "Score history snapshots. Requires Pro or Scale plan. Supports ?limit= (1-100, default 20).",
    response: `{
  "agentId": "42",
  "history": [
    { "trustScore": 78, "recommendation": "ALLOW", "scoredAt": "2026-07-13T00:00:00Z", ... },
    { "trustScore": 74, "recommendation": "ALLOW", "scoredAt": "2026-07-12T00:00:00Z", ... }
  ]
}`,
  },
  {
    method: "GET",
    path: "/api/v1/watchlist",
    note: `List your watched targets (per plan: ${watchlistCaps}). POST {targetType, target, chainId?} to add; DELETE /api/v1/watchlist/:id to remove. To watch a seller, POST {targetType: "seller", target: "<seller host>"}: a free key can watch 3 seller hosts (Pro and Scale more), and the key owner gets one email, plus the webhook if subscribed, when the seller's payTo or delivery verdict changes. A daily cron re-scores entries and fires the watch.verdict_changed webhook only when the recommendation changes (score jitter without a verdict change is stored but not pushed).`,
    response: `{
  "watchlist": [
    { "id": "…", "targetType": "wallet", "target": "0x…", "chainId": 8453,
      "lastScore": 74, "lastRecommendation": "ALLOW", "lastCheckedAt": "2026-08-05T06:30:00Z" }
  ]
}`,
  },
  {
    method: "POST",
    path: "/api/v1/watchlist/sellers",
    note: `Add up to 100 seller hosts to change alerts in one call, for a facilitator, marketplace or listing site that holds many sellers. Each entry may be a bare host, a resource key (host/path) or an https URL; the host is taken from it. Each host is checked like a single seller watch and counts toward the same per-key seller cap. Once the cap is reached, the rest come back as limit_reached and nothing more is written. One result per input, in request order. Each host draws one unit of the key's quota.`,
    request: `{ "hosts": ["seller-a.example", "https://seller-b.example/api/paid", "seller-c.example/v1"] }`,
    response: `{
  "added": 2, "already_watched": 1, "limit_reached": 0,
  "seller_change_alerts": { "used": 3, "limit": 50 },
  "results": [
    { "input": "seller-a.example", "host": "seller-a.example", "status": "added", "id": "…" },
    { "input": "https://seller-b.example/api/paid", "host": "seller-b.example", "status": "already_watched", "id": "…" },
    { "input": "seller-c.example/v1", "host": "seller-c.example", "status": "added", "id": "…" }
  ]
}`,
  },
  {
    method: "POST",
    path: "/api/v1/webhooks",
    note: `Register a webhook endpoint (per plan: ${webhookCaps}). The signing secret is returned ONCE: store it. events must be a non-empty subset of the events list below. URL must be https to a public host (SSRF-guarded at registration AND at every delivery). GET /api/v1/webhooks lists your endpoints (secrets never returned); DELETE /api/v1/webhooks/:id removes one.`,
    request: `{
  "url": "https://your-host.example/vouch-hook",
  "events": ["watch.verdict_changed", "outcome.recorded"]
}`,
    response: `// 201 Created, secret shown once
{
  "id": "…",
  "url": "https://your-host.example/vouch-hook",
  "events": ["watch.verdict_changed", "outcome.recorded"],
  "secret": "whsec_…"
}`,
  },
  {
    method: "GET",
    path: "/api/v1/payees/verify?wallet=0x…&name=Acme+API",
    note: "Preview the exact canonical message for a (wallet, name) pair before signing. No API key. Pass url= as well when the profile will include a link; that URL is bound into the signature. The same message is echoed back in a failed POST's expectedMessage field. Fetch it rather than building it locally: since 2026-09-05 the message names the requesting domain, and signatures over the older form stop verifying on 2026-09-21 (signature_message_legacy_expired).",
    response: `{ "message": "vet402.com — verified payee registration\\ndomain: vet402.com\\nwallet: 0x…\\nname: Acme API\\nissued: 2026-09-05T12:00:00.000Z (valid 10 minutes)\\nThis signature proves control of the wallet above. It moves no funds and grants no spending approval.", "issued": "2026-09-05T12:00:00.000Z" }`,
  },
  {
    method: "POST",
    path: "/api/v1/payees/verify",
    note: "Address control verification. Free, no API key. Sign the canonical message above (fetch it via GET on this same path, including url= when you will send one) with the payee wallet; a valid signature proves control and publishes /payee/:address plus an embeddable badge at /api/badge/:address. Verification proves wallet control only; scores stay independent.",
    request: `{ "wallet": "0x…", "name": "Acme API", "url": "https://…", "issued": "2026-09-05T12:00:00.000Z", "signature": "0x…" }`,
    response: `{ "ok": true, "profile": "/payee/0x…", "badge": "/api/badge/0x…" }`,
  },
  {
    method: "GET",
    path: "/api/v1/agents/verify?agentId=42&name=Acme+Agent",
    note: "Agent-side twin of payee verify. Preview the exact canonical message to sign for (agentId, name). No API key. The agent's on-chain wallet is resolved and returned so you sign with the right key.",
    response: `{ "agentId": "42", "wallet": "0x…", "message": "vet402.com — agent passport registration\\ndomain: vet402.com\\nagentId: 42\\nwallet: 0x…\\nname: Acme Agent\\nissued: 2026-09-05T12:00:00.000Z (valid 10 minutes)\\nThis signature proves control of the wallet above. It moves no funds and grants no spending approval.", "issued": "2026-09-05T12:00:00.000Z" }`,
  },
  {
    method: "POST",
    path: "/api/v1/agents/verify",
    note: "Trust-passport registration. Free, no API key. Sign the canonical message above with the agent's on-chain wallet (getAgentWallet(agentId)); a valid signature plus the on-chain wallet binding proves control of the agent identity and publishes /agent/:agentId, a machine-readable passport at /api/v1/agents/:agentId/passport, and a badge at /api/badge/agent/:agentId.",
    request: `{ "agentId": "42", "name": "Acme Agent", "url": "https://…", "issued": "2026-09-05T12:00:00.000Z", "signature": "0x…" }`,
    response: `{ "ok": true, "agentId": "42", "wallet": "0x…", "profile": "/agent/42", "badge": "/api/badge/agent/42" }`,
  },
  {
    method: "GET",
    path: "/api/v1/agents/:agentId/passport",
    note: "The portable, third-party-verifiable passport. No API key. Returns the signed identity claim, the verification material (canonical message + signature, so any counterparty can re-run verifyMessage and cross-check the wallet against getAgentWallet on-chain), and a live score with explicit freshness (scoredAt / cacheExpiresAt).",
    response: `{ "agentId": "42", "verified": true, "identity": { "name": "Acme Agent", "wallet": "0x…", "proof": { "message": "…", "signature": "0x…", "scheme": "eip191-personal-sign" } }, "score": { "trustScore": 78, "recommendation": "ALLOW", "x402": { "paymentCount": 12, "uniqueDays": 6 }, "scoredAt": "…", "cacheExpiresAt": "…" } }`,
  },
  // ------------------------------------------------------------------
  // 製品定義書 §7.3 / §9.1（2026-09-02）。監査 P1-13: 本番で動いている 9 ルートが
  // このページに 0 件だった。tests/docs-surface-parity.test.ts が網羅を検査する。
  // ------------------------------------------------------------------
  // 2026-10-28: MCP の入口（https://vet402.com/mcp）。tests/docs-api-public-paths.test.ts が openapi の paths と突き合わせる。
  {
    method: "GET",
    path: "/api/v1/decision?url=https%3A%2F%2Fapi.example.com%2Fx402",
    note: `Same JSON body as GET /api/v1/check and the same per-minute limit per IP (${keylessResolvePerMinute()} requests per minute). Without a key, the first ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} calls per IP each UTC day are free, counted together with /api/v1/check and resources/{id}/decision. After that the call answers 402 keyless_daily_limit, and one call costs $0.002 in USDC paid through x402 on Base or MPP on Solana. With an API key the daily cap per IP does not apply. Each 200 that carries a verdict draws one unit from the monthly quota. On the Free plan, the first ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} decision calls per account each UTC day are free and draw no unit, and when both are used the call answers 429 rate_limit_exceeded with the seconds to the next 00:00 UTC in Retry-After. The monthly quota is shown in X-RateLimit-Limit, X-RateLimit-Used and X-RateLimit-Remaining. A keyed call that does not answer 200, and a 200 with not_in_catalog or network_unmatched, gives its unit back. Responses carry RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, and RateLimit-Policy on 200 and 429. Answers are not CDN-cached (Cache-Control private, no-store) because the remaining limit is per caller.`,
    response: `{ "summary": { "answer": "Compare the 402 first. Past purchases: ALLOW. …", "do": "compare_first", "next": "…", "record": { … } }, "already_paid": "…", "not_in_catalog": false, "recommendation": "ALLOW", "delivery": { "paid_attempts": 3, "delivered": 3, "settled_not_delivered": 0, "result_unseen": 0, "window_days": 30 }, "l1_purchases": [ … ], "as_of": "…" }`,
  },
  {
    method: "GET",
    path: "/api/v1/stats/keyless-callers",
    note: "Weekly counts of distinct keyless callers for GET /api/v1/check and GET /api/v1/decision. Counts only. Per-caller hashes are kept for the current week and deleted when the week closes. IP and user agent are not stored. The open ISO week is marked in_progress.",
    response: `{ "weeks": [ { "week_start": "2026-11-10", "keyless_callers_7d": 42, "keyless_callers_2plus_days_7d": 10, "keyless_callers_returning_wow": 8, "in_progress": true } ] }`,
  },
  {
    method: "GET",
    path: "/api/v1/wallets",
    note: "Wallets vet402 paid from, by network, counted on each read from the same rows as the ledger export: first and last use, ledger rows, settled rows, distinct settled transactions and a block explorer link where one exists. No key. Signed with Vet402-Signature. Balances are not included.",
    response: `{ "as_of": "2026-11-30T00:00:00Z", "wallets": [ { "network": "eip155:8453", "chain": "Base", "address": "0x…", "first_used_at": "…", "last_used_at": "…", "rows": 0, "settled_rows": 0, "settled_transactions": 0, "explorer_url": "https://basescan.org/address/0x…" } ], "totals": { … } }`,
  },
  {
    method: "GET",
    path: "/api/v1/stats/public",
    note: "Usage figures for the last 7 and 30 UTC days, counted on each read: page views, keyless calls, MCP connections and MCP tool calls apart, bot calls, keyed decision calls, keys used, keys issued, paid subscriptions and npm downloads. A figure that could not be read is null. Keyed call totals are withheld below 3 key owners. No key. Signed with Vet402-Signature. HTML at /stats.",
    response: `{ "as_of": "2026-11-30T00:00:00Z", "windows": [ { "days": 7, "page_views": 0, "keyless_calls": { "check_calls": 0, … }, "mcp": { "connections": 0, "tool_calls": 0, … }, "keyed": { "calls": null, "calls_withheld": true, … } } ], "paid": { "subscriptions": 0, … }, "npm": { … } }`,
  },
  {
    method: "GET",
    path: "/api/v1/stats/badge-fetches?days=7",
    note: "Per-calendar-day counts of badge image responses from GET /api/badge/**, grouped by referer host name (not path or IP). days defaults to 7.",
    response: `{ "days": 7, "rows": [ { "day": "2026-11-16", "referer_host": "docs.example.com", "badge_kind": "host", "fetches": 12 } ] }`,
  },
  {
    method: "GET",
    path: "/api/v1/stats/referrals?days=7",
    note: "First-party page_view counts grouped by coarse referrer label (x covers x.com and t.co). No IP or full referrer URL is stored or returned. days defaults to 7.",
    response: `{ "days": 7, "by_source": [ { "source": "x", "page_views": 12 }, { "source": "direct", "page_views": 40 } ] }`,
  },
  {
    method: "GET",
    path: "/api/v1/stats/interest?days=14",
    note: "First-party watch_sellers_interest counts (seller reputation pages). No email or identifier is stored or returned. days defaults to 14.",
    response: `{ "days": 14, "watch_sellers_interest": 3 }`,
  },
  {
    method: "GET",
    path: "/api/v1/check?url=https%3A%2F%2Fapi.example.com%2Fx402",
    primaryIntegration: true,
    note: `Key-less REST twin of MCP check_x402_seller. summary comes first with answer, do and next. This route does not read the payTo, asset or amount of a 402, so an ALLOW gives do compare_first: pay only when the 402 you hold matches verified_terms (a lower amount passes). No record gives do ask_user: ${NO_RECORD_STEP} An answer with no verified_terms gives ask_user too, or do_not_pay. listed_terms then holds the seller's own listing, which vet402 has not confirmed with a purchase. already_paid says what to do when you already paid the URL. Then comes the record (recommendation, delivery, the newest purchase and the last one that delivered, verified_terms, verified_pay_to_by_network, pay_to_flags, alternatives when WARN or BLOCK). pay_to_flags (since 2026-12-07) lists each payTo in the answer that is a digital currency address on the public OFAC SDN list, with the source URL and the date vet402 read the list. When not empty, recommendation is BLOCK with pay_to_on_public_sanctions_list. pay_to_hosts, when present, says how many hosts have an active listing that pays the recipient in this answer. It does not change the recommendation. check reads vet402 purchase records. related_listings (since 2026-12-28) holds up to three records of different listings near this URL, each opening with a sentence that says so: the same URL on another network, the same URL with another method, a path pattern that this URL fits, or another URL on the same host. They do not change recommendation. GET /api/v1/diagnose fetches the URL now and checks the format of the 402 response. When not_in_catalog is true, diagnose_url links to diagnose for that URL. Optional method= narrows the HTTP method like /resolve. With network, verified_terms is a purchase on that chain or null, other_network_delivery names a newer delivery on another chain, and delivery.delivered_on_asked_network is how many of delivered were on that chain. truncated_fields names the lists that truncated cut short. Counts against the same per-IP limit as /resolve (${keylessResolvePerMinute()} requests per minute per IP). Without a key, the first ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} calls per IP each UTC day are free, counted together with the decision routes. The /check page and the MCP tools have a separate count. After that the call answers 402 keyless_daily_limit with x402 payment terms ($0.002 in USDC on Base, no MPP on this route), or 429 when no Base payment rail is configured, and a paid call is settled only when it answers 200 with a verdict. A call with a valid API key is not counted. An invalid Bearer key is treated as keyless: the account block list does not apply, the response carries x-vet402-key: invalid, and the 200 body carries api_key with status invalid and used false. Only a valid key can apply the account block list. Responses carry RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, and RateLimit-Policy on 200 and 429. Answers are not CDN-cached (Cache-Control private, no-store) because the remaining limit is per caller. Unknown or duplicate query parameters are 400 invalid_query (allowed lists url and method). url must be https (http gives invalid_url), and a domain name and path without https:// is read as https. A bad method gives invalid_method. 503 temporarily_unavailable when the store cannot be read. When VET402_RECEIPT_SIGNER_KEY is set, the body also carries receipt. POST /api/v1/receipts/verify checks it. When the variable is unset, receipt is omitted and the rest of the body stays as it is.`,
    response: `{ "summary": { "answer": "Compare the 402 first. Past purchases: ALLOW. …", "do": "compare_first", "next": "…", "record": { … } }, "already_paid": "…", "not_in_catalog": false, "recommendation": "ALLOW", "delivery": { "paid_attempts": 3, "delivered": 3, "settled_not_delivered": 0, "result_unseen": 0, "window_days": 30 }, "l1_purchases": [ … ], "as_of": "…" }`,
  },
  {
    method: "GET",
    path: "/api/v1/paid/check?url=https%3A%2F%2Fapi.example.com%2Fx402",
    note: "Did this x402 seller deliver when vet402 paid it? Check a seller's reputation and reliability before payment. The answer is an endpoint delivery record from purchases vet402 made with its own money, transaction linked where one exists, with ALLOW, WARN or BLOCK. It has no 0 to 100 rating and no user reviews. No cap per day, unlike the free check. 0.002 USDC per check on Base, no account. Not charged when vet402 has no record of the URL.",
    response: `HTTP 200 with the check document, history, and X-Payment-Status after a settled payment. history: { changes: [{ at, from, to, reason, evidenceUrl? }], window, asOf }. X-Payment-Status is settled, already_settled on a resend, unknown, unused_prepaid, or not_settled. unknown means send the same payment header again to read the result and do not sign a new payment until then. When the MPP refund row is open, X-Payment-Status is unused_prepaid and the body carries already_paid, detail and prepaid. Do not pay again. When the refund row was not written and the signature is still free, X-Payment-Status is not_settled and prepaid.status is not_used_retry_same_payment. When that write fails and vet402 cannot tell whether the signature was stored, X-Payment-Status is unused_prepaid with already_paid, detail and prepaid.refund on_request. Do not pay again. When the signature is already used, X-Payment-Status is not_settled and prepaid.status is already_used. When paid/check has no payment table and the block list cannot be read, that 503 uses charged unknown and no already_paid. Send the same header again in a few seconds. Do not sign a new payment. HTTP 402 with PAYMENT-REQUIRED when the header is absent or refused.`,
  },
  {
    method: "POST",
    path: "/api/v1/billing/pro/usdc",
    note: "30 days of Pro for the account that owns the API key, paid once with 49 USDC on Base (eip155:8453). Requires Authorization: Bearer. No key or an invalid key is 401, not 402. With a valid key and no PAYMENT-SIGNATURE, and no open purchase row, the answer is 402: scheme exact, USDC, amount 49000000, payTo the same receiver as GET /api/v1/paid/check. Sign a fresh EIP-3009 authorization with any nonce, as the standard @x402/evm client does (case a: no server-issued nonce). validBefore must be at most 3600 seconds ahead and validBefore minus the later of validAfter and now at most 3600 seconds (the standard client signs validAfter 0); outside these limits it is refused with 402 charged false before settle. The first account whose request stores the row binds it; another account with the same signed header gets 409 payment_already_used before settle. Scale and comped Pro get 409 already_on_plan before settle. A non-empty stripe_subscription_id (null and empty are no subscription) gets 409 stripe_subscription_active before verify or settle when that authorization has no row yet. A row already settled or still waiting on settle is granted or confirmed anyway: pro_until is extended, the grant is recorded, and the Stripe id stays. One purchase is one authorization (network, payer and nonce, lowercase); settle is called at most once for it. Settled: Pro is applied for 30 days; paying again extends pro_until by 30 days from GREATEST(pro_until, now). Open rows finish on chain without a second settle; unsigned requests sweep up to three open rows and return 202 pro_grant_pending while the chain or facilitator is still deciding. Refusals before settle use the failure reason as error on 402 (charged false). Purchases are counted on GET /api/v1/usage/weekly as pro_usdc_30d from the payment ledger route pro:usdc-30d, without wallets vet402 pays from and without keys labeled self, and not in paid_ledger." + " " + EOA_ONLY_NOTE + " " + proUsdcClientCapNote(),
    response: `HTTP 402 with PAYMENT-REQUIRED when payment is required or refused before settle (error names the refusal, charged false). HTTP 402 when the row is failed on chain: error is canceled, expired_unused, or used_elsewhere, and charged is false. A failed row does not become settled later. HTTP 202 pro_grant_pending (charged "unknown") while a row is open. HTTP 200 { ok, plan, period_end, extended, tx, days } after settlement. HTTP 409 already_on_plan, stripe_subscription_active, or payment_already_used. HTTP 503 pro_usdc_not_ready when Pro tables are missing, settlement_unknown or too_slow_retry when settle could not finish in time.`,
  },
  {
    method: "POST",
    path: "/api/v1/billing/pro/keyless",
    note: "30 days of Pro for the wallet that pays, with no API key. No PAYMENT-SIGNATURE is 402. x402 v2, scheme exact, Base (eip155:8453), USDC, amount 49000000, payTo the same receiver as POST /api/v1/billing/pro/usdc. The first settled payment returns api_key in that response. The database stores the hash, not the plaintext. The same signature sent again does not settle again and returns the result, also after it expired. The response of the request that settled is where the key appears. On a resend api_key is null, and key_recovery has the recover route and the message to sign with the paying wallet. A new signature from the same wallet adds 30 days and does not add a key. There is no automatic renewal. A failed payment, a different amount, a different network, or a different payTo returns 402 and no key. Purchases are counted on GET /api/v1/usage/weekly as pro_usdc_30d.from_keyless (ledger route pro:keyless-30d), not in paid_ledger and not in pro_usdc_30d.purchases. An open row settled later is counted on route pro:keyless-30d when that row was received with no API key, and on route pro:usdc-30d when it was received with an API key. The USDC side of pro on that response counts this route together with route pro:usdc-30d. When either route's count is null because fewer than 3 wallets paid it, pro.external_new.usdc, pro.external_active.usdc and pro.revenue_atomic.usdc_external are suppressed_lt3. revenue_4w_atomic leaves both routes out." + " " + EOA_ONLY_NOTE + " " + proUsdcClientCapNote(),
    response: `HTTP 402 with PAYMENT-REQUIRED when payment is required or refused. HTTP 200 { ok, plan, period_end, extended, tx, days, renews, account_id, key_id, api_key } after settlement. api_key, account_id and key_id are only in the response of the request that settled the first payment. On a resend api_key is null and key_recovery is there. HTTP 202 when an earlier authorization is still open. HTTP 503 pro_keyless_not_ready when the tables are missing.`,
  },
  {
    method: "POST",
    path: "/api/v1/billing/pro/keyless/recover",
    note: "Replace the key for a wallet that already paid on POST /api/v1/billing/pro/keyless. Send payer, issued_at, nonce, and a wallet signature over the fixed recovery text (purpose pro_keyless_key_recovery). issued_at is UTC ISO-8601, within 10 minutes of the server time, before or after. The same text cannot be used twice. Another wallet is refused. An unpaid wallet gets 403 pro_not_paid and no key. A paid wallet gets a new api_key, and an active key it replaces stops working. A payment that is not recorded yet is read from the chain first, and the answer is 202 pro_grant_pending when the chain cannot tell yet. This call does not settle a payment.",
    response: `HTTP 200 { ok, account_id, key_id, api_key, purpose }. HTTP 401 when the signature is invalid or expired. HTTP 403 pro_not_paid. HTTP 404 when the wallet has no account. HTTP 409 when the same text was already used.`,
  },
  {
    method: "POST",
    path: "/api/v1/billing/seller-plan",
    note: "30 days of the seller plan for one proven host. vet402 sets the price from Base USDC paid to that host in the last 30 days. Under 500 USD the amount is 29000000. From 500 USD and under 5000 USD the amount is 99000000. At 5000 USD or more the amount is 299000000. No API key. No automatic renewal. No host and no PAYMENT-SIGNATURE is 402 with those three amounts in the body, and that response does not read the database. A proven host with no signature is 402 whose accepts amount is that host's tier. The body names the tier, the bracket of what the host was paid in the last 30 days (receivedBracket, for example '$500 and under $5,000'), and the window end. It does not give the exact amount. When that receipt cannot be counted the response is 503 seller_plan_not_ready and does not name the lowest price. A host that is not proven is 403 host_not_proven with charged false and no PAYMENT-REQUIRED header, before settle. Prove it with POST /api/v1/billing/seller-plan/proof and POST /api/v1/billing/seller-plan/proof/confirm. A payment below the tier at verification time, another network, or another payTo is 402 charged false before settle. The same signature does not settle again and does not extend the period. charged says whether this call took a payment. The first settle and a later extend set charged true. The same signature sent again returns already_settled with charged false. A new signature adds 30 days from the later of the current end and the current time. Purchases are counted on GET /api/v1/usage/weekly as pro.seller_plan (ledger route seller:plan-30d). Revenue adds each stored payment amount. Purchases stay out of paid_ledger and out of revenue_4w_atomic. already_paid is true when the signature paid before this call." + " " + sellerPlanClientCapNote() + " " + EOA_ONLY_NOTE,
    request: sellerPlanClientCapSnippet(),
    response: `HTTP 402 with PAYMENT-REQUIRED when payment is required or refused. HTTP 403 host_not_proven before settle. HTTP 200 { ok, charged, already_paid, plan, host, period_end, extended, tx, days, renews }. renews is false. charged says whether this call took a payment. The first settle and a later extend set charged true. The same signature sent again returns already_settled with charged false. HTTP 503 seller_plan_not_ready when the tables are missing, except the unsigned request with no host, which stays 402.`,
  },
  {
    method: "POST",
    path: "/api/v1/billing/seller-plan/proof",
    note: "Issue a token for one host. JSON body host. The token is 64 lowercase hex characters and is not the host name. The response includes well_known_url and expires_at. Place the token, with no other characters, at that URL.",
    response: `HTTP 200 { host, token, well_known_url, expires_at }. HTTP 400 host_invalid. HTTP 503 seller_plan_not_ready.`,
  },
  {
    method: "POST",
    path: "/api/v1/billing/seller-plan/proof/confirm",
    note: "Read https://<host>/.well-known/vet402-seller-plan over HTTPS. A redirect is refused. The body must be the token issued for that host and no other characters. A match records the host as proven.",
    response: `HTTP 200 { ok, host }. HTTP 403 host_not_proven. HTTP 400 host_invalid. HTTP 503 seller_plan_not_ready.`,
  },
  {
    method: "POST",
    path: "/api/v1/check/presign",
    note: `Scan a 402 before you sign. In one line: \`${presignCall({ url: "https://api.example.com/v1/weather", method: "GET" })}\` ${PRESIGN_CALL_HOW} Send the 402 JSON body the seller returned (with accepts), or { "challenge": <402 body or the base64 PAYMENT-REQUIRED header value>, "url", "method", "network" }. For a POST URL send "method":"POST". network works in the body or in the URL, and two that differ are 400. Each accept has scheme, network, amount (maxAmountRequired in x402 v1), asset and payTo. The listing is found by url, else the 402's resource.url, else the first accepts[].resource. verified_terms, verified_pay_to_by_network and rules_version are the GET /api/v1/check answer. ${OFFER_VERDICT_NOTE} summary comes first and names the accepts that match the record. accepts[] gives terms_match and reason_codes for each accept, compared with the terms of a delivered purchase, or with the recipients the seller lists when there is none. not_in_catalog true is NO RECORD: vet402 has no listing. A null recommendation without it is NO VERDICT: a listing, and no verdict on that network. spending_halted true means vet402's own test purchases are paused, or it could not read that. It is no sign against the seller. ${PRESIGN_CODES_TEXT} A 400 carries example, the same line with your url and method in it. No key. Same per-IP limit as GET /api/v1/check (${keylessResolvePerMinute()} requests per minute per IP). Body up to 64 KB and 32 accepts. Server-Timing presign;dur= is the server time. vet402 publishes cold-start and warmup p50, p90, p95 and p99 its own probe measured on one seller, with the run time, at /data/presign-latency.json (null before the first published run), and apart from it, in distinct_sellers, p50, p90, p95, p99 and max for the first check of sellers that delivered, one URL each, with the decision step in decide_ms. /for/wallets shows the same numbers. vet402 does not store the 402 body or the URL. next_action is the GET /api/v1/check value when an accept matches or vet402 has no listing for the URL. When no accept matches it says not to pay, or to ask your user when vet402 could not compare them. This route does not pay and does not count toward the free calls of GET /api/v1/check.`,
    response: `{ "summary": "accepts[1] matches the record, and accepts[0] does not. …", "recommendation": "ALLOW", "listing_recommendation": "ALLOW", "reason_codes": ["l0_pass", "l1_delivered", "l2_conform"], "verified_terms": { "network": "eip155:42161", "pay_to": "0x…", "amount": "7000", … }, "accepts": [ { "index": 0, "network": "eip155:8453", "terms_match": false, "reason_codes": ["payee_unverified_on_rail"] }, { "index": 1, "network": "eip155:42161", "terms_match": true, "reason_codes": [] } ], "matching_accepts": [1], "rules_version": "…" }`,
  },
  {
    method: "POST",
    path: "/api/v1/check/batch",
    note:
      `Batch seller check for facilitators. Requires an API key. Send { "items": [ … ] } with 1 to 100 entries. Each entry is either { url, method?, pay_to?, amount?, asset?, network?, scheme? } or { url?, method?, payment_requirements: <one x402 accept> }. Optional network (or payment_requirements.network) selects the listing the same way as GET /api/v1/check?network=. An unrecognized network on an item answers error invalid_network on that index, the same rule as GET /api/v1/check for an unknown chain. When no listing answers for that chain, recommendation is null and network_unmatched is true, with delivered_on_network naming the newest delivered purchase vet402 made there, or null when there is none. vet402 runs the same cached read as GET /api/v1/check per entry and copies canonical_url, method, not_in_catalog, recommendation, reason_codes, verified_terms, verified_pay_to_by_network, pay_to_flags, evidence_age, rules_version, as_of and record_url from that answer. When pay fields or payment_requirements are present, terms_match is one of match, payto_unverified, amount_above_verified, network_unverified, evidence_unavailable or resource_uncatalogued, plus terms_reason_codes from the same function as POST /api/v1/check/presign. An entry states a whole offer when it has payment_requirements, or the five fields pay_to, amount, asset, network and scheme. For those entries, ${OFFER_VERDICT_NOTE} Other entries have no listing_recommendation, and their recommendation is the verdict on the record. Duplicate url, method and network tuples are read once. Billing counts one unit per readable element, duplicates included. Unreadable elements answer error and do not consume quota. A batch of N billable elements consumes N monthly units. vet402 refunds one unit per element that answered temporarily_unavailable or returned no verdict (not_in_catalog or network_unmatched). Body limit 256 KB. Response is signed (Vet402-Signature). GET /api/v1/check stays keyless.`,
    request: `{ "items": [ { "url": "https://api.example.com/x", "method": "GET" }, { "url": "https://api.example.com/y", "payment_requirements": { "scheme": "exact", "network": "eip155:42161", "amount": "7000", "asset": "0xaf88d065e77c8cc2239327c5edb3a432268e5831", "payTo": "0x6246eee0355dd7a93c888fe59e1151388a0cc5a1" } } ] }`,
    response: `{ "items": [ { "index": 0, "canonical_url": "https://api.example.com/x", "recommendation": "ALLOW", "reason_codes": ["l0_pass", "l1_delivered"], "as_of": "…", "rules_version": "…" }, { "index": 1, "recommendation": "ALLOW", "listing_recommendation": "ALLOW", "terms_match": "match", "terms_reason_codes": [] } ], "count": 2, "retrieved_at": "…", "rules_version": "…", "documentation": "https://vet402.com/docs/api#endpoints" }`,
  },
  {
    method: "GET",
    path: "/api/v1/lookalike?url=https%3A%2F%2Fapi.example.com%2Fv1%2Fweather",
    note: "Key-less read of up to five earlier catalog listings that may resemble the given https URL. candidates for human review, not used in verdicts. Same host or registrable domain and same payTo are excluded. payTo is omitted from the response. 30 requests a minute per IP. not_indexed when the URL is absent from the catalog.",
    response: `{ "url": "https://api.example.com/v1/weather", "status": "candidates", "candidates": [ { "resource_url": "https://original.example/v1/weather", "first_seen_at": "2026-01-01T00:00:00.000Z", "similarity": 0.9, "parts": { "description": 1, "path": 1, "schema": 0.67 }, "reason_code": "lookalike_candidate" } ], "config": { "minSimilarity": 0.85, "weights": { "description": 0.4, "path": 0.3, "schema": 0.3 } }, "note": "Candidates for human review. Not a verdict and not a finding of fraud.", "computedAt": "…" }`,
  },
  {
    method: "GET",
    path: "/api/v1/reliability",
    note: "Key-less, signed read of aggregate L1 purchase outcomes for the trailing 30 days: attempts, settled, delivered, settled but not delivered, inconclusive, and the same split by chain, with the same definitions as l1 on /api/v1/observatory/state. Refunds are USDC transfers to the vet402 Base payer wallet from a payTo vet402 paid, with the refund index read-through time. No seller is named. The report is recomputed after 6 hours. computedAt is the time to cite. 30 requests a minute per IP. 503 when the database cannot be read.",
    response: `{ "status": "ok", "windowDays": 30, "windowStart": "…", "windowEnd": "…", "computedAt": "…", "nextRefreshBy": "…", "totals": { "attempts": 0, "settled": 0, "delivered": 0, "settledNotDelivered": 0, "inconclusive": 0, "inconclusiveSettled": 0 }, "byChain": [ { "chain": "Base", "label": "Base", "network": "eip155:8453", "attempts": 0, "settled": 0, "delivered": 0, "settledNotDelivered": 0, "inconclusive": 0, "inconclusiveSettled": 0 } ], "refunds": { "readThrough": "…", "refundTransfers": 0, "refundedUnits": "0", "networksRead": ["eip155:8453"] }, "byTier": null, "byTierNote": "…", "definitions": { … } }`,
  },
  {
    method: "GET",
    path: "/api/v1/price-reference?use_bucket=weather",
    note: `Behind PRICE_REFERENCE_ENABLED. Default off. While the flag is off this path answers 404 like an unknown API route. Key-less signed price_reference.v1 for a capability use_bucket (16 allowed tags). Aggregates active listings and vet402 L1 settled purchases in the last 30 days. When listings_n is below ${PRICE_REFERENCE_MIN_LISTINGS_N} or distinct_settled_30d is below ${PRICE_REFERENCE_MIN_DISTINCT_SETTLED_30D}, status is insufficient_sample and price fields are null. When settled purchases exist, status stays insufficient_sample unless at least ${PRICE_REFERENCE_MIN_USD_READABLE_LISTINGS} listing has a USD-readable price and USD-settled endpoints are at least ${PRICE_REFERENCE_MIN_DISTINCT_SETTLED_USD_30D}. delivered_rate_30d, effective_price_median_usd, and delivered_per_dollar stay null unless at least ${PRICE_REFERENCE_MIN_DISTINCT_SETTLED_USD_30D} settled USD purchases in the bucket have payload_non_empty recorded (rows with an unknown payload, a 202 whose result vet402 has not seen, a paid request with no HTTP answer and a paid 4xx are excluded from the rate, and a 202 whose result vet402 fetched later counts as delivered). Optional network (CAIP-2, for example eip155:8453) limits listings and purchases to that network. Listings without a network are omitted when network is set. MCP get_price_reference is listed only when the flag is on and returns the same JSON. No key and no charge.`,
    response: `{ "type": "price_reference.v1", "input": { "use_bucket": "weather", "network": null }, "status": "insufficient_sample", "listings_n": 0, "distinct_settled_30d": 0, "price_usd": null, "delivered_rate_30d": null, "effective_price_median_usd": null, "delivered_per_dollar": null, "protect_pass_rate_30d": null, "signature_envelope": { "algorithm": "Ed25519", "canonicalization": "RFC8785-JCS", "key_id": "…", "issued_at": "…", "expires_at": "…", "signature": "0x…" } }`,
  },
  {
    method: "GET",
    path: "/api/v1/price-reference/bulk",
    note: "Reserved bulk time series for price_reference.v1. Behind PRICE_REFERENCE_ENABLED and PRICE_REFERENCE_BULK_ENABLED. Default off. Returns 404 unless both flags are true. No charge in the current release.",
    response: `{ "error": "not_found", "path": "/api/v1/price-reference/bulk", "message": "No API route matches this path. See the documented endpoints at /docs/api, or the machine-readable schema at /openapi.yaml.", "documentation": "https://vet402.com/docs/api", "schema": "https://vet402.com/openapi.yaml", "did_you_mean": null, "start": "https://vet402.com/index.md" }`,
  },
  {
    method: "GET",
    path: "/api/v1/find?url=https%3A%2F%2Fapi.example.com%2Fv1%2Fweather",
    note: `Key-less REST read of up to three alternative x402 listings for the same use as a pasted https URL or a job in plain words. network is another name for pay_network. not_matched in a row holds words of q that the row does not have. Optional limit is a whole number from 1 to ${FIND_LIMIT_MAX}. Left out, up to three come back. The order does not depend on it, apart from WARN rows moving behind ALLOW rows, and an answer to a request with limit carries limit. fewer_than_limit says why fewer rows came back. Listings that GET /api/v1/check answers BLOCK for are left out and counted in excluded_block. Candidates that were checked and not shown are counted in checked_not_shown. check in each row holds that verdict. Any other limit is 400 invalid_query with expected limit. Exactly one of url or q is required. Unknown or duplicate query parameters are 400 invalid_query, with not_read, whose did_you_mean names the parameter to send for a common guess such as max_price (allowed lists url, q and limit, or also protect_supported and capability_tags when PROTECT_RANKING_BLEND_ENABLED is true or those optional parameters are sent, and also pay_network, pay_asset, call and max_usd when any of those four is sent). When PROTECT_RANKING_BLEND_ENABLED is true, optional protect_supported=true keeps only sellers whose listing host and pay_to both match the signed Protect registry. Optional capability_tags is a comma-separated list of up to five controlled tags (same vocabulary as MCP find_x402_sellers). Unknown tags are 400 invalid_capability_tag with allowlist_url. When PROTECT_RANKING_BLEND_ENABLED is false, protect_supported=true or a non-empty capability_tags list is 400 invalid_query with reason_code protect_ranking_blend_disabled. protect_supported=false, omitted protect_supported, and empty capability_tags match the blend-off find document. url must be https (http → invalid_url), and a domain name and path without https:// is read as https. q must be 3 to 80 characters after trim. Has its own per-IP bucket with the same limit as /resolve (${keylessResolvePerMinute()} requests per minute per IP). The CDN may serve an answer up to 60 seconds old, and up to five more minutes while it refreshes in the background. 503 temporarily_unavailable when the store cannot be read. When blend is on and capability_tags filters are sent but the tag table is unavailable, 503 temporarily_unavailable includes reason capability_tags_unavailable. Optional pay_network and pay_asset name an asset the caller already holds (for example pay_network=eip155:42220&pay_asset=USDC). pay_network is a CAIP-2 id or a published slug. pay_asset is an asset id on that chain, or USDC, EURC or RLUSD where vet402 knows the id. For each use word vet402 reads up to 500 candidates that meet the delivered bar, then leaves out listings whose 402 does not accept that asset on that chain. Each alternative then carries pay_with with the matching accept, a verdict from the vet402 paid tests with that asset in the last 30 days, and a link to the latest delivered payment with it. The top-level pay_with counts the payable listings for the job, and in not_payable the ones that do not accept that asset on that chain. Sending one of the two alone, or an unknown chain or symbol, is 400 invalid_pay_with with reason. MCP find_x402_sellers takes the same two arguments. \`call=plain_get\` keeps listings whose catalog entry says GET and declares no required input. Listings where the declaration cannot be read are left out. \`max_usd\` keeps listings that ask for at most that amount in the asset you named, which must be USDC on Base, Arc, Celo, Arbitrum One or Avalanche C-Chain. Send both together with \`pay_network\` and \`pay_asset\`. \`max_usd\` also works without \`call\`: send it with \`pay_network\` (for example max_usd=0.01&pay_network=eip155:8453), and \`pay_asset\` is USDC when it is left out. A missing or unaccepted value is 400 invalid_call_filter with reason. call_with says how to call each seller: method, url, an example query or body, and the inputs the seller marks as required. query and body are left out when there is no value, and about names what to fill in and where. With source seller_declared it is built from the seller's catalog entry and is not a request vet402 sent. When no seller comes back, no_match says why and closest_jobs lists nearby uses. words_not_used lists words of q that no use was read from. rule is one sentence, and explain=1 returns the full ranking rule in it.`,
    response: `{ "basis": "url", "input": "https://api.example.com/v1/weather", "query_terms": ["weather"], "alternatives": [ { "url": "https://other.example/weather", "seller_description": "…", "text_source": "seller", "price_usd": 0.01, "network": "eip155:8453", "delivered_30d": 8, "delivered_by_network": { "eip155:8453": 8 }, "paid_attempts_30d": 10, "result_unseen_30d": 0, "delivered_rate_pct": 80.0, "last_paid_test_at": "…", "record_url": "https://vet402.com/observatory/e/…", "check": { "recommendation": "ALLOW", "reason_codes": ["l0_pass", "l1_delivered"], "checked_at": "…" }, "rank": 1, "next": null, "call_with": { "method": "GET", "url": "https://other.example/weather", "query": { "city": "Osaka" }, "source": "seller_declared", "reason": null, "ready": true, "content_type": null, "declared": { "by": "seller", "required": [ { "in": "query", "name": "city", "type": "string" } ], "optional": [] } } } ], "excluded_block": 0, "checked_not_shown": { "allow": 0, "warn": 0, "no_verdict": 0 }, "how_to_use": "…", "rule": "…", "rule_url": "https://vet402.com/observatory/methodology#find-ranking", "method_url": "https://vet402.com/observatory/methodology#find-ranking", "window_days": 30, "as_of": "…", "license": "CC-BY-4.0" }`,
  },
  {
    method: "GET",
    path: "/discovery/search?query=weather",
    note: `x402 Bazaar search format over the same candidates, order and check verdicts as GET /api/v1/find. query is a job in plain words. Optional filters are network, type, payTo, scheme and extensions. limit is 1 to ${FIND_LIMIT_MAX}, and there is no next page. Payment terms come from the seller's 402 as vet402 stored it, so read the live 402 before you pay. vet402's verdict and delivery counts are under extensions.vet402. No key. Same per-IP limit as GET /api/v1/find.`,
    response: `{ "x402Version": 2, "resources": [ { "resource": "https://api.example.com/v1/weather", "type": "http", "accepts": [ … ], "extensions": { "vet402": { "recommendation": "ALLOW", "delivered_30d": 8, "paid_attempts_30d": 10, "record_url": "…" } } } ], "partialResults": false, "pagination": { "limit": 10, "cursor": null } }`,
  },
  {
    method: "GET",
    path: "/discovery/resources",
    note: "x402 Bazaar list format for the sellers in GET /api/v1/delivery/sellers.json that delivered in at least 80% of vet402's paid tests over 30 days. limit is 1 to 100. Advance offset by pagination.limit of the answer. Sellers with a BLOCK verdict are left out of items. Read each seller's live 402 before you pay. No key. Same per-IP limit as the delivery feed.",
    response: `{ "x402Version": 2, "items": [ … ], "pagination": { "limit": 100, "offset": 0, "total": 1901 } }`,
  },
  {
    method: "GET",
    path: "/api/v1/paid/find?q=weather",
    note: `Which x402 API will actually deliver for this task? Ask in plain words, for example "which weather API delivers", and get up to 3 APIs vet402 paid for with its own money in the last 30 days, each 80%+ delivered, ordered by fit and then by delivery, with price, network and how to call it. No match, no charge. 0.002 USDC per search on Base. No account, no API key.`,
    response: `HTTP 200 with the find document and X-Payment-Status settled after payment, already_settled when the same authorization is sent again, or unknown when the payment service did not answer in time (send the same header again and do not sign a new one). HTTP 200 with charged false when alternatives is empty. HTTP 402 with PAYMENT-REQUIRED when the header is absent or refused before settle. A resend works until 24 hours after the signature expires (then HTTP 410 resend_window_over) and up to 10 times for each caller IP (then HTTP 429 resend_limit_reached). HTTP 409 payment_bound_to_another_request when the same authorization is sent with a different q or url. HTTP 503 answer_unavailable (charged unknown, no new payment terms) when the answer could not be written after settle. Send the same header again. Optional pay_network and pay_asset work as on GET /api/v1/find, and the payment is bound to the whole query string including them.`,
  },
  {
    method: "GET",
    path: "/api/v1/diagnose?url=https%3A%2F%2Fseller.example%2Fpaid",
    note: `Keyless read of one unpaid 402. No wallet. vet402 fetches the URL once through its SSRF guard and returns ALLOW, WARN, or BLOCK, the cheapest payable accept, and one fix line per check. signing_params warns when an EIP-3009 exact offer on an EVM chain has no usable maxTimeoutSeconds, extra.name, or extra.version. ALLOW means the format of the 402 passed. It is not a verdict that the URL is safe to pay. what_this_checked and payment_record open the answer and say so. recommended_accept is the cheapest offer that passes these checks. Build a payment from recommended_accept alone. quoted_accept shows a price and can be a different offer in the same 402, on another network, that vet402 does not purchase. accept_note says how the two differ. With network, both show an offer on that chain, and verdict is still about the whole 402. method is GET or POST. ${keylessDiagnosePerMinute()} requests a minute per IP, and ${SELLER_HOST_LIMIT} a minute per seller host, counted across callers. The fetch stops at 10 seconds and 64 KB. Addresses that are not public are refused with unsafe_target, and reason and message say more. offers_by_network has the cheapest offer on each chain when network was not sent and two or more chains pass. A completed read may be cached for 60 seconds, and a shared cache may keep serving it for five more minutes while it refreshes. A failed live read is not stored. A listed URL also points at GET /api/v1/check.`,
    response: `{ "what_this_checked": "The format of one unpaid 402 response. …", "payment_record": "vet402 found no listing for this URL and method, …", "verdict": "ALLOW", "recommended_accept": { "scheme": "exact", "network": "eip155:8453", "asset": "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "amount": "1000", "payTo": "0x1111111111111111111111111111111111111111", "usd_atomic": "1000" }, "checks": [ { "id": "returns_402", "status": "pass", "fix": "vet402 received HTTP 402." } ], "checked": ["returns_402"], "not_checked": [ { "id": "solana_fee_payer", "reason": "vet402 found no Solana accept to check." } ], "as_of": "2026-11-12T00:00:00.000Z", "catalog": { "listed": false, "check_url": null }, "http_status": 402 }`,
  },
  {
    method: "GET",
    path: "/api/v1/receipts?url=https%3A%2F%2Fseller.example%2Fpaid",
    note: "Signed purchase receipts (purchase_receipt.v1) for the L1 purchases of one listing, newest first. Each receipt is an Ed25519 signature over vet402-purchase-receipt.v1. followed by JCS of the receipt, with the key in /.well-known/vet402-keys.json named by signature.kid. It records the terms vet402 was offered (resource_key, network, asset, scheme, amount_quoted, pay_to and terms_hash), what it paid (amount_paid, payer_ref, tx_ref), what came back (http_status, response_sha256, response_bytes, response_basis) and the outcome. The response body itself is not published. When a row changes later, a new receipt names the earlier one in supersedes. Each receipt_sha256 is a line purchase-receipt:v1:<receipt_sha256> in the ledger payload of the UTC day anchor.day. GET /api/v1/receipts/:purchaseId returns the receipts of one purchase. GET /data/receipts/YYYY-MM-DD.jsonl returns the receipts issued that UTC day, one per line (CC BY 4.0). Format, checks and an offline script: /docs/receipts. receipts_enabled is false until the receipt store exists. No key. limit 1 to 100 (default 20). 30 requests per minute per IP.",
    response: `{ "url": "https://seller.example/paid", "receipts": [ { "type": "purchase_receipt.v1", "receipt": { "purchase_id": "…", "resource_key": "seller.example/paid", "terms_hash": "x402-terms.v1:…", "amount_paid": "1000", "outcome": "settled", "delivery": "delivered", "issued_at": "…", "supersedes": null, … }, "receipt_sha256": "…", "signature": { "alg": "ed25519", "kid": "…", "value": "…" }, "anchor": { "day": "2026-12-02", "line": "purchase-receipt:v1:…" } } ], "receipts_enabled": true, "count": 1, "license": "CC-BY-4.0" }`,
  },
  {
    method: "GET",
    path: "/api/v1/receipts/:purchaseId",
    note: "The purchase receipts of one L1 purchase. current is the receipt for the row as it is now. history lists the earlier receipts. purchase_id is the same id as in export.csv and /api/v1/evidence/{purchase_id}. 404 not_found when the purchase has no receipt. No key. 60 requests per minute per IP.",
    response: `{ "purchase_id": "…", "current": { "type": "purchase_receipt.v1", "receipt": { … }, "receipt_sha256": "…" }, "history": [ … ] }`,
  },
  {
    method: "GET",
    path: "/api/v1/receipts/:purchaseId/proof",
    note: "Merkle proof that a receipt of one purchase is in the ledger payload sealed for its UTC day. The current receipt by default, or an earlier one with ?receipt_sha256=. The day payload ends with the line merkle-root:v1:<root>. The leaves are that day's receipt_sha256 values in ascending order, leaf = sha256(0x00 || digest), node = sha256(0x01 || min(a, b) || max(a, b)), and an odd node is carried up. The proof comes from the sealed bytes, not from the receipts table. Check it with npx tsx cli/verify-proof.ts <purchaseId> --receipt-file <a copy you saved>. The CLI checks the signature with a key pinned in its source, rebuilds the tree and the day root itself, and reads the day's anchor transaction on Base to compare its day and root. That transaction goes from the anchor address of the day to itself: 0xDCa32C99BD3706eDf7952a1A47385d9C008CDce9 from 2026-12-30, 0xd9dEe7E9382a73b365845CC8A989DF26b2386354 before. For days from 2026-12-07 it also requires the /anchors list it fetched to explain each transaction of that address, from nonce 117 of the earlier address or nonce 0 of the later one to its current nonce, so a second anchor of a day with another root is a mismatch. It runs that check also while /anchors shows no anchor for the day, so an anchor of the day on Base with another root is a mismatch rather than ok (not yet anchored on Base). The last line is ok (on-chain), ok (not yet anchored on Base), fail (not anchored on Base within 48h of the day's end), retry (Base has an anchor for a day after the newest anchored day on /anchors, which is cached for up to three hours; run again later, and four hours after that anchor it is a mismatch), mismatch, or error. A day before 2026-12-10 is answered once it has an ML-DSA-65 signature, with merkle_root from the signed message and merkle_root_in_payload false. 404 not_covered when the sealed payload has no merkle-root line and no such signature covers it, not_sealed_yet before 10:30 UTC on the next day. No key. 30 requests per minute per IP.",
    response: `{ "purchase_id": "…", "day": "2026-12-10", "receipt": { "type": "purchase_receipt.v1", … }, "leaf": "…", "proof": ["…"], "merkle_root": "…", "leaf_count": 3, "anchor": { "day": "2026-12-10", "root_hash": "…", "prev_root": "…", "anchored_tx": null, "chain_root": null } }`,
  },
  {
    method: "POST",
    path: "/api/v1/receipts/verify",
    note: "Check a verdict receipt from GET /api/v1/check or GET /api/v1/resources/:resourceId/decision, a seller record receipt from GET /api/v1/kys, or a purchase receipt from GET /api/v1/receipts. No API key. A purchase receipt is sent as served (type purchase_receipt.v1, receipt, receipt_sha256, signature). vet402 checks its Ed25519 signature with the keys in /.well-known/vet402-keys.json and recomputes receipt_sha256 and terms_hash. Errors are invalid_signature, receipt_sha256_mismatch, terms_hash_mismatch or unknown_kid. Verdict receipts send input_sha256, verdict, as_of, signer, and signature. Seller record receipts send kind seller_record, record_sha256, host, as_of, signer, and signature. vet402 rebuilds the EIP-191 message and checks it with verifyMessage. A match returns ok true. A changed field returns ok false and error invalid_signature. A field vet402 cannot read returns 400 invalid_input. When VET402_RECEIPT_SIGNER_KEY is unset, those routes omit receipt and the rest of the body stays as it is. 30 requests per minute per IP.",
    request: `{ "input_sha256": "<64 lowercase hex>", "verdict": "ALLOW", "as_of": "2026-11-12T00:00:00.000Z", "signer": "0x…", "signature": "0x…" }`,
    response: `{ "ok": true }`,
  },
  {
    method: "POST",
    path: "/api/v1/safepay/reports",
    note: "Report a safePay result with the receipt the buyer's own wallet signed (EIP-712, domain vet402 safePay receipt, version 1). No API key. vet402 counts a report when the signature is the payer's (ecrecover, or ERC-1271 on Base), the payer is not a vet402 wallet, and the transaction is found on chain moving the receipt's amount from the payer to payTo. One count per transaction (a repeat answers 200 with reason duplicate_tx). Not counted: 422 with reason unsigned, signature_invalid, vet402_wallet, no_transaction, unsupported_network, tx_not_confirmed or chain_mismatch. The seller page shows the counts of delivered and not delivered reports, with no body and no buyer. Until the report store is open, it answers 503 not_accepting_yet and keeps nothing. 10 requests per minute per IP. Guide: /docs/safe-pay.",
    request: `{ "receipt": { "version": 1, "domain": { "name": "vet402 safePay receipt", "version": "1" }, "primaryType": "SafePayReceipt", "message": { … }, "signature": "0x…" } }`,
    response: `{ "counted": true, "reason": null, "delivered": true, "host": "seller.example" }`,
  },
  {
    method: "POST",
    path: "/api/v1/sellers/priority-retest",
    note: priorityRetestApiNote(),
    request: `{ "url": "https://seller.example/v1/q", "method": "GET" }`,
    response: `{ "accepted": true, "id": "…", "status": "pending", "l0_due_at": "…", "l1_due_at": "…", "payment": { "status": "settled", "network": "eip155:8453", "amount": "${priorityRetestPriceAtomic()}", "transaction": "0x…" }, "free_request": "${PRIORITY_RETEST_FREE_PATH}" }`,
  },
  {
    method: "GET",
    path: "/api/v1/sellers/priority-retest?id=<id>",
    note: "The status of one paid priority re-measure, for whoever holds the id from the 200 answer of the POST. No API key. Fields: status (pending, l0_done, done, expired or refused), requested_at, l0_due_at, l1_due_at, l0_done_at, closed_at (the time of the purchase for done, otherwise null), refund_by (expired or refused only, 7 days after requested_at), evidence_purchase_id (the paid L1 attempt made for this request, or null) and payment (settled, unknown or reserved). It returns no payer and no transaction. It also works while the paid route is paused. An id that is not a UUID answers 400 invalid_id and an unknown id answers 404 not_found. 30 requests per minute per IP.",
    response: `{ "id": "…", "status": "done", "requested_at": "…", "closed_at": "…", "refund_by": null, "evidence_purchase_id": "…", "payment": "settled" }`,
  },
  {
    method: "POST",
    path: "/api/v1/verify-agreed-terms",
    note: "Keyless AgreedTerms verification for negotiated x402 prices (P3-2). Off until PROTECT_AGREED_TERMS_ENABLED is true (default off returns 403 agreed_terms_disabled). Body must include agreed_terms.v1 with buyer and seller EIP-712 signatures on Vet402AgreedTerms, capture_amount_base, and payment_info_max_amount_base. Omitting payment_info_hash or chain_id returns valid false with reason_code agreed_terms_malformed. Expired quotes return valid false with protect_error_code E_QUOTE_EXPIRED. Capture bound violations return protect_error_code E_CAPTURE_BOUNDS. Same switch as MCP verify_agreed_terms. Bodies over 64 KiB return 413 payload_too_large. 120 requests per minute per IP.",
    request: `{ "agreed_terms": { "type": "agreed_terms.v1", "message": { "paymentInfoHash": "0x…", "price": "900000", "declarationHash": "0x…", "deadline": "1700003600", "buyerAgent": "0x…", "sellerAgreementKey": "0x…", "quoteRef": "0x…", "chainId": "8453" }, "buyer_signature": "0x…", "seller_signature": "0x…" }, "capture_amount_base": "850000", "payment_info_max_amount_base": "1000000", "payment_info_hash": "0x…", "chain_id": "8453" }`,
    response: `{ "valid": true, "reason_code": "agreed_terms_valid", "protect_error_code": null, "within_price_bounds": true, "buyer_signature_ok": true, "seller_signature_ok": true, "checked_at": "…" }`,
  },
  {
    method: "GET",
    path: "/api/v1/agent-trust?origin=https://api.exa.ai",
    note: "Keyless signed agent_trust_profile.v1 when AGENT_TRUST_PROFILE_ENABLED is on (default off returns 403 agent_trust_profile_disabled). ERC-8004 agentId, seller origin, or payTo on Base (chain default eip155:8453). Pass at least one of agentId, origin, or payTo. Includes catalog listings with ALLOW/WARN/BLOCK, Protect evidence bounds, and an Ed25519 signature envelope (RFC 8785 JCS, keys at /.well-known/vet402-keys.json). 30 requests per minute per IP.",
    response: `{ "type": "agent_trust_profile.v1", "query": { "agentId": null, "chain": "eip155:8453", "origin": "https://api.exa.ai", "payTo": null }, "identities": [], "listings": [], "erc8004_feedback_summary": { "verified_paid": 0, "mismatch": 0, "no_proof": 0, "unfetchable": 0 }, "aggregate": { "overall_verdict": "UNKNOWN", "delivered_rate_30d": null, "wilson_lower_bound": 0, "protect_qualified_listings": 0 }, "next_action": { "action_kind": "call_mcp_tool", "mcp_tool": "check_x402_seller", "mcp_args": { "url": "https://api.exa.ai/" }, "sdk_call": null, "protect_recommended": false, "reason_code": "identity_resolution_not_implemented" }, "signature_envelope": { "algorithm": "Ed25519", "canonicalization": "RFC8785-JCS", "key_id": "…", "issued_at": "…", "expires_at": "…", "signature": "0x…" } }`,
  },
  {
    method: "POST",
    path: "/api/v1/parent-order-ref/verify",
    note: "P3-3 subcontract parentOrderRef verification. Keyless when PARENT_ORDER_REF_ENABLED is on (default off returns 403 parent_order_ref_disabled). Body matches verify_parent_order_ref_io.v1 request. Response exposes parent_commitment only, never raw parent paymentInfoHash. 60 requests per minute per IP. subcontract_bind.issued_at must be within 604800 seconds before the time you send the request (and at most 300 seconds ahead), and the signature must be made over that issued_at. The example issued_at 1700000000 is a fixed sample: sent as is today it returns valid false with reason_code subcontract_bind_expired. The example response holds only when issued_at is inside that window and the signature matches.",
    request: `{ "child_payment_info_hash": "0x2222222222222222222222222222222222222222222222222222222222222222", "parent_order_ref": { "type": "parent_order_ref.v1", "parent_commitment": "0x313091fd86ba1fc5ca9b7bbe0c872eb4165e8f2f4cf0dbaa0f8235f9334ba1ab", "subcontract_bind": { "child_payment_info_hash": "0x2222222222222222222222222222222222222222222222222222222222222222", "parent_commitment": "0x313091fd86ba1fc5ca9b7bbe0c872eb4165e8f2f4cf0dbaa0f8235f9334ba1ab", "role": "subcontract", "issued_at": 1700000000, "signature": "0x99e0e510175181c4227a3cb2c3358e8acd8786abd5c57c72d7e00c227575ab7b5f84c88c01b87be6108999465df24f441925d44df812257e4cffc1cb4a3050061c" }, "subcontractor_agent": "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" }, "chain_id": 8453 }`,
    response: `{ "valid": true, "reason_code": "parent_order_ref_valid", "checked_at": "…", "parent_commitment": "0x…" }`,
  },
  {
    method: "POST",
    path: "/api/v1/mandate/verify",
    note: "P3-1 mandate.v1 verification. Keyless when MANDATE_VERIFY_ENABLED is on (default off returns 403 mandate_verify_disabled). Body matches verify_mandate_io.v1 request. Bodies over 64 KiB return 413 body_too_large. Production issuer check stays fail-closed because mandate.v1 has no principal address, so the example body returns valid false and reason_code mandate_signature_invalid. 60 requests per minute per IP. Does not execute payments.",
    request: `{ "mandate": { "type": "mandate.v1", "adapter_kind": "ap2_intent_v0", "chain_id": "eip155:8453", "nonce": "0x1111111111111111111111111111111111111111111111111111111111111111", "principal_commitment": "0x2222222222222222222222222222222222222222222222222222222222222222", "delegate_agent": "0x70997970c51812dc3a010c7d01b50e0d17dc79c8", "disclosure_mode": "minimal", "proof_system": "none", "budget_commitment": "0x57377abe2e22493537cc0402a3bf708749862e142ebbca1a17398988d10b6d03", "zk_proof_hex": null, "allowed_origins_hash": "0x9437f43cf55c13ced64192f7072897dffd9ab55679097ec0af97d4d6d3bc33bd", "requires_refundability": true, "revocation_source": { "kind": "https_signed_list", "locator": "https://issuer.example/mandate-revocations.json" }, "issued_at": "2026-01-01T00:00:00.000Z", "expires_at": "2099-01-01T00:00:00.000Z", "signature": "0xb8f991df4e5d8bbaa59cdaa38c5f1b97eb115d7e684e0d38d36b468f0e4e02350cdf365681dc41c55fc981c734c097f63cee452f56127371684b14be4023a9a31b" }, "requested_amount_base": "500000", "target_origin": "https://seller.example" }`,
    response: `{ "valid": false, "revoked": null, "within_budget": null, "origin_allowed": null, "requires_refundability": null, "reason_code": "mandate_signature_invalid", "retryable": false, "checked_at": "…" }`,
  },
  {
    method: "GET",
    path: "/api/v1/protect-bridge/trust?origin=seller.example",
    note: "vet402 Protect bridge read. Requires Bearer PROTECT_VET402_API_KEY (issued to the Protect service, no paid credits). Returns a signed vet402_trust.v1 view built from vet402 measurements for origin (hostname or https URL), optional payTo and chain (default eip155:8453). UNKNOWN means no catalog record, not a bridge failure. Errors use { code, message } with E_BAD_REQUEST, E_UNAUTHORIZED, E_RATE_LIMITED or E_BRIDGE_UNAVAILABLE. 600 reads per minute per caller IP.",
    response: `{ "type": "vet402_trust.v1", "origin": "seller.example", "payTo": null, "chain": "eip155:8453", "verdict": "WARN", "score": 72, "evidence": { "settled": 10, "delivered": 8, "notDelivered": 1, "resultUnseen": 1, "inconclusive4xx": 0 }, "asOf": "…", "ttlSeconds": 600, "keyId": "…", "signature": "0x…" }`,
  },
  {
    method: "GET",
    path: "/api/v1/seller-attestation?origin=seller.example",
    note: "Signed seller_attestation.v1 for one seller origin (hostname or https URL). Combines vet402 purchase evidence with protect_evidence from protect_outcomes (k-anonymity masked when status is not qualified). Ed25519 signature in signature_envelope over RFC 8785 JCS bytes (signature field excluded). TTL at most 7 days in expires_at. neutrality_policy_version v1-frequency-only means paid plans may change re-test cadence only, not judgment fields. Revocation list at /.well-known/vet402-revoked-attestations.json. No API key. 30 requests per minute per IP.",
    response: `{ "type": "seller_attestation.v1", "attestation_id": "att_…", "origin": "seller.example", "period_start": "…", "period_end": "…", "vet402_evidence": { "settled": 0, "delivered": 0, "notDelivered": 0, "resultUnseen": 0, "inconclusive4xx": 0 }, "protect_evidence": { "status": "no_data", "count_bucket": "0", … }, "erc8004_agent_id": null, "neutrality_policy_version": "v1-frequency-only", "signature_envelope": { … } }`,
  },
  {
    method: "POST",
    path: "/api/v1/protect-bridge/outcomes",
    note: "vet402 Protect bridge write. Requires Bearer PROTECT_VET402_API_KEY. Body protect_outcome.v1 with Ed25519 signature from Protect signing keys. Idempotency-Key header must match body.idempotencyKey. Same key and body returns replay true. Bodies over 64 KiB return 413 E_PAYLOAD_TOO_LARGE. Errors use { code, message } including E_SIGNATURE and E_IDEMPOTENCY_CONFLICT. 120 writes per minute per caller IP.",
    request: `{ "type": "protect_outcome.v1", "idempotencyKey": "0x…", "paymentInfoHash": "0x…", "lane": "lite", "chain": "eip155:8453", "origin": "seller.example", "verdict": "pass", "decidedAt": "…", "keyId": "…", "signature": "0x…", … }`,
    response: `{ "accepted": true, "replay": false }`,
  },
  {
    method: "POST",
    path: "/api/v1/safe-pay/protect-eligibility",
    note: "Key-less Protect routing check for one x402 URL (P1-3). Active only when SAFE_PAY_PLAN_PROTECT_ENABLED is true. Otherwise 404 E_NOT_ENABLED. Body includes url, optional method, amount_usd, force_single_order, and protect_mode. require returns 503 E_PROTECT_UNAVAILABLE with reason_code and retryable when protect_pay cannot proceed. protect.reason_code uses the public list in safe_pay_protect.v1.json. Does not move funds.",
    request: `{ "url": "https://api.example.com/v1/quote", "protect_mode": "require" }`,
    response: `{ "url": "https://api.example.com/v1/quote", "protect": { "available": true, "mode": "single-order", "reason_code": "eligible", "sdk_method": "protect_pay" }, "next_action": { "action_kind": "call_sdk_protect_pay", "protect_recommended": true, "reason_code": "eligible" } }`,
  },
  {
    method: "POST",
    path: "/api/v1/protect-bridge/declarations",
    note: "vet402 Protect bridge write for declaration.v2 acceptance criteria (P2-1). Requires PROTECT_DECLARATION_V2_ENABLED=true and Bearer PROTECT_VET402_API_KEY. Body protect_declaration_registration.v1 with declaration_acceptance.v2 and inlined JSON Schema (supported keyword subset only). Invalid bounds or unsupported schema keywords return 400 E_INVALID_DECLARATION. Idempotency-Key must match body.idempotencyKey. 120 writes per minute per caller IP.",
    request: `{ "type": "protect_declaration_registration.v1", "idempotencyKey": "0x…", "origin": "seller.example", "declarationHash": "0x…", "acceptance": { "jsonSchemaSha256": "0x…", "minBytes": 1, "maxBytes": 4096, "requiredKeys": ["ok"] }, "jsonSchema": { … }, "keyId": "…", "signature": "0x…" }`,
    response: `{ "accepted": true, "replay": false }`,
  },
  {
    method: "POST",
    path: "/api/v1/protect-bridge/declaration-evaluate",
    note: "vet402 Protect bridge read for declaration.v2 rule checks (P2-1). Requires PROTECT_DECLARATION_V2_ENABLED=true and Bearer PROTECT_VET402_API_KEY. Loads the latest registration for origin and declarationHash, returns rule_violation codes and pass, after M92 NoAcceptanceFailWithoutProof. Unknown registration returns 404 E_BAD_REQUEST. Latency rules apply only when zktls is non-null. 600 reads per minute per caller IP.",
    request: `{ "origin": "seller.example", "declarationHash": "0x…", "observedAt": 1700000000, "responseBytes": 120, "bodyJson": { "ok": true }, "hasBodyRevealProof": true, "zktls": null }`,
    response: `{ "type": "declaration_evaluate.v1", "violations": [], "pass": true }`,
  },
  {
    method: "POST",
    path: "/api/v1/protect-bridge/agreed-terms-evaluate",
    note: "vet402 Protect bridge read for AgreedTerms capture checks (P3-2, M30). Requires PROTECT_AGREED_TERMS_ENABLED=true and Bearer PROTECT_VET402_API_KEY. When the flag is off the route answers 404, the same status as an unknown path. Verifies dual EIP-712 signatures, quote deadline (E_QUOTE_EXPIRED when expired), and capture_amount_base <= price <= payment_info_max_amount_base (E_CAPTURE_BOUNDS when a bound fails). 600 reads per minute per caller IP.",
    request: `{ "agreed_terms": { "type": "agreed_terms.v1", "message": { "paymentInfoHash": "0x…", "price": "900000", "declarationHash": "0x…", "deadline": "1700003600", "buyerAgent": "0x…", "sellerAgreementKey": "0x…", "quoteRef": "0x…", "chainId": "8453" }, "buyer_signature": "0x…", "seller_signature": "0x…" }, "capture_amount_base": "850000", "payment_info_max_amount_base": "1000000", "payment_info_hash": "0x…", "chain_id": "8453" }`,
    response: `{ "type": "agreed_terms_evaluate.v1", "valid": true, "reason_code": "agreed_terms_valid", "protect_error_code": null, "within_price_bounds": true, "buyer_signature_ok": true, "seller_signature_ok": true, "checked_at": "…" }`,
  },
  {
    method: "GET",
    path: "/api/v1/kys?host=shop.example",
    note: "Know Your Seller read for one host name. Key-less. vet402 returns a single JSON document of public records vet402 already publishes for that host. It is not identity verification. host must be a bare hostname (lowercase after normalization). Scheme, port, path, whitespace or an IP address return 400 invalid_host. Active listing count zero returns 404 not_in_catalog. Fields include listings, payTo, firstSeenAt, l1, outcomes, erc8004, corrections, as_of, record_url, method_url, record_sha256, and optionally receipt. 30 requests per minute per IP. Cache-Control public, s-maxage=900, stale-while-revalidate=1800. X-Robots-Tag noindex.",
    response: `{ "host": "shop.example", "listings": { "total": 2, "by_network": { "eip155:8453": 2 } }, "record_sha256": "…", "as_of": "…" }`,
  },
  {
    method: "GET",
    path: "/api/v1/erc8004/check",
    note: "Keyless re-read of one ERC-8004 Reputation Registry feedback on Base. Pass chain=eip155:8453, agentId, and client or feedbackIndex. When more than one client has the same feedbackIndex, pass client too or the answer is 400 ambiguous_feedback_index. vet402 loads the on-chain feedbackURI, checks feedbackHash against the body, re-reads the payment transaction from proofOfPayment or, for vet402 weekly rollups through 2026-W46, the earliest delivered transactions[] row, and matches the recipient to vet402 state.erc8004 payTo and the agent owner or agentWallet. Payees named in the feedback JSON alone are excluded. Returns verdict verified (writer paid), verified_payment_unlinked_client (payment evidence holds but the payer cannot be tied to the writer, for example another chain or wallet; not a demerit), payment_recipient_unverified (a payment exists but vet402 could not confirm it went to the payTo or wallet of the agent; not verified and not a demerit), mismatch (when a stated value and what vet402 read can be compared and differ, or the payment transaction failed; reasons[] includes feedback_hash, tx_failed, tx_not_found, recipient, amount, or token), no_proof (no_proof_reason no_feedback_uri when the feedback has an empty feedbackURI, or no_proof_in_feedback), or unreadable (including feedback_uri_unreadable, feedback_hash_not_set for https or ipfs with proof when feedbackHash is the zero 32-byte value, payment_tx_unreadable, and feedback_log_not_found_in_time when the NewFeedback log scan times out but readFeedback succeeded, with on-chain value and tags and checks unknown). A zero feedbackHash leaves feedback_hash unknown. For https feedbackURI, feedback_hash fails when the served content does not hash to feedbackHash. with checks (tx_exists, to_matches_agent_payTo_or_wallet, from_matches_client, amount, token, block_time, feedback_hash, optional proof_source) and sources. When the proof states no amount, the amount check is unknown and does not by itself change the verdict. Stellar, Solana, and other non-EVM proofOfPayment chains are re-read when Horizon or the chain RPC allows; recipient against the agent is pass when it matches payTo or wallet, unknown when just the declared proof payee matches the ledger read on a non-EVM chain. 30 requests a minute per IP. Shared cache may serve a result for up to 30 minutes (60 seconds when unreadable_reason is feedback_log_not_found_in_time, feedback_uri_unreadable or payment_tx_unreadable). No wallet and no on-chain writes.",
    response: `{ "verdict": "verified", "chain": "eip155:8453", "agentId": "94639", "clientAddress": "0x…", "feedbackIndex": "1", "feedback": { "tag1": "reachable", "feedbackURI": "data:…", "feedbackHash": "0x…" }, "proofOfPayment": { "txHash": "0x…", "chain": "eip155:8453" }, "checks": { "tx_exists": "pass", "to_matches_agent_payTo_or_wallet": "pass", "from_matches_client": "pass", "amount": "pass", "token": "pass", "block_time": "pass", "feedback_hash": "pass", "proof_source": "proofOfPayment" }, "sources": [], "as_of": "2026-11-17T00:00:00.000Z" }`,
  },
  {
    method: "POST",
    path: "/api/v1/decision-log/payment",
    note: "Keyed. Requires a Celo decision log agreement on the API key. After a decision on Celo, report the transaction hash that paid the seller. The body is eip155:42220, the transaction id, the http or https url from the decision and optional method. vet402 stores only the lowercase hash when the on chain payment matches an active catalog accept and the block time is within 24 hours after the decision. 60 requests per minute per key.",
    request: `{ "network": "eip155:42220", "transaction": "0x…", "url": "https://seller.example/v1/q", "method": "GET" }`,
    response: `{ "recorded": true, "decided_at": "2027-01-01T12:00:00.000Z", "transaction": "0x…" }`,
  },
  {
    method: "POST",
    path: "/api/v1/payment-proof",
    note: `Keyless read of one payment receipt. No wallet. Pass paymentResponse (the seller PAYMENT-RESPONSE header, base64 JSON) or network plus transaction. vet402 reads the transaction on Base, Celo, Arbitrum One, Avalanche C-Chain, BNB Chain, Solana, Arc, Tempo, XRPL and Stellar, the chains it reads again after a purchase, and returns found, network, tx, block, from, to, asset, amount in atomic units, status (confirmed, failed, not_found, unsupported_network), explorer and as_of. A chain outside that set comes back as unsupported_network. On an EVM chain it reads transfers of USDC and EURC where vet402 accepts them, USD1 on BNB Chain and USDC.e on Tempo. assets_read names the assets read on that chain. ambiguous is true when the transfers pay more than one recipient, and to is then the largest one or null. When several transfers go to the same recipient, asset and amount are those of the largest one. payer_found is false when readable transfers exist, none comes from the payer and the payer is not seen paying another way, and null when vet402 cannot tell, for example when the payer sent the transaction itself. not_found means not found yet, so check again later. ${keylessPaymentProofPerMinute()} requests a minute per IP. The chain read stops at ${PAYMENT_PROOF_RPC_TIMEOUT_MS / 1000} seconds. This route does not pay and does not sign.`,
    request: `{ "paymentResponse": "<base64>" }`,
    response: `{ "found": true, "network": "eip155:8453", "tx": "0x…", "block": "123", "from": "0x…", "to": "0x…", "asset": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "amount": "10000", "status": "confirmed", "explorer": "https://basescan.org/tx/0x…", "as_of": "2026-11-12T00:00:00.000Z", "assets_read": ["USDC", "EURC"], "ambiguous": false, "payer_found": true }`,
  },
  {
    method: "POST",
    path: "/api/v1/after-pay",
    note: `Keyless check after your own wallet paid an x402 seller. No wallet. summary comes first. It says whether money moved in this transaction, how much and to which address, and what to do next, beside the price and recipient of the last purchase vet402 made of this listing on that chain that was delivered. summary.do is do_not_pay_again when money moved and do_not_pay_again_yet when it did not or when vet402 cannot tell. It is find_your_hash when the transaction is a purchase in vet402's public record, unless payer is the wallet that paid it. ${AFTER_PAY_DO_RULE} This route reads neither. Pass network plus transaction, or paymentResponse, and optionally url (the https URL you paid), method and payer (the wallet that paid). vet402 reads the transaction with the same chain reader as POST /api/v1/payment-proof, compares the chain, asset and recipient with each payTo the catalog lists for that URL and method (each listing row, one per chain, and each entry of its accepts). It is a match when one of them fits and a mismatch when no recipient fits. When the recipient fits but the asset differs from the listing, or is written differently, the status is payee_match_asset_unverified and it is not a refund ground. When the transaction pays more than one recipient, payment.ambiguous is true, payee.status is not_checked and no recipient is compared. When the recipient is not in the current listing but purchases vet402 made of that listing settled to it on that chain, the status is past_payee_match, payee.past_payments counts them, and it is not a refund ground. payment.status not_found means not found yet, so check again later. When you send url and its current listing does not name the address that was paid, vet402 also reads the 402 at the listing URL once, without paying, and payee.asks_now has what it asks for now. Without url it reads the listing its settlement index ties to the transaction, or the listings that name the recipient. It reads the delivery feed row of that listing the same way /api/v1/delivery/sellers.json filters by network (the chain of the listing or a chain vet402 paid it on in the window), and adds the counts of its own paid requests to that listing in the last 30 days. The feed covers listings that are active in the catalog. delivery.counts_scope is paid_chain when those counts are from the paid chain alone, and all_chains when they are counted on any chain. purchase_networks lists the chains those counts cover. On sellers.json the network field is the chain vet402 paid on that row. payee.status is match, payee_match_asset_unverified, past_payee_match, mismatch, no_listing, no_declaration or not_checked. delivery.status is delivered, not_delivered, mixed, no_settled_record, no_record_in_active_listings or not_checked. delivery is about past purchases vet402 made, and delivery.about says so. null_reasons says for each null field whether vet402 found nothing (none_found), did not look (not_looked_up), did not finish reading (could_not_read) or read it and could not pick one value (could_not_tell). refund_basis carries grounds and an English summary the payer can send the seller. The summary is null when the transaction is vet402's own purchase. vet402 does not see the response the payer received. A 503 or a 504 says nothing about the payment. ${keylessAfterPayPerMinute()} requests a minute per IP, shared with the MCP tool check_after_payment. This route does not pay and does not sign.`,
    request: `{ "network": "eip155:8453", "transaction": "0x…", "url": "https://seller.example/v1/q" }`,
    response: `{ "summary": { "answer": "0.01 USDC moved on Base to a recipient this listing names, and the amount equals the 0.01 USDC of vet402's last delivered purchase here.", "do": "do_not_pay_again", "next": "Do not pay again. …", "money": { "moved": "yes", "amount": "0.01 USDC", "to": "0x…", "…": "…" }, "record": { "last_price": "0.01 USDC", "…": "…" } }, "type": "after_pay.v1", "payment": { "found": true, "status": "confirmed", "to": "0x…", "amount": "10000", "…": "…" }, "payee": { "status": "match", "paid_to": "0x…", "listing": { "url": "https://seller.example/v1/q", "method": "GET", "declared_pay_to": "eip155:8453:0x…", "catalog_status": "listed", "matched_by": "url" }, "listings_checked": 2, "declared_pay_tos": ["eip155:8453:0x…"], "declared_pay_tos_total": 1, "listings_declaring_paid_to": null, "past_payments": null }, "delivery": { "status": "delivered", "window_days": 30, "network": "eip155:8453", "counts_scope": "paid_chain", "purchase_networks": ["eip155:8453"], "paid_attempts_30d": 1, "delivered_30d": 1, "settled_not_delivered_30d": 0, "record_url": "https://vet402.com/observatory/e/…", "…": "…" }, "refund_basis": { "grounds": [], "summary": "Payment: transaction 0x… on eip155:8453 …" }, "as_of": "…", "documentation": "https://vet402.com/docs/api" }`,
  },
  {
    method: "GET",
    path: "/api/v1/after-pay/wallet",
    note: "Keyless. The payments from one wallet that vet402's settlement index holds for one UTC calendar month (month=YYYY-MM, default the current month), with totals by verdict. The index holds payments to payTo addresses its catalog lists, vet402's own purchases and payments registered with proof of wallet ownership, not every payment from the wallet. verdict is delivered or not_delivered only when vet402 made that payment itself and saw the response. Any other payment is undetermined, because vet402 did not see the response the payer received. listing_record is vet402's own paid requests to that listing in the last 30 days and is not a verdict on the payment. vet402 keeps each payment with its transaction for 30 days and counts without transactions for 400 days, and coverage says which days of the month that covers. network is required for a non-EVM wallet. limit is 1 to 500 (default 100). Wallets vet402 is using for blind purchases are left out until their blind window ends. 20 requests a minute per IP. This route does not pay, sign or refund.",
    response: `{ "type": "wallet_month.v1", "wallet": "0x…", "networks": ["eip155:8453"], "month": "2026-12", "period": { "from": "2026-12-01T00:00:00.000Z", "to": "2027-01-01T00:00:00.000Z" }, "coverage": { "status": "complete", "tx_rows_from": "2026-11-09", "…": "…" }, "totals": { "payments": 3, "delivered": 0, "not_delivered": 0, "undetermined": 3, "…": "…" }, "payments": [ { "tx": "0x…", "paid_to": "0x…", "url": "https://seller.example/v1/q", "verdict": "undetermined", "verdict_reason": "vet402_did_not_see_this_response", "listing_record": "delivered", "evidence": { "explorer": "https://basescan.org/tx/0x…", "listing_record_url": "https://vet402.com/observatory/e/…", "receipt_url": null } } ], "as_of": "…" }`,
  },
  {
    method: "POST",
    path: "/api/v1/after-pay/refund-basis",
    note: "Keyless. Same body as POST /api/v1/after-pay, whose answer is unchanged. Returns the transaction, payer, recipient, amount, the URL and method, the recipient check, this payment's verdict, vet402's own record for the listing, grounds, evidence URLs (explorer, delivery record and, when vet402 made the payment itself, its purchase receipt) and an English statement the payer can send the seller. this_payment.verdict is delivered or not_delivered only when vet402 made the payment itself and saw the response. Otherwise it is undetermined and the statement says vet402 cannot say whether the payment was delivered. vet402 does not refund anything. 20 requests a minute per IP.",
    request: `{ "network": "eip155:8453", "transaction": "0x…", "url": "https://seller.example/v1/q" }`,
    response: `{ "type": "refund_basis.v1", "payment": { "status": "confirmed", "tx": "0x…", "payer": "0x…", "paid_to": "0x…", "…": "…" }, "listing": { "url": "https://seller.example/v1/q", "method": "GET", "payee_status": "match" }, "this_payment": { "verdict": "undetermined", "reason": "vet402_did_not_see_this_response" }, "grounds": [], "evidence": [ { "kind": "chain_transaction", "url": "https://basescan.org/tx/0x…" } ], "statement": "This payment: vet402 cannot say whether it was delivered …", "as_of": "…" }`,
  },
  {
    method: "POST",
    path: "/api/mcp",
    note: `The hosted MCP server, also at https://vet402.com/mcp. Streamable HTTP, stateless, no key. Without a key, each tool other than check_x402_seller counts toward the first ${KEYLESS_DAILY_MCP_LIMIT} free calls per IP each UTC day, shared with the /check page. /api/v1/check and the decision routes have their own count of ${KEYLESS_DAILY_CHECK_LIMIT_LABEL}. Past that a counted tool answers isError with keyless_daily_limit and get_key_url. It reads records and makes no payment. It serves protocol revisions 2025-06-18 (with initialize) and 2026-07-28 (server/discover). Tools: check_x402_seller (what happened when vet402 paid an x402 URL, with the transaction of each attempt, verified_terms and verified_pay_to_by_network), check_my_x402_endpoint (for sellers: the catalogs a host is listed in, the latest result of each listing, failure modes with links to /sellers/fix-first and when vet402 can buy again), find_x402_sellers (same Wilson ranking as GET /api/v1/find for a query), check_payment_proof (reads a PAYMENT-RESPONSE header or a network and a transaction on the chains vet402 reads again after a purchase, at ${keylessPaymentProofPerMinute()} requests a minute per IP shared with POST /api/v1/payment-proof), check_after_payment (same answer as POST /api/v1/after-pay, at ${keylessAfterPayPerMinute()} requests a minute per IP shared with that route), and check_8004_agent (same JSON as GET /api/v1/erc8004/check, 30/min per IP shared with that route). ${mcpBucketCapPhrase()} per IP, plus 30/min per IP for find_x402_sellers and 30/min per IP for check_my_x402_endpoint (429 with JSON-RPC code -32029, message rate_limited, and data.retry_after_s. When the tool is check_x402_seller and bucket mcp answers 429, data.message says: ${mcpCheckRateNext.message} data also includes paid_check_url ${mcpCheckRateNext.paid_check_url}, paid_check_price_usdc ${mcpCheckRateNext.paid_check_price_usdc} and paid_check_network ${mcpCheckRateNext.paid_check_network}. Other tools leave those fields off.). GET and DELETE are 405. CORS is open to other sites, without credentials. The body is capped at 64 KB. The installable package @vet402/mcp-server also offers diagnose_x402_url. vet402 reads one unpaid 402 for a URL and does not pay and does not sign.`,
    response: `{
  "jsonrpc": "2.0", "id": 1,
  "result": {
    "structuredContent": { "not_in_catalog": false, "recommendation": "ALLOW", "reason_codes": ["l0_pass", "l1_delivered"],
      "delivery": { "paid_attempts": 3, "delivered": 3, "settled_not_delivered": 0, "result_unseen": 0, "last_attempt_at": "…", "window_days": 30 },
      "l1_purchases": [ { "attempted_at": "…", "network": "eip155:8453", "status": "settled", "tx_hash": "0x…", "explorer_url": "https://basescan.org/tx/0x…" } ],
      "record_url": "https://vet402.com/observatory/e/521e929e-…", "method_url": "https://vet402.com/observatory/methodology", "as_of": "…" },
    "content": [ { "type": "text", "text": "{ …a short form of the same JSON… }" } ]
  }
}`,
  },
  {
    method: "POST",
    path: "/api/mcp/pay",
    note: "The same hosted MCP server with three tools, also at https://vet402.com/mcp/pay: find_x402_sellers, check_x402_seller and check_after_payment. Verdicts, reasons, limits and errors are the same as at /api/mcp, and calls to either count toward the same limits. structuredContent and the text block hold the same short form, and more says how to get the full answer when REST has it.",
    response: `{
  "jsonrpc": "2.0", "id": 1,
  "result": {
    "structuredContent": { "summary": { "answer": "…", "do": "compare_first", "next": "…" }, "recommendation": "ALLOW", "reason_codes": ["l0_pass", "l1_delivered"], "record_url": "https://vet402.com/observatory/e/521e929e-…", "more": "This is a short form. …" },
    "content": [ { "type": "text", "text": "{ …the same JSON… }" } ]
  }
}`,
  },
  {
    method: "GET",
    path: "/api/mcp/server-card",
    note: "The MCP Server Card (SEP-2127) for the hosted MCP server, also at https://vet402.com/mcp/server-card and /.well-known/mcp/server-card.json. /.well-known/ai-catalog.json links to it. Static metadata for discovery before a client connects: name, version, title, docs, repository, icon, and the Streamable HTTP endpoint with the protocol revisions it accepts. Tools are not listed here: read them with tools/list on the MCP endpoint. Media type application/mcp-server-card+json. No key. CORS open, cached for an hour, ETag with 304 on If-None-Match.",
    response: `{ "$schema": "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json", "name": "com.vet402/x402-seller-check", "version": "1.0.2", "title": "vet402 x402 seller check", "remotes": [ { "type": "streamable-http", "url": "https://vet402.com/mcp", "supportedProtocolVersions": ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] } ] }`,
  },
  {
    method: "GET",
    path: "/api/v1/resolve?q=…",
    note: "Reverse lookup. No key, 60/min. domain is another name for q, and two values that differ are 400. q is read by shape: a URL gives its Resource (resource_id = sha256(method + \" \" + canonical_url)) and the endpoints on that host; Known limit: an id hashed from a raw URL resolves for the common spellings of a listed URL (trailing slash, host case, :443, query order, HTTPS://, a trailing ? # or //), but not for mixed-case hosts or per-request query values: resolve here first (the MCP pay_if_trusted always does); a domain its endpoints; a 0x / base58 address or a chain:address payee_id the endpoints that declare it as payTo; a tx hash the indexed settlement and, when attributed, its resource. Identifiers only, never a recommendation. A q the classifier cannot place, or a URL that is not an absolute https URL, is a 400 { error: \"invalid_query\", expected: \"q\", message, suggestion?, accepted, query }; message says what is wrong in words and suggestion is the corrected q (https:// added). Nothing on record comes back as a 200 with endpoints: [] and not_found: { reason: \"not_in_catalog\", note, next, listing_sources, documentation }. listing_sources names each source vet402 reads listings from with its sync times in UTC, and documentation links to /faq#not-listed. block_time_source on a tx settlement says which clock block_time uses: chain for a ledger time stored at verification or read from the observed purchase recorded for that verification, attempted_at for the purchase attempt when no ledger time was stored, verified_at for an older row whose block_time is the moment verification finished, null when the row names none of these clocks. With method=, when the catalog has no row for that method but lists the same URL under another method, resource stays absent and method_fallback: { matched_method, requested_method, resource } names that listing (since 2026-12-16). Do not use that listing's decision as is for a payment with the method you asked for, for example a POST payment.",
    response: `{
  "query": { "kind": "url", "value": "https://api.example.com/v1/quote" },
  "resource": { "endpoint_id": "3f1c…", "resource_id": "9a7e…", "observatory_id": "521e929e-…", "canonical_url": "https://api.example.com/v1/quote", "method": "GET", "payee_id": "eip155:8453:0x…", "catalog_status": "listed", "first_seen": "…", "last_seen": "…" },
  "endpoints": [ { "endpoint_id": "3f1c…", … } ],
  "disclaimer": "Scores are opinions; L0–L2 are measurement records. …"
}`,
  },
  {
    method: "GET",
    path: "/api/v1/resources/:resourceId",
    note: "One Resource by resource_id (sha256 hex). No key, 120/min. The record, the payees that resources under it declare, and links to /decision, /facts and the observatory page. 400 invalid_resource_id, 404 not_found.",
    response: `{
  "resource": { "endpoint_id": "3f1c…", "resource_id": "9a7e…", "observatory_id": "521e929e-…", "canonical_url": "…", "method": "GET", "payee_id": "eip155:8453:0x…", "catalog_status": "listed", "first_seen": "…", "last_seen": "…" },
  "payees": [ { "payee_id": "eip155:8453:0x…", "endpoints": 1 } ],
  "links": { "decision": "/api/v1/resources/9a7e…/decision?role=payer", "facts": "/api/v1/observatory/endpoints/521e929e-…/facts", "observatory": "/observatory/e/521e929e-…" },
  "disclaimer": "…"
}`,
  },
  {
    method: "GET",
    path: "/api/v1/resources/:resourceId/decision?role=payer|payee&payer=…&caller_dialect=v1|v2&allow_without_l1=false&amount_usd=…&max_per_tx_usd=1&min_l1_deliveries=0&require_vet402_allow=true",
    primaryIntegration: true,
    note: (
      <>
        {`${API_DOCS_PRIMARY_INTEGRATION_LEAD} The ledger column l2_schema stores match, mismatch, no_declaration, or not_checked. The decision document and the facts document store conform, mismatch, undeclared, or not_checked. conform is written when the re-read L2 value (l2_reading) of the latest delivery is match. mismatch is written when that re-read value is mismatch. An older mismatch row with no recorded reason is re-read first, and a cut body reads not_checked. In the other cases the decision word is not_checked when the current declaration names output (a required key or an example property), or when the purchase row of the latest delivery recorded a declaration and its re-read value is not_checked, and undeclared when neither holds. The canonical integration since 2026-09-02 (spec §8.3 / §9.1): 1 unit per call with a key (on the Free plan, the first ${KEYLESS_DAILY_CHECK_LIMIT_LABEL} decision calls per account each UTC day are free), or key-less with the same body (since 2026-09-07, at ${keylessDecisionPerMinute()}/min per IP since ${DECISION_KEYLESS_LIMIT_SINCE}; 429 rate_limited when the window is spent; Idempotency-Key and customer allow/block lists apply to keyed calls only). role=payer (default) answers "what did vet402 record when it paid this URL in the last 30 days?" from L0 liveness, L1 settle-through and L2 conformance. An ALLOW can carry l2_undeclared: the listing declared no output to compare with. role=payee answers "should this seller serve this payer?" and requires payer. facts and recommendation always arrive in the same document; the transitional score is left out of the body unless you pass include_score=1 (0 or 1; anything else is 400 invalid_include_score), and then it carries superseded_by: "recommendation" and is not the basis of the recommendation. facts.l1.last_attempt_at is when vet402 last attempted an L1 purchase against this resource (ISO 8601 UTC, null before the first attempt), distinct from observed_at, which is when vet402 last paid. spending_halted is vet402's own spending halt: a fact about the measurer, not the seller, and while it is true the L1 facts here are not today's observation. not_attempted_reason (spending_halted | no_eligible_accept) qualifies the reason code l1_not_attempted; it is null for the other ways an attempt ends before the signature, which are published per attempt in the decision ledger rather than summarised here. ${decisionRulesText} ${methodLimitCopy} verified_terms (since 2026-09-29, role=payer) carries the terms vet402 actually paid on the last purchase whose delivery it confirmed: pay_to, asset, amount (base units, 6 decimals), network, scheme, protocol and verified_at, or null when nothing was ever delivered, and null on XRPL until the issuer is recorded (a currency code alone cannot tell RLUSD from a look-alike). 0x addresses are lowercase. Compare it with the 402 you received before you pay: if the 402's payTo, asset, network or scheme differ from verified_terms, or its amount is higher, do not pay. An ALLOW is the fact that these terms delivered; it is not a guarantee for a different recipient or a higher price. verified_pay_to_by_network (since 2026-11-22, role=payer) lists the recipients vet402 paid and confirmed delivery to, per chain: network, pay_to, purchase_id and verified_at, one row per network and pay_to, newest first, at most 10, [] for role=payee or when nothing was delivered, and no XRPL rows (same reason as verified_terms). If the network and payTo pair of the 402 you received is not in it, vet402 has not verified the recipient on that network. Each row of evidence[] names the ledger it was observed in: evidence[].source is vet402 for vet402's own L0-L2 record (the row carries purchase_id and a public receipt URL), and subgraph for a row read from The Graph's x402 subgraph. This route emits vet402 rows; `}
        the subgraph rows are added to the same array by the{" "}
        <a
          href="https://github.com/vet402/vet402/blob/main/SKILL.md"
          target="_blank"
          rel="noopener noreferrer"
          className="doc-link"
        >
          payOrRefuse
        </a>{" "}
        SDK when the caller reads{" The Graph with their own Graph Gateway API key, and such a row carries subgraphId, block.number, deployment and queriedAt so live index data can be told apart from a static snapshot. Counts from the two sources are kept on separate rows and are not added together: they count different things. Send Idempotency-Key to retry without spending a second unit. A retry returns the saved answer when it names the same arguments and the allow and block lists still give the same result. Otherwise the decision is computed again. Answers to keyed calls carry Cache-Control: private, no-store. Your own policy (role=payer, since 2026-09-07): add amount_usd (what the 402 asks), max_per_tx_usd (your ceiling, default 1) min_l1_deliveries (floor on facts.l1.n_delivered) and/or require_vet402_allow (default true, the SDK's requireVet402Allow) and the same document gains caller_policy: your rule applied server-side, in the payOrRefuse SDK's own words: verdict ALLOW | REFUSE with reason_codes price_above_ceiling, evidence_unavailable, payee_recommendation_block, payee_recommendation_not_allow or insufficient_delivery_evidence, in the SDK's order (ceiling, degraded, BLOCK, not-ALLOW, L1 floor). With require_vet402_allow=true a WARN refuses with payee_recommendation_not_allow, as the SDK's default does; false waives the WARN and needs min_l1_deliveries \u2265 1 or the call is 400 invalid_policy. It sits beside recommendation and never rewrites it; a floor or a waiver never lifts BLOCK or degraded; not_evaluated names what the server did not check (min_subgraph_receipts always: The Graph is read only with your own key). Without those queries the body is unchanged. 400 invalid_resource_id / invalid_role / invalid_caller_dialect / payer_required / invalid_amount_usd / invalid_policy / invalid_evidence_policy, 404 not_found, 503 decision_unavailable."}
        {" When VET402_RECEIPT_SIGNER_KEY is set, the body also carries receipt. POST /api/v1/receipts/verify checks it. When the variable is unset, receipt is omitted and the rest of the body stays as it is."}
      </>
    ),
    response: `{
  "subject": { "type": "resource", "id": "9a7e…", "endpoint_id": "3f1c…", "observatory_id": "521e929e-…", "canonical_url": "…", "method": "GET" },
  "role": "payer",
  "payer": null,
  "recommendation": "ALLOW",
  "reason_codes": ["l0_pass", "l1_delivered", "l2_undeclared"],
  "facts": {
    "l0": { "status": "pass", "observed_at": "…", "dialect": "v2", "fail_reason": null },
    "l1": { "n_delivered": 3, "n_settled": 3, "n_attempts": 3, "n_probe_error": 0, "p50_ms": 812, "p95_ms": 1490, "last_purchase_id": "…", "observed_at": "…", "last_attempt_at": "2026-09-04T19:02:29.789Z" },
    "l2": { "status": "undeclared", "declaration_hash": null, "response_hash": null, "diff_hash": null, "missing_keys": null, "observed_at": null },
    "availability_7d": 1, "availability_30d": 0.97, "offer_stability": "stable",
    "payees": ["eip155:8453:0x…"],
    "settlement_30d_real": 41, "settlement_30d_raw": 44, "settlement_30d_test": 3, "settlement_30d_measurement": 0,
    "unique_payers_30d_real": 9, "wash_dominated": false
  },
  "spending_halted": false,
  "not_attempted_reason": null,
  "freshness": { "l0": "…", "l1": "…", "l2": null },
  "l1_basis": { "window_days": 30, "fresh_days": 30, "n_counted": 3, "n_not_counted": 0, "n_paid_undelivered": 0, "n_paid_undelivered_since_last_delivery": 0, "latest_counted_delivered": true, "last_attempt_at": "2026-09-27T12:00:41.102Z", "last_signed_attempt_at": "2026-09-27T12:00:41.102Z", "last_delivered_at": "2026-09-27T12:00:41.102Z", "days_since_last_attempt": 1.5, "days_since_last_delivery": 1.5 },
  "verified_terms": { "purchase_id": "eip155:8453:0x…", "pay_to": "0x…", "asset": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", "amount": "10000", "decimals": 6, "network": "eip155:8453", "scheme": "exact", "protocol": "x402", "verified_at": "2026-09-27T12:00:41.102Z" },
  "verified_pay_to_by_network": [{ "network": "eip155:8453", "pay_to": "0x…", "purchase_id": "eip155:8453:0x…", "verified_at": "2026-09-27T12:00:41.102Z" }],
  "evidence": [ { "level": "L0", "url": "https://vet402.com/observatory/e/521e929e-…" }, { "level": "L1", "purchase_id": "…", "url": "https://vet402.com/api/v1/observatory/endpoints/521e929e-…/purchases" } ],
  "degraded": false,
  "policy": "allow_only",
  "caller_policy": { "applied": { "amount_usd": 1.5, "max_per_tx_usd": 1, "min_l1_deliveries": 0, "require_vet402_allow": true }, "verdict": "REFUSE", "reason_codes": ["price_above_ceiling"], "not_evaluated": ["min_subgraph_receipts"] },
  "rules_version": "…",
  "registry": { "status": "off", "tx_hash": null },
  "scoredAt": "…", "cacheExpiresAt": "…",
  "disclaimer": "…"
}`,
  },
  {
    method: "GET",
    path: "/api/v1/endpoints/:endpointId",
    note: "One Endpoint by endpoint_id (sha256 of origin + path prefix) or its observatory uuid. No key, 120/min. Existing /observatory/e/{id} links keep resolving. 400 invalid_endpoint_id, 404 not_found.",
    response: `{
  "endpoint": { "endpoint_id": "3f1c…", "resource_id": "9a7e…", "observatory_id": "521e929e-…", "canonical_url": "…", "method": "GET", "payee_id": "eip155:8453:0x…", "catalog_status": "listed", "first_seen": "…", "last_seen": "…" },
  "payees": [ { "payee_id": "eip155:8453:0x…", "endpoints": 1 } ],
  "links": { "facts": "/api/v1/observatory/endpoints/521e929e-…/facts", "payees": "/api/v1/endpoints/3f1c…/payees", "observatory": "/observatory/e/521e929e-…" },
  "disclaimer": "…"
}`,
  },
  {
    method: "GET",
    path: "/api/v1/endpoints/:endpointId/payees",
    note: "endpoint → payees[]. No key, 120/min. Every payee_id (chain:address) declared by resources under the same endpoint_id, with how many resources name each.",
    response: `{ "endpoint_id": "3f1c…", "payees": [ { "payee_id": "eip155:8453:0x…", "endpoints": 2 } ], "count": 1, "disclaimer": "…" }`,
  },
  {
    method: "GET",
    path: "/api/v1/payees/:address/endpoints",
    note: "payee → endpoints[]. No key, 120/min. :address is chain:address (EVM lowercased, Solana base58 as-is); a bare 0x address is read as Base, a bare base58 address as Solana mainnet. 400 invalid_payee_id.",
    response: `{ "payee_id": "eip155:8453:0x…", "endpoints": [ { "endpoint_id": "3f1c…", "canonical_url": "…", "method": "GET", "catalog_status": "listed", … } ], "count": 1, "disclaimer": "…" }`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/endpoints/:id/facts",
    note: "L0-L2 seller facts for one endpoint. No key, 120/min. :id is the observatory uuid or the endpoint_id. The same facts object /decision carries, without the recommendation: this route contains no score and no verdict by design (§8.3). n_probe_error counts attempts where vet402's own request was malformed, kept apart from the seller's non-delivery; settlement_30d_test is vet402's own measurement purchases, disclosed and excluded from the wash_dominated denominator. settlement_30d_measurement counts payers on the published measurement list (wash_flag measurement) and is left out of settlement_30d_real and out of that denominator. The list is at https://vet402.com/observatory/methodology#measurement-payers. facts.demand_shape describes concentration of real demand over 30 UTC days and does not change the recommendation. The ledger column l2_schema stores match, mismatch, no_declaration, or not_checked. The decision document and the facts document store conform, mismatch, undeclared, or not_checked. conform is written when the re-read L2 value (l2_reading) of the latest delivery is match. mismatch is written when that re-read value is mismatch. An older mismatch row with no recorded reason is re-read first, and a cut body reads not_checked. In the other cases the decision word is not_checked when the current declaration names output (a required key or an example property), or when the purchase row of the latest delivery recorded a declaration and its re-read value is not_checked, and undeclared when neither holds.",
    response: `{
  "subject": { "type": "resource", "id": "9a7e…", "endpoint_id": "3f1c…", "observatory_id": "521e929e-…", "canonical_url": "…", "method": "GET" },
  "facts": { "l0": {…}, "l1": {…}, "l2": {…}, "availability_7d": 1, "availability_30d": 0.97, "offer_stability": "stable", "payees": ["…"], "settlement_30d_real": 41, "settlement_30d_raw": 44, "settlement_30d_test": 3, "settlement_30d_measurement": 0, "unique_payers_30d_real": 9, "wash_dominated": false },
  "freshness": { "l0": "…", "l1": "…", "l2": null },
  "evidence": [ { "level": "L0", "url": "…" }, { "level": "L1", "purchase_id": "…", "url": "…" } ],
  "disclaimer": "…",
  "retrievedAt": "…"
}`,
  },
  {
    method: "GET",
    path: "/api/v1/census/summary?chain=eip155:8453&window=30d",
    note: "Settlement census. No key, 60/min, cached 5 minutes. settlements_raw counts every indexed x402-related settlement in the window; settlements_real excludes wash_flag self_deal / circular / test (including every wallet vet402 pays from) and measurement (payers on the published list of other measurement or inspection services, counted in wash.measurement). Both are always returned together and never merged. chain is CAIP-2 or a v1 slug (base, solana); omit for all chains. window is 7d or 30d. indexed_since reports how far back the index actually reaches, overall and per chain, so window_covered_days is never more than window_requested_days and the counts are a floor rather than a total whenever window_fully_covered is false. 400 invalid_window / invalid_chain.",
    responseHeading: "Example of the shape only",
    responseNote:
      "These counts are not a reading. Fetch the URL and cite retrievedAt from that response.",
    response: `{
  "chain": "eip155:8453", "window": "30d",
  "settlements_raw": "<count>", "settlements_real": "<count>",
  "wash": { "self_deal": "<count>", "circular": "<count>", "test": "<count>", "measurement": "<count>" },
  "attribution": { "confirmed": "<count>", "probable": "<count>", "unmatched": "<count>" },
  "unique_payers_raw": "<count>", "unique_payers_real": "<count>", "unique_payees_real": "<count>",
  "endpoints_with_real_settlement": "<count>",
  "by_source": { "l1_purchase": "<count>", "payments_api": "<count>", "chain_index": "<count>" },
  "indexed_since": {
    "all": "<YYYY-MM-DD>", "byChain": { "eip155:8453": "<YYYY-MM-DD>" },
    "all_chains_since": "<YYYY-MM-DD>",
    "window_requested_days": "<days>", "window_covered_days": "<days>", "window_fully_covered": "<boolean>",
    "note": "indexed_since.all is the oldest UTC day this index holds …"
  },
  "definition": "settlements_raw counts every indexed …",
  "disclaimer": "…",
  "retrievedAt": "<ISO-8601>"
}`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/corrections?endpoint=…&reason=…&limit=100&cursor=…",
    note: "The correction log as JSON: no key, 60/min. Every published verdict that later changed: dispute_remeasure (a seller's signed dispute triggered a re-measurement that overturned it), settlement_backfill (a settlement moved up or down the ledger on on-chain evidence), reverify (a re-verification overturned it; since 2026-09-29 also a re-probe of a published L0 fail that rested on probes recorded under the earlier rules, after.trigger=rule_change_reprobe), path_template. before / after are the published values; corrections unfavourable to vet402 are listed the same way and rows are never deleted. endpoint filters by observatory uuid; reason filters by reason; limit 1-500 rows a page. Since 2026-09-29 every row can be read: page.nextCursor, passed back as cursor, returns the next older page (null on the last page), and total counts the rows matching endpoint and reason whatever the cursor: ?reason=settlement_backfill gives the 'Ledger status changes' count on /corrections. For a purchase row, subject_id is the purchase_id column of the ledger export; settlement_path names the path a settlement_backfill row took (verified_settled, claim_refuted, seller_named_tx_promoted, vet402_index_link, late_link_withdrawn, seller_named_tx_declined, other). 400 invalid_reason / invalid_cursor.",
    response: `{
  "corrections": [ { "id": "…", "subject_type": "purchase", "subject_id": "c4d4b20f-…", "level": "l1", "before": { "status": "settle_claimed" }, "after": { "status": "settled", "blockNumber": "…" }, "reason": "settlement_backfill", "dispute_id": null, "created_at": "…", "settlement_path": "verified_settled" } ],
  "total": 312,
  "page": { "limit": 100, "returned": 100, "nextCursor": "MjAyNi0w…", "order": "created_at DESC, id DESC", "howToPage": "…" },
  "totalDefinition": "…",
  "definition": "Each row is a public verdict that changed after publication: …",
  "disclaimer": "…"
}`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/l0/export.csv",
    note: `The latest public L0 verdict per endpoint, as CSV. No key, 6/min, cached up to 15 minutes. ${EXPORT_CONCURRENCY_NOTE} One row per endpoint on record (active or not, excluding endpoints paying vet402's own addresses): the data behind the L0 counts of /api/v1/observatory/state. Columns: endpoint_id, resource_key, network, chain, network_class (mainnet | testnet | unclassified), listed, published_verdict (pass | fail | unverified | withdrawn), latest_probe_verdict, last_probed_at, latest_probe_older_than_7d. Counting published_verdict=pass gives publishedPass. Counting published_verdict=withdrawn gives withdrawnFail, a delisted fail streak left out of publishedFail. network_class=mainnet rows grouped by chain give byChain. Definitions in the x-vet402-column-notes header, retrieval time in x-vet402-retrieved-at. Since 2026-09-29.`,
    response: `endpoint_id,resource_key,network,chain,network_class,listed,published_verdict,latest_probe_verdict,last_probed_at,latest_probe_older_than_7d
521e929e-…,api.example.com/v1/x,eip155:8453,Base,mainnet,true,pass,pass,2026-09-29T10:31:02Z,false`,
  },
  {
    method: "GET",
    path: "/api/v1/sellers/export.csv",
    note: `The /sellers classification, as CSV. No key, 6/min, cached up to 15 minutes, served noindex like the page. ${EXPORT_CONCURRENCY_NOTE} One row per active Base listing (records opened for a seller's re-test request included), classified by its latest purchase row with the same function /sellers uses; counting rows by outcome gives the page's totals. Columns: host, endpoint_id, resource_key, outcome (delivered | pending | seller | vet402 | unsorted | not_bought | not_tried), fix_mode, side_label, confirmed_seller, held_reason, latest_attempted_at, latest_status, latest_network, latest_http_status_paid, purchase_id (the ledger export's purchase_id), in_ledger_export, attribution_review (under_review on seller rows, whose attribution is under review). Definitions in the x-vet402-column-notes header, retrieval time in x-vet402-retrieved-at. Since 2026-09-29.`,
    response: `host,endpoint_id,resource_key,outcome,fix_mode,side_label,confirmed_seller,held_reason,latest_attempted_at,latest_status,latest_network,latest_http_status_paid,purchase_id,in_ledger_export,attribution_review
api.example.com,521e929e-…,api.example.com/v1/x,delivered,,,,,2026-09-29T00:02:29Z,settled,eip155:8453,200,c4d4b20f-…,true,`,
  },
  {
    method: "GET",
    path: "/api/v1/judgments/:file",
    note: "Daily judgments: one JSON per active listing, built once per UTC day from the same payer decision as key-less /decision (no score, no caller_policy). Key-less, no IP cap, CDN cache until the next UTC day. Files: index.json, index-{00..ff}.json, {resource_id}.json. CC-BY-4.0. See #judgments.",
    response: `{
  "judgment_day": "2026-11-15",
  "subject": { "type": "resource", "id": "9a7e…" },
  "role": "payer",
  "recommendation": "ALLOW",
  "reason_codes": ["l0_pass", "l1_delivered"],
  "live": "https://vet402.com/api/v1/resources/9a7e…/decision?role=payer",
  "note": "Built once per UTC day from the same record as the key-less decision. Call live for the answer as of now."
}`,
  },
  {
    method: "GET",
    path: "/api/v1/delivery/results.json",
    note: "Delivery results by seller host for a fixed 30-day window ending at the most recent Monday 00:00 UTC. Key-less, 30/min. Hosts with fewer than 20 paid attempts in the window are summarized but not listed by name. Hosts with 20+ attempts and a rate under 80% are counted but not named. Page: /delivery/results.",
    response: `{
  "lead": "See which x402 seller hosts returned content when vet402 paid them, in a fixed 30-day window that updates each Monday UTC.",
  "retrieved_at": "2026-12-31T12:00:00.000Z",
  "rate_formula": "ratio-pct1-v2",
  "period_start": "2026-11-28T00:00:00.000Z",
  "period_end": "2026-12-28T00:00:00.000Z",
  "paid_attempts": 1200,
  "result_unseen": 0,
  "delivered": 950,
  "delivery_rate_pct": 79.2,
  "seller_host_count": 80,
  "hosts": [{
    "host": "api.example.com",
    "paid_attempts": 40,
    "result_unseen": 0,
    "delivered": 38,
    "delivery_rate_pct": 95.0,
    "chains": ["eip155:8453"],
    "record_url": "https://vet402.com/sellers/api.example.com"
  }],
  "hosts_below_threshold": { "host_count": 12, "paid_attempts": 90, "delivered": 70 },
  "named_min_rate_pct": 80,
  "hosts_below_named_rate": { "host_count": 3, "paid_attempts": 110, "delivered": 12 },
  "hosts_not_named_reason": "vet402 is checking whether its own request caused the low rate.",
  "below_threshold_note": "Hosts with fewer than 20 paid purchase attempts in the window are not listed in the table.",
  "license": "CC-BY-4.0",
  "license_url": "https://creativecommons.org/licenses/by/4.0/",
  "cite": "vet402, https://vet402.com/delivery/results"
}`,
  },
  {
    method: "GET",
    path: "/api/v1/delivery/sellers.json",
    note: "Delivery feed: one row per URL, method and chain vet402 paid on in the last 30 days (default). Optional window_days=90 returns the latest delivered purchase per URL, method and paid chain in 90 days. Older purchases say less about the present. GET /api/v1/check returns the current record for one URL. Key-less, 30/min, process cache 300 seconds. CC-BY-4.0. Filters: network, min_delivered (0 to 100000, rejected when window_days is 90), listed_in (bazaar | circle | mpp | operator), cursor, window_days (30 or 90). See /docs/mcp#feed.",
    response: `{
  "as_of": "2026-10-28T12:00:00Z",
  "window_days": 30,
  "method_url": "https://vet402.com/observatory/methodology",
  "license": "CC-BY-4.0",
  "license_url": "https://creativecommons.org/licenses/by/4.0/",
  "rate_formula": "v1.1-wilson95",
  "row_count": 1,
  "total_rows": 1,
  "next_cursor": null,
  "rows": [{
    "url": "https://api.example.com/v1/data",
    "method": "GET",
    "network": "eip155:8453",
    "price_usd": 0.007,
    "listed_in": "bazaar",
    "bazaar_payers_30d": 12,
    "paid_attempts_30d": 3,
    "delivered_30d": 2,
    "settled_not_delivered_30d": 0,
    "last_attempt_at_30d": "2026-10-27T00:00:00Z",
    "last_delivered_at": "2026-10-26T00:00:00Z",
    "last_delivered_at_30d": "2026-10-26T00:00:00Z",
    "last_delivered_network_30d": "eip155:8453",
    "last_delivered_pay_to_30d": "0x0000000000000000000000000000000000000001",
    "last_delivered_tx_30d": "0x0000000000000000000000000000000000000000000000000000000000000001",
    "delivery_rate_lower_bps_30d": 3423,
    "delivery_rate_band_30d": "insufficient",
    "record_url": "https://vet402.com/observatory/e/00000000-0000-0000-0000-000000000001"
  }]
}`,
  },
  {
    method: "GET",
    path: "/api/v1/policy/pay-permissions.yml",
    note: "Delivery-derived pay allowlist as YAML (draft). Key-less, 30/min, process cache 300 s. Same snapshot as sellers.json. Rows with no delivery in the window are left out. Filters: network, min_delivered, max_amount_usd. Spec: /docs/pay-permissions-policy.md.",
    response: `# vet402 delivery-derived pay permissions (draft)
spec: pay-permissions
allow_any_asset: false
allow:
  - host: api.example.com
    pay_to: "0x0000000000000000000000000000000000000001"
    network: eip155:8453
    max_amount: "1000000"
    record_url: https://vet402.com/observatory/e/00000000-0000-0000-0000-000000000001`,
  },
  {
    method: "GET",
    path: "/api/v1/policy/intent.json",
    note: "Same allowlist as pay-permissions.yml in JSON for intent review UIs (draft). Key-less, 30/min, CDN cache 300 s. Signed JSON when VET402_RESPONSE_SIGNING_KEY is set.",
    response: `{
  "spec": "vet402-intent-policy",
  "spec_version": "draft-vet402-1",
  "allow_count": 1,
  "intent_review": {
    "naturalLanguage": "draft: Allow x402 payments to hosts and pay_to addresses where vet402 recorded delivery in the published window.",
    "currency": "USDC",
    "category": "x402-delivery-allowlist",
    "hostAllowlist": ["api.example.com"]
  },
  "allow": [{
    "host": "api.example.com",
    "pay_to": "0x0000000000000000000000000000000000000001",
    "network": "eip155:8453",
    "max_amount": "1000000",
    "record_url": "https://vet402.com/observatory/e/00000000-0000-0000-0000-000000000001"
  }]
}`,
  },
  {
    method: "GET",
    path: "/api/v1/delivery/by-resource?url=",
    note: "Bazaar delivery field for one resource URL (canonicalUrl rules). Key-less, 30/min. Values match one row from the same snapshot as sellers.json. `delivery` is null when no feed row matches. Optional `method` and `network` (CAIP-2 or slug; strict chain match, no fallback). Spec: /docs/bazaar-delivery-field.md.",
    response: `{
  "url": "https://api.example.com/v1/data",
  "delivery": {
    "paidAttempts30d": 3,
    "delivered30d": 2,
    "settledNotDelivered30d": 0,
    "deliveryRateLowerBps30d": 3423,
    "deliveryRateBand30d": "insufficient",
    "lastAttemptAt30d": "2026-11-20T00:00:00.000Z",
    "lastDeliveredAt30d": "2026-11-19T00:00:00.000Z",
    "recordUrl": "https://vet402.com/observatory/e/00000000-0000-0000-0000-000000000001",
    "network": "eip155:8453"
  },
  "rules_version": "2026-11-13.1",
  "rate_formula": "v1.1-wilson95",
  "window_days": 30,
  "as_of": "2026-11-25T00:00:00.000Z"
}`,
  },
  {
    method: "POST",
    path: "/api/v1/delivery/annotate",
    note: "Add `delivery` to up to 100 Bazaar discovery items per request. Key-less, 30/min. Body limit 2 MiB. Same counts as by-resource for each item `resource` URL, or `url` when the item has no `resource`.",
    request: `{ "items": [{ "resource": "https://api.example.com/v1/data", "extensions": { "bazaar": { "info": { "input": { "method": "GET" } } } } }] }`,
    response: `{
  "items": [{
    "resource": "https://api.example.com/v1/data",
    "delivery": null
  }],
  "rules_version": "2026-11-13.1",
  "rate_formula": "v1.1-wilson95",
  "window_days": 30,
  "as_of": "2026-11-25T00:00:00.000Z"
}`,
  },
  // 2026-10-24: paths: にある公開窓口で、上のカードに path が無かったもの。
  // /api/v1/guarantee/quote は paths に無い（休眠中の金融商品）。ここにも載せない。
  {
    method: "POST",
    path: "/api/v1/events/:trustEventId/outcome",
    note: "Report a result label for a past score verdict this key requested. outcomeType is confirmed_fraud, confirmed_legitimate, chargeback_dispute, or other. Repeating the same outcomeType for the same event returns the existing row. A trustEventId this key does not own answers 404, the same answer as an unknown id. Bearer key.",
    request: `{ "outcomeType": "confirmed_legitimate" }`,
    response: `HTTP 201 when the label is new. HTTP 200 when this key already reported that outcomeType for this event.`,
  },
  {
    method: "DELETE",
    path: "/api/v1/webhooks/:id",
    note: "Remove a webhook endpoint this key owns. An id this key does not own answers 404. Bearer key.",
    response: `HTTP 200`,
  },
  {
    method: "DELETE",
    path: "/api/v1/watchlist/:id",
    note: "Remove a watch this key owns. An id this key does not own answers 404. Bearer key.",
    response: `{ "ok": true }`,
  },
  {
    method: "POST",
    path: "/api/v1/demo/verify",
    note: "One live L0 probe of a catalog-listed endpoint, for /playground. The probe is not written into the public register. level l1 asks for one real purchase and runs when DEMO_L1_ENABLED and the Observatory L1 flag are both on. While the runtime spending halt is engaged, level l1 answers 503 spending_halted and signs nothing. Key-less. 5 requests per minute per IP.",
    request: `{ "endpointId": "<uuid>", "level": "l0" }`,
    response: `HTTP 200 with the live measurement.`,
  },
  {
    method: "GET",
    path: "/api/frame/endpoint/:id",
    note: "Farcaster Frame HTML for one endpoint receipt record. An unknown id answers 404. Key-less.",
    response: `text/html`,
  },
  {
    method: "POST",
    path: "/api/v1/observatory/contributions",
    note: "Submit an externally observed L0 result. Intake answers 403 unless an operator flag is on. A stored row is not folded into a published verdict. Key-less. 10 requests per minute per IP.",
    request: `{ "endpointId": "<uuid>", "verdict": "pass", "address": "0x…", "signature": "0x…", "issued": "<RFC3339>" }`,
    response: `HTTP 201 when stored. HTTP 403 when intake is off.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/export.csv",
    note: `Paid-attempt ledger as CSV. days is an integer from 1 to 366; without it the window is the last 90 days. The ledger starts at 2026-08-14T09:54:31Z, so from 2026-11-12T09:54:31Z the default window no longer reaches its first rows; ask for days=366 to read the whole ledger. A non-canonical days value answers 308 to the canonical query. Another query parameter, or days given twice, answers 400 invalid_query. Output stops at 50000 rows and sets x-vet402-truncated. A cell whose text starts with =, +, -, @, a tab, or a carriage return is written with a leading apostrophe. Key-less. 6 requests per minute per IP. ${EXPORT_CONCURRENCY_NOTE} Columns in order: attempted_at, resource_key, network, status, amount_units, spent_units, tx_hash, http_status_paid, latency_ms, l2_schema, held_reason, request_body, request_body_sha256, settlement_source, request_query, request_query_sha256, confirmed_units, purchase_id, l2_reading. auth_nonce is recorded on vet402's own signed purchase rows and is absent from this export; @vet402/sdk's payment nonce is not ingested or stored.`,
    response: `attempted_at,resource_key,network,status,amount_units,spent_units,tx_hash,...`,
  },
  {
    method: "GET",
    path: "/api/v1/evidence/:purchaseId",
    note: "Signed evidence pack for one vet402 L1 purchase. Default body is vet402.evidence-pack/0.1: the export.csv columns of that row (including response_sha256 and response_bytes), pay_to, judgment (purchase_stage, side_bucket, reason_codes), rules_version, monthly freeze reference, and links to the record page. format=kleros returns a draft ERC-1497 evidence object (name, description, fileURI, fileTypeExtension) for Kleros. format=erc8183 returns a draft ERC-8183 Agentic Commerce attachment (workEvidenceUri). Vet402-Signature when the signing key is set. Does not return the stored 402 challenge, the signed payment payload or auth_nonce. 404 when the purchase is absent or excluded from the public ledger. Key-less. 60/min per IP. Spec: docs/evidence-pack.md",
    response: `{ "schema": "vet402.evidence-pack/0.1", "purchase_id": "…", "rules_version": "…", "ledger": { "attempted_at": "…", "response_sha256": "…" }, "judgment": { "purchase_stage": "not_delivered", "side_bucket": "seller" }, "monthly_freeze": { "month": "2026-10", "status": "frozen" } }`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/erc8004/feedback/:purchase_id",
    note: "Off-chain ERC-8004 feedback for one vet402 purchase whose payTo matched a registered agent. Carries proofOfPayment (the same tx_hash as export.csv), the delivery result, and a flag that a 4xx after payment is not counted against the seller. Format follows ars-evidence/0.1. 404 when the purchase has no matched agent.",
    response: `{ "schema": "ars-evidence/0.1", "agentId": "eip155:8453:94639", "proofOfPayment": { "txHash": "0x…", "chain": "eip155:8453" }, "result": { "status": "settled", "delivered": true }, "sha256": "…" }`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/erc8004/weekly/:agentId",
    note: "Weekly rollup for one matched agent: method, window, counts, and the delivered rate over settled purchases with 4xx-after-payment rows left out, plus the tx list. week=YYYY-Www (UTC Monday to Sunday). This is the document vet402 points to as feedbackURI when it writes ERC-8004 feedback.",
    response: `{ "agentId": "94639", "week": "2026-W46", "settled": 0, "delivered": 0, "inconclusive": 0, "deliveredRate": null, "txs": [] }`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/delivery.csv",
    note: `One row per settled purchase, with the three delivery values and the raw fields beside them. days follows the same rules as the ledger export (1 to 366, default 90, canonical 308, invalid_query and invalid_days otherwise). Key-less. 6 requests per minute per IP. ${EXPORT_CONCURRENCY_NOTE} Columns in order: ${DELIVERY_CSV_COLUMNS.join(", ")}. ${DELIVERY_VALUE_DEFINITIONS.delivered} ${DELIVERY_VALUE_DEFINITIONS.no_body_observed} ${DELIVERY_VALUE_DEFINITIONS.not_established} ${DELIVERY_CSV_BODY_BYTES_NOTE} ${DELIVERY_CSV_WHOSE_PURCHASES} ${DELIVERY_CSV_HEADER_NOTES["x-vet402-buyer"]} ${DELIVERY_CSV_HEADER_NOTES["x-vet402-as-of"]} ${DELIVERY_CSV_HEADER_NOTES["x-vet402-generated-at"]} Definitions: https://vet402.com/observatory/methodology#delivery-values`,
    response: `${DELIVERY_CSV_COLUMNS.join(",")}\n521e929e-…,2026-09-29T00:02:29Z,1200,2026-09-29T00:02:30.200Z,api.example.com/v1/x,eip155:8453,delivered,,200,5120,true,,0x…,vet402,0x…`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/delivery-feed",
    note: `Settled purchases in the rolling ${366}-day window as JSON pages. Same columns and delivery rules as delivery.csv. Query after (opaque cursor on attempted_at microseconds and purchase_id), limit 1 to 1000 default 500, delivery as a comma list of delivered, no_body_observed, or not_established. Unknown query parameters are 400 invalid_query with did_you_mean for common pagination names (cursor, page_token, starting_after and next point to after, page_size and per_page point to limit). Key-less. 30 requests per minute per IP, counted apart from delivery.csv. The JSON pages run apart from the one-at-a-time CSV exports. definitions in the body matches delivery.csv column notes. Methodology: https://vet402.com/observatory/methodology#delivery-values`,
    response: `{ "items": [{ "purchase_id": "…", "attempted_at": "2026-09-29T00:02:29Z", "delivery": "delivered", "buyer": "vet402" }], "next": "…", "next_url": "https://vet402.com/api/v1/observatory/delivery-feed?after=…&limit=500", "retrievedAt": "2026-11-30T00:00:00.000Z", "definitions": "…", "license": "CC-BY-4.0" }`,
  },
  {
    method: "GET",
    path: "/api/v1/graph/payto/:address",
    note: "Endpoints one payTo wallet receives on, and other payTo values receiving on the same hosts. Adjacency facts. Bearer key. 1 unit.",
    response: `HTTP 200. Graph with definition in the body.`,
  },
  {
    method: "GET",
    path: "/api/v1/commitments",
    note: "The commitments listed on /commitments as one JSON document, and its fingerprint: sha256 of the RFC 8785 (JCS) bytes. The Base anchor carries the fingerprint after the ledger root. firstAnchor is the first anchor transaction found with it. history lists the fingerprints published so far, oldest first. format=canonical serves the exact bytes that are hashed. No key needed. 30 requests per minute per IP.",
    response: `HTTP 200. hash, canonicalJson, firstAnchor, history and the steps to check the fingerprint yourself.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/anchors",
    note: "One hash root per UTC day over that day's L1 rows. An older root describes the ledger as it stood when the root was computed. A missed day stays without a root and is listed in missingHeadDays as no_head_for_day. dayVerification checks the newest day that a later day links to, from the day file, the published root and the next day's prevRoot. Query days from 1 to 366, default 30, or from=YYYY-MM-DD for the days from that day on (up to 3660 rows; the verification CLI asks from=2026-12-07). No key needed. 30 requests per minute per IP.",
    response: `HTTP 200 while the newest root is one or two days old. HTTP 503 anchors_head_stale with the same body when it is older. Anchors newest day first, with the recompute recipe.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/anchors/day",
    note: "The canonical JSON of one sealed day, byte for byte, as stored when the day was sealed. sha256 of the previous root, a newline and this body equals that day's root in /anchors and the prevRoot of the next sealed day. view=current serves the rows as they are now. A day with no sealed root answers 404 no_head_for_day. 10 requests per minute per IP. CC-BY-4.0.",
    response: `HTTP 200. The day JSON. x-vet402-day-root, x-vet402-prev-root, x-vet402-chain-root and x-vet402-day-verification headers.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/anchors/signature",
    note: "The ML-DSA-65 (FIPS 204) signature over one sealed UTC day. message is the signed text: day, root_hash, prev_root, merkle_root and leaf_count of that day's receipts, and whether the sealed bytes carry the merkle root line. signature is base64url. The public key is in /.well-known/vet402-daily-record-keys.json. A day without a signature answers 404 not_signed. day is required. 30 requests per minute per IP.",
    response: `{ "day": "2026-12-28", "message": "{…}", "alg": "ML-DSA-65", "kid": "…", "signature": "…", "signed_at": "…", "public_key_url": "https://vet402.com/.well-known/vet402-daily-record-keys.json" }`,
  },
  {
    method: "GET",
    path: "/.well-known/vet402-daily-record-keys.json",
    note: "The ML-DSA-65 public keys for the signatures at /api/v1/observatory/anchors/signature. kid is the first 16 hex characters of sha256 over the raw public key. Purchase receipts use the Ed25519 keys in /.well-known/vet402-keys.json. keys is empty while no key is set.",
    response: `{ "keys": [ { "alg": "ML-DSA-65", "kid": "…", "public_key": "…", "valid_from": null, "valid_until": null } ] }`,
  },
  {
    method: "POST",
    path: "/api/v1/observatory/anchors/tx",
    note: "Register a Base mainnet self-transaction that etched a sealed day root (vet402-anchor:v1 calldata). Bearer ANCHOR_POST_SECRET. Verifies receipt, self-send, signer and calldata on RPC before UPDATE. Closed when ANCHOR_POST_SECRET is unset.",
    response: `HTTP 200 { ok, day, txHash, chainId: 8453 }. 409 anchor_tx_already_set. 422 when RPC verification fails.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/blind/salts",
    note: "After blind_until passes, blind_salt for each blind purchase attempted on that UTC day, with payer, tx_hash and blind_commitment. Query day=YYYY-MM-DD required. blind_salt is omitted while blind_until is still in the future. 30 requests per minute per IP. CC-BY-4.0. Verification steps: docs/observatory-blind-verification.md in the repository.",
    response: `HTTP 200. { "day": "YYYY-MM-DD", "items": [{ "purchase_id", "payer", "tx_hash", "blind_salt", "blind_commitment" }] }`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/nearai",
    note: "Latest NEAR AI Cloud TEE attestation re-verification: Gateway TLS binding, Intel TDX TCB status, and NVIDIA NRAS GPU results per private TEE model. Independent from the L1 purchase ledger. Before the first daily run (09:00 UTC), HTTP 200 with status no_run_yet. Out-of-date TCB with valid cryptography is advisory. PCCS or NRAS outages are unverified. No API key. 30 requests per minute per IP. CC-BY-4.0.",
    response: `{ "schemaVersion": 1, … } or { "status": "no_run_yet", "next_run_utc": "…", "models": [] }`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/nearai/anchors",
    note: "Metadata for the independent NEAR AI TEE day-root hash chain (nearai_day_roots, not mixed with L1 ledger_anchors). Day payloads at /nearai/anchors/day. No API key. 30/min.",
    response: `{ "chain": "nearai_tee", "dayEndpoint": "/api/v1/observatory/nearai/anchors/day" }`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/nearai/anchors/day",
    note: "Canonical JSON for one sealed NEAR AI TEE UTC day. Query day=YYYY-MM-DD. No API key. 30/min.",
    response: `HTTP 200. day, payload, rootHash, prevRoot, sealed.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/ledger-corrections",
    note: "Ledger corrections. Rows are added and not rewritten. Each row is self or third_party. A third_party row carries signerAddress, signature and signedMessage. signatureValid is checked again on each read, so anyone can repeat the check with no key. POST adds a row with a bearer token (self) or a signature from an allowed address (third_party). A row that cites citedRowId gets priorRowSha256, the SHA-256 of that row in the day file with view=current, read from the ledger. Filing a correction leaves the cited row as it is. CC-BY-4.0.",
    response: `HTTP 200. corrections, counts by kind, license and cite.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/purchases-by-day",
    note: "Vet402 paid purchase counts per UTC calendar day and payment chain. attempts, settled and delivered use the same rules as l1.attempts, l1.settled and l1.delivered on GET /api/v1/observatory/state. Optional days is 1 through 90 (default 30). Optional network uses the same parsing as GET /api/v1/check. Missing days in the window are zero-filled. No API key. 30 requests per minute per IP. Edge cache up to 10 minutes.",
    response: `HTTP 200. retrievedAt, days, definition, networks[{ network, label, daily[], totals, daysWithSettled }].`,
  },
  {
    method: "GET",
    path: "/api/v1/track-record",
    note: "How often content came back when vet402 sent a payment in the last 60 days, by the result of its previous payment at the same URL, HTTP method and payment chain (content came back, no content, or no earlier payment). Payments with no settled payment found on chain are counted. contentCameBack includes answers with content where vet402 could not confirm the payment, so it can be higher than l1.delivered on GET /api/v1/observatory/state. A share over fewer than 30 is null. misses lists the pairs of judged purchases where one was delivered and the other was not. A pair does not say whose side the failure was on. Quote answer together with scope. No API key. 30 requests per minute per IP. CC-BY-4.0.",
    response: `HTTP 200. answer, scope, retrievedAt, windowDays, since, afterContentCameBack, afterNoContent, noPreviousPayment, leftOut, misses { deliveredThenNot, notDeliveredThenDelivered }, limits, license and cite. HTTP 503 observatory_unavailable when the records cannot be read, with no numbers.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/traceable-by-chain",
    note: "For each of ten chains (Base, Solana, Tempo, XRPL, Celo, Arc, Stellar, BNB Chain, Arbitrum One and Avalanche C-Chain), the latest settled purchase in the same fields as the home page example, with its tx and a public explorer link. nonce_bound and amount_payee_only are separate lists, and each row names its settledTier. A Circle Gateway row inside a shared batch transaction is not listed. A chain with no such purchase is named in chainsWithoutExample. No API key. 30 requests per minute per IP. CC-BY-4.0.",
    response: `HTTP 200. chains, lists.nonce_bound, lists.amount_payee_only, chainsWithoutExample, home, moreThanHomeAlone, license and cite.`,
  },
  {
    method: "GET",
    path: "/api/v1/rwa/facts/:address",
    note: "Stock Token track record of one address on Robinhood Chain (eip155:4663), rebuilt from public chain data. The response field scope states what was scanned. Key-less.",
    response: `HTTP 200. Facts JSON. scope states the scan. gaps names what was not scanned.`,
  },
  rwaUsdgLaneOpen()
    ? {
        method: "GET",
        path: "/api/v1/rwa/paid/facts/:address",
        note:
          "The same JSON as GET /api/v1/rwa/facts/:address, paid per call over x402 v2 in USDG on Robinhood Chain (eip155:4663). Without a PAYMENT-SIGNATURE header the answer is 402. Asset 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168, amount 10000 base units (0.01 USDG), payTo 0x6777E11fB0A7917b8110B7dab9188AA3F6D23986, facilitator Dexter. Key-less aside from that payment header. If the answer did not arrive, send the same signature again: it is settled at most once and returns the record, until 24 hours after the signature expires and up to 10 times for each caller IP." +
          " " +
          rwaUsdgClientNote() +
          " " +
          EOA_ONLY_NOTE,
        request: `${rwaUsdgApproveSnippet()}\n\n${rwaUsdgClientSnippet()}`,
        response: `HTTP 200 with the facts JSON after a valid payment. HTTP 402 with PAYMENT-REQUIRED when the header is absent.`,
      }
    : {
        method: "GET",
        path: "/api/v1/rwa/paid/facts/:address",
        note:
          "The same JSON as GET /api/v1/rwa/facts/:address on Robinhood Chain. The USDG payment lane has been closed since 2026-12-26. Each request answers HTTP 503 with payment_lane_closed, charged false, pay_instead pointing at GET /api/v1/rwa/paid/base/facts/:address with chain=4663, and a detail sentence. No 402 and no PAYMENT-REQUIRED. Key-less. " +
          rwaUsdgLaneClosedNote(),
        response:
          "HTTP 503 payment_lane_closed with charged false and pay_instead (Base USDC lane for the same address). HTTP 400 invalid_address unchanged.",
      },
  {
    method: "GET",
    path: "/api/v1/rwa/paid/base/facts/:address",
    note: "The same Robinhood Chain facts JSON as GET /api/v1/rwa/facts/:address with query chain=4663, settled in USDC on Base (eip155:8453) via the Coinbase CDP x402 facilitator. EIP-3009 asset 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913, amount 10000 (0.01 USDC), payTo 0x6777E11fB0A7917b8110B7dab9188AA3F6D23986. The 402 includes extensions.bazaar for CDP discovery. If the answer did not arrive, send the same signature again: it is settled at most once and returns the record, until 24 hours after the signature expires and up to 10 times for each caller IP." + " " + EOA_ONLY_NOTE,
    response: `HTTP 200 with the facts JSON after verify and settle. HTTP 402 with PAYMENT-REQUIRED when the header is absent. HTTP 503 facilitator_unconfigured when CDP credentials are missing.`,
  },
  {
    method: "POST",
    path: "/api/v1/observatory/endpoints/:id/subscribe",
    note: "Leave an email on one endpoint record. kind notify starts pending until POST /api/v1/observatory/subscriptions/confirm. Opening the confirm link changes nothing by itself. kind dispute records an objection (reason, 20 to 2000 characters) and forwards it to support. website is a honeypot and is left empty. Key-less. 5 requests per hour per IP.",
    request: `{ "email": "person@example.com", "kind": "notify", "website": "" }`,
    response: `{ "ok": true, "receipt": "<8 chars>", "kind": "notify", "verdictAtSubmission": "pass", "note": "…" }`,
  },
  {
    method: "POST",
    path: "/api/v1/observatory/subscriptions/confirm",
    note: "Confirm a pending change-notice subscription. The button on /observatory/confirm POSTs the token. Opening the email link does not confirm. The token is single-use and valid for 72 hours from the confirmation email. Key-less. 30 requests per hour per IP.",
    request: `{ "token": "<token>" }`,
    response: `{ "ok": true, "status": "confirmed" }`,
  },
  {
    method: "POST",
    path: "/api/v1/observatory/subscriptions/unsubscribe",
    note: "Stop change-notice email for one subscription. The page POSTs JSON with id and token. A mail client can POST List-Unsubscribe=One-Click with id and t in the query (RFC 8058). There is no GET. Key-less. 30 requests per hour per IP.",
    request: `{ "id": "<uuid>", "token": "<token>" }`,
    response: `{ "ok": true, "status": "unsubscribed" }`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/backtest",
    note: "vet402 signed purchase attempts, split into avoided (signalled attempts that did not settle) and forgone (signalled attempts that settled). Both figures are in the body with definition. Key-less. 12 requests per minute per IP. Cached 1 hour.",
    response: `HTTP 200. attemptsTotal, avoided, forgone, and definition.`,
  },
  {
    method: "POST",
    path: "/api/v1/observatory/disputes",
    note: "File a dispute for one endpoint. The payTo key signs an EIP-191 message over endpointId, subject (l0, l1, or listing), reason, address, and issued. issued is within 10 minutes of server time. Acceptance runs one L0 re-measurement under the publication gate. Key-less. 5 requests per minute per IP.",
    request: `{ "endpointId": "<uuid>", "subject": "l0", "reason": "…", "address": "0x…", "signature": "0x…", "issued": "<RFC3339>" }`,
    response: `HTTP 201 when accepted. HTTP 403 when the signer is not the endpoint payTo.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/disputes?tradeId=0x…",
    note: "Draft. Public JSON for one x402 auth-capture trade on Base Sepolia. tradeId is the payment info hash (0x plus 64 hex). purchaseId is rejected. vet402 lists each side's signed claim and chain facts at a fixed block on each GET. vet402 does not assign blame. The response lists the signer wallet of each claim and the payer, receiver, and operator read from the authorize call. No response bodies or headers. Key-less. Rate limited per IP.",
    response: `HTTP 200 with tradeId, draft, recordKind claims_and_chain_facts, claims (current and history per side), chainFacts, anchor, and note. HTTP 404 when no claim exists.`,
  },
  {
    method: "POST",
    path: "/api/v1/observatory/disputes/trade",
    note: "Draft. Submit or view one payer or seller claim. action submit signs the vet402 trade claim v1 text with EIP-191. Base Sepolia testnet. Submit validates the authorize tx on chain and accepts a signature from paymentInfo.payer or paymentInfo.receiver and refuses other wallets. Optional sellerReceipt on the payer claim. action view returns the current claim commitment and body hash for a verified party. Key-less. Rate limited per IP.",
    request: `{ "action": "submit", "side": "seller", "tradeId": "0x…", "chain": "eip155:84532", "paymentTx": "0x…", "paymentSeen": "yes|no", "delivery": "none|delivered", "deliveredBodySha256": "<64hex|none>", "signature": "0x…", "issued": "<RFC3339>" }`,
    response: `HTTP 201 on accept. HTTP 400 invalid_seller_receipt when the delivery receipt fails checks. HTTP 422 not_a_party when the tx fails validation, or payment_tx_not_found when the payment tx is missing on chain. HTTP 429 write_limit_reached. HTTP 409 already_recorded or stale_claim on history rules.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/disputes/day?day=YYYY-MM-DD",
    note: "Draft. One UTC day of E6 trade dispute commitments and the chained root hash. Key-less. Rate limited per IP.",
    response: `HTTP 200 with day, payload, rootHash, prevRoot, and sealed.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/live",
    note: "Server-sent events for new L0 probes and L1 purchases. The stream closes after about 55 seconds and a client reconnects with Last-Event-ID. Key-less. 10 connections per minute per IP.",
    response: `text/event-stream. Event names are probe and purchase.`,
  },
  {
    method: "POST",
    path: "/api/v1/observatory/requests",
    note: "Queue one listed endpoint for the next L0 run, which reads the 402 and buys nothing. Repeated requests for one endpoint stay one row. Key-less. 5 requests per minute per IP.",
    request: `{ "endpointId": "<uuid>" }`,
    response: `HTTP 201 when queued. HTTP 200 when that endpoint was already queued.`,
  },
  {
    method: "GET",
    path: "/api/v1/payees/:address/history-flags",
    note: "History predicates for one payTo wallet, with counts and definition in the body. Bearer key. 1 unit.",
    response: `HTTP 200. Flags, counts, and definition.`,
  },
  {
    method: "GET",
    path: "/api/v1/payees/:address/verdict-fast",
    note: "Deprecated. Returns a cached verdict for a payTo wallet, or cache_cold when the cache has no confident verdict. This route does not compute a fresh score. Bearer key. 1 unit.",
    response: `HTTP 200. Branch on hit or cache_cold. The body carries deprecated and deprecation.`,
  },
  {
    method: "POST",
    path: "/api/v1/waitlist",
    note: "Store an email and an interest of premium_data, design_partner, other, seller_plan, risk_data, seller_retest, or seller_watch. An optional host is a listing hostname of at most 253 characters, stored at the start of note. seller_retest and seller_watch require host. This route sends no mail and takes no payment. Key-less. 5 requests per minute per IP.",
    request: `{ "email": "person@example.com", "interest": "premium_data" }`,
    response: `HTTP 201 when recorded.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/decisions",
    note: "Pay-or-refuse decisions recorded by the scheduled L1 run. Refusals before signing and outcomes after paying are both included. budget_denied, halted, request_error, in_flight, and payer_unfunded are left out. Query days from 1 to 366, default 30. Key-less. 30 requests per minute per IP. Cached 15 minutes.",
    response: `HTTP 200. Decision rows newest first, with totals and the cumulative backtest.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/concentration",
    note: "Receiving-structure aggregates over the active catalog, with denominators. No host or payTo is named. Key-less. 12 requests per minute per IP. Cached 1 hour.",
    response: `HTTP 200. Aggregates with definition in the body.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/delivery-by-protocol",
    note:
      "Settled and delivered purchase counts and delivery rates for vet402's own ledger, grouped by payment protocol (x402 v1, x402 v2, MPP, unknown), for the last 30 days and all time, plus listing counts from the latest L0 probe dialect per catalog endpoint. A purchase on a Tempo network is MPP, other purchases take the dialect of the listing's latest L0 probe at or before the purchase, or the first one after it when none is kept from before. deliveryRate is null below 20 settled in a bucket. Key-less. 12 requests per minute per IP. Cached up to 3 hours.",
    response: `HTTP 200. retrievedAt, definition, minSample, windows.last30d, windows.allTime, license, cite.`,
  },
  {
    method: "GET",
    path: "/api/v1/v4/delivery-hit-rate-yardstick",
    note: "Pre-registered delivery hit rate yardstick: minSample, ledger train or eval dates, fixedAt. Not Gate2 PMF counts. Key-less. 60 requests per minute per IP.",
    response: `HTTP 200. fixedAt, minSample, timeSplit, license, cite.`,
  },
  {
    method: "GET",
    path: "/api/v1/v4/named-buyer-delivery-forecast?snapshotDate=YYYY-MM-DD&resourceKey=…",
    note: (
      <>
        F4 v1 dated delivery forecast (<span lang="ja">名乗る買い手の場合</span>). Training rows come from Stellar
        roots day snapshots on or before snapshotDate. Key-less. 60 requests per minute per IP.
      </>
    ),
    response: `HTTP 200. snapshotDate, resourceKey, text, trainCount, deliveryRate.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/history",
    note: "L0 and L1 aggregates per UTC day and CAIP-2 chain, oldest day first. l1Attempts uses the paid-attempt denominator of /api/v1/observatory/state. Query days from 1 to 366, default 30. Key-less. 30 requests per minute per IP.",
    response: `HTTP 200. days, coverageFrom, rolledUpThrough, lastRollupAt, recomputeWindowDays.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/changes",
    note: "Catalog listing, settle-drop, and public L0 word changes already shown on endpoint record pages, as JSON. Query since (change id), host (seller host), limit 1-100 (default 50). Key-less. 30 requests per minute per IP.",
    response: `HTTP 200. changes: [{ changeId, type, sellerHost, endpointId, resourceKey, before, after, detectedOn, publishedAt, recordUrl, changesUrl }]`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/state",
    note: "Aggregate L0 and L1 measurements, from the same readers as /observatory/state. On each byChain row, chain stays the join key. label is the public chain name and network is the CAIP-2 id. withdrawnFail counts catalog-delisted endpoints whose newest probes would publish as fail, and those endpoints are left out of publishedFail. Key-less. 30 requests per minute per IP.",
    response: `HTTP 200. publishedPass, publishedFail, withdrawnFail, publishedUnverified, and l1.byChain with chain, label, and network.`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/watch?wallet=0x…",
    note: "Preview the message this key has signed by the receiving wallet, plus the catalog endpoints paying that wallet. Fetch this message and sign it. Do not build the message locally. Bearer key.",
    response: `{ "message": "…", "endpointsPayingThisWallet": [] }`,
  },
  {
    method: "POST",
    path: "/api/v1/observatory/watch",
    note: "Register for endpoint.delisted events on a payee wallet this key has claimed. The body carries the wallet and the EIP-191 signature from the GET preview. Up to 20 wallets per key. Bearer key.",
    request: `{ "wallet": "0x…", "signature": "0x…" }`,
    response: `{ "ok": true, "wallet": "0x…" }`,
  },
  {
    method: "DELETE",
    path: "/api/v1/observatory/watch",
    note: "Remove this key's observatory watch on a wallet. Bearer key.",
    request: `{ "wallet": "0x…" }`,
    response: `{ "ok": true }`,
  },
  {
    method: "GET",
    path: "/api/v1/observatory/endpoints/:id/purchases",
    note: "L1 receipt series for one endpoint: attemptCount, settledCount, and the tx hash on a settled row. The record page reads the same series. Key-less. 30 requests per minute per IP. Cached 10 minutes.",
    response: `HTTP 200. endpointId, resourceKey, attemptCount, settledCount, and the purchase rows.`,
  },
  {
    method: "GET",
    path: "/api/v1/accuracy",
    note: "The public accuracy ledger as JSON over a rolling 90-day window. Aggregate counts, with no wallet addresses and no agent ids. Key-less.",
    response: `HTTP 200. AccuracyReport, including l0, slo, and coverageWeekly.`,
  },
  {
    method: "GET",
    path: "/api/demo/score",
    note: "Scores one agent chosen server-side, so a caller can see a computed verdict with no key. The request does not choose the agent. When a verdict cannot be computed the body says live false. 10 requests per minute per IP.",
    response: `HTTP 200. Branch on live. A cached value names cacheExpiresAt.`,
  },
  {
    method: "GET",
    path: "/api/badge/:address",
    note: "SVG badge stating whether a signed payee claim exists. The badge carries no score. A .svg suffix on the address is accepted. Key-less. 60 requests per minute per IP.",
    response: `image/svg+xml`,
  },
  {
    method: "GET",
    path: "/api/badge/agent/:agentId",
    note: "SVG badge for an ERC-8004 agent. A claim exists or it does not, and the badge carries no score. A .svg suffix on the agent id is accepted. Key-less. 60 requests per minute per IP.",
    response: `image/svg+xml`,
  },
  {
    method: "GET",
    path: "/api/badge/listing",
    note: "Receipt badge for one x402 listing URL, for catalogs that hold URLs, not vet402 ids. Query url (required), method, network (base, celo, arc or a CAIP-2 id. The Base listing comes first when omitted) and to=record. Answers 302 to /api/badge/endpoint/:id.svg (paid receipt, or offer checked, no paid test shown, with the published L0 word when there are no paid attempts but a stored L0 probe) or, with to=record, to the record page. Off catalog: HTTP 200 not-yet-measured badge. In catalog with neither L0 nor paid attempts: 302 to that listing's own not-yet-measured badge. Never another listing's badge. Key-less, no daily limit. 600 requests per minute per IP on requests the CDN does not answer. Examples: /docs/catalogs.",
    response: `302 redirect or image/svg+xml`,
  },
  {
    method: "GET",
    path: "/api/badge/endpoint/:id.svg",
    note: "SVG receipt badge for one x402 endpoint. The text states paid attempts that settled against paid attempts. An unknown endpoint still answers HTTP 200 with a not-yet-measured badge. The .svg suffix is part of the path. Key-less, no daily limit. 600 requests per minute per IP on requests the CDN does not answer.",
    response: `image/svg+xml`,
  },
  {
    method: "GET",
    path: "/api/badge/host/:host.svg",
    note: "SVG receipt badge for one seller host. Counts settled paid calls in the last 30 days and how many returned HTTP 2xx other than 202, grouped across listings on that host. This is the HTTP answer to the paid request: a 202 whose result vet402 later fetched and found complete with a result beyond status words counts as delivered on /sellers (since rules 2026-12-08.2, the result part since 2026-12-09.1), and is not in this count. Hosts on /sellers return HTTP 200; others return 404. Zero settled rows in the window still return 200 with a no-calls line. The .svg suffix is part of the path. Key-less. 60 requests per minute per IP.",
    response: `image/svg+xml`,
  },
  {
    method: "GET",
    path: "/api/transparency/operator-overrides",
    note: "Public log of global operator blacklist actions. Each row has wallet, action, reason, and created_at. Customer-scoped lists are not in this response. Key-less.",
    response: `{ "overrides": [], "count": "<count>", "note": "…" }`,
  },
  {
    method: "GET",
    path: "/api/v1/reports/:month",
    note: "Frozen UTC-month purchase ledger summary: row count, period, contentSha256, and frozen_at. The hash covers the stored CSV body (no header row) with the same columns as the default export. A freeze can carry three more columns at the end: delivery, delivery_reason and payload_non_empty. They hold the values of the same columns of /api/v1/observatory/delivery.csv when the month was frozen, so the delivered count of a month stays readable after it leaves the 366-day window of that file. The columns field of the summary lists the columns of each month. Rows are sorted by attempted_at as a second-precision ISO string, then purchase_id (the live export orders by full attempted_at first). Key-less. 120 requests per minute per IP.",
    response: `HTTP 200 when frozen. HTTP 400 invalid_month or month_not_closed. HTTP 404 not_frozen_yet. HTTP 503 unavailable.`,
  },
  {
    method: "GET",
    path: "/api/v1/reports/:month.csv",
    note: "Frozen CSV body for one UTC month (no header row, the same bytes that contentSha256 hashes). The columns field of the JSON summary lists its columns. Key-less. 120 requests per minute per IP.",
    response: `text/csv. HTTP 400 invalid_month or month_not_closed. HTTP 404 not_frozen_yet. HTTP 503 unavailable.`,
  },
  {
    method: "GET",
    path: "/api/v1/usage/monthly",
    note: "Keyed decision API call counts, payment hook call counts and batch check answer counts, for one published chain and one closed UTC month. Figures are stored on the first read after 00:00 UTC on the 3rd day of the next month. Owner counts cover keyed decision, payment hook and batch use together. A labeled relation shows the number of owners. Fewer than 3 owners shows <3 and leaves the three counts out. An unclassified relation leaves the three counts out. Key-less call counts by network are kept in client_usage_daily_network and are not listed in this table. The response leaves out the key, the email address, and the name. chain eip155:42220 is published. month is YYYY-MM from 2026 through 2100. Key-less. 60 requests per minute per IP.",
    response: `HTTP 200. chain, month, relations. HTTP 400 when chain or month is missing, unreadable, outside 2026 through 2100, still open, or not yet at the 3rd day of the next month. HTTP 503 when the usage tables could not be read.`,
  },
  {
    method: "GET",
    path: "/api/v1/usage/weekly",
    note: "Calls per client name for one UTC week starting Monday: keyless_calls (200 answers without an API key), keyed_calls (200 answers with a valid key on check, decision, resolve and resource decision), new_keys (keys whose first authenticated call fell in the week, under the client of their first recorded keyed call, or unattributed), and paid_calls with paid_amount_atomic (x402 or MPP payments that got an answer, in USDC base units with 6 decimals). pro_usdc_30d counts 49 USDC Pro purchases that week from the payment ledger (route pro:usdc-30d), without own wallets, and those purchases are not inside paid_ledger. from_keyless inside pro_usdc_30d counts route pro:keyless-30d the same way. Both counts leave out wallets vet402 pays from and keys labeled self. When either count is null, pro.external_new.usdc, pro.external_active.usdc and pro.revenue_atomic.usdc_external are suppressed_lt3. pro splits new and still-active Pro by USDC and card, and leaves out wallets vet402 pays from and keys labeled self. The USDC side counts route pro:usdc-30d and route pro:keyless-30d together. revenue_4w_atomic leaves both routes out. Card counts stay not_applied until a subscription ledger exists. revenue_4w_atomic is the four-week sum of usage payments other than Pro purchases, excluding those wallets. keyless_caller_daily is the per-UTC-day distribution of key-less check and decision calls. The caller hash uses a salt that is deleted when the UTC day changes. Fewer than 3 wallets on a Pro count, a Pro amount, or the four week usage total is suppressed_lt3, which is different from 0 and from not_applied. The response holds no key id, owner, User-Agent or IP. Clients self-monitor, crawler, site and rate_limited are left out. Client names come from the User-Agent and can be spoofed. keyed_calls and new_keys are null with keyed_withheld true for a client whose keys that week belong to fewer than 3 key owners. paid_calls and paid_amount_atomic are null with paid_withheld true for a client with 1 or 2 paid calls, or when fewer than 3 wallets paid that week. Withheld figures are summed in withheld_combined under the same rule, and a total that would reveal a withheld figure is null. Key-less counts are shown in full. keyless_daily_limit_calls counts answers past the free key-less cap, summed across that UTC week (HTTP 402 when a payment rail is configured, HTTP 429 when it is not) and is left out of keyless_calls. It counts HTTP answers and leaves MCP tools out. keyless_daily_limit_by_route splits the same rows by route, MCP tools included as mcp:<tool>, and keyless_daily_limit_mcp_calls sums the MCP tools. keyless_daily_limit_check puts caller_days_over_limit_incl_uncapped (caller-days in keyless_caller_daily with more than limit answers of 200, where limit is the sum of the two free limits for a UTC day) next to caller_days_used_up (caller-days that used the last free call of a cap). keyless_caller_daily also counts the MCP tool check_x402_seller, which is outside the cap, so the first figure and the per-day figures include calls the cap does not count. possible_gap is true when the first goes above the second: a reason to look, not proof of a gap in the cap. caller_max_by_day is, for each UTC day of the week in the distribution, the highest count of 200 answers from one caller (no caller hash, no IP address), and days_with_caller_over_limit_incl_uncapped counts the days on which one caller went above the limit. null means not readable, which is different from 0. week is a Monday as YYYY-MM-DD and defaults to the current week. pro.seller_plan counts seller plan purchases for the week on route seller:plan-30d, split into external and own for new purchases, active hosts, and revenue. Revenue is the sum of the stored payment amounts. A missing seller plan table is not_applied. A count of 0 stays 0. Fewer than 3 wallets on one side is suppressed_lt3. Those purchases stay out of paid_ledger and out of revenue_4w_atomic. Key-less. 60 requests per minute per IP.",
    response: `HTTP 200. week_start, week_end, closed, as_of, clients, withheld_combined, totals, paid_ledger, pro_usdc_30d, pro, keyless_caller_daily, withholding, excluded_clients, note, keyless_daily_limit_calls, keyless_daily_limit_by_route, keyless_daily_limit_mcp_calls, keyless_daily_limit_check. pro.external_new, pro.external_active, pro.own_new, pro.own_active, pro.revenue_4w_atomic, pro.seller_plan. A missing table is not_applied, which is different from 0. Fewer than 3 wallets is suppressed_lt3, which is different from 0 and from not_applied. HTTP 400 week_invalid or week_not_started. HTTP 503 not_applied when the weekly tables are not in the database yet, or unavailable.`,
  },
  {
    method: "GET",
    path: "/api/health",
    note: "Liveness for an uptime poller. Anonymous (no deep): the body is {\"status\":\"ok\"}, warn, or error, from a probe of both scoring engines. warn answers HTTP 200. error answers HTTP 503. The plain call is key-less. ?deep=1 returns per-check detail and requires the admin bearer token. Without that token the response is 403. runDeepHealthChecks sets status to ok or degraded. HTTP 200 and HTTP 503 can both carry status degraded: a non-critical degraded check is HTTP 200, and a critical check is HTTP 503 with status degraded. When the payee probe status is error, the composed body status is error and the HTTP status is 503.",
    response: `Anonymous: HTTP 200 when status is ok or warn. HTTP 503 when status is error. ?deep=1 with the admin token: HTTP 200 or HTTP 503, and the body can carry degraded. runDeepHealthChecks status is ok or degraded. Payee probe error composes body status error on HTTP 503.`,
  },
  {
    method: "GET",
    path: "/api/v1/health",
    note: "Same handler and response as GET /api/health for monitors that assume a /api/v1/ prefix.",
    response: `Same as GET /api/health.`,
  },
  {
    method: "GET",
    path: "/api/v1/spending-halt",
    note: "A one-bit read for vet402's own monitor: whether vet402 has stopped its own purchases right now. vet402 reads the stop on every call and does not cache the answer. If the stop cannot be read, spending_halted is true. The reason for the stop is not returned. Key-less, and not counted against the keyless daily free tier. 60 requests per minute per IP. HEAD answers the same status and headers without a body.",
    response: `HTTP 200 {"spending_halted": true|false, "as_of": ISO time} with Cache-Control no-store. HTTP 429 rate_limited and HTTP 503 temporarily_unavailable carry no spending_halted.`,
  },
  ];
}

export function apiEndpointId(ep: Pick<ApiDocEndpoint, "method" | "path">): string {
  return `${ep.method}-${ep.path}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}


