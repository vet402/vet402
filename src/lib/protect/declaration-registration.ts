import { createPublicKey, verify } from "node:crypto";
import { z } from "zod";
import { jcsSerialize } from "@/lib/signing/jcs";
import type { ProtectBridgeJwks } from "@/lib/protect/bridge-ready";
import { declarationAcceptanceV2Schema } from "@/lib/protect/declaration-acceptance-v2";

const HEX32 = /^0x[0-9a-fA-F]{64}$/;

export const protectDeclarationRegistrationSchema = z
  .object({
    type: z.literal("protect_declaration_registration.v1"),
    idempotencyKey: z.string().regex(HEX32),
    origin: z.string().min(1).max(253),
    declarationHash: z.string().regex(HEX32),
    acceptance: declarationAcceptanceV2Schema,
    jsonSchema: z.record(z.string(), z.unknown()),
    keyId: z.string().min(1),
    signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
  })
  .strict();

export type ProtectDeclarationRegistration = z.infer<typeof protectDeclarationRegistrationSchema>;

export function bodyForDeclarationRegistrationSignature(report: ProtectDeclarationRegistration): string {
  const { signature: _sig, ...rest } = report;
  return jcsSerialize(rest);
}

export function verifyDeclarationRegistrationSignature(
  report: ProtectDeclarationRegistration,
  jwks: ProtectBridgeJwks,
): boolean {
  const jwk = jwks.keys.find((k) => k.kid === report.keyId);
  if (!jwk) return false;
  const text = bodyForDeclarationRegistrationSignature(report);
  const sigHex = report.signature.startsWith("0x") ? report.signature.slice(2) : report.signature;
  if (sigHex.length % 2 !== 0) return false;
  try {
    return verify(null, Buffer.from(text, "utf8"), createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(sigHex, "hex"));
  } catch {
    return false;
  }
}

export function headerIdempotencyMatchesDeclaration(
  report: ProtectDeclarationRegistration,
  headerKey: string | null,
): boolean {
  if (!headerKey) return false;
  return headerKey.toLowerCase() === report.idempotencyKey.toLowerCase();
}

/** Map Zod failures on acceptance fields to E_INVALID_DECLARATION (spec §4.1). */
export function protectRegistrationValidationFromZod(error: z.ZodError): {
  code: "E_INVALID_DECLARATION" | "E_BAD_REQUEST";
  message: string;
} {
  const declarationOnly =
    error.issues.length > 0 && error.issues.every((issue) => issue.path[0] === "acceptance");
  if (declarationOnly) {
    return { code: "E_INVALID_DECLARATION", message: "Invalid declaration acceptance." };
  }
  return { code: "E_BAD_REQUEST", message: "Schema validation failed." };
}