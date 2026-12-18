// Public sentence for buying Pro with USDC. Display only.
// Amount, chain, and days come from the payment constants and the pinned USDC asset.
// docs/openapi.yaml buyProWithUsdc is the spec. tests/pro-usdc-copy.test.ts locks the sentence to it.
import { apiEndpointId } from "@/lib/docs/api-endpoints-toc";
import { pinnedAssetFor } from "@/lib/diagnose/assets";
import { chainLabel, usdcAssetForNetwork } from "@/lib/observatory/chains";
import { PRO_KEYLESS_PATH, PRO_KEYLESS_TERMS } from "@/lib/billing/pro-keyless-plan";
import {
  PRO_USDC_NETWORK,
  PRO_USDC_PATH,
  PRO_USDC_PERIOD_DAYS,
  PRO_USDC_PRICE_ATOMIC,
} from "@/lib/billing/pro-usdc-plan";
import { SITE_URL } from "@/lib/site-url";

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

/** Absolute URL of the keyless Pro purchase. Display only. */
export const PRO_KEYLESS_PUBLIC_URL = `${SITE_URL}${PRO_KEYLESS_PATH}`;

/**
 * Keyless Pro, for readers who have no API key. Same price, chain, and term as
 * proUsdcOfferSentence. Numbers come from PRO_KEYLESS_TERMS.
 */
export function proKeylessOfferSentence(): string {
  return `Pay ${proUsdcWholeUnits()} USDC on ${chainLabel(PRO_KEYLESS_TERMS.network)} for ${PRO_KEYLESS_TERMS.periodDays} days of Pro with no API key, no card and no renewal: POST ${PRO_KEYLESS_PATH} (x402 v${PRO_KEYLESS_TERMS.x402Version}, ${PRO_KEYLESS_TERMS.scheme}, ${PRO_KEYLESS_TERMS.network}).`;
}

/** Clause appended to a free-limit message. Starts with a space. */
export function proKeylessLimitClause(): string {
  return ` Pay ${proUsdcWholeUnits()} USDC for ${PRO_KEYLESS_TERMS.periodDays} days of Pro with no API key at ${PRO_KEYLESS_PUBLIC_URL}.`;
}

/** Anchor of POST /api/v1/billing/pro/keyless on /docs/api. Same id function as the endpoint card. */
export const PRO_KEYLESS_DOCS_HREF = `/docs/api#${apiEndpointId("POST", PRO_KEYLESS_PATH)}`;

/** Anchor of POST /api/v1/billing/pro/usdc on /docs/api. Same id function as the endpoint card. */
export const PRO_USDC_DOCS_HREF = `/docs/api#${apiEndpointId("POST", PRO_USDC_PATH)}`;

/**
 * Buyer-side cap (2026-12-14). The x402Client in @x402/core refuses to sign a payment above $1 by default
 * (DEFAULT_MAX_AMOUNT_PER_PAYMENT "$1"; option spendControls.maxAmountPerPayment: Money | false; checked in
 * @x402/core 2.27.0 and 2.31.0, README "Spend controls"). @x402/fetch's wrapFetchWithPaymentFromConfig takes the
 * same config. tests/eip3009-window-standard-client.test.ts signs Pro with the real client at this cap.
 */
export function proUsdcClientCapSetting(): string {
  return `spendControls: { maxAmountPerPayment: "$${proUsdcWholeUnits()}" }`;
}

/** One public line next to the Pro payment terms. No we/our/us. */
export function proUsdcClientCapNote(): string {
  return `The x402Client in @x402/core (used by @x402/fetch) refuses to sign a payment above $1 by default, so a buyer paying ${proUsdcWholeUnits()} USDC for Pro raises that cap in the client config: ${proUsdcClientCapSetting()}.`;
}

/** The client config as one code sample for the docs. */
export function proUsdcClientCapSnippet(): string {
  return [
    `import { wrapFetchWithPaymentFromConfig } from "@x402/fetch";`,
    `import { ExactEvmScheme } from "@x402/evm/exact/client";`,
    ``,
    `const fetchWithPayment = wrapFetchWithPaymentFromConfig(fetch, {`,
    `  schemes: [{ network: "eip155:8453", client: new ExactEvmScheme(account) }],`,
    `  ${proUsdcClientCapSetting()},`,
    `});`,
  ].join("\n");
}
