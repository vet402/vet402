// ============================================================
// mandate.v2: 版1の16欄に発行者（issuer）を足し、署名の中に入れた形。まだどこからも呼ばない。
// 版1は誰が発行したかを署名に含めないので、外から付けた issuer を信じる事はできない。
// 入口: mandateV2Digest（署名する側）、matchIssuer（確かめる側）。
// ============================================================
import { hashTypedData, isAddressEqual, recoverAddress, size, slice, zeroAddress, type Hex } from "viem";
import { z } from "zod";
import { MANDATE_EIP712_TYPES, mandateEip712Domain, mandateTypedDataMessage } from "./eip712";
import { MANDATE_SIGNATURE_MIN_BYTES, mandateV1Schema, type MandateV1 } from "./types";

const SECP256K1_HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

export const mandateV2Schema = mandateV1Schema
  .omit({ type: true })
  .extend({ type: z.literal("mandate.v2"), issuer: z.string().regex(/^0x[0-9a-fA-F]{40}$/) })
  .strict()
  // null と 0 の 32 バイトは同じ署名になる。読み方が 2 通りある物は受けない。
  .refine((m) => m.allowed_origins_hash === null || !/^0x0+$/.test(m.allowed_origins_hash));
export type MandateV2 = z.infer<typeof mandateV2Schema>;

export function mandateV2Digest(mandate: MandateV2): Hex {
  return hashTypedData({
    domain: { ...mandateEip712Domain(mandate.chain_id), version: "2" },
    types: { Mandate: [...MANDATE_EIP712_TYPES.Mandate, { name: "issuer", type: "address" }] },
    primaryType: "Mandate",
    message: { ...mandateTypedDataMessage(mandate as unknown as MandateV1), issuer: mandate.issuer.toLowerCase() as Hex },
  });
}

/** True only for a mandate.v2 that its issuer signed with an EOA key and that names another address as the delegate. Never throws. */
export async function matchIssuer(mandate: unknown): Promise<boolean> {
  try {
    const m = mandateV2Schema.parse(mandate);
    const issuer = m.issuer.toLowerCase() as Hex;
    const delegate = `0x${m.delegate_agent.replace(/^0x/, "").toLowerCase()}` as Hex;
    const signature = m.signature as Hex;
    if (isAddressEqual(issuer, zeroAddress) || isAddressEqual(issuer, delegate)) return false;
    if (size(signature) !== MANDATE_SIGNATURE_MIN_BYTES || BigInt(slice(signature, 32, 64)) > SECP256K1_HALF_N) return false;
    return isAddressEqual(await recoverAddress({ hash: mandateV2Digest(m), signature }), issuer);
  } catch {
    return false;
  }
}
