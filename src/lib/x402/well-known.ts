// Body of /.well-known/x402 (src/app/.well-known/x402/route.ts). Kept out of the route
// file, which may only export route handlers and config.
import { SITE_URL } from "@/lib/site-url";

/** RWA demo wallet that answers 200 on the free route (fixtures/rwa/anchors/rwa-recon-0.3-76177721.json). */
const RWA_DEMO_WALLET = "0xE9B08727131E34010b34006c660D4c1B436EC25f";

export function x402WellKnownDocument(site: string = SITE_URL) {
  return {
    version: 1,
    resources: [
      `${site}/api/v1/paid/check`,
      `${site}/api/v1/paid/find`,
      `${site}/api/v1/rwa/paid/base/facts/${RWA_DEMO_WALLET}?chain=4663`,
      `${site}/api/v1/rwa/paid/facts/${RWA_DEMO_WALLET}`,
    ],
    instructions:
      "GET /api/v1/paid/check?url=<seller URL>: before your agent pays an x402 URL, get ALLOW, WARN or BLOCK from purchases vet402 made with its own money. 0.002 USDC on Base, not charged when vet402 has no record of the URL. GET /api/v1/paid/find?q=<job>: which x402 API should an agent call for this job. Same answer as the free GET /api/v1/find, up to three sellers, 0.002 USDC on Base, not charged when no seller matches. The free key-less copy of the seller check is GET /api/v1/check. The RWA routes return Robinhood Chain Stock Token facts for one wallet. Full spec: " +
      `${site}/openapi.json`,
  };
}
