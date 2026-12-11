// Public sentence for buying Pro with USDC. Display only.
// Amount, chain, and days come from the payment constants and the pinned USDC asset.
// docs/openapi.yaml buyProWithUsdc is the spec. tests/pro-usdc-copy.test.ts locks the sentence to it.
import { apiEndpointId } from "@/lib/docs/api-endpoints-toc";
import { pinnedAssetFor } from "@/lib/diagnose/assets";
import { chainLabel, usdcAssetForNetwork } from "@/lib/observatory/chains";
import {
  PRO_USDC_NETWORK,
  PRO_USDC_PATH,
  PRO_USDC_PERIOD_DAYS,
  PRO_USDC_PRICE_ATOMIC,
} from "@/lib/billing/pro-usdc-plan";

/** x402 scheme named in the public sentence. The copy test requires openapi to say the same scheme. */
export const PRO_USDC_SCHEME = "exact";

/** Whole USDC units of PRO_USDC_PRICE_ATOMIC, using the pinned decimals for that network's USDC. */
export function proUsdcWholeUnits(): string {
  const asset = usdcAssetForNetwork(PRO_USDC_NETWORK);
  const pin = asset ? pinnedAssetFor(PRO_USDC_NETWORK, asset) : null;
  if (!pin) throw new Error("Pro USDC asset is not pinned");
  const scale = 10n ** BigInt(pin.decimals);
  const atomic = BigInt(PRO_USDC_PRICE_ATOMIC);
  if (atomic <= 0n || atomic % scale !== 0n) throw new Error("Pro USDC price is not a whole number of USDC");
  return (atomic / scale).toString();
}

/** One public sentence. No we/our/us. Numbers are not written a second time here. */
export function proUsdcOfferSentence(): string {
  return `Or pay ${proUsdcWholeUnits()} USDC on ${chainLabel(PRO_USDC_NETWORK)} for ${PRO_USDC_PERIOD_DAYS} days of Pro, no card and no renewal: POST ${PRO_USDC_PATH} with your API key (x402, ${PRO_USDC_SCHEME}).`;
}

/** Anchor of POST /api/v1/billing/pro/usdc on /docs/api. Same id function as the endpoint card. */
export const PRO_USDC_DOCS_HREF = `/docs/api#${apiEndpointId("POST", PRO_USDC_PATH)}`;
