import { getAddress, verifyTypedData, type Hex } from "viem";
import {
  BASE_USDC,
  BASE_USDC_EIP712_NAME,
  BASE_USDC_EIP712_VERSION,
  BASE_CAIP2,
} from "@/lib/observatory/x402-payer";
import { BASE_CHAIN_ID } from "@/lib/x402/base-usdc";
import type { Eip3009Authorization } from "@/lib/payments/core/identity";
import { APPROVAL_AUTH_VALID_BEFORE_SEC } from "./constants";

const TRANSFER_TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

const ADDR = /^0x[0-9a-fA-F]{40}$/;
const NONCE = /^0x[0-9a-fA-F]{64}$/;
const UINT = /^\d+$/;

export type ApprovalSignPayload = {
  signature: string;
  authorization: Eip3009Authorization;
};

export type ApprovalSignRequestBody = ApprovalSignPayload & { action_token: string };

export function parseApprovalSignBody(body: unknown): ApprovalSignRequestBody | "invalid_body" {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "invalid_body";
  const row = body as Record<string, unknown>;
  const auth = row.authorization;
  const signature = row.signature;
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(signature)) return "invalid_body";
  if (!auth || typeof auth !== "object" || Array.isArray(auth)) return "invalid_body";
  const a = auth as Record<string, unknown>;
  const fields = ["from", "to", "value", "validAfter", "validBefore", "nonce"] as const;
  for (const f of fields) {
    if (typeof a[f] !== "string") return "invalid_body";
  }
  const authorization = a as unknown as Eip3009Authorization;
  if (!ADDR.test(authorization.from) || !ADDR.test(authorization.to)) return "invalid_body";
  if (!UINT.test(authorization.value) || !UINT.test(authorization.validAfter) || !UINT.test(authorization.validBefore)) {
    return "invalid_body";
  }
  if (!NONCE.test(authorization.nonce)) return "invalid_body";
  const action_token = row.action_token;
  if (typeof action_token !== "string" || action_token.length < 16 || action_token.length > 128) return "invalid_body";
  return { signature, authorization, action_token };
}

export function parseApprovalActionBody(body: unknown): { action_token: string } | "invalid_body" {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "invalid_body";
  const row = body as Record<string, unknown>;
  const action_token = row.action_token;
  if (typeof action_token !== "string" || action_token.length < 16 || action_token.length > 128) return "invalid_body";
  return { action_token };
}

export type ApprovalTerms = {
  network: string;
  asset: string;
  amount: string;
  payTo: string;
};

export async function verifyApprovalSignature(
  terms: ApprovalTerms,
  payload: ApprovalSignPayload,
  nowSec: number,
): Promise<boolean> {
  if (terms.network !== BASE_CAIP2) return false;
  if (terms.asset.toLowerCase() !== BASE_USDC.toLowerCase()) return false;
  const auth = payload.authorization;
  if (auth.value !== terms.amount) return false;
  if (auth.to.toLowerCase() !== terms.payTo.toLowerCase()) return false;
  if (BigInt(auth.validAfter) > BigInt(nowSec + 30)) return false;
  if (BigInt(auth.validAfter) < BigInt(nowSec - 120)) return false;
  if (BigInt(auth.validBefore) < BigInt(nowSec + 30)) return false;
  if (BigInt(auth.validBefore) > BigInt(nowSec + APPROVAL_AUTH_VALID_BEFORE_SEC + 60)) return false;
  try {
    return await verifyTypedData({
      address: getAddress(auth.from),
      domain: {
        name: BASE_USDC_EIP712_NAME,
        version: BASE_USDC_EIP712_VERSION,
        chainId: BASE_CHAIN_ID,
        verifyingContract: BASE_USDC as Hex,
      },
      types: TRANSFER_TYPES,
      primaryType: "TransferWithAuthorization",
      message: {
        from: getAddress(auth.from),
        to: getAddress(auth.to),
        value: BigInt(auth.value),
        validAfter: BigInt(auth.validAfter),
        validBefore: BigInt(auth.validBefore),
        nonce: auth.nonce as Hex,
      },
      signature: payload.signature as Hex,
    });
  } catch {
    return false;
  }
}