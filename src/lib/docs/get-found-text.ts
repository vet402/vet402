// ============================================================
// /docs/get-found の文（2026-12-30）。有料の API を出したばかりの売り手と、そのコーディング AI が読む 1 枚。
// 時刻は listing-sources.ts と vercel.json、額は budget.ts と max-purchase-units.ts の値。tests/get-found-1230.test.ts が突き合わせる。
// 毎日変わる数は書かず、読む口（observatory/state の欄）を示す。約束・順位・優遇は書かない。
// CDP の条件は一次の文書を 2026-12-30 に読んだ物: docs.cdp.coinbase.com/x402/seller/get-discovered.md と facilitator.md。
// 402 Index・Circle・MPP の載せ方も同じ日に各社の文書で読んだ。
// 入口: GET_FOUND_SERVER_CODE、GET_FOUND_CATALOGS、GET_FOUND_TIMES、DOCS_GET_FOUND_*。
// ============================================================
import type { DocTableData } from "@/lib/docs/safe-pay-details";
import { CDP_GET_DISCOVERED_URL, listingSource, syncTimesText } from "@/lib/observatory/listing-sources";
import { MAX_PER_PURCHASE_UNITS } from "@/lib/observatory/max-purchase-units";
import { usdOfUnits } from "@/lib/sellers/seller-plan-covers-units";
import { SITE_URL } from "@/lib/site-url";

/** 実績の無い売り手への 1 件の上限。budget.ts は頁から読まず、試験で同じ値だと確かめる。 */
export const GET_FOUND_FIRST_LIMIT = "$0.10";
/** 1 件の上限は環境変数で変わる（本番は $0.25）。/sellers/plan と同じ値を読む。 */
export const GET_FOUND_CALL_LIMIT = usdOfUnits(MAX_PER_PURCHASE_UNITS);

export const DOCS_GET_FOUND_TITLE = "Get your paid API found";
export const DOCS_GET_FOUND_DESCRIPTION =
  "Declare what your x402 URL takes and returns, get it into a catalog that agents read, test it before release, and see when a vet402 record can appear.";

export const GET_FOUND_INSTALL =
  "npm i express @x402/express@2.35.0 @x402/core@2.35.0 @x402/evm@2.35.0 @x402/svm@2.35.0 @x402/extensions@2.35.0 @coinbase/cdp-sdk@1.65.0";

export const GET_FOUND_SERVER_CODE = `import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { bazaarResourceServerExtension, declareDiscoveryExtension } from "@x402/extensions/bazaar";
import { createCdpFacilitatorClient } from "@coinbase/cdp-sdk/x402";

const payTo = process.env.X402_PAY_TO;
if (!payTo) throw new Error("Set X402_PAY_TO to your address on Base");

const server = new x402ResourceServer(createCdpFacilitatorClient())
  .register("eip155:8453", new ExactEvmScheme())
  .registerExtension(bazaarResourceServerExtension);

const app = express();
app.use(paymentMiddleware({
  "GET /v1/quote": {
    accepts: { scheme: "exact", price: "$0.01", network: "eip155:8453", payTo },
    description: "Example Co: latest price of one stock. Use it when you need a current quote.",
    mimeType: "application/json",
    extensions: declareDiscoveryExtension({
      input: { symbol: "AAPL" },
      inputSchema: {
        properties: { symbol: { type: "string", description: "Ticker symbol" } },
        required: ["symbol"],
      },
      output: {
        example: { symbol: "AAPL", price: 189.12 },
        schema: {
          properties: { symbol: { type: "string" }, price: { type: "number" } },
          required: ["symbol", "price"],
        },
      },
    }),
  },
}, server));

app.get("/v1/quote", (req, res) => {
  if (!req.query.symbol) return res.status(400).json({ error: "symbol is required" });
  res.json({ symbol: req.query.symbol, price: 189.12 });
});
app.listen(3000);
`;

export const GET_FOUND_DECLARE_TEXT =
  "Your 402 can carry more than a price. Say what the URL does, what it takes and what it returns, and an agent can call it without reading your docs. This server does that for one GET route on Base.";
export const GET_FOUND_RUN_TEXT =
  "Save it as server.mjs. Set CDP_API_KEY_ID and CDP_API_KEY_SECRET from the CDP portal, and X402_PAY_TO to the Base address that receives the money. For a POST route, add bodyType: \"json\" next to input.";
export const GET_FOUND_DECLARE_RULES = [
  "Start the description with your own name, then the job. CDP takes up to 500 characters and leaves out text that reads as an instruction to an agent.",
  "Give an example input that works. vet402 sends the declared example when it buys, and CDP's index calls your route with it.",
  "Answer 402 before you check the input. A 400 on an empty unpaid call can keep a route out.",
  "List a key as required in the output when each answer has it. vet402 compares the paid answer with this list.",
] as const;

export const GET_FOUND_BAZAAR_TEXT =
  "The CDP Bazaar is a public catalog that agents search and vet402 reads. CDP decides what enters it. Its docs name these steps:";
export const GET_FOUND_BAZAAR_STEPS = [
  "Serve the route at a public HTTPS address on a domain you keep.",
  "Settle payments through the CDP Facilitator, as in the code above.",
  "Make one paid request to each route you want listed. The first settled payment starts the indexing, which takes up to 15 minutes.",
  "Keep it in use. A route with no settled payment for 30 days leaves the catalog.",
] as const;
export { CDP_GET_DISCOVERED_URL };

const EXAMPLE = "https://api.example.com/v1/quote?symbol=AAPL";
export const GET_FOUND_LINT_CODE = `npx vet402 lint '${EXAMPLE}'`;
export const GET_FOUND_LINT_TEXT =
  "Reads your 402 from your own computer. Exit code 0 is a pass, 1 a fail, 2 could not tell. It works on http://localhost:3000 too.";
export const GET_FOUND_DIAGNOSE_CODE = `curl -sLG '${SITE_URL}/api/v1/diagnose' --data-urlencode 'url=${EXAMPLE}' --data-urlencode 'method=GET'`;
export const GET_FOUND_DIAGNOSE_TEXT =
  "Sends one unpaid request and says how to fix each part of the 402 that failed. It does not look at the declared input and output. For those, use the next one.";
export const GET_FOUND_VALIDATE_CODE = `curl -sL -X POST https://api.cdp.coinbase.com/platform/v2/x402/validate \\
  -H 'Content-Type: application/json' \\
  -d '{"resource":"${EXAMPLE}","method":"GET"}'`;
export const GET_FOUND_VALIDATE_TEXT =
  "CDP's own test, with no key. Look for valid: true and simulation.outcome: \"accepted\". Passing it does not list the route.";

const BAZAAR = listingSource("cdp_bazaar");
const OTHERS_AT = syncTimesText(listingSource("circle_discovery").sync_times_utc);

export const GET_FOUND_TIMES_TEXT =
  "vet402 promises no date for a first record. These are the scheduled steps, in UTC. A listing can wait several rounds at each one.";
export const GET_FOUND_TIMES: DocTableData = {
  label: "From a first sale to a vet402 record",
  head: ["Step", "When it runs"],
  rows: [
    ["vet402 reads the CDP Bazaar", `Each 2 hours, from ${BAZAAR.sync_times_utc[0]}. One full read takes several runs.`],
    ["vet402 reads the other catalogs", `Once a day, at ${OTHERS_AT}`],
    ["Free check of the 402", "10:30, and 00:30, 02:30, 06:30, 14:30, 18:30 and 22:30 with listings not checked in the last 7 days first"],
    ["Paid purchase", "12:00, inside a budget for the day. Some days have more runs."],
    ["Payment read again on its chain", "14:00"],
  ],
};
export const GET_FOUND_QUEUE_TEXT = "To see how much is waiting today, read these fields:";
export const GET_FOUND_QUEUE_CODE = `curl -sL '${SITE_URL}/api/v1/observatory/state'`;
export const GET_FOUND_QUEUE_FIELDS: DocTableData = {
  label: "Fields of observatory/state",
  head: ["Field", "What it counts"],
  rows: [
    ["measurementAge.l0.activeEndpoints", "Listings vet402 can check"],
    ["measurementAge.l0.never", "Of those, listings with no check yet"],
    ["measurementAge.l1.resourceKeysWithPurchase", "Listings with a paid try on record"],
    ["measurementAge.l1.purchasedWithin30d", "Of those, tried in the last 30 days"],
  ],
};

export const GET_FOUND_ORDER_TEXT = `vet402 buys a listing after its latest free check passed. A Base seller with no paid try on record gets one purchase ahead of the order by demand, from its cheapest listing priced in USDC on Base. After those come listings with no try yet, sorted by their buyers and calls in the last 30 days. Until a seller has a track record, vet402 pays up to ${GET_FOUND_FIRST_LIMIT} for one call, and ${GET_FOUND_CALL_LIMIT} after that. A listing above the limit waits without a row, and that says nothing about the seller.`;

const CIRCLE_URL = "https://developers.circle.com/agent-stack/agent-marketplace/get-listed";
const NOT_KNOWN = "Ask the operator of that list.";
/** 売り手が自分で載れるか。source は LISTING_SOURCES の全部（試験が過不足を見る）。 */
export const GET_FOUND_CATALOG_ROWS: readonly { sources: readonly string[]; name: string; can: string; how: string }[] = [
  { sources: ["cdp_bazaar"], name: "CDP Bazaar", can: "Yes", how: "Declare the route and settle through the CDP Facilitator, as above" },
  { sources: ["circle_discovery"], name: "Circle x402 discovery", can: "Yes, after review", how: `Circle's intake form: ${CIRCLE_URL}` },
  { sources: ["402index"], name: "402 Index", can: "Yes, after review", how: "POST https://402index.io/api/v1/register. vet402 reads part of this list on each run." },
  { sources: ["mpp_directory"], name: "MPP directory (Tempo)", can: "Yes, for MPP services", how: "A pull request, see List your service at https://mpp.dev/services" },
  { sources: ["celo_discovery", "blocky402_discovery", "rail402_discovery", "incentiv_discovery", "usebuy_catalog"], name: "Celo facilitator, Blocky402, Rail402, Incentiv, Usebuy", can: "vet402 has not confirmed it", how: NOT_KNOWN },
  { sources: ["seller_well_known"], name: "/.well-known/x402 on a seller's host", can: "No", how: "vet402 reads this file on a short list of hosts it chose. Putting the file on your host does not add you." },
  { sources: ["celo_8004_registration"], name: "ERC-8004 registrations on Celo", can: "No", how: "A short list vet402 keeps by hand" },
];
export const GET_FOUND_CATALOGS: DocTableData = {
  label: "Catalogs vet402 reads",
  head: ["Catalog", "Can you add yourself?", "How"],
  rows: GET_FOUND_CATALOG_ROWS.map((r) => [r.name, r.can, r.how]),
};
export const GET_FOUND_CATALOGS_TEXT = "One catalog is enough. There is no form to join vet402 and no fee.";

export const GET_FOUND_RECORD_CODE = `curl -sLG '${SITE_URL}/api/v1/check' --data-urlencode 'url=${EXAMPLE}'
curl -sL '${SITE_URL}/sellers/api.example.com'`;
export const GET_FOUND_RECORD_TEXT =
  "The first line is the verdict on one URL. NO RECORD means that no catalog vet402 reads has it yet. The second is your host in short text. curl, Python, Node and similar tools get text there. With another tool or a browser name, send Accept: text/markdown.";

export const GET_FOUND_ASK_TEXT = `You can ask for a free test purchase, also for a URL that is new or in no catalog. It works for USDC on Base or Celo, up to ${GET_FOUND_CALL_LIMIT} for the call. A person reads each request. If the 402 is one vet402 can pay, vet402 buys once and publishes the result on your host page, whatever comes back. It sends no mail and promises no date.`;
export const GET_FOUND_ASK_URL = `${SITE_URL}/sellers/plan#free-remeasure`;
