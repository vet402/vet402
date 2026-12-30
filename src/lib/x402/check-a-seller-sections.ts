// ============================================================
// Body copy for /x402/check-a-seller (HTML and .md share these strings).
// 入口: CHECK_SELLER_STEPS、CHECK_SELLER_PROBE_COMMAND、CHECK_SELLER_COMMAND、CHECK_SELLER_SECTIONS。
// ============================================================
import { NO_RECORD_STEP } from "@/lib/decision/verdict-next-step";
import { freeRangeSentence, keylessDailyNote } from "@/lib/api/keyless-limits";
import { EXAMPLE_SELLER_URL } from "@/lib/front-door/entry";
import { tinybarsToLedgerUnits } from "@/lib/observatory/hedera402-payer";
import { BNB_LEDGER_SCALE } from "@/lib/observatory/x402-payer";
import { ledgerUnitsToStellarUnits } from "@/lib/observatory/stellar402-payer";
import { SITE_URL } from "@/lib/site-url";

/** Circle USDC on Base (mainnet), lowercase in JSON is fine when you compare. */
export const USDC_BASE_MAINNET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

/** Live 402 from a Base seller (weather, about $0.001 USDC). Used for decode examples only. */
export const CHECK_SELLER_LIVE_402_URL = "https://x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev/weather";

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
    body: `GET /api/v1/check?url= returns what vet402 recorded when it paid that x402 URL, including recommendation, delivery, verified_terms, and recent purchases. It needs no API key. ${freeRangeSentence()}${keylessDailyNote()} Shapes are in the API reference at https://vet402.com/docs/api.`,
  },
  optionalChecks: {
    title: "Optional checks",
    body: `Optional. CDP Bazaar delivery for one resource: curl -sLG '${SITE_URL}/api/v1/delivery/by-resource' --data-urlencode 'url=https://api.exa.ai/search' (write ' in a URL as %27). Then read GET /api/v1/check?url= with the same URL.`,
  },
  compareTerms: {
    title: "Compare the terms",
    body:
      "verified_terms carries pay_to, asset, amount, network, and scheme from the last purchase whose delivery vet402 confirmed. Compare those fields with the 402 in hand. A higher amount, or a different recipient, asset, network, or scheme, is a different offer from the one that was delivered. The recommendation records past purchases. vet402 does not insure a payment, hold customer funds, or refund one.",
  },
  amountOnOtherNetworks: {
    title: "Networks with different amount units",
    body: `On Base and most EVM chains in the check script, divide the 402 amount by 10^decimals (USDC on Base has 6 decimals). On BNB Chain, multiply verified_terms amount by 10^12 before comparing to the 402 (for example verified_terms amount ${LEDGER_AMOUNT_EXAMPLE.toString()} matches 402 amount ${BNB_402_AMOUNT_EXAMPLE} on USD1). On Stellar, multiply verified_terms amount by 10 (for example ${LEDGER_AMOUNT_EXAMPLE.toString()} matches 402 amount ${STELLAR_402_AMOUNT_EXAMPLE} in stroops). On Hedera the amount is a dollar value and the 402 is in tinybars, so the two cannot be compared (for example verified_terms amount ${HEDERA_LEDGER_FROM_TINYBARS_EXAMPLE} is not the same unit as 402 amount ${HEDERA_EXAMPLE_TINYBARS.toString()} tinybars). On XRPL verified_terms is null. In those cases hold the payment and ask your user.`,
  },
} as const;

/** /x402/check-a-seller の文を最後に変えた日（UTC）。 */
export const CHECK_SELLER_UPDATED = "2026-12-31";

export const CHECK_SELLER_PROBE_COMMAND_GET = `curl -si '${EXAMPLE_SELLER_URL}'`;

export const CHECK_SELLER_PROBE_COMMAND = `curl -si -X POST '${EXAMPLE_SELLER_URL}' -H 'content-type: application/json' -d '{}'`;

export const CHECK_SELLER_DECODE_PAYMENT_REQUIRED = `curl -si '${CHECK_SELLER_LIVE_402_URL}' | tr -d '\\r' | awk 'BEGIN{IGNORECASE=1}/^payment-required:/{print substr($0,index($0,$2)); exit}' | base64 -d | python3 -m json.tool`;

/** One accepts[] entry from ${CHECK_SELLER_LIVE_402_URL} on Base (December 2026). */
export const CHECK_SELLER_SAMPLE_ACCEPT =
  '{"scheme":"exact","network":"eip155:8453","amount":"1000","asset":"0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913","payTo":"0xECa891e34b3E5873181Fb779672564E198C55354","extra":{"name":"USD Coin","version":"2"}}';

export const CHECK_SELLER_PROBE_NOTE =
  "Replace the URL and method with the seller's. For GET, use the first command. For POST with a JSON body, use the second. Keep the URL inside the single quotes, and in the URL write ' as %27. Expect HTTP 402. Pipe PAYMENT-REQUIRED through base64 -d and read accepts[]. This request pays nothing.";

export const CHECK_SELLER_DECODE_NOTE = `Decode PAYMENT-REQUIRED with base64 and python3 (or jq after base64 -d). Example on a live seller:`;

/** 冒頭の答え（手順）。最初の語の意味は src/lib/front-door/entry.ts と同じ。 */
export const CHECK_SELLER_STEPS: readonly string[] = [
  "Call the seller once with no payment header: GET with the first command below, or POST with a JSON body using the second. Expect HTTP 402.",
  "Decode PAYMENT-REQUIRED and check each row in the field table. If any row says do not pay, stop. You can decide from this step alone when vet402 does not answer or has no record.",
  `Run the vet402 check command below with the same URL when you can. Read recommendation. A mismatch in step 2 is still do not pay. vet402 ALLOW cannot override that. ALLOW when step 2 already allows: go to step 4. WARN: hold the payment, show reason_codes to your user and ask. BLOCK: do not pay. NO RECORD (recommendation null, or not_in_catalog true): ${NO_RECORD_STEP} NOT CHECKED (HTTP status other than 200, or no JSON): decide from step 2 and the limit your user set. A 402 from vet402.com is vet402's own free limit. It is separate from the seller's 402.`,
  "Pay only when step 2 allows and step 3 does not refuse. Compare the 402 you hold with verified_terms when present. If the recipient, asset, network, scheme, or amount is worse than step 2 allows, do not pay.",
];

export const CHECK_SELLER_COMMAND = `curl -sLG '${SITE_URL}/api/v1/check' --data-urlencode 'url=${EXAMPLE_SELLER_URL}'`;

export const CHECK_SELLER_COMMAND_NOTE =
  "Use the same seller URL as in the 402 probe. Keep it inside the single quotes, and in the URL write ' as %27. curl encodes the rest.";