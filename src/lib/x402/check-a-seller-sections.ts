// ============================================================
// Body copy for /x402/check-a-seller (HTML and .md share these strings).
// 入口: CHECK_SELLER_STEPS、CHECK_SELLER_PROBE_COMMAND、CHECK_SELLER_COMMAND、CHECK_SELLER_SECTIONS。
// ============================================================
import { NO_RECORD_STEP } from "@/lib/decision/verdict-next-step";
import { freeRangeSentence, KEYLESS_READ_STOP, keylessDailyNote, keylessDecisionPerMinute } from "@/lib/api/keyless-limits";
import { EXAMPLE_SELLER_URL } from "@/lib/front-door/entry";
import { tinybarsToLedgerUnits } from "@/lib/observatory/hedera402-payer";
import { BNB_LEDGER_SCALE } from "@/lib/observatory/x402-payer";
import { ledgerUnitsToStellarUnits } from "@/lib/observatory/stellar402-payer";
import { SITE_URL } from "@/lib/site-url";

/** Circle USDC on Base (mainnet), lowercase in JSON is fine when you compare. */
export const USDC_BASE_MAINNET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const LEDGER_AMOUNT_EXAMPLE = 10_000n;
const HEDERA_EXAMPLE_TINYBARS = 5_473_255n;
const HEDERA_EXAMPLE_RATE = { centEquivalent: 162213n, hbarEquivalent: 30_000n, expirationTime: 1_795_741_200 };
const BNB_402_AMOUNT_EXAMPLE = (LEDGER_AMOUNT_EXAMPLE * BNB_LEDGER_SCALE).toString();
const STELLAR_402_AMOUNT_EXAMPLE = ledgerUnitsToStellarUnits(LEDGER_AMOUNT_EXAMPLE).toString();
const HEDERA_LEDGER_FROM_TINYBARS_EXAMPLE = tinybarsToLedgerUnits(HEDERA_EXAMPLE_TINYBARS, HEDERA_EXAMPLE_RATE).toString();

/** Body copy for /x402/check-a-seller (HTML and .md share these strings). */
export const CHECK_SELLER_SECTIONS = {
  read402: {
    title: "Read the live 402",
    body: `The numbered steps and field table at the top are the main path. This section repeats only what x402 v2 puts in PAYMENT-REQUIRED: base64 JSON with accepts[]. Official USDC on Base is ${USDC_BASE_MAINNET} with extra.name "USD Coin". On other networks, read Circle's USDC contract list before you pay.`,
  },
  checkByUrl: {
    title: "Check by URL",
    body: `GET /api/v1/check?url= returns what vet402 recorded when it paid that x402 URL, including recommendation, delivery, verified_terms, and recent purchases. It needs no API key. ${freeRangeSentence()} Shapes are in the API reference at https://vet402.com/docs/api.`,
  },
  optionalChecks: {
    title: "Optional checks",
    body: `Optional. CDP Bazaar: curl -sLG '${SITE_URL}/api/v1/delivery/by-resource' --data-urlencode 'url=https://api.exa.ai/search' (your URL inside the single quotes, a single quote in it written as %27) returns delivery for that resource, then read GET /api/v1/check?url= with the same URL. With a resource_id, GET /api/v1/resources/{resourceId}/decision returns L0, L1, and L2 facts with ALLOW, WARN, or BLOCK while keyless reads are on, at ${keylessDecisionPerMinute()} requests a minute per IP. ${KEYLESS_READ_STOP}${keylessDailyNote()} Purchase rows and chain status live on observatory endpoint pages, State of x402, and /sellers on Base. The 0 to 100 payee, wallet, and agent score APIs were deprecated in September 2026. For a seller check, use GET /api/v1/check?url= or GET /api/v1/resources/{resourceId}/decision. A score is a separate signal from an L0 to L2 result, as the FAQ states.`,
  },
  compareTerms: {
    title: "Compare the terms",
    body:
      "verified_terms carries pay_to, asset, amount, network, and scheme from the last purchase whose delivery vet402 confirmed. Compare those fields with the 402 in hand. A higher amount, or a different recipient, asset, network, or scheme, is a different offer from the one that was delivered. The recommendation records past purchases. vet402 does not insure a payment, hold customer funds, or refund one.",
  },
  amountOnOtherNetworks: {
    title: "Amount on BNB Chain, Stellar, Hedera, and XRPL",
    body: `On Base and most EVM chains in the check script, divide the 402 amount by 10^decimals (USDC on Base has 6 decimals). On BNB Chain, multiply verified_terms amount by 10^12 before comparing to the 402 (for example verified_terms amount ${LEDGER_AMOUNT_EXAMPLE.toString()} matches 402 amount ${BNB_402_AMOUNT_EXAMPLE} on USD1). On Stellar, multiply verified_terms amount by 10 (for example ${LEDGER_AMOUNT_EXAMPLE.toString()} matches 402 amount ${STELLAR_402_AMOUNT_EXAMPLE} in stroops). On Hedera the amount is a dollar value and the 402 is in tinybars, so the two cannot be compared (for example verified_terms amount ${HEDERA_LEDGER_FROM_TINYBARS_EXAMPLE} is not the same unit as 402 amount ${HEDERA_EXAMPLE_TINYBARS.toString()} tinybars). On XRPL verified_terms is null. In those cases hold the payment and ask your user.`,
  },
} as const;

/** /x402/check-a-seller の文を最後に変えた日（UTC）。 */
export const CHECK_SELLER_UPDATED = "2026-12-30";

export const CHECK_SELLER_PROBE_COMMAND_GET = `curl -si '${EXAMPLE_SELLER_URL}'`;

export const CHECK_SELLER_PROBE_COMMAND = `curl -si -X POST '${EXAMPLE_SELLER_URL}' -H 'content-type: application/json' -d '{}'`;

export const CHECK_SELLER_PROBE_NOTE =
  "Replace the URL and method with the seller's. For GET, use the first command. For POST with a JSON body, use the second. Keep the URL inside the single quotes, and in the URL write ' as %27. Expect HTTP 402. Pipe PAYMENT-REQUIRED through base64 -d and read accepts[]. This request pays nothing.";

/** 冒頭の答え（手順）。最初の語の意味は src/lib/front-door/entry.ts と同じ。 */
export const CHECK_SELLER_STEPS: readonly string[] = [
  "Call the seller once with no payment header: GET with the first command below, or POST with a JSON body using the second. Expect HTTP 402.",
  "Decode PAYMENT-REQUIRED and check each row in the field table. If any row says do not pay, stop. When vet402 does not answer or has no record, you can still decide from this step alone.",
  `Run the vet402 check command below with the same URL when you can. Read recommendation. ALLOW: go to step 4. WARN: hold the payment, show reason_codes to your user and ask. BLOCK: do not pay. NO RECORD (recommendation null, or not_in_catalog true): ${NO_RECORD_STEP} NOT CHECKED (an HTTP status other than 200): do not pay on it. A 402 from vet402.com is about vet402's own free limit, and the seller's 402 is separate.`,
  "Pay only when steps 2 and 3 allow it. Compare the 402 you hold with verified_terms when present. If the recipient, asset, network, scheme, or amount is worse than the table and record allow, do not pay.",
];

export const CHECK_SELLER_COMMAND = `curl -sLG '${SITE_URL}/api/v1/check' --data-urlencode 'url=${EXAMPLE_SELLER_URL}'`;

export const CHECK_SELLER_COMMAND_NOTE =
  "Use the same seller URL as in the 402 probe. Keep it inside the single quotes, and in the URL write ' as %27. curl encodes the rest.";