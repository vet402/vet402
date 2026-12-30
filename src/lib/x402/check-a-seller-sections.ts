// ============================================================
// Body copy for /x402/check-a-seller (HTML and .md share these strings).
// 入口: CHECK_SELLER_STEPS、CHECK_SELLER_PROBE_COMMAND、CHECK_SELLER_COMMAND、CHECK_SELLER_SECTIONS。
// ============================================================
import { NO_RECORD_STEP } from "@/lib/decision/verdict-next-step";
import { freeRangeSentence, KEYLESS_READ_STOP, keylessDailyNote, keylessDecisionPerMinute } from "@/lib/api/keyless-limits";
import { EXAMPLE_SELLER_URL } from "@/lib/front-door/entry";
import { SITE_URL } from "@/lib/site-url";

/** Circle USDC on Base (mainnet), lowercase in JSON is fine when you compare. */
export const USDC_BASE_MAINNET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

/** Body copy for /x402/check-a-seller (HTML and .md share these strings). */
export const CHECK_SELLER_SECTIONS = {
  read402: {
    title: "Read the live 402",
    body: `Call the seller once with no payment header. Expect HTTP 402. In x402 v2 the terms are in the PAYMENT-REQUIRED header as base64 JSON. Decode with base64 -d and read accepts[]. For each offer you might pay, check resource.url against the URL you called, network against your wallet, asset against official USDC on that network (on Base ${USDC_BASE_MAINNET}, with extra.name "USD Coin"), amount in token units, and payTo. On other networks, read Circle's USDC contract list before you pay.`,
  },
  checkByUrl: {
    title: "Check by URL",
    body: `GET /api/v1/check?url= returns what vet402 recorded when it paid that x402 URL, including recommendation, delivery, verified_terms, and recent purchases. It needs no API key. ${freeRangeSentence()} Shapes are in the API reference at https://vet402.com/docs/api.`,
  },
  bazaarDelivery: {
    title: "Check an x402 Bazaar seller before paying",
    body: `For a CDP Bazaar listing, copy the item resource URL from the catalog. curl -sLG '${SITE_URL}/api/v1/delivery/by-resource' --data-urlencode 'url=https://api.exa.ai/search' (your URL inside the single quotes, a single quote in it written as %27) returns the delivery field vet402 attaches to that resource, from the same snapshot as GET /api/v1/delivery/sellers.json. It needs no API key. Then read GET /api/v1/check?url= with the same URL for the ALLOW, WARN, or BLOCK decision from vet402 purchases.`,
  },
  readDecision: {
    title: "Read the decision",
    body: `When you already hold a resource_id, GET /api/v1/resources/{resourceId}/decision returns the L0, L1, and L2 facts for that resource, with an ALLOW, WARN, or BLOCK recommendation. While keyless reads are on, the route answers with no API key, at ${keylessDecisionPerMinute()} requests a minute per IP. ${KEYLESS_READ_STOP}${keylessDailyNote()} Reason codes and verified_terms travel in the same document.`,
  },
  purchaseRecord: {
    title: "Read a purchase record",
    body:
      "An observatory endpoint page lists the purchases vet402 made, with the chain, the HTTP status, and the settlement vet402 re-read. Start from the observatory or from State of x402. Sellers on Base can open their own results at /sellers.",
  },
  compareTerms: {
    title: "Compare the terms",
    body:
      "verified_terms carries pay_to, asset, amount, network, and scheme from the last purchase whose delivery vet402 confirmed. Compare those fields with the 402 in hand. A higher amount, or a different recipient, asset, network, or scheme, is a different offer from the one that was delivered. The recommendation records past purchases. vet402 does not insure a payment, hold customer funds, or refund one. The 0 to 100 payee, wallet, and agent score APIs were deprecated in September 2026. For a seller check, use GET /api/v1/check?url= or GET /api/v1/resources/{resourceId}/decision. A score is a separate signal from an L0 to L2 result, as the FAQ states.",
  },
  amountOnOtherNetworks: {
    title: "Amount on BNB Chain, Stellar, Hedera, and XRPL",
    body:
      "On Base and most EVM chains in the check script, divide the 402 amount by 10^decimals (USDC on Base has 6 decimals). On BNB Chain, multiply verified_terms amount by 10^12 before comparing to the 402. On Stellar, multiply verified_terms amount by 10. On Hedera the amount is a dollar value and the 402 is in tinybars, so the two cannot be compared. On XRPL verified_terms is null. In those cases hold the payment and ask your user.",
  },
} as const;

/** /x402/check-a-seller の文を最後に変えた日（UTC）。 */
export const CHECK_SELLER_UPDATED = "2026-12-30";

export const CHECK_SELLER_PROBE_COMMAND = `curl -si -X POST '${EXAMPLE_SELLER_URL}' -H 'content-type: application/json' -d '{}'`;

export const CHECK_SELLER_PROBE_NOTE =
  "Replace the URL and method with the seller's. Keep the URL inside the single quotes, and in the URL write ' as %27. Expect HTTP 402. Pipe PAYMENT-REQUIRED through base64 -d and read accepts[]. This request pays nothing.";

/** 冒頭の答え（手順）。最初の語の意味は src/lib/front-door/entry.ts と同じ。 */
export const CHECK_SELLER_STEPS: readonly string[] = [
  "Run the command below with the seller's URL and method in place of the sample. It sends no payment header. Expect HTTP 402.",
  `Decode PAYMENT-REQUIRED and, for the offer you plan to pay, check resource.url, network, official USDC (on Base ${USDC_BASE_MAINNET}, extra.name "USD Coin"), amount, and payTo.`,
  `Run the vet402 check command below with the same URL. Read recommendation. ALLOW: go to step 4. WARN: hold the payment, show reason_codes to your user and ask. BLOCK: do not pay. NO RECORD (recommendation null, or not_in_catalog true): ${NO_RECORD_STEP} NOT CHECKED (an HTTP status other than 200): do not pay on it. A 402 from vet402.com is about vet402's own free limit, and the seller's 402 is separate.`,
  "Compare the 402 you hold with verified_terms using the field table and the other-network amount section below. If the recipient, asset, network or scheme differs, or the amount is higher, do not pay.",
];

export const CHECK_SELLER_COMMAND = `curl -sLG '${SITE_URL}/api/v1/check' --data-urlencode 'url=${EXAMPLE_SELLER_URL}'`;

export const CHECK_SELLER_COMMAND_NOTE =
  "Use the same seller URL as in the 402 probe. Keep it inside the single quotes, and in the URL write ' as %27. curl encodes the rest.";