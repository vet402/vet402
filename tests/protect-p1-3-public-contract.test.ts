// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-p1-3-public-contract.test.ts
// Public protect.reason_code list must match the implementation, OpenAPI, public schema, and docs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SAFE_PAY_PROTECT_REASON_CODES } from "@/lib/mcp/schemas";
import { SAFE_PAY_PROTECT_REASON_CODES_DOC } from "@/lib/docs/safe-pay-page-text";
import { evaluateProtectBridgeUnavailable, evaluateProtectPlan } from "@/lib/protect/safe-pay-plan-protect";
import { PROTECT_P13_DECISION_TABLE } from "./fixtures/protect-p1-3-decision-table";

const { load: yamlLoad } = createRequire(import.meta.url)("js-yaml") as {
  load: (s: string) => unknown;
};

function stripMd(value: string): string {
  return value.replace(/`/g, "").replace(/^"|"$/g, "");
}

function tableProtectReasons(): string[] {
  const codes = new Set<string>();
  for (const row of PROTECT_P13_DECISION_TABLE) {
    const cell = stripMd(row.protect_reason_code);
    if (cell.includes("は")) {
      throw new Error(`${row.id} protect.reason_code must be a single public value, got ${row.protect_reason_code}`);
    }
    codes.add(cell);
  }
  return [...codes].sort();
}

function implementationProtectReasons(): string[] {
  const samples = [
    evaluateProtectPlan({ recommendation: "BLOCK", registered: true, amountUsd: 2 }),
    evaluateProtectPlan({ recommendation: "ALLOW", registered: false, amountUsd: 2 }),
    evaluateProtectPlan({ recommendation: "WARN", registered: false, amountUsd: 2 }),
    evaluateProtectPlan({ recommendation: "ALLOW", registered: true, amountUsd: 2, sessionEconomicOk: true }),
    evaluateProtectPlan({ recommendation: "WARN", registered: true, amountUsd: 2, sessionEconomicOk: true }),
    evaluateProtectPlan({
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 2,
      sessionEconomicOk: false,
    }),
    evaluateProtectPlan({
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 0.2,
      forceSingleOrder: true,
      sessionEconomicOk: true,
    }),
    evaluateProtectPlan({ recommendation: "ALLOW", registered: true, amountUsd: 6, sessionEconomicOk: true }),
    evaluateProtectPlan({ recommendation: "ALLOW", registered: true, amountUsd: 2, notInCatalog: true }),
    evaluateProtectPlan({ recommendation: null, registered: true, amountUsd: 2, notInCatalog: false }),
    evaluateProtectBridgeUnavailable({ recommendation: "ALLOW", amountUsd: 2 }),
    evaluateProtectPlan({ recommendation: "ALLOW", registered: true, amountUsd: null }),
    evaluateProtectPlan({
      recommendation: "ALLOW",
      registered: true,
      amountUsd: null,
      amountStatus: "unverified",
    }),
    evaluateProtectPlan({
      recommendation: "ALLOW",
      registered: true,
      amountUsd: 0,
      amountStatus: "known",
    }),
    evaluateProtectPlan({
      recommendation: "ALLOW",
      registered: true,
      amountUsd: null,
      amountStatus: "unknown",
      liveQuoteUnavailable: true,
    }),
  ];
  return [...new Set(samples.map((row) => row.protect.reason_code))].sort();
}

function openApiProtectReasons(): string[] {
  const spec = yamlLoad(readFileSync(join(process.cwd(), "docs/openapi.yaml"), "utf8")) as {
    components?: { schemas?: { SafePayProtectBlockV1?: { properties?: { reason_code?: { enum?: string[] } } } } };
  };
  const values = spec.components?.schemas?.SafePayProtectBlockV1?.properties?.reason_code?.enum;
  assert.ok(values && values.length > 0, "openapi SafePayProtectBlockV1.reason_code enum");
  return [...values].sort();
}

function publicSchemaProtectReasons(): string[] {
  const schema = JSON.parse(
    readFileSync(join(process.cwd(), "public/schemas/safe_pay_protect.v1.json"), "utf8"),
  ) as { properties?: { reason_code?: { enum?: string[] } } };
  const values = schema.properties?.reason_code?.enum;
  assert.ok(values && values.length > 0, "public schema reason_code enum");
  return [...values].sort();
}

function docsProtectReasons(): string[] {
  return [...SAFE_PAY_PROTECT_REASON_CODES_DOC].sort();
}

test("public protect.reason_code list matches implementation, table, OpenAPI, schema, and docs", () => {
  const published = [...SAFE_PAY_PROTECT_REASON_CODES].sort();
  assert.deepEqual(tableProtectReasons(), published);
  assert.deepEqual(implementationProtectReasons(), published);
  assert.deepEqual(openApiProtectReasons(), published);
  assert.deepEqual(publicSchemaProtectReasons(), published);
  assert.deepEqual(docsProtectReasons(), published);
});
