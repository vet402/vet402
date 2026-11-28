/** Shared copy for /x402/statistics (HTML, FAQ, and dataset JSON-LD). */

export const STATISTICS_PAGE_TITLE = "x402 statistics: paid purchases, settlement, and delivery";

export const STATISTICS_PAGE_DESCRIPTION =
  "Counts from vet402's real x402 purchases: attempts, on-chain settlement, delivery, and purchase results by chain, from the public observatory state.";

/** Verbatim from GET /api/v1/observatory/state disclaimer and /observatory/state prose. */
export const STATISTICS_DEFINITIONS = {
  attempts: "an attempt is a paid request whose payment was signed and sent, whatever the seller answered.",
  settled: "l1.settled is the transfer vet402 re-read on-chain.",
  delivered:
    "l1.delivered is a settled attempt whose paid request also answered HTTP 2xx other than 202 Accepted, with a non-empty body.",
  settledNotDelivered:
    "Settled minus delivered minus inconclusiveSettled counts settled rows that are not delivered and not inconclusive (5xx, 202 Accepted, an empty 2xx body, or no HTTP status on record), not a 4xx vet402 could have malformed. l1.settledNotDelivered publishes that count directly.",
  endpointsAttempted: "Distinct endpoints purchased from",
  endpointsDelivered:
    "l1.endpointsDelivered counts endpoints, active or not, with at least one delivered row.",
  byChain: "l1.byChain covers every chain an L1 attempt ran on and sums to the l1 totals.",
} as const;