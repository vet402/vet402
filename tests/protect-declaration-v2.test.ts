// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-declaration-v2.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  evaluateDeclarationAcceptanceRules,
  noAcceptanceFailWithoutProof,
  sha256SchemaDocument,
  validateDeclarationAcceptanceBounds,
  validateRegisteredJsonSchemaSha,
  type DeclarationAcceptanceV2,
} from "@/lib/protect/declaration-acceptance-v2";

const schemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  additionalProperties: false,
  required: ["id", "updated_at"],
  properties: {
    id: { type: "string" },
    updated_at: { type: "integer" },
  },
} as const;

const schemaHash = sha256SchemaDocument(schemaDoc);

const baseAcceptance: DeclarationAcceptanceV2 = {
  jsonSchemaSha256: schemaHash,
  minBytes: 10,
  maxBytes: 10_000,
  requiredKeys: ["id", "updated_at"],
  freshnessField: "updated_at",
  maxAgeSeconds: 3600,
  maxLatencyMs: 5000,
};

test("public declaration_acceptance.v2.json matches spec ids", () => {
  const raw = JSON.parse(
    readFileSync(join(process.cwd(), "public/schemas/declaration_acceptance.v2.json"), "utf8"),
  ) as { $id?: string };
  assert.equal(raw.$id, "https://vet402.com/schemas/declaration_acceptance.v2.json");
});

test("minBytes > maxBytes → E_INVALID_DECLARATION", () => {
  const err = validateDeclarationAcceptanceBounds({
    ...baseAcceptance,
    minBytes: 100,
    maxBytes: 50,
  });
  assert.equal(err?.code, "E_INVALID_DECLARATION");
});

test("jsonSchemaSha256 mismatch → E_INVALID_DECLARATION", () => {
  const err = validateRegisteredJsonSchemaSha(
    { ...baseAcceptance, jsonSchemaSha256: "0x" + "aa".repeat(32) },
    schemaDoc,
  );
  assert.equal(err?.code, "E_INVALID_DECLARATION");
});

test("rule_violation:size outside bounds", () => {
  const v = evaluateDeclarationAcceptanceRules({
    acceptance: baseAcceptance,
    jsonSchema: schemaDoc,
    observedAt: 1_700_000_000,
    responseBytes: 5,
    bodyJson: { id: "a", updated_at: 1_700_000_000 },
    zktls: null,
  });
  assert.deepEqual(v, ["rule_violation:size"]);
});

test("rule_violation:schema when body fails JSON Schema", () => {
  const v = evaluateDeclarationAcceptanceRules({
    acceptance: baseAcceptance,
    jsonSchema: schemaDoc,
    observedAt: 1_700_000_000,
    responseBytes: 100,
    bodyJson: { id: "a" },
    zktls: null,
  });
  assert.ok(v.includes("rule_violation:schema"));
});

test("rule_violation:freshness when field is too old", () => {
  const observedAt = 1_700_000_000;
  const v = evaluateDeclarationAcceptanceRules({
    acceptance: baseAcceptance,
    jsonSchema: schemaDoc,
    observedAt,
    responseBytes: 100,
    bodyJson: { id: "a", updated_at: observedAt - 10_000 },
    zktls: null,
  });
  assert.ok(v.includes("rule_violation:freshness"));
});

test("freshness tolerates up to 60s future skew", () => {
  const observedAt = 1_700_000_000;
  const v = evaluateDeclarationAcceptanceRules({
    acceptance: baseAcceptance,
    jsonSchema: schemaDoc,
    observedAt,
    responseBytes: 100,
    bodyJson: { id: "a", updated_at: observedAt + 30 },
    zktls: null,
  });
  assert.equal(v.includes("rule_violation:freshness"), false);
});

test("rule_violation:latency only when zkTLS proof is present", () => {
  const slow = evaluateDeclarationAcceptanceRules({
    acceptance: baseAcceptance,
    jsonSchema: schemaDoc,
    observedAt: 1_700_000_000,
    responseBytes: 100,
    bodyJson: { id: "a", updated_at: 1_700_000_000 },
    zktls: { latencyMs: 9000 },
  });
  assert.ok(slow.includes("rule_violation:latency"));

  const noZktls = evaluateDeclarationAcceptanceRules({
    acceptance: baseAcceptance,
    jsonSchema: schemaDoc,
    observedAt: 1_700_000_000,
    responseBytes: 100,
    bodyJson: { id: "a", updated_at: 1_700_000_000 },
    zktls: null,
  });
  assert.equal(noZktls.includes("rule_violation:latency"), false);
});

test("M92 NoAcceptanceFailWithoutProof", () => {
  assert.equal(
    noAcceptanceFailWithoutProof({
      violations: ["rule_violation:size"],
      hasBodyRevealProof: false,
      hasZktlsProof: false,
    }),
    false,
  );
  assert.equal(
    noAcceptanceFailWithoutProof({
      violations: ["rule_violation:size"],
      hasBodyRevealProof: true,
      hasZktlsProof: false,
    }),
    true,
  );
  assert.equal(
    noAcceptanceFailWithoutProof({
      violations: ["rule_violation:latency"],
      hasBodyRevealProof: false,
      hasZktlsProof: true,
    }),
    true,
  );
});