// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-parent-order-ref-public-contract.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { apiDocEndpoints } from "@/lib/docs/api-endpoints-data";
import {
  DEFAULT_MAX_BIND_AGE_SECONDS,
  parentOrderRefV1Schema,
  verifyParentOrderRefRequestSchema,
} from "@/lib/parent-order-ref/schema";
import { verifyParentOrderRef } from "@/lib/parent-order-ref/verify";

const { load: yamlLoad } = createRequire(import.meta.url)("js-yaml") as {
  load: (s: string) => unknown;
};

type JsonSchema = Record<string, unknown>;

function stripSchemaKeyword(schema: JsonSchema): JsonSchema {
  const { $schema: _ignored, ...rest } = schema;
  return rest;
}

function verifyRequestSchemaFromOpenApi(): JsonSchema {
  const spec = yamlLoad(readFileSync(join(process.cwd(), "docs/openapi.yaml"), "utf8")) as {
    paths?: Record<string, { post?: { requestBody?: { content?: { "application/json"?: { schema?: JsonSchema } } } } }>;
  };
  const schema = spec.paths?.["/api/v1/parent-order-ref/verify"]?.post?.requestBody?.content?.["application/json"]?.schema;
  assert.ok(schema, "openapi parent-order-ref verify request schema");
  return schema;
}

// The docs example carries a fixed issued_at (1700000000). It is valid only when the clock is pinned
// inside the bind window (here nowUnix = issued_at). Sent at the real current time it is expired, and the
// docs note must say so.
test("docs parent-order-ref request example parses and is valid only with the clock pinned to issued_at", async () => {
  const endpoint = apiDocEndpoints().find((row) => row.path === "/api/v1/parent-order-ref/verify");
  assert.ok(endpoint?.request, "docs request example");
  const body = JSON.parse(endpoint.request) as {
    child_payment_info_hash: string;
    parent_order_ref: { subcontract_bind: { issued_at: number } };
    chain_id: number;
  };
  const parsed = verifyParentOrderRefRequestSchema.safeParse(body);
  assert.equal(parsed.success, true, parsed.success ? "" : parsed.error.message);
  const issuedAt = body.parent_order_ref.subcontract_bind.issued_at;
  const out = await verifyParentOrderRef(body, { ignoreEnabledGate: true, nowUnix: issuedAt });
  assert.equal("error" in out, false, JSON.stringify(out));
  if ("error" in out) return;
  assert.equal(out.valid, true, JSON.stringify(out));
  assert.equal(out.reason_code, "parent_order_ref_valid");
  const expired = await verifyParentOrderRef(body, {
    ignoreEnabledGate: true,
    nowUnix: issuedAt + DEFAULT_MAX_BIND_AGE_SECONDS + 1,
  });
  assert.equal("error" in expired, false, JSON.stringify(expired));
  if ("error" in expired) return;
  assert.equal(expired.valid, false);
  assert.equal(expired.reason_code, "subcontract_bind_expired");
  assert.equal(typeof endpoint.note, "string");
  const note = endpoint.note as string;
  assert.match(note, new RegExp(`within ${DEFAULT_MAX_BIND_AGE_SECONDS} seconds`));
  assert.match(note, /subcontract_bind_expired/);
});

test("openapi parent_order_ref matches schema.ts fields, required keys, and bind-age max", () => {
  const request = verifyRequestSchemaFromOpenApi();
  const expectedRequest = stripSchemaKeyword(
    verifyParentOrderRefRequestSchema.toJSONSchema({ target: "draft-2020-12" }) as JsonSchema,
  );
  const expectedParent = stripSchemaKeyword(
    parentOrderRefV1Schema.toJSONSchema({ target: "draft-2020-12" }) as JsonSchema,
  );
  const properties = request.properties as Record<string, JsonSchema>;
  assert.deepEqual(properties.parent_order_ref, expectedParent);
  assert.equal(
    (properties.max_bind_age_seconds as { maximum?: number }).maximum,
    DEFAULT_MAX_BIND_AGE_SECONDS,
  );
  assert.deepEqual(request.required, expectedRequest.required);
  assert.equal(request.additionalProperties, false);
  assert.deepEqual(properties.parent_reveal, (expectedRequest.properties as Record<string, JsonSchema>).parent_reveal);
  assert.deepEqual(
    properties.max_bind_age_seconds,
    (expectedRequest.properties as Record<string, JsonSchema>).max_bind_age_seconds,
  );
});

test("openapi verify request accepts a schema.ts-valid body and rejects a 30-day bind window", () => {
  const request = verifyRequestSchemaFromOpenApi();
  const maxAge = (request.properties as { max_bind_age_seconds?: { maximum?: number } }).max_bind_age_seconds;
  assert.equal(maxAge?.maximum, DEFAULT_MAX_BIND_AGE_SECONDS);
  const example = (
    JSON.parse(readFileSync(join(process.cwd(), "public/schemas/parent_order_ref.v1.json"), "utf8")) as {
      examples: Array<{ subcontract_bind: { child_payment_info_hash: string; issued_at: number } }>;
    }
  ).examples[0];
  const body = {
    child_payment_info_hash: example.subcontract_bind.child_payment_info_hash,
    parent_order_ref: example,
    chain_id: 8453,
    max_bind_age_seconds: DEFAULT_MAX_BIND_AGE_SECONDS,
  };
  assert.equal(verifyParentOrderRefRequestSchema.safeParse(body).success, true);
  assert.equal(
    verifyParentOrderRefRequestSchema.safeParse({ ...body, max_bind_age_seconds: 2_592_000 }).success,
    false,
  );
});
