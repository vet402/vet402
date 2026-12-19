import type { TypedDataDomain } from "viem";
import type { Hex } from "viem";

export const SUBCONTRACT_BIND_EIP712_DOMAIN_NAME = "Vet402SubcontractBind";
export const SUBCONTRACT_BIND_EIP712_VERSION = "1";
export const SUBCONTRACT_BIND_ROLE = "subcontract" as const;

export const SUBCONTRACT_BIND_TYPES = {
  SubcontractBind: [
    { name: "childPaymentInfoHash", type: "bytes32" },
    { name: "parentCommitment", type: "bytes32" },
    { name: "role", type: "string" },
    { name: "issuedAt", type: "uint64" },
  ],
} as const;

export function subcontractBindDomain(chainId: number): TypedDataDomain {
  return {
    name: SUBCONTRACT_BIND_EIP712_DOMAIN_NAME,
    version: SUBCONTRACT_BIND_EIP712_VERSION,
    chainId,
  };
}

export type SubcontractBindMessage = {
  childPaymentInfoHash: Hex;
  parentCommitment: Hex;
  role: typeof SUBCONTRACT_BIND_ROLE;
  issuedAt: bigint;
};