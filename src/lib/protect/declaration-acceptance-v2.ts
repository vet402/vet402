import { createHash } from "node:crypto";
import { z } from "zod";
import { jcsSerialize } from "@/lib/signing/jcs";
import { validateAgainstJsonSchema, type JsonSchemaDoc } from "@/lib/protect/json-schema-validate";

const KEY_PATTERN = /^[a-zA-Z0-9_.-]{1,64}$/;
const HEX32 = /^0x[0-9a-fA-F]{64}$/;

export const declarationAcceptanceV2Schema = z
  .object({
    jsonSchemaSha256: z.string().regex(HEX32),
    minBytes: z.number().int().min(1).max(1_048_576),
    maxBytes: z.number().int().min(1).max(1_048_576),
    requiredKeys: z.array(z.string().regex(KEY_PATTERN)).max(32),
    freshnessField: z.union([z.string().regex(KEY_PATTERN), z.null()]).optional(),
    maxAgeSeconds: z.union([z.number().int().min(1).max(86_400), z.null()]).optional(),
    maxLatencyMs: z.union([z.number().int().min(100).max(60_000), z.null()]).optional(),
  })
  .strict();

export type DeclarationAcceptanceV2 = z.infer<typeof declarationAcceptanceV2Schema>;

export type DeclarationAcceptanceBoundsError = {
  code: "E_INVALID_DECLARATION";
  message: string;
};

export function sha256SchemaDocument(doc: JsonSchemaDoc): string {
  const bytes = Buffer.from(jcsSerialize(doc), "utf8");
  return `0x${createHash("sha256").update(bytes).digest("hex")}`;
}

/** Registration-time bounds (spec §4.1, NFR-SEC-2). */
export function validateDeclarationAcceptanceBounds(
  acceptance: DeclarationAcceptanceV2,
): DeclarationAcceptanceBoundsError | null {
  if (acceptance.minBytes > acceptance.maxBytes) {
    return {
      code: "E_INVALID_DECLARATION",
      message: "minBytes must be less than or equal to maxBytes.",
    };
  }
  const hasFreshnessField =
    acceptance.freshnessField !== undefined && acceptance.freshnessField !== null && acceptance.freshnessField !== "";
  const hasMaxAge =
    acceptance.maxAgeSeconds !== undefined && acceptance.maxAgeSeconds !== null;
  if (hasFreshnessField !== hasMaxAge) {
    return {
      code: "E_INVALID_DECLARATION",
      message: "freshnessField and maxAgeSeconds must both be set or both omitted.",
    };
  }
  return null;
}

export function validateRegisteredJsonSchemaSha(
  acceptance: DeclarationAcceptanceV2,
  jsonSchema: JsonSchemaDoc,
): DeclarationAcceptanceBoundsError | null {
  const actual = sha256SchemaDocument(jsonSchema);
  if (actual.toLowerCase() !== acceptance.jsonSchemaSha256.toLowerCase()) {
    return {
      code: "E_INVALID_DECLARATION",
      message: "jsonSchemaSha256 does not match the supplied JSON Schema document.",
    };
  }
  return null;
}

export type AcceptanceEvaluateInput = {
  acceptance: DeclarationAcceptanceV2;
  jsonSchema: JsonSchemaDoc;
  /** DeliveryStatement.observedAt (Unix seconds, UTC). */
  observedAt: number;
  responseBytes: number;
  /** Parsed body for kind 2 body_reveal, or null when no body proof. */
  bodyJson: unknown | null;
  /** zkTLS proof attached to the order; null when not a zkTLS order. */
  zktls: { latencyMs: number } | null;
};

const FRESHNESS_FUTURE_TOLERANCE_SEC = 60;

function parseFreshnessTimestamp(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 1e12 ? Math.floor(raw / 1000) : Math.floor(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
    }
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  return null;
}

function bodyHasRequiredKeys(body: unknown, keys: string[]): boolean {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  const o = body as Record<string, unknown>;
  return keys.every((k) => k in o && o[k] !== undefined);
}

/**
 * Deterministic acceptance rules (spec §4.1). LLM-free.
 * Returns reason_code values suitable for Protect outcome reports.
 */
export function evaluateDeclarationAcceptanceRules(input: AcceptanceEvaluateInput): string[] {
  const violations: string[] = [];
  const { acceptance, jsonSchema, observedAt, responseBytes, bodyJson, zktls } = input;

  if (responseBytes < acceptance.minBytes || responseBytes > acceptance.maxBytes) {
    violations.push("rule_violation:size");
  }

  const needSchemaCheck = bodyJson !== null;
  if (needSchemaCheck) {
    if (!bodyHasRequiredKeys(bodyJson, acceptance.requiredKeys)) {
      violations.push("rule_violation:schema");
    } else if (!validateAgainstJsonSchema(bodyJson, jsonSchema)) {
      violations.push("rule_violation:schema");
    }
  } else if (acceptance.requiredKeys.length > 0) {
    violations.push("rule_violation:schema");
  }

  const freshnessField = acceptance.freshnessField ?? null;
  const maxAgeSeconds = acceptance.maxAgeSeconds ?? null;
  if (freshnessField && maxAgeSeconds !== null && bodyJson !== null && typeof bodyJson === "object" && bodyJson) {
    const record = bodyJson as Record<string, unknown>;
    const rawFresh = record[freshnessField];
    const ts = parseFreshnessTimestamp(rawFresh);
    if (ts === null) {
      violations.push("rule_violation:freshness");
    } else {
      const oldestOk = observedAt - maxAgeSeconds;
      if (ts < oldestOk) violations.push("rule_violation:freshness");
      if (ts > observedAt + FRESHNESS_FUTURE_TOLERANCE_SEC && ts > observedAt + maxAgeSeconds) {
        violations.push("rule_violation:freshness");
      }
    }
  }

  const maxLatencyMs = acceptance.maxLatencyMs ?? null;
  if (maxLatencyMs !== null && zktls) {
    if (zktls.latencyMs > maxLatencyMs) violations.push("rule_violation:latency");
  }

  return violations;
}

/** M92 invariant: NoAcceptanceFailWithoutProof */
export function noAcceptanceFailWithoutProof(input: {
  violations: string[];
  hasBodyRevealProof: boolean;
  hasZktlsProof: boolean;
}): boolean {
  const acceptanceViolations = input.violations.filter((v) => v.startsWith("rule_violation:"));
  if (acceptanceViolations.length === 0) return true;

  const onlyLatency =
    acceptanceViolations.length > 0 && acceptanceViolations.every((v) => v === "rule_violation:latency");

  if (onlyLatency) return input.hasZktlsProof;

  return input.hasBodyRevealProof;
}