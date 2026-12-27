// SAFE_PAY A2 (2026-12-06): inputShapeHash hashes the request side of a declared schema only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { inputShapeHash, inputShapeOf } from "@/lib/alternatives/input-shape";
import { toVerdictAlternative } from "@/lib/alternatives/rank";

const BASE = {
  type: "object",
  $schema: "https://json-schema.org/draft/2020-12/schema",
  required: ["input"],
  properties: {
    input: {
      type: "object",
      required: ["type", "method"],
      properties: {
        type: { type: "string", const: "http" },
        method: { type: "string", enum: ["GET"] },
        queryParams: {
          type: "object",
          required: ["tx"],
          properties: {
            tx: { type: "string", description: "0x + 64 hex transaction hash (required)" },
            chain: { type: "string", description: "base | ethereum" },
          },
        },
      },
    },
    output: { type: "object", required: ["type"], properties: { type: { type: "string" }, example: { type: "object" } } },
  },
};

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** Same object with every key order reversed, at every level. */
function reverseKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(reverseKeys);
  if (v !== null && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).reverse()) out[k] = reverseKeys((v as Record<string, unknown>)[k]);
    return out;
  }
  return v;
}

test("key order does not change the hash", () => {
  const a = inputShapeHash(BASE, "GET");
  const b = inputShapeHash(reverseKeys(BASE), "GET");
  assert.match(a ?? "", /^[0-9a-f]{64}$/);
  assert.equal(a, b);
  const req = clone(BASE);
  (req.properties.input.properties.queryParams.required as string[]) = ["tx"];
  assert.equal(inputShapeHash(req, "get"), a, "method case is folded");
});

test("output side, descriptions and defaults do not change the hash", () => {
  const a = inputShapeHash(BASE, "GET");
  const changed = clone(BASE);
  (changed.properties as Record<string, unknown>).output = { type: "object", properties: { totally: { type: "number" } } };
  const qp = changed.properties.input.properties.queryParams.properties;
  qp.tx.description = "a different text";
  (qp.tx as Record<string, unknown>).default = "0xabc";
  (qp.chain as Record<string, unknown>).maxLength = 20;
  assert.equal(inputShapeHash(changed, "GET"), a);
});

test("input field names, types, required and method change the hash", () => {
  const a = inputShapeHash(BASE, "GET");
  const renamed = clone(BASE);
  const props = renamed.properties.input.properties.queryParams.properties as Record<string, unknown>;
  props.hash = props.tx;
  delete props.tx;
  assert.notEqual(inputShapeHash(renamed, "GET"), a, "field name");

  const retyped = clone(BASE);
  retyped.properties.input.properties.queryParams.properties.chain.type = "number";
  assert.notEqual(inputShapeHash(retyped, "GET"), a, "field type");

  const required = clone(BASE);
  required.properties.input.properties.queryParams.required = ["tx", "chain"];
  assert.notEqual(inputShapeHash(required, "GET"), a, "required");

  assert.notEqual(inputShapeHash(BASE, "POST"), a, "method");

  const withBody = clone(BASE);
  const x: Record<string, unknown> = { type: "number" };
  (withBody.properties.input.properties as Record<string, unknown>).body = {
    type: "object",
    properties: { rows: { type: "array", items: { type: "object", properties: { x } } } },
  };
  const bodyA = inputShapeHash(withBody, "GET");
  assert.notEqual(bodyA, a, "body added");
  x.type = "string";
  assert.notEqual(inputShapeHash(withBody, "GET"), bodyA, "nested body field type");
});

test("no declaration or no input section gives null", () => {
  assert.equal(inputShapeHash(null, "GET"), null);
  assert.equal(inputShapeHash(undefined, "GET"), null);
  assert.equal(inputShapeHash("not json", "GET"), null);
  assert.equal(inputShapeHash({ type: "object", $schema: "x" }, "GET"), null);
  assert.equal(inputShapeHash({ type: "object", properties: { reply: { type: "string" } } }, "GET"), null);
  assert.equal(inputShapeOf(BASE, null)?.method, "GET", "empty method reads as GET like the catalog");
});

test("a stored schema returned as a JSON string hashes like the object", () => {
  assert.equal(inputShapeHash(JSON.stringify(BASE), "GET"), inputShapeHash(BASE, "GET"));
});

test("the public alternative row carries inputShapeHash", () => {
  const row = toVerdictAlternative({
    endpointId: "e1",
    host: "a.example",
    resourceUrl: "https://a.example/x",
    network: "eip155:8453",
    deliveredCount: 2,
    lastDeliveredAt: "2026-12-01T00:00:00.000Z",
    recommendation: "ALLOW",
    schemaHash: null,
    categoryKey: "x",
    inputShapeHash: inputShapeHash(BASE, "GET"),
    payTo: null,
  });
  assert.deepEqual(Object.keys(row), ["host", "resourceUrl", "network", "deliveredCount", "lastDeliveredAt", "inputShapeHash"]);
  assert.equal(row.inputShapeHash, inputShapeHash(BASE, "GET"));
});
