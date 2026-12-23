import { getAddress, parseSignature, serializeSignature, verifyTypedData, type Hex } from "viem";
import {
  BASE_USDC,
  BASE_USDC_EIP712_NAME,
  BASE_USDC_EIP712_VERSION,
  BASE_CAIP2,
} from "@/lib/observatory/x402-payer";
import { BASE_CHAIN_ID } from "@/lib/x402/base-usdc";
import type { Eip3009Authorization } from "@/lib/payments/core/identity";
import { APPROVAL_AUTH_VALID_AFTER_LEAD_SEC, APPROVAL_AUTH_VALID_BEFORE_SEC } from "./constants";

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

/**
 * validAfter の下限（検証した時刻からの秒）。画面が付ける過去へのずらし + 財布の窓を開いていられる最大（validBefore と同じ長さ）。
 * 2026-12-23 まで 120 秒で、財布の確認に2分かけた人の正しい署名を断っていた。
 * 過去の validAfter は、いつまで払えるか（validBefore）も、いくら・誰に・何回（nonce）も広げない。
 */
export const APPROVAL_VALID_AFTER_MAX_AGE_SEC = APPROVAL_AUTH_VALID_AFTER_LEAD_SEC + APPROVAL_AUTH_VALID_BEFORE_SEC;
/** 残りがこれより短い署名は、売り手に届く前に切れるので受けない。 */
const MIN_REMAINING_SEC = 30;

/** 署名の期限が切れている（財布の窓を長く開いていた）。押し直せば済むので、署名の不一致と分けて返す。 */
export function approvalAuthorizationRanOut(auth: Pick<Eip3009Authorization, "validBefore">, nowSec: number): boolean {
  return BigInt(auth.validBefore) < BigInt(nowSec + MIN_REMAINING_SEC);
}

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/**
 * USDC の契約が受ける形に揃える: v は 27/28、s は小さい側。署名した人も中身も変わらない（同じ署名の別の書き方）。
 * viem の検証は v = 0/1 と大きい s も通すが、USDC の ECRecover は断る。揃えないと「承認できたのに払えない」になる。
 */
export function canonicalUsdcSignature(signature: string): Hex | null {
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return null;
  try {
    const { r, s, yParity } = parseSignature(signature as Hex);
    const high = BigInt(s) > SECP256K1_N / 2n;
    const low = high ? SECP256K1_N - BigInt(s) : BigInt(s);
    return serializeSignature({ r, s: `0x${low.toString(16).padStart(64, "0")}`, yParity: high ? 1 - yParity : yParity });
  } catch {
    return null;
  }
}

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
  if (BigInt(auth.validAfter) < BigInt(nowSec - APPROVAL_VALID_AFTER_MAX_AGE_SEC)) return false;
  if (approvalAuthorizationRanOut(auth, nowSec)) return false;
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