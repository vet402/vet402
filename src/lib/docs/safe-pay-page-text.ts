// /docs/safe-pay の文（2026-12-06・SAFE_PAY A4 中継向けの手引き）。英語・事実だけ。特定の他社の名前を出さない。
import { SAFE_PAY_PROTECT_REASON_CODES } from "@/lib/protect/protect-reason-codes";

export const DOCS_SAFE_PAY_TITLE = "Pay safely from a payment runtime";
export const DOCS_SAFE_PAY_DESCRIPTION =
  "Add safePay or wrapFetchWithSafePay at the one place a payment runtime pays an x402 URL. vet402 checks the seller first, swaps in a seller with the same input shape when it stops a payment, and the payer's own wallet signs.";

/** What safePay does and does not do, as list items. */
export const SAFE_PAY_RULES: readonly string[] = [
  "safePay reads the seller's 402, then vet402's decision for the URL and the method of your call (GET when init names none). GET and POST are separate listings, so a delivery on one does not clear the other. ALLOW pays when the 402 matches the terms of the last delivered purchase. Any other answer stops before a signature exists.",
  "With fallback \"same-use\" safePay tries the listings vet402 names for the same use, in vet402's order. It pays one on its own when the listing's inputShapeHash equals the checked listing's, so the same request fits both.",
  "An alternative is called with the original URL's query. A query name the alternative already has keeps the original value.",
  "Any other alternative comes back in alternatives with the reason (input_shape_unknown, input_shape_differs, network_differs, not_tried) for the runtime or its user to decide.",
  "At most one payment succeeds in a call.",
  "After a payment is signed, no other seller is tried in that call, and the amount counts toward maxUsd. When the seller sends no usable receipt, safePay reads USDC on the payment chain and answers in paymentState: paid, may_have_paid or not_paid.",
  "A second call with the same wallet, chain, method, URL and body signs nothing while the earlier payment is remembered and can still settle (authorization_pending) or settled without a whole answer (already_paid). Without an idempotencyKey that ends after 24 hours, and the chain is not read.",
  "The answer is read to its end, up to 100 MiB and 120 seconds. When it breaks off, status is failed and response holds the part that came.",
  "An empty answer has the reason answer_empty, and the same call pays nothing while that payment is remembered. When empty is right for that seller, pass allowRepeatPayment: true on the next purchase.",
  "maxUsd caps the total signed in one call, and spentUsd reports it. Without spendLedger there is no limit across calls (see Options).",
];

/** Public protect.reason_code list (schemas/safe_pay_protect.v1.json, which /docs/safe-pay links). Same definition as the implementation. */
export const SAFE_PAY_PROTECT_REASON_CODES_DOC = SAFE_PAY_PROTECT_REASON_CODES;

export const SAFE_PAY_KEEPS: readonly string[] = [
  "The key stays with the payer. safePay takes an account with signTypedData, and vet402 does not receive it.",
  "vet402 holds no funds. Money moves from the payer's wallet to the seller.",
  "vet402 stores no receipt and sends nothing to the seller.",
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
export const FETCH_WRAPPER = `import { createFilePaymentJournal, wrapFetchWithSafePay, SafePayError } from "@vet402/sdk";

const paymentJournal = createFilePaymentJournal("./payments");
// Its options are fixed when you wrap, so idempotencyKey cannot be passed per call. Make one wrapper per job.
const fetchForJob = (idempotencyKey: string) =>
  wrapFetchWithSafePay(fetch, account, {
    maxUsd: 0.05,
    fallback: "off", // this URL or nobody
    idempotencyKey,
    paymentJournal,
    onResult: (r) => log({ url: r.finalUrl, attempts: r.attempts, spentUsd: r.spentUsd }),
  });

try {
  const res = await fetchForJob("quote-1234")("https://api.example.com/v1/quote", { method: "POST", body });
  return await res.json();
} catch (e) {
  // Call again on "not_paid". On "may_have_paid" repeat this call later with the same idempotencyKey. On "paid" do not pay again.
  if (e instanceof SafePayError) return { stopped: e.result.status, paymentState: e.result.paymentState };
  throw e;
}`;

/** vet402BeforePay の形。止める時は Vet402BeforePayRefused を投げる。 */
export const BEFORE_PAY_SIGNATURE =
  "vet402BeforePay({ method, network, refuseWarn, onLookupError }) returns ({ resource, signal }) => Promise<void>, and throws Vet402BeforePayRefused to stop. With these options a payment needs ALLOW and matching terms.";

/** 公開中の @vet402/sdk 0.15.0 と @x402/fetch 2.35.0 で、書いたまま動かした（2026-12-29）。試験は同じ x402Client を @x402/core から使う。 */
export const X402_FETCH_HOOKS = `import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm";
import { vet402BeforePay, vet402BeforePaymentHook } from "@vet402/sdk"; // add

const client = new x402Client().register("eip155:8453", new ExactEvmScheme(account));
// add: a payment they stop is not signed
const beforePay = vet402BeforePay({ method: "GET", network: "eip155:8453", refuseWarn: true, onLookupError: "refuse" });
client.onBeforePaymentCreation(async () => beforePay({ resource: url }));
client.onBeforePaymentCreation(vet402BeforePaymentHook({ onUnknown: "refuse", onLookupError: "refuse" }));

const res = await wrapFetchWithPayment(fetch, client)(url);`;

/** Repeat protection across processes. Run as written by the same test. */
export const SAFE_PAY_ACROSS_PROCESSES = `import { createFilePaymentJournal, safePay } from "@vet402/sdk";

// One file per request in ./payments. A worker that restarts reads it before it signs.
const paymentJournal = createFilePaymentJournal("./payments");
// idempotencyKey is your name for this job. With it, the payment is remembered with no time limit.
const result = await safePay(url, init, { account, maxUsd: 0.05, idempotencyKey: "quote-1234", paymentJournal });`;
