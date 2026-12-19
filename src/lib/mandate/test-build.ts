import type { Hex, PrivateKeyAccount } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { MandateV1 } from "./types";
import {
  mandateEip712Domain,
  mandateTypedDataMessage,
  MANDATE_EIP712_TYPES,
  minimalBudgetCommitment,
} from "./eip712";
import { encodeGroth16RangeProofStub, verifyGroth16Bn254RangeProof } from "./groth16-stub";
import { zkRangeBudgetCommitment } from "./groth16-stub";

export { verifyGroth16Bn254RangeProof };

/** Test issuer key (Anvil slot 0). Never use in production mandates. */
export const MANDATE_TEST_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;

export function mandateTestAccount(privateKey: Hex = MANDATE_TEST_PRIVATE_KEY): PrivateKeyAccount {
  return privateKeyToAccount(privateKey);
}

export async function signMandateV1(
  mandate: Omit<MandateV1, "signature">,
  account: PrivateKeyAccount = mandateTestAccount(),
): Promise<MandateV1> {
  const signature = await account.signTypedData({
    domain: mandateEip712Domain(mandate.chain_id),
    types: MANDATE_EIP712_TYPES,
    primaryType: "Mandate",
    message: mandateTypedDataMessage(mandate as MandateV1),
  });
  return { ...mandate, signature };
}

export async function buildMinimalExactMandate(opts: {
  amountBase: bigint;
  nonce?: Hex;
  expiresAt?: string;
  issuedAt?: string;
  targetOrigin?: string;
  revocationLocator?: string;
  account?: PrivateKeyAccount;
}): Promise<MandateV1> {
  const nonce = opts.nonce ?? (`0x${"11".repeat(32)}` as Hex);
  const issuedAt = opts.issuedAt ?? "2026-01-01T00:00:00.000Z";
  const expiresAt = opts.expiresAt ?? "2027-01-01T00:00:00.000Z";
  const delegate = `0x${(opts.account ?? mandateTestAccount()).address.slice(2).toLowerCase()}`;
  const targetOrigin = opts.targetOrigin ?? "https://seller.example";
  const { allowedOriginsHashForTargetOrigin } = await import("./eip712");
  const base: Omit<MandateV1, "signature"> = {
    type: "mandate.v1",
    adapter_kind: "ap2_intent_v0",
    chain_id: "eip155:8453",
    nonce,
    principal_commitment: (`0x${"22".repeat(32)}` as Hex),
    delegate_agent: delegate,
    disclosure_mode: "minimal",
    proof_system: "none",
    budget_commitment: minimalBudgetCommitment(nonce, opts.amountBase),
    zk_proof_hex: null,
    allowed_origins_hash: allowedOriginsHashForTargetOrigin(targetOrigin),
    requires_refundability: true,
    revocation_source: {
      kind: "https_signed_list",
      locator: opts.revocationLocator ?? "https://issuer.example/mandate-revocations.json",
    },
    issued_at: issuedAt,
    expires_at: expiresAt,
  };
  return signMandateV1(base, opts.account);
}

export async function buildZkRangeMandate(opts: {
  maxAmountBase: bigint;
  nonce?: Hex;
  account?: PrivateKeyAccount;
  targetOrigin?: string;
}): Promise<MandateV1> {
  const nonce = opts.nonce ?? (`0x${"33".repeat(32)}` as Hex);
  const delegate = `0x${(opts.account ?? mandateTestAccount()).address.slice(2).toLowerCase()}`;
  const targetOrigin = opts.targetOrigin ?? "https://seller.example";
  const { allowedOriginsHashForTargetOrigin } = await import("./eip712");
  const budget = zkRangeBudgetCommitment(nonce, opts.maxAmountBase);
  const proof = encodeGroth16RangeProofStub(opts.maxAmountBase);
  const base: Omit<MandateV1, "signature"> = {
    type: "mandate.v1",
    adapter_kind: "erc7710",
    chain_id: "eip155:8453",
    nonce,
    principal_commitment: (`0x${"44".repeat(32)}` as Hex),
    delegate_agent: delegate,
    disclosure_mode: "zk_range_proof",
    proof_system: "groth16_bn254",
    budget_commitment: budget,
    zk_proof_hex: proof,
    allowed_origins_hash: allowedOriginsHashForTargetOrigin(targetOrigin),
    requires_refundability: false,
    revocation_source: { kind: "https_signed_list", locator: "https://issuer.example/revocations.json" },
    issued_at: "2026-01-01T00:00:00.000Z",
    expires_at: "2027-01-01T00:00:00.000Z",
  };
  return signMandateV1(base, opts.account);
}