// 2026-12-28: GET /api/v1/find の limit と、https:// の無い URL の読み方（check・batch・decision・find・MCP で同じ）。
// DB・ネットワークは使わない。読み手に渡った URL を記録し、断る入力では 1 回も呼ばれないことを見る。
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { handleCheck } from "@/lib/api/check-handler";
import { handleCheckBatch, parseBatchItem } from "@/lib/api/check-batch-handler";
import { __setCheckSellerCacheForTests } from "@/lib/api/check-seller-cache";
import { hostLookupHostOf } from "@/lib/api/host-lookup";
import { ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import { FIND_RULE, handleFind, type FindDeps } from "@/lib/find/find-handler";
import { FIND_LIMIT_MAX, FIND_MAX_ALTERNATIVES } from "@/lib/find/rank";
import type { FindListing } from "@/lib/find/reads";
import { completeHttpsUrl } from "@/lib/ids/url-text";
import { setMcpDepsForTest } from "@/lib/mcp/deps";
import type { McpDeps } from "@/lib/mcp/tools";
import { GET as checkGET } from "@/app/api/v1/check/route";
import { GET as decisionGET } from "@/app/api/v1/decision/route";
import { POST as mcpPOST } from "@/app/api/mcp/route";

delete process.env.DATABASE_URL;
process.env.PROXY_HEADER_SOURCE = "generic";

const BARE = "api.exa.ai/search";
const FULL = `https://${BARE}`;
const OBS = "00000000-0000-4000-8000-000000001228";
const PAY_TO = `0x${"22".repeat(20)}`;
const NOW = "2026-12-28T00:00:00.000Z";

/** 今までどおり断る入力。 */
const REFUSED = [
  "http://api.exa.ai/search",
  "localhost/x",
  "localhost:3000/x",
  "api.localhost/x",
  "127.0.0.1/x",
  "169.254.169.254/latest/meta-data",
  "2130706433/x",
  "0x7f000001/x",
  "[::1]/x",
  "user:pass@api.exa.ai/search",
  "user@api.exa.ai/search",
  "javascript:alert(1)",
  "//api.exa.ai/search",
  "weather",
  "api.exa.ai:8443/search",
  "api.exa.ai:443/search",
  "ftp://api.exa.ai/search",
  "api.exa.ai\\@evil.example/x",
  "two words.example/x",
  "ａｐｉ.ｅｘａ.ａｉ/search",
  "１２７.0.0.1/x",
  "api。exa。ai/search",
  "\u0430pi.exa.ai/search",
  "例え.jp/search",
  "xn--80ak6aa92e.com/x",
  "api.xn--p1ai/x",
  "api.exa.ai/two words",
];

/** Some tools trim the text before they read it, so whitespace at the ends is only checked on completeHttpsUrl. */
const WHITESPACE = [` ${BARE} `, `${BARE}\n`, `\t${BARE}`, "api.exa.ai\n/search", "api.exa.ai/se\narch", `\u3000${BARE}`];

function world(opts: { listed?: boolean } = {}) {
  const seen: string[] = [];
  const session = new ManualListLookupSession();
  session.seedPolicyForTest(undefined, PAY_TO, {
    effective: opts.listed ? "blacklist" : "none",
    visible: opts.listed ? "blacklist" : "none",
    isGlobal: !!opts.listed,
  });
  const resolve = async (q: string) => {
    seen.push(q);
    return { resource: { observatory_id: OBS, canonical_url: q, method: "GET", payee_id: `eip155:8453:${PAY_TO}` }, endpoints: [] };
  };
  const deps = {
    now: () => new Date(NOW),
    resolve,
    decide: async (req: { operatorBlacklist?: boolean }) => ({
      recommendation: req.operatorBlacklist ? "BLOCK" : "ALLOW",
      reason_codes: req.operatorBlacklist ? ["operator_blacklist"] : ["l0_pass", "l1_delivered"],
      reasons: [],
      facts: {
        l0: { status: "pass" },
        l1: { n_attempts: 1, n_delivered: 1, n_settled: 1, last_attempt_at: null },
        l2: { status: "undeclared" },
        payees: [`eip155:8453:${PAY_TO}`],
      },
      verified_terms: null,
      verified_pay_to_by_network: [],
      scoredAt: NOW,
      freshness: { l0: null, l1: null, l2: null },
      spending_halted: false,
      evidence_age: null,
      rules_version: "2026-12-24.2",
    }),
    l1Purchases: async () => [],
    sellerPage: {
      board: async (host: string) => {
        seen.push(host);
        return null;
      },
    },
    hostExtras: async (host: string) => {
      seen.push(host);
      return {};
    },
    purchaseReceipts: async (target: { url?: string }) => {
      seen.push(target.url ?? "");
      return [];
    },
    manualListSession: session,
  } as unknown as McpDeps;
  return { deps, seen };
}

let fetched = 0;
const realFetch = globalThis.fetch;
beforeEach(() => {
  fetched = 0;
  globalThis.fetch = (async () => {
    fetched++;
    throw new Error("network is off in this test");
  }) as typeof fetch;
  __setCheckSellerCacheForTests(((fn: () => Promise<unknown>) => async () => fn()) as never);
});
afterEach(() => {
  globalThis.fetch = realFetch;
  setMcpDepsForTest(null);
  __setCheckSellerCacheForTests(null);
});

let ip = 0;
const headers = () => ({ "x-real-ip": `203.0.113.${(ip++ % 250) + 1}` });
const get = (path: string, params: Record<string, string>) =>
  new NextRequest(`https://vet402.com${path}?${new URLSearchParams(params)}`, { headers: headers() });

type Doc = Record<string, unknown>;

async function rest(route: (r: NextRequest) => Promise<Response>, path: string, url: string, deps: McpDeps) {
  setMcpDepsForTest(deps);
  const res = await route(get(path, { url, method: "GET" }));
  return { status: res.status, body: (await res.json()) as Doc };
}

async function batch(url: string, deps: McpDeps) {
  const res = await handleCheckBatch(
    new Request("https://vet402.com/api/v1/check/batch", { method: "POST", body: JSON.stringify({ items: [{ url, method: "GET" }] }) }),
    { plan: "free" } as never,
    deps as never,
  );
  return { status: res.status, item: ((await res.json()) as { items: Doc[] }).items[0]! };
}

async function mcp(name: string, args: Doc, deps: McpDeps) {
  setMcpDepsForTest(deps);
  const res = await mcpPOST(
    new NextRequest("http://localhost:3000/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...headers(),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  const json = JSON.parse(line ? line.slice(5) : text) as { result: { isError?: boolean; structuredContent?: Doc; content: { text: string }[] } };
  assert.ok(json.result, text);
  return json.result;
}

function row(n: number): FindListing {
  return {
    observatoryId: String(n),
    resourceKey: `s${n}.example/weather`,
    url: `https://s${n}.example/weather`,
    description: "Weather API",
    priceAsset: null, priceAmount: "10000",
    network: "eip155:8453",
    delivered30d: 40 - n,
    paidAttempts30d: 40 - n,
    lastAttemptAt: "2026-12-27T00:00:00.000Z",
  };
}

function finder(count = 14) {
  let calls = 0;
  const deps: FindDeps = {
    db: null,
    findAlternatives: async () => {
      calls++;
      return { fetchedAt: NOW, listings: Array.from({ length: count }, (_, i) => row(i + 1)) };
    },
  };
  return { deps, calls: () => calls };
}

const FREE = { allowLimit: true, completeUrl: true };
async function find(query: string, options: Parameters<typeof handleFind>[2] = FREE, f = finder()) {
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${query}`), f.deps, options);
  return { status: res.status, body: (await res.json()) as Doc & { alternatives: { url: string; rank: number; next: number | null }[] }, calls: f.calls() };
}

test("find limit: 1, 3 and 10 give that many rows, from the same head", async () => {
  const urls = async (q: string) => (await find(q)).body.alternatives.map((a) => a.url);
  const ten = await urls("q=weather&limit=10");
  assert.equal(ten.length, 10);
  assert.deepEqual(await urls("q=weather&limit=1"), ten.slice(0, 1));
  assert.deepEqual(await urls("q=weather&limit=3"), ten.slice(0, 3));
  assert.deepEqual(await urls("q=weather"), ten.slice(0, FIND_MAX_ALTERNATIVES));
  for (const n of [1, 3, 10]) {
    const { body } = await find(`q=weather&limit=${n}`);
    assert.equal(body.limit, n);
    assert.match(String(body.rule), new RegExp(`at most ${n} (is|are) returned`));
    assert.equal(body.alternatives.at(-1)!.next, null);
  }
});

test("find limit works with url=", async () => {
  const { body } = await find("url=https%3A%2F%2Fapi.example.com%2Fweather&limit=5");
  assert.equal(body.alternatives.length, 5);
  assert.equal(body.limit, 5);
});

test("find without limit keeps the answer it had: no limit field, the same rule text", async () => {
  const now = await find("q=weather");
  const before = await find("q=weather", {});
  assert.deepEqual(now.body, before.body);
  assert.equal("limit" in now.body, false);
  assert.equal(now.body.rule, FIND_RULE);
});

for (const bad of ["limit=0", "limit=11", "limit=1.5", "limit=abc", "limit=", "limit=3&limit=3", "limit=-1", "limit=%2B3", "limit=1e1", "limit=03", "limit=%203"]) {
  test(`find ${bad} is 400 with the fix and no read`, async () => {
    const { status, body, calls } = await find(`q=weather&${bad}`);
    assert.equal(status, 400);
    assert.equal(body.error, "invalid_query");
    assert.equal(body.expected, "limit");
    assert.match(String(body.message), new RegExp(`whole number from 1 to ${FIND_LIMIT_MAX}, for example limit=5`));
    assert.equal(calls, 0);
  });
}

test("the paid find path takes no limit and no URL without https", async () => {
  const limited = await find("q=weather&limit=3", {});
  assert.equal(limited.status, 400);
  assert.equal((limited.body.allowed as string[]).includes("limit"), false);
  assert.equal("expected" in (await find("q=weather&limit=99", {})).body, false);
  const bare = await find(`url=${encodeURIComponent(BARE)}`, {});
  assert.equal(bare.status, 400);
  assert.match(String(bare.body.message), /Bare paths such as api\.exa\.ai\/search are rejected/);
});

test("completeHttpsUrl completes a domain name and path, and leaves the rest as sent", () => {
  assert.equal(completeHttpsUrl(BARE), FULL);
  assert.equal(completeHttpsUrl("API.EXA.AI/search"), "https://API.EXA.AI/search");
  assert.equal(completeHttpsUrl("api.exa.ai/s?q=東京"), "https://api.exa.ai/s?q=東京");
  assert.equal(completeHttpsUrl("api.exa.ai/search?u=http://x.example/y"), "https://api.exa.ai/search?u=http://x.example/y");
  assert.equal(completeHttpsUrl(FULL), FULL);
  for (const v of [...REFUSED, ...WHITESPACE]) assert.equal(completeHttpsUrl(v), v, JSON.stringify(v));
});

test("batch: an https resource is read before a url without https", () => {
  const read = (url: string | undefined, resource: unknown) => {
    const item = parseBatchItem({ ...(url === undefined ? {} : { url }), payment_requirements: { resource } }, 0);
    return item.ok ? item.url : item.error;
  };
  assert.equal(read("api.exa.ai", FULL), FULL);
  assert.equal(read("api.exa.ai", { url: FULL }), FULL);
  assert.equal(read("weather", FULL), FULL);
  assert.equal(read(undefined, FULL), FULL);
  assert.equal(read("https://api.exa.ai/other", FULL), "https://api.exa.ai/other");
  assert.equal(read(BARE, undefined), FULL);
  assert.equal(read(BARE, "http://api.exa.ai/other"), FULL);
  assert.equal(read(undefined, BARE), "invalid_url");
});

test("without https: check, decision and batch give the answer of the https URL", async () => {
  const answers = async (url: string) => {
    const w = world();
    const out = {
      check: await rest(checkGET, "/api/v1/check", url, w.deps),
      decision: await rest(decisionGET, "/api/v1/decision", url, w.deps),
      batch: await batch(url, w.deps),
    };
    return { out, seen: w.seen };
  };
  const bare = await answers(BARE);
  const full = await answers(FULL);
  assert.deepEqual(bare, full);
  assert.equal(bare.out.check.status, 200);
  assert.equal(bare.out.check.body.canonical_url, FULL);
  assert.equal(bare.out.decision.body.canonical_url, FULL);
  assert.equal(bare.out.batch.item.canonical_url, FULL);
  assert.equal(hostLookupHostOf(BARE), hostLookupHostOf(FULL));
  assert.equal(hostLookupHostOf(BARE), "api.exa.ai");
});

test("without https: find gives the answer of the https URL", async () => {
  const bare = await find(`url=${encodeURIComponent("api.example.com/weather")}`);
  const full = await find(`url=${encodeURIComponent("https://api.example.com/weather")}`);
  assert.equal(bare.status, 200);
  assert.deepEqual(bare.body, full.body);
  assert.equal(bare.body.input, "https://api.example.com/weather");
});

test("without https: the MCP tools give the answer of the https URL", async () => {
  for (const tool of ["check_x402_seller", "safe_pay_plan", "get_purchase_receipts"]) {
    const a = world();
    const b = world();
    const bare = await mcp(tool, { url: BARE }, a.deps);
    const full = await mcp(tool, { url: FULL }, b.deps);
    assert.notEqual(bare.isError, true, `${tool}: ${bare.content[0]?.text}`);
    assert.deepEqual(bare.structuredContent, full.structuredContent, tool);
    assert.deepEqual(a.seen, b.seen, tool);
    assert.ok(a.seen.length > 0 && a.seen.every((s) => s === FULL), `${tool}: ${a.seen}`);
  }
});

// MCP は名簿を DB から引き直すので、同じことを tests/find-limit-url-1228.pg.test.ts で見る。
test("without https: a seller on a block list gets the same BLOCK", async () => {
  for (const url of [BARE, FULL]) {
    const { deps } = world({ listed: true });
    const single = (await (await handleCheck(get("/api/v1/check", { url }), deps, { completeUrl: true })).json()) as Doc;
    assert.equal(single.recommendation, "BLOCK", url);
    assert.deepEqual(single.reason_codes, ["operator_blacklist"]);
    assert.equal(single.canonical_url, FULL);
    const { item } = await batch(url, world({ listed: true }).deps);
    assert.equal(item.recommendation, "BLOCK", url);
  }
});

for (const url of REFUSED) {
  test(`refused as before, with no read and no request out: ${url}`, async () => {
    const w = world();
    for (const [route, path] of [[checkGET, "/api/v1/check"], [decisionGET, "/api/v1/decision"]] as const) {
      const r = await rest(route, path, url, w.deps);
      assert.equal(r.status, 400, path);
      assert.equal(r.body.error, "invalid_url", path);
    }
    assert.equal((await batch(url, w.deps)).item.error, "invalid_url");
    const f = finder();
    const found = await find(`url=${encodeURIComponent(url)}`, FREE, f);
    assert.equal(found.status, 400);
    assert.equal(found.body.error, "invalid_url");
    assert.equal(f.calls(), 0);
    for (const tool of ["check_x402_seller", "check_my_x402_endpoint", "safe_pay_plan", "get_purchase_receipts", "request_payment_approval"]) {
      const r = await mcp(tool, { url }, w.deps);
      assert.equal(r.isError, true, tool);
      assert.match(r.content[0]!.text, /invalid_url/, tool);
    }
    const after = await mcp("check_after_payment", { network: "eip155:8453", transaction: `0x${"ab".repeat(32)}`, url }, w.deps);
    assert.equal(after.isError, true);
    assert.match(after.content[0]!.text, /invalid_url/);
    assert.deepEqual(w.seen, []);
    assert.equal(fetched, 0);
  });
}

test("paid check does not complete the URL and keeps its error text", async () => {
  const w = world();
  const res = await handleCheck(get("/api/v1/paid/check", { url: BARE }), w.deps);
  assert.equal(res.status, 400);
  const body = (await res.json()) as Doc;
  assert.equal(
    body.message,
    "url must start with https:// (up to 2048 characters). Example: https://api.exa.ai/search. Bare paths such as api.exa.ai/search are rejected.",
  );
  assert.deepEqual(w.seen, []);
});

test("the paid routes do not ask for limit or URL completion", () => {
  for (const file of ["src/app/api/v1/paid/find/route.ts", "src/app/api/v1/paid/check/route.ts", "src/lib/paid-check/handler.ts", "src/lib/paid-find/handler.ts"]) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /allowLimit|completeUrl|completeHttpsUrl/, file);
  }
});
