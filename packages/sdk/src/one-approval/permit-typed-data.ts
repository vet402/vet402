/**
 * Permit2 AllowanceTransfer PermitSingle EIP-712.
 * Types: Uniswap/permit2 src/libraries/PermitHash.sol (commit d4f55d829a93).
 * Domain: src/EIP712.sol (name, chainId and verifyingContract, no version).
 */
import type { TypedDataDefinition } from "viem";
import { hashTypedData } from "viem";
import { MAX_SIG_DEADLINE_MS, PERMIT2_ADDRESS } from "./constants.js";
import type { ValidatedOneApprovalTerms } from "./types.js";

export const PERMIT_SINGLE_PRIMARY_TYPE = "PermitSingle" as const;

export const permitSingleTypes = {
  PermitSingle: [
    { name: "details", type: "PermitDetails" },
    { name: "spender", type: "address" },
    { name: "sigDeadline", type: "uint256" },
  ],
  PermitDetails: [
    { name: "token", type: "address" },
    { name: "amount", type: "uint160" },
    { name: "expiration", type: "uint48" },
    { name: "nonce", type: "uint48" },
  ],
} as const;

export type PermitSingleTypedDataMessage = {
  details: {
    token: `0x${string}`;
    amount: bigint;
    expiration: number;
    nonce: number;
  };
  spender: `0x${string}`;
  sigDeadline: bigint;
};

export type PermitTypedDataInput = {
  terms: ValidatedOneApprovalTerms;
  nonce: number;
  nowMs: number;
  /** Until when the signed permit can be sent. At most 15 minutes from now, and never after the terms end. */
  sigDeadlineMs: number;
};

export function permitSingleMessage(input: PermitTypedDataInput): PermitSingleTypedDataMessage {
  const { nonce, nowMs, sigDeadlineMs } = input;
  if (!Number.isSafeInteger(nonce) || nonce < 0 || nonce >= 2 ** 48) throw new Error("invalid_nonce");
  if (
    !Number.isSafeInteger(nowMs) ||
    !Number.isSafeInteger(sigDeadlineMs) ||
    sigDeadlineMs <= nowMs ||
    sigDeadlineMs > nowMs + MAX_SIG_DEADLINE_MS ||
    sigDeadlineMs > input.terms.expiresAtMs
  ) {
    throw new Error("invalid_sig_deadline");
  }
  const expirationSec = Math.floor(input.terms.expiresAtMs / 1000);
  const sigDeadlineSec = BigInt(Math.floor(sigDeadlineMs / 1000));
  return {
    details: {
      token: input.terms.token,
      amount: input.terms.totalUnits,
      expiration: expirationSec,
      nonce: input.nonce,
    },
    spender: input.terms.spender,
    sigDeadline: sigDeadlineSec,
  };
}

export function permitTypedDataDomain(chainId: number) {
  return {
    name: "Permit2",
    chainId,
    verifyingContract: PERMIT2_ADDRESS,
  } as const;
}

export function permitTypedData(input: PermitTypedDataInput) {
  const chainId = input.terms.chain_id;
  return {
    types: permitSingleTypes,
    primaryType: PERMIT_SINGLE_PRIMARY_TYPE,
    domain: permitTypedDataDomain(chainId),
    message: permitSingleMessage(input),
  } as const satisfies TypedDataDefinition<typeof permitSingleTypes, "PermitSingle">;
}

export function permitTypedDataHash(input: PermitTypedDataInput): `0x${string}` {
  const message = permitSingleMessage(input);
  return hashTypedData({
    domain: permitTypedDataDomain(input.terms.chain_id),
    types: permitSingleTypes,
    primaryType: PERMIT_SINGLE_PRIMARY_TYPE,
    message,
  });
}
