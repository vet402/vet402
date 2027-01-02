// ============================================================
// Body copy for /x402/check-a-seller (HTML and .md share these strings).
// 入口: CHECK_SELLER_STEPS、CHECK_SELLER_PROBE_COMMAND、CHECK_SELLER_COMMAND、CHECK_SELLER_SECTIONS。
// ============================================================
import { NO_RECORD_STEP } from "@/lib/decision/verdict-next-step";
import { freeRangeSentence, keylessDailyNote } from "@/lib/api/keyless-limits";
import { presignCall } from "@/lib/answer-summary/presign-call";
import { EXAMPLE_SELLER_URL, FIND_CURL } from "@/lib/front-door/entry";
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
    body: `x402 v2 puts the offers in the PAYMENT-REQUIRED header, as base64 JSON with accepts[]. Official USDC on Base is ${USDC_BASE_MAINNET} with extra.name "USD Coin". On other networks, compare a USDC asset with Circle's USDC contract list before you pay.`,
  },
  checkByUrl: {
    title: "Check by URL",
    body: `GET /api/v1/check?url= returns what vet402 recorded when it paid that x402 URL, including recommendation, delivery, verified_terms, and recent purchases. It needs no API key. ${freeRangeSentence()}${keylessDailyNote()} Shapes are in the API reference at https://vet402.com/docs/api.`,
  },
  optionalChecks: {
    title: "Optional checks",
    body: `CDP Bazaar delivery for one resource: curl -sLG '${SITE_URL}/api/v1/delivery/by-resource' --data-urlencode 'url=https://api.exa.ai/search' (write ' in a URL as %27).`,
  },
  compareTerms: {
    title: "Compare the terms",
    body:
      "verified_terms carries pay_to, asset, amount, network, and scheme from the last purchase whose delivery vet402 confirmed. Compare those fields with the 402 in hand. A higher amount in the same units, or a different recipient, asset, network, or scheme, is a different offer from the one that was delivered. The recommendation records past purchases. vet402 does not insure a payment, hold customer funds, or refund one.",
  },
  amountOnOtherNetworks: {
    title: "Networks with different amount units",
    body: `On Base and most EVM chains, divide the 402 amount by 10^decimals (USDC on Base has 6 decimals). On BNB Chain, multiply verified_terms amount by 10^12 before comparing to the 402 (for example verified_terms amount ${LEDGER_AMOUNT_EXAMPLE.toString()} matches 402 amount ${BNB_402_AMOUNT_EXAMPLE} on USD1). On Stellar, multiply verified_terms amount by 10 (for example ${LEDGER_AMOUNT_EXAMPLE.toString()} matches 402 amount ${STELLAR_402_AMOUNT_EXAMPLE} in stroops). On Hedera the amount is a dollar value and the 402 is in tinybars, so the two cannot be compared (for example verified_terms amount ${HEDERA_LEDGER_FROM_TINYBARS_EXAMPLE} is not the same unit as 402 amount ${HEDERA_EXAMPLE_TINYBARS.toString()} tinybars). On Hedera, hold the payment and ask your user. On XRPL verified_terms is null, so follow NO RECORD in step 3.`,
  },
} as const;

/** /x402/check-a-seller の文を最後に変えた日（UTC）。 */
export const CHECK_SELLER_UPDATED = "2027-01-02";

export const CHECK_SELLER_INDEX_SHORT = "Short version: https://vet402.com/index.md";

export const CHECK_SELLER_FIND_COMMAND = FIND_CURL;

export const CHECK_SELLER_PRESIGN_COMMAND = presignCall({ url: EXAMPLE_SELLER_URL, method: "POST", network: "eip155:8453", asked: true });

/** 先頭の番号つき 3 手（detail の 4 手とは別）。 */
export const CHECK_SELLER_QUICK_STEPS: readonly string[] = [
  "Find a seller for the job. Skip this step when you already have a URL.",
  "Call the URL once without paying. Expect HTTP 402, and keep the value of its PAYMENT-REQUIRED header.",
  "Send that value to vet402 before you sign. Put it in challenge, with the same URL and method. Then follow summary.do in the answer.",
];

/** 手順 3 の答えの読み方。4 つの語は answer-summary の SUMMARY_DO の、払う前の物。 */
export const CHECK_SELLER_DO_HEAD = ["summary.do", "What to do"] as const;
export const CHECK_SELLER_DO_ROWS: readonly (readonly [string, string])[] = [
  ["pay", "Pay this offer, inside your own limit."],
  ["compare_first", "Compare the 402 with the record first."],
  ["ask_user", "Ask the person before you pay."],
  ["do_not_pay", "Do not pay."],
];

export const CHECK_SELLER_BEFORE_SIGN_TITLE = "Your code already pays with @x402/fetch or @x402/axios?";

export const CHECK_SELLER_BEFORE_SIGN_CODE = `import { wrapFetchWithPayment, x402Client, x402HTTPClient } from "@x402/fetch";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { vet402BeforeSign } from "@vet402/sdk";

const client = new x402Client().register("eip155:8453", new ExactEvmScheme(account));
const http = vet402BeforeSign(client, new x402HTTPClient(client));
const directFetch: typeof fetch = (input, init) => fetch(input, { ...init, redirect: "error" });
const fetchWithPayment = wrapFetchWithPayment(directFetch, http);`;

export const CHECK_SELLER_BEFORE_SIGN_BODY =
  "vet402BeforeSign asks vet402 about the URL you called before the wallet signs. When it stops, nothing is signed. account is your own viem account. It needs no change in the x402 packages. Options and limits: https://www.npmjs.com/package/@vet402/sdk";

export const CHECK_SELLER_PROBE_COMMAND_GET = `curl -si '${CHECK_SELLER_LIVE_402_URL}'`;

export const CHECK_SELLER_PROBE_COMMAND = `curl -si -X POST '${EXAMPLE_SELLER_URL}' -H 'content-type: application/json' -d '{}'`;

export const CHECK_SELLER_DECODE_PAYMENT_REQUIRED = `${CHECK_SELLER_PROBE_COMMAND} | tr -d '\\r' | awk 'tolower($1)=="payment-required:"{print $2; exit}' | base64 -d | python3 -m json.tool`;

/** The Base entry of accepts[] from EXAMPLE_SELLER_URL (December 2026), without the fields the page does not use. */
export const CHECK_SELLER_SAMPLE_ACCEPT =
  '{"scheme":"exact","network":"eip155:8453","amount":"7000","asset":"0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913","payTo":"0x6d6E695b09861467c7d462f5AAF31cF3540B9192"}';

export const CHECK_SELLER_PROBE_NOTE =
  "The first command is a GET seller, the second a POST seller. Use the one that fits yours and put your seller's URL in it. Keep the URL inside the single quotes, and in the URL write ' as %27. Expect HTTP 402. This request pays nothing.";

export const CHECK_SELLER_DECODE_NOTE = `Read the offers in accepts[]. PAYMENT-REQUIRED is base64 JSON, and this command prints it for a live seller. The offer below and the check after it are the same seller:`;

/** 冒頭の答え（手順）。最初の語の意味は src/lib/front-door/entry.ts と同じ。 */
export const CHECK_SELLER_STEPS: readonly string[] = [
  "Call the seller once with no payment header: GET with the first command on this page, or POST with a JSON body using the second, whichever the seller documents. Expect HTTP 402. The 402 to read here is the seller's.",
  "Decode PAYMENT-REQUIRED and check the field table: resource.url, network, asset, amount against the listed price, payTo against the address the seller publishes. If a row says do not pay, stop. If it says ask your user, ask before you pay. The rows about verified_terms come in step 4. When vet402 does not answer or has no record, follow NO RECORD in step 3.",
  `Run the vet402 check command with the same URL. Read recommendation. A mismatch in step 2 is still do not pay. vet402 ALLOW cannot override that. ALLOW: go to step 4. WARN: hold the payment, show reason_codes to your user and ask. BLOCK: do not pay. NO RECORD (recommendation null, or not_in_catalog true): ${NO_RECORD_STEP} NOT CHECKED (HTTP status other than 200, or no JSON): the URL was not checked, do not pay on it. A 402 from vet402.com is vet402's own free limit. It is separate from the seller's 402.`,
  "Pay only when step 2 finds no mismatch and step 3 sent you here. When verified_terms is present, compare it with the 402 you hold. A different recipient, asset, network or scheme, or a higher amount in the same units: do not pay. On Hedera the units cannot be compared, so ask your user. When verified_terms is null, NO RECORD in step 3 decides.",
];

export const CHECK_SELLER_COMMAND = `curl -sLG '${SITE_URL}/api/v1/check' --data-urlencode 'url=${EXAMPLE_SELLER_URL}'`;

export const CHECK_SELLER_COMMAND_NOTE =
  "Use the same seller URL as in the 402 probe. Keep it inside the single quotes, and in the URL write ' as %27. curl encodes the rest.";