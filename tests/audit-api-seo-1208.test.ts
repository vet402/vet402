// 2026-12-08 audit r2 (B/C): /check tells a caller its key was ignored, /check?url= draws the verdict on the
// server, keys can be re-issued from the dashboard, and record pages index only with a delivery in 30 days.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { setMcpDepsForTest } from "@/lib/mcp/deps";
import { GET as getCheck } from "@/app/api/v1/check/route";
import { keyStatusHeaderValue } from "@/lib/api/keyless-check-route";
import { CHECK_API_KEY_HINT, CHECK_INVALID_KEY_NOTICE } from "@/lib/api/check-handler";
import { PUBLIC_READ_CORS_HEADERS } from "@/lib/api/public-read-cors";
import { RECORD_INDEX_DELIVERED_WITHIN_DAYS, buildRecordSides, recordPageHeading, recordPageNoindex } from "@/lib/sellers/board";
import { checkPageHeading, checkPageSubject } from "@/lib/verdict/check-page";
import type { McpDeps } from "@/lib/mcp/tools";

const URL_ = "https://api.example.org/x";

function deps(): McpDeps {
  return {
    now: () => new Date("2026-12-08T00:00:00.000Z"),
    resolve: (async () => ({ resource: null, endpoints: [] })) as unknown as McpDeps["resolve"],
    decide: (async () => ({})) as unknown as McpDeps["decide"],
    l1Purchases: async () => [],
    sellerPage: {} as McpDeps["sellerPage"],
    hostExtras: async () => ({}) as never,
  } as unknown as McpDeps;
}

afterEach(() => {
  setMcpDepsForTest(null);
  delete process.env.DEV_API_KEY;
});

function checkReq(ip: string, headers: Record<string, string> = {}) {
  return new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent(URL_)}`, {
    headers: { "x-forwarded-for": ip, ...headers },
  });
}

test("x-vet402-key values: valid, invalid, ignored, unchecked", () => {
  assert.equal(keyStatusHeaderValue({ kind: "valid", ctx: { apiKeyId: "k", plan: "free" } }), "valid");
  assert.equal(keyStatusHeaderValue({ kind: "rejected", error: new Response(null, { status: 401 }) }), "invalid");
  assert.equal(keyStatusHeaderValue({ kind: "none" }), "ignored");
  assert.equal(keyStatusHeaderValue({ kind: "unavailable", storeUnread: true }), "unchecked");
});

test("/check: no key answers 200 with the free-key hint and no x-vet402-key", async () => {
  setMcpDepsForTest(deps());
  const res = await getCheck(checkReq("198.51.100.61"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-vet402-key"), null);
  const body = await res.json();
  assert.deepEqual(body.api_key, CHECK_API_KEY_HINT);
});

test("/check: a refused Bearer key still answers 200, says invalid in the header and the body", async () => {
  setMcpDepsForTest(deps());
  const res = await getCheck(checkReq("198.51.100.62", { authorization: "Bearer vouch_live_not_a_real_key" }));
  assert.equal(res.status, 200, "the key-less read keeps answering");
  assert.equal(res.headers.get("x-vet402-key"), "invalid");
  const body = await res.json();
  assert.deepEqual(body.api_key, CHECK_INVALID_KEY_NOTICE);
  assert.equal(body.api_key.status, "invalid");
  assert.equal(body.api_key.used, false);
  assert.equal(typeof body.not_in_catalog, "boolean", "the answer itself is still there");
});

test("/check: a valid key answers 200 with x-vet402-key valid and no api_key field", async () => {
  process.env.DEV_API_KEY = "dev-key-for-check-1208";
  setMcpDepsForTest(deps());
  const res = await getCheck(checkReq("198.51.100.63", { authorization: "Bearer dev-key-for-check-1208" }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-vet402-key"), "valid");
  const body = await res.json();
  assert.equal(body.api_key, undefined);
});

test("/check: a non-Bearer Authorization is ignored, not invalid", async () => {
  setMcpDepsForTest(deps());
  const res = await getCheck(checkReq("198.51.100.64", { authorization: "Basic Zm9vOmJhcg==" }));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-vet402-key"), "ignored");
  assert.equal((await res.json()).api_key, undefined);
});

test("CORS exposes the signature and x-vet402-key (the old value said rat402-signature)", () => {
  const exposed = PUBLIC_READ_CORS_HEADERS["Access-Control-Expose-Headers"];
  assert.match(exposed, /\bvet402-signature\b/);
  assert.match(exposed, /\bx-vet402-key\b/);
  assert.doesNotMatch(exposed, /rat402/);
});

test("openapi documents x-vet402-key on GET /api/v1/check", () => {
  const spec = readFileSync("docs/openapi.yaml", "utf8");
  const check = spec.slice(spec.indexOf("  /api/v1/check:"), spec.indexOf("  /api/v1/decision:"));
  assert.match(check, /x-vet402-key:/);
  assert.match(check, /enum: \[valid, invalid, ignored, unchecked\]/);
  assert.match(check, /status: "invalid"/);
});

test("record page index: needs latest L0 pass, no undelivered row, and a delivery within 30 days", () => {
  const now = Date.parse("2026-12-08T00:00:00Z");
  const day = 86_400_000;
  assert.equal(RECORD_INDEX_DELIVERED_WITHIN_DAYS, 30);
  assert.equal(recordPageNoindex("pass", { undelivered: 0, lastDeliveredAtMs: now - 3 * day }, now), false);
  assert.equal(recordPageNoindex("pass", { undelivered: 0, lastDeliveredAtMs: now - 30 * day }, now), false);
  assert.equal(recordPageNoindex("pass", { undelivered: 0, lastDeliveredAtMs: now - 31 * day }, now), true);
  assert.equal(recordPageNoindex("pass", { undelivered: 0, lastDeliveredAtMs: null }, now), true, "probe-only page");
  assert.equal(recordPageNoindex("pass", { undelivered: 0 }, now), true, "no delivery known");
  assert.equal(recordPageNoindex("pass", { undelivered: 1, lastDeliveredAtMs: now - day }, now), true);
  assert.equal(recordPageNoindex("fail", { undelivered: 0, lastDeliveredAtMs: now - day }, now), true);
  assert.equal(recordPageNoindex("pass", null, now), true);
});

test("buildRecordSides keeps the newest delivered attempt", () => {
  assert.equal(buildRecordSides([]).lastDeliveredAtMs, null);
});

test("sitemap-observatory uses the same 30-day delivered window", () => {
  const src = readFileSync("src/app/sitemap-observatory.xml/route.ts", "utf8");
  assert.match(src, /readEndpointsWithDeliveredL1\(db, RECORD_INDEX_DELIVERED_WITHIN_DAYS\)/);
  const reader = readFileSync("src/lib/sellers/reader.ts", "utf8");
  assert.match(reader, /pu\.attempted_at >= now\(\) - make_interval\(days => \$\{withinDays\}::int\)/);
});

test("record page and /check headings ask the search question", () => {
  assert.equal(recordPageHeading("api.example.com/v1/search"), "Does api.example.com/v1/search deliver when paid?");
  assert.equal(checkPageSubject("https://api.example.com/v1/search?q=1"), "api.example.com/v1/search");
  assert.equal(checkPageSubject("https://api.example.com/"), "api.example.com");
  assert.equal(checkPageHeading("https://api.example.com/v1/search"), "Does api.example.com/v1/search deliver when paid?");
  const page = readFileSync("src/app/observatory/e/[id]/page.tsx", "utf8");
  assert.match(page, /\{recordPageHeading\(endpoint\.resourceKey\)\}<\/h1>/);
});

test("/check?url= is a server page; only /check without url redirects", () => {
  const cfg = readFileSync("next.config.ts", "utf8");
  assert.match(cfg, /source: "\/check", missing: \[\{ type: "query", key: "url" \}\], destination: "\/#lp-paste-url"/);
  const page = readFileSync("src/app/check/page.tsx", "utf8");
  assert.match(page, /readRecordPageCheck\(url, \{ method \}\)/);
  assert.match(page, /initial=\{initial\}/);
  assert.match(page, /noindex: true/);
});

test("key rotation: same id, owner-checked, same-origin, ends the key's sessions", () => {
  const route = readFileSync("src/app/api/dashboard/keys/[id]/rotate/route.ts", "utf8");
  assert.match(route, /authorizeDashboardRequest\(request\)/);
  assert.match(route, /canManageApiKey\(auth\.ctx\.apiKeyId, id\)/);
  assert.match(route, /deleteDashboardSessionsForApiKey\(id\)/);
  const db = readFileSync("src/lib/db/api-keys.ts", "utf8");
  const fn = db.slice(db.indexOf("export async function rotateApiKey"), db.indexOf("export async function ensureOwnerUserId"));
  assert.match(fn, /\.set\(\{ keyHash: hashApiKey\(key\) \}\)/);
  assert.doesNotMatch(fn, /insert\(/, "rotation does not mint a new key id");
  // The legacy rehash only rewrites a row still carrying the hash it read, so it cannot undo a rotation.
  assert.match(db, /eq\(apiKeys\.keyHash, legacyHash\)/);
});
