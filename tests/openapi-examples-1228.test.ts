// docs/openapi.yaml の例（10 操作）が、(1) 書いてあるスキーマに合い、(2) 本物の処理の答えと同じ形であること（2026-12-28）。
// 値（日付・判定の版）は比べない。欄の名前と型だけを比べるので、規則の版が上がっても落ちず、欄が増減すれば落ちる。
import { ALREADY_PAID_LINE } from "@/lib/answer-summary/already-paid";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { NextRequest } from "next/server";
import { CHECK_API_KEY_HINT, CHECK_INVALID_KEY_NOTICE } from "@/lib/api/check-handler";
import { __setCheckSellerCacheForTests } from "@/lib/api/check-seller-cache";
import { loadOpenApiFromRepo } from "@/lib/listings/load-openapi";
import { check8004AgentOutput, checkAfterPaymentOutput, checkPaymentProofOutput, checkSellerOutput } from "@/lib/mcp/schemas";
import { OPENAPI_EXAMPLE_RUNS } from "./helpers/openapi-examples-1228";

delete process.env.DATABASE_URL;
process.env.PROXY_HEADER_SOURCE = "generic";

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Obj = { [k: string]: Json };
type Param = { name: string; in: string; example?: Json; schema: Obj; required?: boolean };
type Media = { schema: Obj; example?: Json; examples?: Record<string, { $ref?: string; value?: Json }> };
type Operation = {
  parameters?: Param[];
  requestBody?: { content: Record<string, Media> };
  responses: Record<string, { content?: Record<string, Media> }>;
};

const spec = loadOpenApiFromRepo() as unknown as { paths: Record<string, Record<string, Operation>>; components: Obj };
const Ajv = createRequire(import.meta.url)("ajv") as new (o: object) => {
  compile: (s: unknown) => ((v: unknown) => boolean) & { errors?: unknown };
};

const OPERATIONS = [
  "get /api/v1/check",
  "get /api/v1/decision",
  "post /api/v1/check/presign",
  "post /api/v1/check/batch",
  "get /api/v1/find",
  "get /api/v1/delivery/sellers.json",
  "get /api/v1/erc8004/check",
  "post /api/v1/payment-proof",
  "post /api/v1/after-pay",
  "get /api/v1/observatory/state",
];

const operation = (key: string): Operation => {
  const [method, path] = key.split(" ") as [string, string];
  return spec.paths[path]![method]!;
};

function atRef(ref: string): Json {
  return ref.slice(2).split("/").reduce<Json>((v, k) => (v as Obj)[k]!, spec as unknown as Json);
}

function exampleOf(media: Media | undefined): Json {
  assert.ok(media, "application/json is documented");
  if (media.example !== undefined) return media.example;
  const first = Object.values(media.examples ?? {})[0];
  assert.ok(first, "has an example");
  return first.$ref ? (atRef(first.$ref) as { value: Json }).value : first.value!;
}

/** OpenAPI の nullable を JSON Schema の null に読み替え、$ref を components ごと解決できる形にする。 */
function jsonSchema(node: Json): Json {
  if (Array.isArray(node)) return node.map(jsonSchema);
  if (node === null || typeof node !== "object") return node;
  const { nullable, ...rest } = node;
  const out = Object.fromEntries(Object.entries(rest).filter(([k]) => k !== "example").map(([k, v]) => [k, jsonSchema(v)]));
  return nullable === true ? { anyOf: [{ type: "null" }, out] } : out;
}

const components = jsonSchema(spec.components);
function validator(schema: Obj) {
  const ajv = new Ajv({ allErrors: true, unknownFormats: "ignore", schemaId: "auto", logger: false });
  return ajv.compile({ ...(jsonSchema(schema) as Obj), components });
}

const responseMedia = (key: string) => operation(key).responses["200"]!.content?.["application/json"];
const requestMedia = (key: string) => operation(key).requestBody?.content["application/json"];

/** 欄の名前と型。null は「値の無い欄」として、どの型とも合う。配列は最初の 1 件で見る。 */
function shape(v: Json): Json {
  if (Array.isArray(v)) return v.length ? [shape(v[0]!)] : [];
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, shape(v[k]!)]));
  return v === null ? "null" : typeof v;
}

before(() => __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never));
after(() => __setCheckSellerCacheForTests(null));

test("the 10 operations carry a response example, and a request example where they take one", () => {
  assert.equal(OPERATIONS.length, 10);
  for (const key of OPERATIONS) {
    assert.equal(typeof exampleOf(responseMedia(key)), "object", key);
    if (key.startsWith("post ")) assert.equal(typeof exampleOf(requestMedia(key)), "object", key);
    for (const p of operation(key).parameters ?? []) if (p.required) assert.ok(p.example !== undefined, `${key} ${p.name}`);
  }
});

for (const key of OPERATIONS) {
  test(`${key}: the example matches the documented schema`, () => {
    const check = validator(responseMedia(key)!.schema);
    assert.ok(check(exampleOf(responseMedia(key))), JSON.stringify(check.errors));
    if (key.startsWith("post ")) {
      const body = validator(requestMedia(key)!.schema);
      assert.ok(body(exampleOf(requestMedia(key))), JSON.stringify(body.errors));
    }
    for (const p of operation(key).parameters ?? []) {
      if (p.example === undefined) continue;
      const param = validator(p.schema);
      assert.ok(param(p.example), `${p.name}: ${JSON.stringify(param.errors)}`);
    }
  });

  test(`${key}: a field of the wrong type fails the schema`, () => {
    const check = validator(responseMedia(key)!.schema);
    const example = exampleOf(responseMedia(key)) as Obj;
    const broken = Object.keys(example).filter((k) => !check({ ...example, [k]: { not: "this type" } }));
    assert.ok(broken.length >= 3, `${key}: only ${broken.length} fields are typed`);
  });
}

async function answerToExample(key: string): Promise<Json> {
  const [method, path] = key.split(" ") as [string, string];
  const query = new URLSearchParams(
    (operation(key).parameters ?? []).filter((p) => p.in === "query" && p.example !== undefined).map((p) => [p.name, String(p.example)]),
  );
  const request =
    method === "get"
      ? new NextRequest(`https://vet402.com${path}?${query}`)
      : new NextRequest(`https://vet402.com${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(exampleOf(requestMedia(key))),
        });
  return (await OPENAPI_EXAMPLE_RUNS[key]!(request)) as Json;
}

for (const key of Object.keys(OPENAPI_EXAMPLE_RUNS)) {
  test(`${key}: the example has the fields and types of the answer to its request`, async () => {
    assert.deepEqual(shape(exampleOf(responseMedia(key))), shape(await answerToExample(key)));
  });
}

test("the find example carries the whole rule text of the answer to its request", async () => {
  const example = exampleOf(responseMedia("get /api/v1/find")) as Obj;
  assert.equal(example.rule, ((await answerToExample("get /api/v1/find")) as Obj).rule);
});

test("api_key is documented, in the keyless check example and not in the decision example", () => {
  const example = exampleOf(responseMedia("get /api/v1/check")) as Obj;
  assert.deepEqual(example.api_key, CHECK_API_KEY_HINT);
  const rest = { ...example };
  delete rest.api_key;
  assert.deepEqual(exampleOf(responseMedia("get /api/v1/decision")), rest);
  const schema = (atRef("#/components/schemas/CheckSellerDocument") as { properties: Obj }).properties.api_key as Obj;
  assert.equal(schema?.type, "object");
  const check = validator(responseMedia("get /api/v1/check")!.schema);
  assert.ok(check({ ...example, api_key: { ...CHECK_INVALID_KEY_NOTICE } }));
  assert.equal(check({ ...example, api_key: "x" }), false);
});

test("the check, payment and ERC-8004 examples pass the MCP output schemas", () => {
  // The MCP document has no api_key, so this is the decision example. The test above ties it to the check example.
  // already_paid is on the two REST routes only (2026-12-28), so it is read here and taken out before the MCP schema.
  const { already_paid, ...mcp } = exampleOf(responseMedia("get /api/v1/decision")) as Obj;
  assert.equal(already_paid, ALREADY_PAID_LINE);
  checkSellerOutput.parse(mcp);
  checkPaymentProofOutput.parse(exampleOf(responseMedia("post /api/v1/payment-proof")));
  checkAfterPaymentOutput.parse(exampleOf(responseMedia("post /api/v1/after-pay")));
  check8004AgentOutput.parse(exampleOf(responseMedia("get /api/v1/erc8004/check")));
});

test("the state example names fields the route returns, with the same types", async () => {
  const { GET } = await import("@/app/api/v1/observatory/state/route");
  const res = await GET(new NextRequest("https://vet402.com/api/v1/observatory/state"));
  assert.equal(res.status, 200);
  const answer = (await res.json()) as Obj;
  const walk = (example: Json, actual: Json | undefined, at: string): void => {
    assert.notEqual(actual, undefined, `${at} is not in the answer`);
    if (example === null || actual === null) return;
    if (typeof example !== "object" || Array.isArray(example)) return assert.equal(typeof actual, typeof example, at);
    for (const [k, v] of Object.entries(example)) walk(v, (actual as Obj)[k], `${at}.${k}`);
  };
  walk(exampleOf(responseMedia("get /api/v1/observatory/state")), answer, "state");
});
