// ============================================================
// inputShapeHash for listings that take no input (2026-12-07).
//
// A listing whose declared input has no query or body field hashes the same as every
// other such listing, so geckoterminal /v1/networks matched util-x402 /v1/uuid and
// web-md /v1/markdown, and safePay would have paid them automatically. "Takes no
// input" is not "same use": the hash is null for these, and the SDK then returns the
// candidates instead of paying (input_shape_unknown). Listings with input are unchanged.
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { inputShapeHash } from "@/lib/alternatives/input-shape";
import { keysForListing } from "@/lib/alternatives/match";
import { verdictAlternativesOf } from "@/lib/alternatives/pick";
import { safePayPlanOf } from "@/lib/mcp/tools";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import type { AlternativeGate } from "@/lib/alternatives/confirm";
import type { VerdictAlternativesIndexRow } from "@/lib/alternatives/types";

/** Stored declared_schema.properties.input of geckoterminal.kopachelli.workers.dev/v1/networks (production, 2026-12-07). */
const NO_INPUT = {
  type: "object",
  properties: {
    input: {
      type: "object",
      required: ["type", "method"],
      properties: {
        type: { type: "string", const: "http" },
        method: { enum: ["GET"], type: "string" },
        queryParams: { type: "object", properties: {} },
      },
      additionalProperties: false,
    },
  },
};

/** edge.goldsky.com/data/blocks/base/head: empty required list, extra methods. */
const NO_INPUT_EMPTY_REQUIRED = {
  type: "object",
  properties: {
    input: {
      type: "object",
      properties: {
        type: { type: "string", const: "http" },
        method: { enum: ["GET", "HEAD", "DELETE"], type: "string" },
        queryParams: { type: "object", required: [], properties: {} },
      },
    },
  },
};

/** x402.asterpay.io/v1/data/fx/ecb: headers only, no query field. */
const HEADERS_ONLY = {
  type: "object",
  properties: {
    input: {
      type: "object",
      properties: {
        type: { type: "string", const: "http" },
        method: { enum: ["GET"], type: "string" },
        headers: { type: "object", additionalProperties: { type: "string" } },
        queryParams: { type: "object", properties: {}, additionalProperties: false },
      },
    },
  },
};

/** playbrightgaming.com verify-url / flaw-audit-api verify: one required query field. */
const WITH_URL = {
  type: "object",
  properties: {
    input: {
      type: "object",
      properties: {
        type: { type: "string", const: "http" },
        method: { enum: ["GET"], type: "string" },
        queryParams: { type: "object", required: ["url"], properties: { url: { type: "string" } } },
      },
    },
  },
};

test("a listing that declares no query or body field has no input shape hash", () => {
  assert.equal(inputShapeHash(NO_INPUT, "GET"), null);
  assert.equal(inputShapeHash(NO_INPUT_EMPTY_REQUIRED, "GET"), null);
  assert.equal(inputShapeHash(HEADERS_ONLY, "GET"), null);
  const emptyBody = { properties: { input: { properties: { body: { type: "object", properties: {} } } } } };
  assert.equal(inputShapeHash(emptyBody, "POST"), null);
});

test("listings with input keep their hash, and the same input still matches", () => {
  const a = inputShapeHash(WITH_URL, "GET");
  assert.match(a ?? "", /^[0-9a-f]{64}$/);
  assert.equal(inputShapeHash(WITH_URL, "get"), a);
  const rawBody = { properties: { input: { properties: { body: { type: "string" } } } } };
  assert.match(inputShapeHash(rawBody, "POST") ?? "", /^[0-9a-f]{64}$/, "a raw string body is an input");
});

test("geckoterminal /v1/networks: util-x402 /v1/uuid is still shown, but not paid automatically", () => {
  const row: VerdictAlternativesIndexRow = {
    endpointId: "uuid",
    host: "util-x402.restockalarm.workers.dev",
    resourceUrl: "https://util-x402.restockalarm.workers.dev/v1/uuid",
    network: "eip155:8453",
    deliveredCount: 1,
    lastDeliveredAt: "2026-12-01T00:00:00.000Z",
    recommendation: "ALLOW",
    // Same boilerplate schema on both listings: same use by schema hash, as in production.
    schemaHash: keysForListing("https://x/", NO_INPUT).schemaHash,
    categoryKey: "uuid",
    inputShapeHash: inputShapeHash(NO_INPUT, "GET"),
    payTo: null,
  };
  const allConfirmed: AlternativeGate = { isConfirmed: () => true, request: () => {} };
  const alternatives = verdictAlternativesOf(
    {
      recommendation: "WARN",
      observatoryId: "gecko",
      resourceUrl: "https://geckoterminal.kopachelli.workers.dev/v1/networks",
      declaredSchema: NO_INPUT,
    },
    { rows: [row] } as never,
    allConfirmed,
  );
  assert.deepEqual(
    alternatives.map((a) => a.resourceUrl),
    ["https://util-x402.restockalarm.workers.dev/v1/uuid"],
    "the alternative is still listed",
  );
  const seller = {
    recommendation: "WARN",
    verified_terms: null,
    inputShapeHash: inputShapeHash(NO_INPUT, "GET"),
    alternatives,
  } as unknown as CheckSellerOutput;
  const plan = safePayPlanOf("https://geckoterminal.kopachelli.workers.dev/v1/networks", seller);
  assert.equal(plan.alternatives.length, 1);
  assert.equal(plan.alternatives[0]!.pay_automatically, false);
  assert.equal(plan.alternatives[0]!.same_input_shape, null);
});
