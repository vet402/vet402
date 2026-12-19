import type { Hex } from "viem";
import { recoverMandateSigner } from "./eip712";
import type { MandateV1 } from "./types";

export type MandateIssuerVerifier = (mandate: MandateV1) => Promise<boolean>;

let testVerifier: MandateIssuerVerifier | null = null;

/** Tests inject an issuer verifier. Production stays fail-closed until spec names the issuer. */
export function setMandateIssuerVerifierForTests(verifier: MandateIssuerVerifier | null): void {
  testVerifier = verifier;
}

/**
 * ERC-1271 is required for deployed issuer accounts (spec_v2.2.md §4.4 line 784).
 * Without a principal address on mandate.v1, the call cannot be made.
 */
export async function verifyMandateIssuerErc1271(
  _principal: Hex,
  _mandate: MandateV1,
): Promise<boolean> {
  return false;
}

/**
 * SPEC_GAP: spec_v2.2.md §4.4 names issuer signature (line 787) and ERC-1271
 * for deployed accounts (line 784), but mandate.v1 has no principal address
 * (schema lines 797-839) and no rule that binds principal_commitment (line 820)
 * to an issuer. Fail closed: do not treat a recovered delegate signature as
 * issuer approval.
 */
export async function verifyMandateIssuer(mandate: MandateV1): Promise<boolean> {
  if (testVerifier) return testVerifier(mandate);
  const recovered = await recoverMandateSigner(mandate);
  if (recovered && recovered.toLowerCase() === mandate.delegate_agent.toLowerCase()) {
    return false;
  }
  return false;
}
