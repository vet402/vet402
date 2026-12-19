import type { MandateV1 } from "./types";

export type MandateZkRangeResult = { ok: true; within_budget: boolean } | { ok: false };

export type MandateZkRangeVerifier = (
  mandate: MandateV1,
  requestedAmountBase: string,
) => Promise<MandateZkRangeResult>;

let testVerifier: MandateZkRangeVerifier | null = null;

/** Tests inject a range-proof verifier. Production has no verification key (SPEC_GAP). */
export function setMandateZkRangeVerifierForTests(verifier: MandateZkRangeVerifier | null): void {
  testVerifier = verifier;
}

/**
 * SPEC_GAP: spec_v2.2.md §4.4 lines 785-788 select groth16_bn254, but no
 * verification key or circuit is specified. Production cannot verify.
 */
export async function verifyMandateZkRange(
  mandate: MandateV1,
  requestedAmountBase: string,
): Promise<MandateZkRangeResult | "unavailable"> {
  if (testVerifier) return testVerifier(mandate, requestedAmountBase);
  return "unavailable";
}
