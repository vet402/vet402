// 承認ページが財布に渡す EIP-712 の中身（Base の USDC の EIP-3009 TransferWithAuthorization）。
// 時刻はサーバーの時刻から作る。端末の時計は使わない。
// types.EIP712Domain を落とさない: MetaMask は書かれた欄だけで domain をハッシュするので、無いと別の署名になる（2026-12-22）。
import { BASE_USDC, BASE_USDC_EIP712_NAME, BASE_USDC_EIP712_VERSION } from "@/lib/observatory/x402-payer";
import { BASE_CHAIN_ID } from "@/lib/x402/base-usdc";
import { APPROVAL_AUTH_VALID_AFTER_LEAD_SEC, APPROVAL_AUTH_VALID_BEFORE_SEC } from "./constants";

export function buildApprovalTypedData(input: {
  from: string;
  payTo: string;
  amount: string;
  nonce: string;
  /** wallet-check が返したサーバーの時刻（秒）。 */
  serverTimeSec: number;
}) {
  return {
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    domain: {
      name: BASE_USDC_EIP712_NAME,
      version: BASE_USDC_EIP712_VERSION,
      chainId: BASE_CHAIN_ID,
      verifyingContract: BASE_USDC,
    },
    primaryType: "TransferWithAuthorization" as const,
    message: {
      from: input.from,
      to: input.payTo,
      value: input.amount,
      validAfter: String(input.serverTimeSec - APPROVAL_AUTH_VALID_AFTER_LEAD_SEC),
      validBefore: String(input.serverTimeSec + APPROVAL_AUTH_VALID_BEFORE_SEC),
      nonce: input.nonce,
    },
  };
}
