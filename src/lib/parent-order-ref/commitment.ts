import { encodeAbiParameters, keccak256, type Hex } from "viem";

const BYTES32 = /^0x[0-9a-fA-F]{64}$/;

export function isBytes32Hex(value: string): value is Hex {
  return BYTES32.test(value);
}

/** spec §4.6: keccak256(abi.encode(parentPaymentInfoHash, parentChainHash, salt)) */
export function computeParentCommitment(input: {
  parentPaymentInfoHash: Hex;
  parentChainHash: Hex;
  salt: Hex;
}): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }],
      [input.parentPaymentInfoHash, input.parentChainHash, input.salt],
    ),
  );
}