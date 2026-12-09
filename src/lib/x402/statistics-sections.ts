/** Shared copy for /x402/statistics (HTML, FAQ, and dataset JSON-LD). */

export const STATISTICS_PAGE_TITLE = "x402 statistics: paid purchases, settlement, and delivery";

export const STATISTICS_PAGE_DESCRIPTION =
  "Counts from vet402's real x402 purchases: attempts, on-chain settlement, delivery, and purchase results by chain, from the public observatory state.";

/** Verbatim from GET /api/v1/observatory/state disclaimer and /observatory/state prose. */
export const STATISTICS_DEFINITIONS = {
  attempts: "an attempt is a paid request whose payment was signed and sent, whatever the seller answered.",
  settled: "l1.settled is the transfer vet402 re-read on-chain.",
  delivered:
    "l1.delivered is a settled attempt whose paid request also answered HTTP 2xx other than 202 Accepted, with a non-empty body, or, since rules 2026-12-08.2, answered 202 Accepted and vet402 fetched the result URL and found it complete.",
  settledNotDelivered:
    "Settled minus delivered minus inconclusiveSettled minus settledResultUnseen counts settled rows that are not delivered, not inconclusive and whose answer vet402 saw (a 3xx, a 5xx or an empty 2xx body), not a 4xx vet402 could have malformed. l1.settledNotDelivered publishes that count directly. Before rules 2026-12-08.1 it also held 202 Accepted and rows with no HTTP status on record.",
  settledResultUnseen:
    "l1.settledResultUnseen counts settled rows where vet402 did not see the result: the paid request answered 202 Accepted and vet402 has not fetched a completed result, or no HTTP answer came back before vet402 stopped waiting. They do not count against the seller, except a 202 whose result URL vet402 found finally failed, which stays in this count and counts against the seller since rules 2026-12-09.1.",
  endpointsAttempted: "Distinct endpoints purchased from",
  endpointsDelivered:
    "l1.endpointsDelivered counts endpoints, active or not, with at least one delivered row.",
  byChain: "l1.byChain covers every chain an L1 attempt ran on and sums to the l1 totals.",
} as const;