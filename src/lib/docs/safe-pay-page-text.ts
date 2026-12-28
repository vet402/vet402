// /docs/safe-pay の文（2026-12-06・SAFE_PAY A4 中継向けの手引き）。英語・事実だけ。特定の他社の名前を出さない。
import { SAFE_PAY_PROTECT_REASON_CODES } from "@/lib/protect/protect-reason-codes";

export const DOCS_SAFE_PAY_TITLE = "Pay safely from a payment runtime";
export const DOCS_SAFE_PAY_DESCRIPTION =
  "Add safePay or wrapFetchWithSafePay at the one place a payment runtime pays an x402 URL. vet402 checks the seller first, swaps in a seller with the same input shape when it stops a payment, and the payer's own wallet signs.";

/** What safePay does and does not do, as list items. */
export const SAFE_PAY_RULES: readonly string[] = [
  "safePay reads the seller's 402, then vet402's decision. ALLOW pays when the 402 matches the terms of the last delivered purchase. WARN, BLOCK, NO RECORD or NOT CHECKED stops the payment before a signature exists.",
  "With fallback \"same-use\" (the default), after a WARN, a BLOCK or no record safePay tries the listings vet402 names for the same use, in vet402's order. It pays one on its own when the listing's inputShapeHash equals the checked listing's, so the same request fits both.",
  "An alternative is called with the original URL's query, so a request like ?address=0x... reaches the alternative with the same input. A query name the alternative already has keeps the original value.",
  "When the seller answers with no payment request at all (a 502 or 503, or no answer), safePay asks vet402 about the URL and tries the same alternatives. Nothing is signed for the seller that did not answer.",
  "Any other alternative comes back in alternatives with the reason (input_shape_unknown, input_shape_differs, network_differs, not_tried) for the runtime or its user to decide.",
  "At most one payment succeeds in a call. Once an answer arrives, nothing else is tried.",
  "After a payment is signed, no other seller is tried in that call, and the amount counts toward maxUsd. When the seller sends no usable receipt, safePay reads USDC on the payment chain and answers in paymentState: paid, may_have_paid or not_paid.",
  "While the earlier payment is remembered, a second call with the same wallet, chain, method, URL and body signs nothing as long as that payment can still settle (authorization_pending), and nothing after it settled without a whole answer (already_paid). It signs again when the chain shows that the earlier payment expired unused. Without an idempotencyKey it also signs again after 24 hours, once the earlier authorization has expired, and the chain is not read.",
  "Without paymentJournal that memory is in the process, and it does not reach a restarted process or another server. Pass paymentJournal with storage they share and it does. The table under Across restarts says how long it lasts. paymentJournal needs get and put. A payer can pay when list is missing. Before signing, the SDK reads the record for the same request with get. Tools that look up earlier payments by URL only answer journal_unreadable when list is missing, and sign nothing new. Two processes that start the same request at the same moment can still both sign, so give each job one worker at a time.",
  "A payment that was answered in full is finished. The same call after it is a new purchase, unless both calls carry the same idempotencyKey and the first is still remembered.",
  "The answer is read to its end, up to 100 MiB and 120 seconds (maxResponseBytes, responseBodyTimeoutMs). When it breaks off, status is failed, response holds the part that came, and the same call pays nothing while that payment is remembered.",
  "An empty answer has the reason answer_empty, and the same call pays nothing while that payment is remembered. When empty is right for that seller, pass allowRepeatPayment: true on the next purchase.",
  "maxUsd caps the total signed across the attempts in one call. spentUsd reports it.",
  "When vet402 cannot be read in time, the result is degraded and nothing more is signed.",
];

/** Public protect.reason_code list for /docs/safe-pay. Same definition as the implementation. */
export const SAFE_PAY_PROTECT_REASON_CODES_DOC = SAFE_PAY_PROTECT_REASON_CODES;

export const SAFE_PAY_KEEPS: readonly string[] = [
  "The key stays with the payer. safePay takes an account with signTypedData, and vet402 does not receive it.",
  "vet402 holds no funds. Money moves from the payer's wallet to the seller.",
  "vet402 stores no receipt and sends nothing to the seller. The runtime decides where receipts and refund requests go.",
  "After a payment on Base, the SDK sends vet402 the payee, transaction, amount, network, URL with its query, and authorization nonce (POST /api/v1/payments/x402). With an apiKey, vet402 checks the report against the transaction on Base. A report that passes is kept, except the nonce, next to the id of that key. One that does not pass is refused and not stored. Without an apiKey the route answers 401 and stores none of it. 0.15.0 has no option that turns this off. To stop it, pass a fetch that answers that one POST itself with a 403. The payment and its result stay the same.",
];

/** Run as written by tests/connect-snippet-runs-1223.test.ts against an official x402 seller. */
export const PAY_FUNCTION = `import { createFilePaymentJournal, safePay, type SafePayOptions } from "@vet402/sdk";

// The one place your runtime pays an x402 URL for a user or an agent.
// account is the payer's own signer (any object with address and signTypedData).
const paymentJournal = createFilePaymentJournal("./payments");

export async function payX402(
  job: { url: string; init?: RequestInit; maxUsd: number; idempotencyKey: string },
  account: SafePayOptions["account"],
) {
  const result = await safePay(job.url, job.init, {
    account,
    maxUsd: job.maxUsd,
    fallback: "same-use", // the default: may pay another seller with the same input shape. "off" pays job.url or nobody.
    idempotencyKey: job.idempotencyKey,
    paymentJournal,
  });

  if (result.status === "paid" || result.status === "no_payment_required") {
    // finalUrl is the seller that was paid. With "same-use" it can differ from job.url.
    // reasons has "answer_empty" when the seller was paid and sent nothing.
    return { ok: true, url: result.finalUrl, response: result.response, receipt: result.receipt, reasons: result.reasonCodes };
  }
  // "paid": the money moved and no usable answer came. "may_have_paid": not known yet. "not_paid": nothing moved.
  // Choose another seller when it is "not_paid". On "may_have_paid" repeat this call later with the same idempotencyKey. It reads the chain first. result.refundRequest has a ready text for the seller.
  return {
    ok: false,
    status: result.status,
    paymentState: result.paymentState,
    reasons: result.reasonCodes,
    alternatives: result.paymentState === "not_paid" ? result.alternatives : [],
    refundRequest: result.refundRequest,
  };
}`;

/** Run as written by the same test. */
export const FETCH_WRAPPER = `import { wrapFetchWithSafePay, SafePayError } from "@vet402/sdk";

// Same call shape as fetch. Swap it in where the runtime already calls a paying fetch.
const payingFetch = wrapFetchWithSafePay(fetch, account, {
  maxUsd: 0.05,
  fallback: "off", // this URL or nobody. The default "same-use" may pay another seller.
  onResult: (r) => log({ url: r.finalUrl, attempts: r.attempts, spentUsd: r.spentUsd }),
});

try {
  const res = await payingFetch("https://api.example.com/v1/quote", { method: "POST", body });
  return await res.json();
} catch (e) {
  // Call again on "not_paid". On the other two a repeat can pay twice: see Across restarts on this page.
  if (e instanceof SafePayError) return { stopped: e.result.status, paymentState: e.result.paymentState };
  throw e;
}`;

/** Repeat protection across processes. Run as written by the same test. */
export const SAFE_PAY_ACROSS_PROCESSES = `import { createFilePaymentJournal, safePay } from "@vet402/sdk";

// One file per request in ./payments. A worker that restarts reads it before it signs.
const paymentJournal = createFilePaymentJournal("./payments");
// idempotencyKey is your name for this job. With it, the payment is remembered with no time limit.
const result = await safePay(url, init, { account, maxUsd: 0.05, idempotencyKey: "quote-1234", paymentJournal });`;
