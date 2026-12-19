import { keccak256, toBytes, type Hex } from "viem";

const TAG = "vet402.groth16_bn254.range.v1";

/**
 * Test-only encoder that puts maxAmountBase in the first 32 bytes.
 * verifyMandate must not accept this format (spec_v2.2.md §1.2 line 58).
 */
export function encodeGroth16RangeProofStub(maxAmountBase: bigint): Hex {
  const maxHex = maxAmountBase.toString(16).padStart(64, "0");
  return `0x${maxHex}${keccak256(toBytes(TAG)).slice(2)}` as Hex;
}

export function zkRangeBudgetCommitment(nonce: Hex, maxAmountBase: bigint): Hex {
  return keccak256(toBytes(`${TAG}:${nonce}:${maxAmountBase.toString()}`));
}

export function verifyGroth16Bn254RangeProof(opts: {
  nonce: Hex;
  budget_commitment: Hex;
  requested_amount_base: string;
  zk_proof_hex: string;
}): boolean {
  const proof = opts.zk_proof_hex as Hex;
  if (!/^0x[0-9a-fA-F]+$/.test(proof) || proof.length < 2 + 64 + 2) return false;
  const maxHex = proof.slice(2, 2 + 64);
  let max: bigint;
  try {
    max = BigInt(`0x${maxHex}`);
  } catch {
    return false;
  }
  let requested: bigint;
  try {
    requested = BigInt(opts.requested_amount_base);
  } catch {
    return false;
  }
  const tag = proof.slice(2 + 64);
  const expectedTag = keccak256(toBytes(TAG)).slice(2);
  if (tag.toLowerCase() !== expectedTag.toLowerCase()) return false;
  if (requested > max) return false;
  const expectedCommitment = zkRangeBudgetCommitment(opts.nonce, max);
  return expectedCommitment.toLowerCase() === opts.budget_commitment.toLowerCase();
}