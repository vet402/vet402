// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-mandate-public-examples.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { apiDocEndpoints } from "@/lib/docs/api-endpoints-data";
import { TOOL_TEXT } from "@/lib/mcp/text";
import { verifyMandate } from "@/lib/mandate/verify";
import {
  clearMandateRevocationCacheForTests,
  setMandateRevocationFetcherForTests,
  setMandateRevocationListVerifierForTests,
} from "@/lib/mandate/revocation";
import { setMandateIssuerVerifierForTests } from "@/lib/mandate/issuer";
import { setMandateZkRangeVerifierForTests } from "@/lib/mandate/zk";
import {
  clearMandateNonceStoreForTests,
  setMandateNonceStoreForTests,
} from "@/lib/mandate/nonce-store";

const { load: yamlLoad } = createRequire(import.meta.url)("js-yaml") as {
  load: (s: string) => unknown;
};

const ROOT = process.cwd();

type JsonObject = Record<string, unknown>;

function parseJsonObject(raw: string, label: string): JsonObject {
  const parsed = JSON.parse(raw) as unknown;
  assert.equal(typeof parsed, "object", label);
  assert.notEqual(parsed, null, label);
  return parsed as JsonObject;
}

function withPlaceholderCheckedAt(body: JsonObject): JsonObject {
  if (typeof body.checked_at === "string") return { ...body, checked_at: "…" };
  return body;
}

function docsMandateEndpoint() {
  const endpoint = apiDocEndpoints().find((row) => row.path === "/api/v1/mandate/verify");
  assert.ok(endpoint, "docs POST /api/v1/mandate/verify");
  assert.equal(typeof endpoint.request, "string", "docs mandate request example");
  assert.equal(typeof endpoint.response, "string", "docs mandate response example");
  return endpoint;
}

function openApiMandateExamples(): { request: JsonObject; response: JsonObject } {
  const spec = yamlLoad(readFileSync(join(ROOT, "docs/openapi.yaml"), "utf8")) as {
    paths?: Record<
      string,
      {
        post?: {
          requestBody?: {
            content?: { "application/json"?: { example?: unknown; examples?: Record<string, { value?: unknown }> } };
          };
          responses?: Record<
            string,
            { content?: { "application/json"?: { example?: unknown; examples?: Record<string, { value?: unknown }> } } }
          >;
        };
      }
    >;
  };
  const post = spec.paths?.["/api/v1/mandate/verify"]?.post;
  const requestExample =
    post?.requestBody?.content?.["application/json"]?.example ??
    post?.requestBody?.content?.["application/json"]?.examples?.default?.value;
  const responseExample =
    post?.responses?.["200"]?.content?.["application/json"]?.example ??
    post?.responses?.["200"]?.content?.["application/json"]?.examples?.default?.value;
  assert.ok(requestExample && typeof requestExample === "object", "openapi mandate request example");
  assert.ok(responseExample && typeof responseExample === "object", "openapi mandate 200 example");
  return { request: requestExample as JsonObject, response: responseExample as JsonObject };
}

async function postDocsExample(body: unknown): Promise<{ status: number; json: JsonObject }> {
  const prev = process.env.MANDATE_VERIFY_ENABLED;
  process.env.MANDATE_VERIFY_ENABLED = "true";
  try {
    const { POST } = await import("@/app/api/v1/mandate/verify/route");
    const text = JSON.stringify(body);
    const req = new NextRequest("http://localhost:3000/api/v1/mandate/verify", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(text)),
        "x-real-ip": "198.51.100.91",
      },
      body: text,
    });
    const res = await POST(req);
    return { status: res.status, json: (await res.json()) as JsonObject };
  } finally {
    if (prev === undefined) delete process.env.MANDATE_VERIFY_ENABLED;
    else process.env.MANDATE_VERIFY_ENABLED = prev;
  }
}

afterEach(() => {
  setMandateRevocationFetcherForTests(null);
  setMandateRevocationListVerifierForTests(null);
  clearMandateRevocationCacheForTests();
  setMandateIssuerVerifierForTests(null);
  setMandateZkRangeVerifierForTests(null);
  setMandateNonceStoreForTests(null);
  clearMandateNonceStoreForTests();
});

test("docs mandate request example matches the HTTP response published beside it", async () => {
  const endpoint = docsMandateEndpoint();
  const request = parseJsonObject(endpoint.request as string, "docs request JSON");
  const published = parseJsonObject(endpoint.response, "docs response JSON");
  const actual = await postDocsExample(request);
  assert.equal(actual.status, 200, JSON.stringify(actual.json));
  assert.deepEqual(published, withPlaceholderCheckedAt(actual.json));
});

test("openapi mandate request example matches the 200 response published beside it", async () => {
  const examples = openApiMandateExamples();
  const actual = await postDocsExample(examples.request);
  assert.equal(actual.status, 200, JSON.stringify(actual.json));
  assert.deepEqual(examples.response, withPlaceholderCheckedAt(actual.json));
});

test("openapi SafePayPlanNextActionV1 mcp_tool enum matches spec 3.4(a) and implementation", async () => {
  const specTools = [
    "find_x402_sellers",
    "check_x402_seller",
    "get_agent_trust_profile",
    "safe_pay_plan",
    "check_after_payment",
    null,
  ];
  const spec = yamlLoad(readFileSync(join(ROOT, "docs/openapi.yaml"), "utf8")) as {
    components?: {
      schemas?: {
        SafePayPlanNextActionV1?: {
          properties?: { mcp_tool?: { enum?: Array<string | null> } };
        };
      };
    };
  };
  const openapiEnum = spec.components?.schemas?.SafePayPlanNextActionV1?.properties?.mcp_tool?.enum;
  assert.ok(Array.isArray(openapiEnum), "openapi mcp_tool enum");
  assert.deepEqual([...openapiEnum].sort(), [...specTools].sort());
  assert.equal(openapiEnum.includes("verify_mandate"), false);

  const { safePayPlanNextActionMcpTools } = await import("@/lib/mcp/schemas");
  const implTools = [...safePayPlanNextActionMcpTools({ includeTrustProfile: true }), null];
  assert.deepEqual([...implTools].sort(), [...specTools].sort());
});

test("verify_mandate description names the production reason_code of the docs example", async () => {
  const endpoint = docsMandateEndpoint();
  const request = parseJsonObject(endpoint.request as string, "docs request JSON");
  const out = await verifyMandate(request);
  assert.equal("error" in out, false, JSON.stringify(out));
  if ("error" in out) return;
  const description = TOOL_TEXT.verify_mandate.description;
  assert.match(description, new RegExp(out.reason_code));
  assert.doesNotMatch(description, /result is mandate_budget_unverified/);
});
