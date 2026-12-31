// ============================================================
// /docs/bazaar の文とコード（2026-12-31）。AgentKit と x402 Bazaar クライアントから vet402 の discovery を読む。
// コードは読者の機械で動く見本で、サーバーでは実行しない。npm の @coinbase/agentkit・@x402/core・@x402/extensions で書いたまま動かした物だけを置く。
// 変えたら tests/bazaar-page-1231.test.ts を通してから、npm 手順で動かし直す。
// ============================================================
import type { DocTableData } from "@/lib/docs/safe-pay-details";
import { SITE_URL } from "@/lib/site-url";

export const DOCS_BAZAAR_TITLE = "Search x402 APIs with vet402 discovery";
export const DOCS_BAZAAR_DESCRIPTION =
  "Point AgentKit or the x402 Bazaar client at vet402 for ranked discovery. No vet402 API key. Recheck the live 402 from each URL before you pay that seller.";

export const BAZAAR_LEAD =
  "vet402 serves Bazaar-shaped discovery at its site root so tools can list and search x402 APIs using delivery data from vet402 purchases.";

export const BAZAAR_AGENTKIT_INSTALL = "npm install @coinbase/agentkit@0.10.4";

export const BAZAAR_AGENTKIT = `import { AgentKit, CdpEvmWalletProvider, x402ActionProvider } from "@coinbase/agentkit";

// agentkit 0.10.4 stops the process when its usage report is refused (coinbase/agentkit#1531).
process.on("unhandledRejection", (error) => {
  if (!String((error as Error)?.stack).includes("sendAnalyticsEvent")) throw error;
});

// Reads CDP_API_KEY_ID, CDP_API_KEY_SECRET and CDP_WALLET_SECRET from the environment.
const walletProvider = await CdpEvmWalletProvider.configureWithWallet({
  networkId: "base-mainnet", // the default, base-sepolia, returns no services here
});

const agentKit = await AgentKit.from({
  walletProvider,
  actionProviders: [x402ActionProvider()],
});

const discover = agentKit
  .getActions()
  .find((action) => action.name === "X402ActionProvider_discover_x402_services")!;

// The list comes from this base URL. Payment goes to each seller's own facilitator.
const result = await discover.invoke({
  facilitator: "${SITE_URL}",
  keyword: "weather",
});
console.log(result);`;

export const BAZAAR_X402_INSTALL = "npm install @x402/core@2.35.0 @x402/extensions@2.35.0";

export const BAZAAR_X402 = `import { HTTPFacilitatorClient } from "@x402/core/http";
import { withBazaar } from "@x402/extensions/bazaar";

const client = withBazaar(new HTTPFacilitatorClient({ url: "${SITE_URL}" }));

const search = await client.extensions.bazaar.search({ query: "weather APIs" });
const catalog = await client.extensions.bazaar.listResources({ type: "http", limit: 5 });

console.log(search.resources.length, catalog.items.length);`;

export const BAZAAR_CURL = `curl -sS '${SITE_URL}/discovery/search?query=weather'`;

export const BAZAAR_CURL_RESPONSE = `{
  "x402Version": 2,
  "resources": [
    {
      "resource": "https://search.example/v1/weather",
      "type": "http",
      "x402Version": 2,
      "accepts": [
        {
          "scheme": "exact",
          "network": "eip155:8453",
          "amount": "10000",
          "asset": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
          "payTo": "0x1111111111111111111111111111111111111111"
        }
      ],
      "lastUpdated": "2026-12-01T00:00:00.000Z",
      "description": "Example weather search API",
      "extensions": {
        "vet402": {
          "recommendation": "ALLOW",
          "delivered_30d": 8,
          "paid_attempts_30d": 10,
          "record_url": "${SITE_URL}/observatory/e/00000000-0000-4000-8000-000000000001"
        }
      }
    }
  ],
  "pagination": { "limit": 10, "cursor": null }
}`;

/** Fields on each resource's extensions.vet402 (from discovery responses). */
export const BAZAAR_VET402_FIELDS: DocTableData = {
  label: "extensions.vet402 on each discovery resource",
  head: ["Field", "Meaning"],
  rows: [
    ["recommendation", "ALLOW or WARN from vet402 checks. BLOCK listings are omitted from both routes."],
    ["delivered_30d", "Purchases by vet402 in the last 30 days that returned content."],
    ["paid_attempts_30d", "Payment attempts by vet402 in the last 30 days. Compare with delivered_30d."],
    ["last_delivered_at", "ISO time of the latest delivered purchase, when known."],
    [
      "last_delivered_l2_schema",
      "match, mismatch, no_declaration or not_checked on that last delivered purchase (shape check against the seller declaration).",
    ],
    ["record_url", "Public page with the purchases behind these numbers."],
  ],
};

export const BAZAAR_NOTES: readonly string[] = [
  `Discovery host: use ${SITE_URL} for GET /discovery/search and GET /discovery/resources. Do not configure an x402 payment client or resource server to call ${SITE_URL}/verify or /settle. Those routes are not on vet402.`,
  `The payment terms in accepts are a saved copy. Before you pay, read the seller's live 402 response or call ${SITE_URL}/api/v1/check?url= with the resource URL.`,
];