// ============================================================
// Discovery metadata for GET /api/v1/paid/check (2026-12-08 owner decision).
// The 402 carries it so a buyer can echo it, and verify/settle send it to the CDP
// facilitator so Bazaar catalogs this route (x402 specs/extensions/bazaar.md:
// "If the extension is omitted, discovery cataloging will not occur").
// Payment terms (payTo, amount, network, facilitator) are not set here.
// ============================================================

export const PAID_CHECK_SERVICE_NAME = "vet402 seller reputation check";

/** Bazaar keeps at most 5 tags of 32 ASCII chars each. */
export const PAID_CHECK_TAGS = [
  "x402-seller-check",
  "verify-before-pay",
  "seller-reputation",
  "endpoint-delivery-record",
  "x402-trust",
] as const;

/**
 * Reason to use first. No counts here: they would go stale in Bazaar, which keeps
 * the metadata of the payment that listed it. Not "each ... tx linked": some
 * settled purchases (Circle Gateway) have no per-purchase tx.
 *
 * Search words (2026-12-29): the CDP catalog search matches the meaning of the whole listing, so
 * the words buyers type are here. Each word stands for a field of the answer:
 * "reliability" and "delivery record" are `delivery` and `l1_purchases`. "reputation" is the verdict
 * and `history` built from them, not a rating or reviews. The answer has no score and no fraud detection.
 */
export const PAID_CHECK_DESCRIPTION =
  "Did this x402 seller deliver when vet402 paid it? Check a seller's reputation and reliability before payment. The answer is an endpoint delivery record from purchases vet402 made with its own money, transaction linked where one exists, with ALLOW, WARN or BLOCK. It has no 0 to 100 rating and no user reviews. No cap per day, unlike the free check. 0.002 USDC per check on Base, no account. Not charged when vet402 has no record of the URL.";

export const PAID_CHECK_ICON_URL = "https://vet402.com/icon.png";

/** Seller URL used in the input example: listed, with an ALLOW answer on 2026-12-08. */
export const PAID_CHECK_EXAMPLE_SELLER = "https://api.exa.ai/search";

/**
 * Trimmed from a real free-route answer for PAID_CHECK_EXAMPLE_SELLER
 * (GET https://vet402.com/api/v1/check, 2026-12-08). The paid answer adds history on top.
 */
export const PAID_CHECK_OUTPUT_EXAMPLE = {
  canonical_url: "https://api.exa.ai/search",
  not_in_catalog: false,
  recommendation: "ALLOW",
  reason_codes: ["l0_pass", "l1_delivered", "l2_conform", "l2_conform_no_required_keys"],
  evidence_age: {
    last_delivered_at: "2026-12-14T00:00:00.000Z",
    days_since_last_delivery: 9.6,
    tier: "aging",
    text: "Content last came back on a paid test on 2026-12-14, 9.6 days before this answer.",
  },
};

export function paidCheckBazaarInfo() {
  return {
    input: {
      type: "http" as const,
      method: "GET" as const,
      queryParams: { url: PAID_CHECK_EXAMPLE_SELLER },
    },
    output: { type: "json" as const, example: PAID_CHECK_OUTPUT_EXAMPLE },
  };
}

export function paidCheckBazaarSchema() {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: {
          type: { type: "string", const: "http" },
          method: { type: "string", enum: ["GET"] },
          queryParams: {
            type: "object",
            properties: {
              url: { type: "string", description: "The x402 seller URL your agent is about to pay." },
            },
            required: ["url"],
          },
        },
        required: ["type", "method", "queryParams"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          type: { type: "string" },
          example: { type: "object" },
        },
        required: ["type"],
      },
    },
    required: ["input"],
  };
}

/** 掲載する URL は route そのもの（origin + pathname）。払い手が決めるクエリ・# は入れない（12/08 確認役の指摘）。鍵なしの超過分も使う。 */
export function routeUrlOnly(resourceUrl: string): string {
  try {
    const u = new URL(resourceUrl);
    return `${u.origin}${u.pathname}`;
  } catch {
    return resourceUrl.split(/[?#]/)[0];
  }
}

export function paidCheckResource(resourceUrl: string) {
  return {
    url: routeUrlOnly(resourceUrl),
    description: PAID_CHECK_DESCRIPTION,
    mimeType: "application/json",
    serviceName: PAID_CHECK_SERVICE_NAME,
    tags: [...PAID_CHECK_TAGS],
    iconUrl: PAID_CHECK_ICON_URL,
  };
}

export function paidCheckBazaarExtension() {
  return { info: paidCheckBazaarInfo(), schema: paidCheckBazaarSchema() };
}

/** What the route itself says about the resource; replaces whatever the payer sent. */
export function paidCheckDiscovery(resourceUrl: string) {
  return { resource: paidCheckResource(resourceUrl), bazaar: paidCheckBazaarExtension() };
}
