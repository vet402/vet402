// Shared definitions for the three L1 delivered-share denominators (2026-12-03 eval P0-5).
// HTML (/, /observatory/state), GET /api/v1/observatory/state (`l1Rates`), and public/llms.txt
// import from here so the wording cannot drift.
import type { DeliveredRates } from "@/lib/observatory/delivered-rates";

export type L1DeliveredRateRowId = "attempts" | "notHeld" | "finalOutcome";

export type L1DeliveredRateRowCopy = {
  id: L1DeliveredRateRowId;
  /** Short column heading on the public table. */
  heading: string;
  /** One sentence; matches the state API disclaimer and OpenAPI. */
  definition: string;
  pctField: keyof Pick<
    DeliveredRates,
    "deliveredOfAttemptsPct" | "deliveredOfNotHeldPct" | "deliveredOfFinalOutcomePct"
  >;
  denominatorField: keyof DeliveredRates["denominators"];
};

/** Table rows in display order (widest denominator first). */
export const L1_DELIVERED_RATE_ROWS: readonly L1DeliveredRateRowCopy[] = [
  {
    id: "attempts",
    heading: "Share of all paid attempts",
    definition:
      "Denominator is l1.attempts minus l1.settledResultUnseen (settled rows where vet402 did not see the result), including held attempts (l1.inconclusive) and attempts awaiting on-chain re-read (l1.awaitingReread).",
    pctField: "deliveredOfAttemptsPct",
    denominatorField: "attempts",
  },
  {
    id: "notHeld",
    heading: "Share excluding held attempts",
    definition:
      "Denominator is l1.attempts minus l1.inconclusive (attempts vet402 held, not counted against the seller) minus l1.settledResultUnseen. Awaiting on-chain re-read stays in the denominator.",
    pctField: "deliveredOfNotHeldPct",
    denominatorField: "notHeld",
  },
  {
    id: "finalOutcome",
    heading: "Share of attempts with a final outcome",
    definition:
      "Denominator is l1.attempts minus l1.inconclusive minus l1.awaitingReread minus l1.settledResultUnseen (attempts with a counted, final outcome whose result vet402 saw).",
    pctField: "deliveredOfFinalOutcomePct",
    denominatorField: "finalOutcome",
  },
] as const;

/** llms.txt Key figures bullet (no live numbers; cite state JSON). */
export const LLMS_KEY_FIGURES_L1_RATES =
  "L1 delivered share (`l1Rates` on https://vet402.com/api/v1/observatory/state): `deliveredOfAttemptsPct` (delivered over `l1.attempts`), `deliveredOfNotHeldPct` (delivered over attempts minus `l1.inconclusive`), and `deliveredOfFinalOutcomePct` (delivered over attempts minus `l1.inconclusive` minus `l1.awaitingReread`), each denominator minus `l1.settledResultUnseen` since rate_formula ratio-pct1-v2 (rules 2026-12-08.1). Numerators and denominators are `l1.delivered` and `l1Rates.denominators`. The same three rows appear in a table on https://vet402.com/observatory/state. https://vet402.com/ shows `l1.delivered` over `l1.settled`. Cite `retrievedAt` from the state JSON.";