// Body of /.well-known/x402 (src/app/.well-known/x402/route.ts). Kept out of the route
// file, which may only export route handlers and config.
import { keylessDailyNote } from "@/lib/api/keyless-limits";
import { PRO_KEYLESS_PATH } from "@/lib/billing/pro-keyless-plan";
import { proKeylessOfferSentence, proUsdcClientCapNote } from "@/lib/billing/pro-usdc-copy";
import { PAID_CHECK_DESCRIPTION } from "@/lib/paid-check/bazaar";
import { PAID_FIND_DESCRIPTION } from "@/lib/paid-find/bazaar";
import { rwaUsdgLaneOpen } from "@/lib/rwa-usdg-lane";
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
      ...(rwaUsdgLaneOpen() ? [`${site}/api/v1/rwa/paid/facts/${RWA_DEMO_WALLET}`] : []),
      `${site}${PRO_KEYLESS_PATH}`,
    ],
    instructions:
      `Methods: every URL in resources takes GET except ${site}${PRO_KEYLESS_PATH}, which takes POST. GET /api/v1/paid/check?url=<seller URL>: ${PAID_CHECK_DESCRIPTION} GET /api/v1/paid/find?q=<job>: ${PAID_FIND_DESCRIPTION} The free key-less copy of the seller check is GET /api/v1/check.${keylessDailyNote()} The RWA routes return Robinhood Chain Stock Token facts for one wallet. Full spec: ` +
      `${site}/openapi.json ${proKeylessOfferSentence()} ${proUsdcClientCapNote()}`,
  };
}
