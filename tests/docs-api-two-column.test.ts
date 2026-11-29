// U9b: /docs/api endpoint reference uses a two-column layout on lg with sticky examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { API_DOC_ENDPOINTS } from "@/lib/docs/api-endpoints-data";
import {
  API_DOC_API_KEY_ROUTES_FOR_TEST,
  apiDocCurl,
  apiDocRouteRequiresApiKey,
  endpointHasExamples,
} from "@/lib/docs/api-endpoint-examples";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

test("ApiEndpointsSection: lg two-column grid and sticky example column", () => {
  const section = read("src/components/docs/ApiEndpointsSection.tsx");
  assert.match(section, /lg:grid-cols-2/);
  assert.match(section, /lg:sticky/);
  assert.match(section, /api-endpoint-examples-col/);
  assert.match(section, /ApiEndpointExamplePanel/);
});

test("ApiEndpointsSection: example column includes CodeBlock via ApiEndpointExamplePanel", () => {
  const panel = read("src/components/docs/ApiEndpointExamplePanel.tsx");
  assert.match(panel, /CodeBlock/);
  const section = read("src/components/docs/ApiEndpointsSection.tsx");
  assert.match(section, /endpointHasExamples/);
});

test("Endpoints without copyable examples omit the right-hand column", () => {
  const section = read("src/components/docs/ApiEndpointsSection.tsx");
  assert.match(
    section,
    /hasExamples\s*\?\s*\([\s\S]*api-endpoint-examples-col/,
    "right column is conditional on hasExamples",
  );
  const without = API_DOC_ENDPOINTS.filter((ep) => !endpointHasExamples(ep));
  assert.ok(without.length >= 3, "fixture: at least three prose-only endpoints");
  const health = without.find((ep) => ep.path === "/api/health");
  assert.ok(health, "GET /api/health is prose-only");
  assert.equal(endpointHasExamples(health!), false);
});

test("GET /api/v1/check keeps a TypeScript tab tied to vet402 check()", () => {
  const panel = read("src/components/docs/ApiEndpointExamplePanel.tsx");
  assert.match(panel, /apiDocTypescript/);
  const examples = read("src/lib/docs/api-endpoint-examples.ts");
  assert.match(examples, /QUICKSTART_TYPESCRIPT/);
  assert.match(examples, /GET \/api\/v1\/check/);
});

const DOC_ROUTE_KEY = (method: string, path: string) => `${method} ${path.split("?", 1)[0]}`;

/** Routes that call authorizeApiRequest but still answer without Authorization (see route comments). */
const KEYLESS_AUTHORIZE_ROUTE_KEYS = new Set(["GET /api/v1/resources/:resourceId/decision"]);

const GUARD_RE = /(?:authenticateApiRequest|authorizeApiRequest)\s*\(/;

function listApiRouteFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, name.name);
    if (name.isDirectory()) out.push(...listApiRouteFiles(abs));
    else if (name.name === "route.ts") out.push(abs);
  }
  return out;
}

function routePathFromAppFile(rel: string): string {
  const inner = rel.replace(/^src\/app\//, "").replace(/\/route\.ts$/, "");
  return `/${inner.replace(/\[([^\]]+)\]/g, ":$1")}`;
}

function keyRequiredHandlersInRouteSource(source: string): Array<"GET" | "POST" | "DELETE"> {
  const methods: Array<"GET" | "POST" | "DELETE"> = [];
  const chunks = source.split(/(?=^export async function )/m);
  for (const chunk of chunks) {
    const head = chunk.match(/^export async function (GET|POST|DELETE)\b/);
    if (!head) continue;
    if (GUARD_RE.test(chunk)) methods.push(head[1] as "GET" | "POST" | "DELETE");
  }
  return methods;
}

function scannedApiKeyRoutes(): Set<string> {
  const keys = new Set<string>();
  for (const abs of listApiRouteFiles(join(ROOT, "src/app/api"))) {
    const rel = relative(ROOT, abs).replaceAll("\\", "/");
    const path = routePathFromAppFile(rel);
    const source = readFileSync(abs, "utf8");
    for (const method of keyRequiredHandlersInRouteSource(source)) {
      const key = `${method} ${path}`;
      if (KEYLESS_AUTHORIZE_ROUTE_KEYS.has(key)) continue;
      keys.add(key);
    }
  }
  return keys;
}

function documentedRouteKeys(): Set<string> {
  const keys = new Set<string>();
  for (const ep of API_DOC_ENDPOINTS) keys.add(DOC_ROUTE_KEY(ep.method, ep.path));
  return keys;
}

function curlHasApiKeyAuthorization(ep: (typeof API_DOC_ENDPOINTS)[number]): boolean {
  return apiDocCurl(ep).includes("Authorization: Bearer $VET402_API_KEY");
}

test("API_DOC_API_KEY_ROUTES matches route.ts guard scans", () => {
  const scanned = scannedApiKeyRoutes();
  assert.deepEqual(
    [...API_DOC_API_KEY_ROUTES_FOR_TEST].sort(),
    [...scanned].sort(),
    "doc key table must match authenticateApiRequest/authorizeApiRequest handlers (minus keyless branches)",
  );
});

test("documented curl Authorization matches keyed routes in route.ts", () => {
  const documented = documentedRouteKeys();
  const scanned = scannedApiKeyRoutes();
  const scannedDocumented = new Set([...scanned].filter((k) => documented.has(k)));
  const withAuth = new Set(
    API_DOC_ENDPOINTS.filter((ep) => !ep.curl && curlHasApiKeyAuthorization(ep)).map((ep) =>
      DOC_ROUTE_KEY(ep.method, ep.path),
    ),
  );
  const onlyInScan = [...scannedDocumented].filter((k) => !withAuth.has(k)).sort();
  const onlyInDocs = [...withAuth].filter((k) => !scannedDocumented.has(k)).sort();
  assert.deepEqual(
    onlyInScan,
    [],
    `documented endpoints missing Authorization in curl: ${onlyInScan.join(", ") || "(none)"}`,
  );
  assert.deepEqual(
    onlyInDocs,
    [],
    `documented endpoints with Authorization but route is not key-required: ${onlyInDocs.join(", ") || "(none)"}`,
  );
});

test("GET /api/v1/check curl omits Authorization", () => {
  const check = API_DOC_ENDPOINTS.find((ep) => DOC_ROUTE_KEY(ep.method, ep.path) === "GET /api/v1/check");
  assert.ok(check, "fixture: GET /api/v1/check is documented");
  const curl = apiDocCurl(check!);
  assert.doesNotMatch(curl, /Authorization:/);
  assert.equal(apiDocRouteRequiresApiKey(check!), false);
});

test("keyed score curl includes Authorization bearer env var only", () => {
  const score = API_DOC_ENDPOINTS.find(
    (ep) => DOC_ROUTE_KEY(ep.method, ep.path) === "GET /api/v1/agents/:agentId/score",
  );
  assert.ok(score);
  const curl = apiDocCurl(score!);
  assert.match(curl, /Authorization: Bearer \$VET402_API_KEY/);
  assert.doesNotMatch(curl, /Bearer sk_/);
});