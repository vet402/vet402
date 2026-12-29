// Discovery metadata for GET /api/v1/paid/find.
// Listing happens when verify/settle send this document to the CDP facilitator
// (same path as paid/check). Payment terms are not set here.
//
// Price is 2000 atomic USDC (0.002) because that is the amount paid/check already
// settles on Base, and the work order's guide is that amount. The answer lists
// at most three sellers because that is the free find cap (FIND_MAX_ALTERNATIVES).
// The description leads with the question agents type when they search Bazaar.
import { routeUrlOnly } from "@/lib/paid-check/bazaar";

export const PAID_FIND_PRICE_ATOMIC = "2000";
export const PAID_FIND_SERVICE_NAME = "vet402 find an API";
export const PAID_FIND_DESCRIPTION =
  "Which x402 API will actually deliver for this task? Ask in plain words, for example \"which weather API delivers\", and get up to 3 APIs vet402 paid for with its own money in the last 30 days, each 80%+ delivered, ordered by fit and then by delivery, with price, network and how to call it. No match, no charge. 0.002 USDC per search on Base. No account, no API key.";

export const PAID_FIND_TAGS = ["which-api-delivers", "job-to-api", "find-x402", "delivered-rate", "x402-discovery"] as const;

const EXAMPLE_QUERY = "weather";

const OUTPUT_EXAMPLE = {
  basis: "q",
  input: EXAMPLE_QUERY,
  query_terms: [EXAMPLE_QUERY],
  alternatives: [
    {
      url: "https://api.example.com/weather",
      seller_description: "Weather forecast",
      text_source: "seller",
      price_usd: 0.01,
      network: "eip155:8453",
      delivered_30d: 8,
      paid_attempts_30d: 10,
      result_unseen_30d: 0,
      delivered_rate_pct: 80,
      last_paid_test_at: "2026-12-01T00:00:00.000Z",
      record_url: "https://vet402.com/observatory/e/example",
      rank: 1,
      next: null,
      call_with: {
        method: "GET",
        url: "https://api.example.com/weather",
        query: { q: "tokyo" },
        body: null,
        source: "catalog",
        reason: null,
      },
    },
  ],
};

export function paidFindBazaarInfo() {
  return {
    input: {
      type: "http" as const,
      method: "GET" as const,
      queryParams: { q: EXAMPLE_QUERY },
    },
    output: { type: "json" as const, example: OUTPUT_EXAMPLE },
  };
}

export function paidFindBazaarSchema() {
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
              q: { type: "string", description: "The job in plain words, 3 to 80 characters." },
              url: { type: "string", description: "An https seller URL. Send q or url, not both." },
            },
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

export function paidFindResource(resourceUrl: string) {
  return {
    url: routeUrlOnly(resourceUrl),
    description: PAID_FIND_DESCRIPTION,
    mimeType: "application/json",
    serviceName: PAID_FIND_SERVICE_NAME,
    tags: [...PAID_FIND_TAGS],
    iconUrl: "https://vet402.com/icon.png",
  };
}

export function paidFindBazaarExtension() {
  return { info: paidFindBazaarInfo(), schema: paidFindBazaarSchema() };
}

export function paidFindDiscovery(resourceUrl: string) {
  return { resource: paidFindResource(resourceUrl), bazaar: paidFindBazaarExtension() };
}
