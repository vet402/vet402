import type { Account, Hex } from "viem";
import {
  SUBCONTRACT_BIND_ROLE,
  SUBCONTRACT_BIND_TYPES,
  subcontractBindDomain,
} from "@/lib/parent-order-ref/eip712";

/** Test and integrator helper: intermediary B signs SubcontractBind for a child order. */
export async function signSubcontractBind(
  account: Account,
  input: {
    chainId: number;
    childPaymentInfoHash: Hex;
    parentCommitment: Hex;
    issuedAt: number;
  },
): Promise<Hex> {
  if (!account.signTypedData) {
    throw new Error("account cannot sign typed data");
  }
  return account.signTypedData({
    domain: subcontractBindDomain(input.chainId),
    types: SUBCONTRACT_BIND_TYPES,
    primaryType: "SubcontractBind",
    message: {
      childPaymentInfoHash: input.childPaymentInfoHash,
      parentCommitment: input.parentCommitment,
      role: SUBCONTRACT_BIND_ROLE,
      issuedAt: BigInt(input.issuedAt),
    },
  });
}