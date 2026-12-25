// plainGetOf（設計 a〜i）。Run: env -u DATABASE_URL npx tsx --test-concurrency=2 --test tests/find-fit-plain-get.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { plainGetOf } from "@/lib/find/plain-get";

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

test("plainGetOf a: missing method is unknown, non-GET is not_get", () => {
  assert.equal(plainGetOf({ method: null, declaredSchema: NO_INPUT }), "unknown");
  assert.equal(plainGetOf({ method: "", declaredSchema: NO_INPUT }), "unknown");
  assert.equal(plainGetOf({ method: "POST", declaredSchema: NO_INPUT }), "not_get");
  assert.equal(plainGetOf({ method: "get", declaredSchema: NO_INPUT }), "yes");
});

test("plainGetOf b: S, I or P not object is unknown", () => {
  assert.equal(plainGetOf({ method: "GET", declaredSchema: null }), "unknown");
  assert.equal(plainGetOf({ method: "GET", declaredSchema: { properties: {} } }), "unknown");
  assert.equal(plainGetOf({ method: "GET", declaredSchema: { properties: { input: "x" } } }), "unknown");
  assert.equal(
    plainGetOf({
      method: "GET",
      declaredSchema: { type: "object", properties: { input: { type: "object", properties: null } } },
    }),
    "unknown",
  );
});

test("plainGetOf c: unknown keys on S or I are unknown", () => {
  assert.equal(
    plainGetOf({ method: "GET", declaredSchema: { ...NO_INPUT, allOf: [] } }),
    "unknown",
  );
  assert.equal(
    plainGetOf({
      method: "GET",
      declaredSchema: {
        type: "object",
        properties: { input: { ...(NO_INPUT.properties as { input: object }).input, $ref: "#/x" } },
      },
    }),
    "unknown",
  );
  assert.equal(plainGetOf({ method: "GET", declaredSchema: NO_INPUT }), "yes");
});

test("plainGetOf d: required must be string arrays when present", () => {
  const badI = {
    type: "object",
    properties: {
      input: { type: "object", required: "queryParams", properties: { queryParams: { type: "object" } } },
    },
  };
  assert.equal(plainGetOf({ method: "GET", declaredSchema: badI }), "unknown");
  const badPartial = {
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: { queryParams: { type: "object", required: { foo: "bar" }, properties: {} } },
      },
    },
  };
  assert.equal(plainGetOf({ method: "GET", declaredSchema: badPartial }), "unknown");
});

test("plainGetOf e: required names on partials or on I (outside type, method, queryParams) are input_required", () => {
  const withQuery = {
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
  assert.equal(plainGetOf({ method: "GET", declaredSchema: withQuery }), "input_required");
  const bodyReq = {
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: {
          method: { enum: ["GET"], type: "string" },
          body: { type: "object", required: ["x"], properties: { x: { type: "string" } } },
        },
      },
    },
  };
  assert.equal(plainGetOf({ method: "GET", declaredSchema: bodyReq }), "input_required");
  assert.equal(plainGetOf({ method: "GET", declaredSchema: NO_INPUT }), "yes");
});

test("plainGetOf f: partial with non-KNOWN keys is unknown", () => {
  const bad = {
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: {
          queryParams: { type: "object", minProperties: 1, properties: {} },
        },
      },
    },
  };
  assert.equal(plainGetOf({ method: "GET", declaredSchema: bad }), "unknown");
});

test("plainGetOf g: I.required containing queryParams is unknown when e did not apply", () => {
  const g = {
    type: "object",
    properties: {
      input: {
        type: "object",
        required: ["type", "method", "queryParams"],
        properties: {
          type: { type: "string", const: "http" },
          method: { enum: ["GET"], type: "string" },
          queryParams: { type: "object", required: [], properties: {} },
        },
      },
    },
  };
  assert.equal(plainGetOf({ method: "GET", declaredSchema: g }), "unknown");
});

test("plainGetOf h: type or method objects with keys outside KNOWN const enum are unknown", () => {
  const badType = {
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: {
          type: { type: "string", const: "http", minLength: 1 },
          method: { enum: ["GET"], type: "string" },
          queryParams: { type: "object", properties: {} },
        },
      },
    },
  };
  assert.equal(plainGetOf({ method: "GET", declaredSchema: badType }), "unknown");
  assert.equal(plainGetOf({ method: "GET", declaredSchema: NO_INPUT }), "yes");
});

test("plainGetOf i: known catalog shape is yes", () => {
  assert.equal(plainGetOf({ method: "GET", declaredSchema: NO_INPUT }), "yes");
});

test("plainGetOf a: a method with spaces around it is not GET", () => {
  for (const method of [" GET", "GET ", "GET\n"]) assert.equal(plainGetOf({ method, declaredSchema: NO_INPUT }), "not_get");
  assert.equal(plainGetOf({ method: "get", declaredSchema: NO_INPUT }), "yes");
});
