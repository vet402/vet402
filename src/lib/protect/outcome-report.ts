import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import { jcsSerialize } from "@/lib/signing/jcs";
import type { ProtectBridgeJwks } from "@/lib/protect/bridge-ready";

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export const orderOutcomeReportSchema = z
  .object({
    type: z.literal("protect_outcome.v1"),
    idempotencyKey: z.string().regex(HEX32),
    paymentInfoHash: z.string().regex(HEX32),
    itemIndex: z.number().int().min(0).nullable(),
    batchId: z.number().int().min(0).nullable(),
    lane: z.enum(["anvil", "lite", "full"]),
    chain: z.string().min(1),
    token: z.string().regex(ADDRESS),
    receiver: z.string().regex(ADDRESS),
    origin: z.string().min(1).max(253),
    amount: z.string().regex(/^[0-9]+$/),
    verdict: z.enum(["pass", "fail"]),
    reasonCodes: z.array(z.string()),
    captureTxHash: z.string().regex(HEX32).nullable(),
    voidTxHash: z.string().regex(HEX32).nullable(),
    decidedAt: z.string().datetime(),
    affiliated: z.boolean(),
    keyId: z.string().min(1),
    signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
  })
  .strict();

export type OrderOutcomeReport = z.infer<typeof orderOutcomeReportSchema>;

export function normalizedUnitKey(paymentInfoHash: string, itemIndex: number | null): string {
  return `${paymentInfoHash.toLowerCase()}:${itemIndex ?? -1}`;
}

export function bodyForOutcomeSignature(report: OrderOutcomeReport): string {
  const { signature: _sig, ...rest } = report;
  return jcsSerialize(rest);
}

export function verifyOutcomeReportSignature(report: OrderOutcomeReport, jwks: ProtectBridgeJwks): boolean {
  const jwk = jwks.keys.find((k) => k.kid === report.keyId);
  if (!jwk) return false;
  const text = bodyForOutcomeSignature(report);
  const sigHex = report.signature.startsWith("0x") ? report.signature.slice(2) : report.signature;
  if (sigHex.length % 2 !== 0) return false;
  try {
    return verify(null, Buffer.from(text, "utf8"), createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(sigHex, "hex"));
  } catch {
    return false;
  }
}

export function headerIdempotencyMatches(report: OrderOutcomeReport, headerKey: string | null): boolean {
  if (!headerKey) return false;
  return headerKey.toLowerCase() === report.idempotencyKey.toLowerCase();
}