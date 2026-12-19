import type { TypedDataDomain } from "viem";

/** EIP-712 domain for negotiation binds (separate from seller delivery / Protect settle types). */
export const AGREED_TERMS_EIP712_DOMAIN_NAME = "Vet402AgreedTerms";
export const AGREED_TERMS_EIP712_DOMAIN_VERSION = "1";

export const AGREED_TERMS_EIP712_TYPES = {
  AgreedTerms: [
    { name: "paymentInfoHash", type: "bytes32" },
    { name: "price", type: "uint256" },
    { name: "declarationHash", type: "bytes32" },
    { name: "deadline", type: "uint256" },
    { name: "buyerAgent", type: "address" },
    { name: "sellerAgreementKey", type: "address" },
    { name: "quoteRef", type: "bytes32" },
    { name: "chainId", type: "uint256" },
  ],
} as const;

export type AgreedTermsEip712Message = {
  paymentInfoHash: `0x${string}`;
  price: bigint;
  declarationHash: `0x${string}`;
  deadline: bigint;
  buyerAgent: `0x${string}`;
  sellerAgreementKey: `0x${string}`;
  quoteRef: `0x${string}`;
  chainId: bigint;
};

export function agreedTermsTypedDataDomain(chainId: bigint): TypedDataDomain {
  if (chainId <= 0n || chainId > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("agreed_terms_chain_id_out_of_range");
  }
  return {
    name: AGREED_TERMS_EIP712_DOMAIN_NAME,
    version: AGREED_TERMS_EIP712_DOMAIN_VERSION,
    chainId: Number(chainId),
  };
}