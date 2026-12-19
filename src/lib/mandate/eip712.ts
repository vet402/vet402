import { encodeAbiParameters, getAddress, keccak256, parseAbiParameters, recoverAddress, type Hex } from "viem";
import type { MandateV1 } from "./types";

export const VET402_MANDATE_EIP712_NAME = "Vet402Mandate";
export const VET402_MANDATE_EIP712_VERSION = "1";

export const MANDATE_EIP712_TYPES = {
  Mandate: [
    { name: "type", type: "string" },
    { name: "adapter_kind", type: "string" },
    { name: "chain_id", type: "string" },
    { name: "nonce", type: "bytes32" },
    { name: "principal_commitment", type: "bytes32" },
    { name: "delegate_agent", type: "address" },
    { name: "disclosure_mode", type: "string" },
    { name: "proof_system", type: "string" },
    { name: "budget_commitment", type: "bytes32" },
    { name: "zk_proof_hex", type: "bytes" },
    { name: "allowed_origins_hash", type: "bytes32" },
    { name: "requires_refundability", type: "bool" },
    { name: "revocation_kind", type: "string" },
    { name: "revocation_locator", type: "string" },
    { name: "issued_at", type: "string" },
    { name: "expires_at", type: "string" },
  ],
} as const;

export function parseEvmChainId(chainId: string): number | null {
  const m = /^eip155:(\d+)$/.exec(chainId.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function delegateAddress(mandate: MandateV1): Hex {
  const raw = mandate.delegate_agent.startsWith("0x")
    ? mandate.delegate_agent
    : `0x${mandate.delegate_agent}`;
  return getAddress(raw as Hex);
}

function bytes32OrZero(hex: string | null): Hex {
  if (!hex) return `0x${"00".repeat(32)}` as Hex;
  return hex as Hex;
}

function bytesOrEmpty(hex: string | null): Hex {
  if (!hex) return "0x";
  return hex as Hex;
}

export function mandateTypedDataMessage(mandate: MandateV1) {
  return {
    type: mandate.type,
    adapter_kind: mandate.adapter_kind,
    chain_id: mandate.chain_id,
    nonce: mandate.nonce as Hex,
    principal_commitment: mandate.principal_commitment as Hex,
    delegate_agent: delegateAddress(mandate),
    disclosure_mode: mandate.disclosure_mode,
    proof_system: mandate.proof_system,
    budget_commitment: mandate.budget_commitment as Hex,
    zk_proof_hex: bytesOrEmpty(mandate.zk_proof_hex),
    allowed_origins_hash: bytes32OrZero(mandate.allowed_origins_hash),
    requires_refundability: mandate.requires_refundability,
    revocation_kind: mandate.revocation_source.kind,
    revocation_locator: mandate.revocation_source.locator,
    issued_at: mandate.issued_at,
    expires_at: mandate.expires_at,
  };
}

export function mandateEip712Domain(chainId: string) {
  const chainIdNum = parseEvmChainId(chainId);
  if (chainIdNum === null) throw new Error("mandate_chain_not_eip155");
  return {
    name: VET402_MANDATE_EIP712_NAME,
    version: VET402_MANDATE_EIP712_VERSION,
    chainId: chainIdNum,
    verifyingContract: "0x0000000000000000000000000000000000000000" as const,
  };
}

/**
 * Salted Keccak budget commitment for minimal mode.
 * Spec §4.4 line 787 names a Salted Keccak commitment. Salt stays with the issuer
 * and is not a mandate.v1 field. keccak(nonce, max) without salt lets a holder of
 * the public nonce brute-force the hidden cap.
 */
export function minimalBudgetCommitment(nonce: Hex, salt: Hex, maxAmountBase: bigint): Hex {
  const encoded = encodeAbiParameters(parseAbiParameters("bytes32, bytes32, uint256"), [
    nonce,
    salt,
    maxAmountBase,
  ]);
  return keccak256(encoded);
}

export function allowedOriginsHashForTargetOrigin(targetOrigin: string): Hex {
  return keccak256(new TextEncoder().encode(targetOrigin));
}

export async function mandateEip712Digest(mandate: MandateV1): Promise<Hex> {
  const domain = mandateEip712Domain(mandate.chain_id);
  const { hashTypedData } = await import("viem");
  return hashTypedData({
    domain,
    types: MANDATE_EIP712_TYPES,
    primaryType: "Mandate",
    message: mandateTypedDataMessage(mandate),
  });
}

let recoverCallCountForTests = 0;

export function mandateRecoverCallCountForTests(): number {
  return recoverCallCountForTests;
}

export function resetMandateRecoverCallCountForTests(): void {
  recoverCallCountForTests = 0;
}

export async function recoverMandateSigner(mandate: MandateV1): Promise<Hex | null> {
  recoverCallCountForTests += 1;
  try {
    const digest = await mandateEip712Digest(mandate);
    const recovered = await recoverAddress({
      hash: digest,
      signature: mandate.signature as Hex,
    });
    return getAddress(recovered);
  } catch {
    return null;
  }
}

/** True when the signature recovers to an EOA. Issuer binding is a separate check. */
export async function verifyMandateEip712Signature(mandate: MandateV1): Promise<boolean> {
  return (await recoverMandateSigner(mandate)) !== null;
}