import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { FindListing } from "@/lib/find/reads";
import { FIND_RULE, handleFind, type FindDeps } from "@/lib/find/find-handler";
import { searchLikePattern } from "@/lib/observatory/reader";
import { FIND_POOL_SIZE, rankFindAlternatives } from "@/lib/find/rank";
import { FIND_DISCOVERY_FILTER_POOL_SIZE } from "@/lib/find/pool";
import { beforePaySnippets, BEFORE_PAY_MCP_LINE } from "@/lib/find/snippets";

const savedBlend: { set: boolean; value: string | undefined } = { set: false, value: undefined };

afterEach(() => {
  if (!savedBlend.set) return;
  if (savedBlend.value === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  else process.env.PROTECT_RANKING_BLEND_ENABLED = savedBlend.value;
  savedBlend.set = false;
});

function setBlend(value: string | undefined) {
  if (!savedBlend.set) {
    savedBlend.value = process.env.PROTECT_RANKING_BLEND_ENABLED;
    savedBlend.set = true;
  }
  if (value === undefined) delete process.env.PROTECT_RANKING_BLEND_ENABLED;
  else process.env.PROTECT_RANKING_BLEND_ENABLED = value;
}

function row(partial: Partial<FindListing> & Pick<FindListing, "url" | "resourceKey">): FindListing {
  return {
    observatoryId: partial.observatoryId ?? partial.url,
    description: partial.description ?? "Search API",
    priceAsset: null, priceAmount: partial.priceAmount ?? "10000",
    network: partial.network ?? "eip155:8453",
    delivered30d: partial.delivered30d ?? 20,
    paidAttempts30d: partial.paidAttempts30d ?? 20,
    lastAttemptAt: partial.lastAttemptAt ?? "2026-11-10T10:00:00.000Z",
    ...partial,
  };
}

function deps(findAlternatives: FindDeps["findAlternatives"]): FindDeps {
  return { findAlternatives };
}

test("handleFind: empty terms skips DB", async () => {
  let calls = 0;
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?url=https://x.example.com/api/v2/0xabc/123"), deps(async () => {
    calls++;
    return { fetchedAt: new Date().toISOString(), listings: [] };
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.query_terms, []);
  assert.deepEqual(body.alternatives, []);
  assert.equal(calls, 0);
});

test("handleFind: invalid query when both url and q", async () => {
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?url=https://a.example/x&q=search"),
    deps(async () => ({ fetchedAt: "", listings: [] })),
  );
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "invalid_query");
});

test("handleFind: two words in the URL still calls findAlternatives once", async () => {
  setBlend("false");
  let calls = 0;
  const likes: string[] = [];
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?url=https://api.example.com/v1/weather/forecast"),
    deps(async (like, limit) => {
      calls++;
      likes.push(like);
      assert.equal(limit, FIND_POOL_SIZE);
      return {
        fetchedAt: "2026-11-10T11:00:00.000Z",
        listings: [
          row({
            url: "https://other.example/search",
            resourceKey: "other.example/search",
            observatoryId: "1",
            delivered30d: 5,
            paidAttempts30d: 5,
          }),
        ],
      };
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(calls, 1);
  assert.deepEqual(likes, [searchLikePattern("weather")]);
  const body = await res.json();
  assert.deepEqual(body.query_terms, ["weather"]);
  assert.equal(body.rule, FIND_RULE);
  assert.equal(body.window_days, 30);
});

test("handleFind: q under 3 or over 80 is invalid_query without DB", async () => {
  let calls = 0;
  for (const q of ["ab", " a "]) {
    const res = await handleFind(new Request(`https://vet402.com/api/v1/find?q=${encodeURIComponent(q)}`), deps(async () => {
      calls++;
      return { fetchedAt: "", listings: [] };
    }));
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "invalid_query");
  }
  assert.equal(calls, 0);
});

test("handleFind: a one-word use word calls findAlternatives once, and a non-use word does not", async () => {
  setBlend("false");
  let calls = 0;
  const hit = await handleFind(new Request("https://vet402.com/api/v1/find?q=search"), deps(async (like, limit) => {
    calls++;
    assert.equal(like, searchLikePattern("search"));
    assert.equal(limit, FIND_POOL_SIZE);
    return { fetchedAt: "2026-11-10T11:00:00.000Z", listings: [] };
  }));
  assert.equal(hit.status, 200);
  assert.equal(calls, 1);
  assert.deepEqual((await hit.json()).query_terms, ["search"]);

  const miss = await handleFind(new Request("https://vet402.com/api/v1/find?q=abc"), deps(async () => {
    calls++;
    return { fetchedAt: "2026-11-10T11:00:00.000Z", listings: [] };
  }));
  assert.equal(miss.status, 200);
  assert.equal(calls, 1);
  const body = await miss.json();
  assert.deepEqual(body.query_terms, []);
  assert.deepEqual(body.alternatives, []);
});

test("handleFind: one call when first term already fills three slots", async () => {
  setBlend("false");
  let calls = 0;
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?url=https://api.example.com/v1/weather/forecast"),
    deps(async (_like, limit) => {
      calls++;
      assert.equal(limit, FIND_POOL_SIZE);
      return {
        fetchedAt: "2026-11-10T11:00:00.000Z",
        listings: [
          row({ url: "https://a.example/1/weather", resourceKey: "a.example/1/weather", observatoryId: "1", delivered30d: 30, paidAttempts30d: 30 }),
          row({ url: "https://a.example/2/weather", resourceKey: "a.example/2/weather", observatoryId: "2", delivered30d: 29, paidAttempts30d: 30 }),
          row({ url: "https://a.example/3/weather", resourceKey: "a.example/3/weather", observatoryId: "3", delivered30d: 28, paidAttempts30d: 30 }),
        ],
      };
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(calls, 1);
  const body = await res.json();
  assert.equal(body.alternatives.length, 3);
});

test("handleFind flag on: two words in the URL still calls findAlternatives once with pool 100", async () => {
  setBlend("true");
  let calls = 0;
  const likes: string[] = [];
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?url=https://api.example.com/v1/weather/forecast"),
    deps(async (like, limit) => {
      calls++;
      likes.push(like);
      assert.equal(limit, FIND_DISCOVERY_FILTER_POOL_SIZE);
      assert.equal(limit, 100);
      return {
        fetchedAt: "2026-11-10T11:00:00.000Z",
        listings: [
          row({
            url: "https://other.example/search",
            resourceKey: "other.example/search",
            observatoryId: "1",
            delivered30d: 5,
            paidAttempts30d: 5,
          }),
        ],
      };
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(calls, 1);
  assert.deepEqual(likes, [searchLikePattern("weather")]);
  const body = await res.json();
  assert.deepEqual(body.query_terms, ["weather"]);
});

test("handleFind flag on: a one-word use word calls findAlternatives once with pool 100, and a non-use word does not", async () => {
  setBlend("true");
  let calls = 0;
  const hit = await handleFind(new Request("https://vet402.com/api/v1/find?q=search"), deps(async (like, limit) => {
    calls++;
    assert.equal(like, searchLikePattern("search"));
    assert.equal(limit, FIND_DISCOVERY_FILTER_POOL_SIZE);
    assert.equal(limit, 100);
    return { fetchedAt: "2026-11-10T11:00:00.000Z", listings: [] };
  }));
  assert.equal(hit.status, 200);
  assert.equal(calls, 1);
  assert.deepEqual((await hit.json()).query_terms, ["search"]);

  const miss = await handleFind(new Request("https://vet402.com/api/v1/find?q=abc"), deps(async () => {
    calls++;
    return { fetchedAt: "2026-11-10T11:00:00.000Z", listings: [] };
  }));
  assert.equal(miss.status, 200);
  assert.equal(calls, 1);
  const body = await miss.json();
  assert.deepEqual(body.query_terms, []);
  assert.deepEqual(body.alternatives, []);
});

test("handleFind flag on: one call when first term already fills three slots with pool 100", async () => {
  setBlend("true");
  let calls = 0;
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?url=https://api.example.com/v1/weather/forecast"),
    deps(async (_like, limit) => {
      calls++;
      assert.equal(limit, FIND_DISCOVERY_FILTER_POOL_SIZE);
      assert.equal(limit, 100);
      return {
        fetchedAt: "2026-11-10T11:00:00.000Z",
        listings: [
          row({ url: "https://a.example/1/weather", resourceKey: "a.example/1/weather", observatoryId: "1", delivered30d: 30, paidAttempts30d: 30 }),
          row({ url: "https://a.example/2/weather", resourceKey: "a.example/2/weather", observatoryId: "2", delivered30d: 29, paidAttempts30d: 30 }),
          row({ url: "https://a.example/3/weather", resourceKey: "a.example/3/weather", observatoryId: "3", delivered30d: 28, paidAttempts30d: 30 }),
        ],
      };
    }),
  );
  assert.equal(res.status, 200);
  assert.equal(calls, 1);
  const body = await res.json();
  assert.equal(body.alternatives.length, 3);
});

test("handler ranking matches rankFindAlternatives on fake data", async () => {
  const pasted = "https://api.example.com/v1/search";
  const listings = [
    row({
      url: pasted,
      resourceKey: "api.example.com/v1/quote",
      delivered30d: 20,
      paidAttempts30d: 20,
      observatoryId: "same",
    }),
    row({
      url: "https://alt.example/search",
      resourceKey: "alt.example/search",
      delivered30d: 4,
      paidAttempts30d: 10,
      observatoryId: "low",
    }),
    row({
      url: "https://best.example/search",
      resourceKey: "best.example/search",
      delivered30d: 20,
      paidAttempts30d: 20,
      observatoryId: "best",
    }),
  ];
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?url=${encodeURIComponent(pasted)}`), deps(async () => ({
    fetchedAt: "2026-11-10T12:00:00.000Z",
    listings,
  })));
  const body = await res.json();
  assert.equal(body.alternatives.length, 1);
  assert.equal(body.alternatives[0]?.url, "https://best.example/search");
  // 低率と未試験は SQL で先に落とすので、応答に「落とした件数」を載せない（常に 0 と読まれるため）。
  assert.ok(!("dropped" in body));
  assert.ok(!("untested_not_shown" in body));
});

test("snippets match vet402 export, check route, and MCP connect line", () => {
  const SAMPLE = "https://api.example.com/v1/quote";
  const pkg = readFileSync("packages/vet402/src/index.ts", "utf8");
  assert.match(pkg, /export \{[\s\S]*check/);
  assert.ok(readFileSync("src/app/api/v1/check/route.ts", "utf8").includes("handleCheck"));
  const connect = readFileSync("src/lib/connect/snippets.ts", "utf8");
  assert.ok(connect.includes(BEFORE_PAY_MCP_LINE));
  const snippets = beforePaySnippets(SAMPLE);
  const ts = snippets.find((s) => s.id === "ts")!;
  assert.equal(ts.code, `import { check } from "vet402"; const r = await check(${JSON.stringify(SAMPLE)});`);
  const curl = snippets.find((s) => s.id === "curl")!;
  assert.match(curl.code, /^curl -sL "https:\/\/vet402\.com\/api\/v1\/check\?url=/);
  const mcp = snippets.find((s) => s.id === "mcp")!;
  assert.equal(mcp.code, BEFORE_PAY_MCP_LINE);
});

test("curl snippet encodes reserved query characters", () => {
  const nasty = "https://api.example.com/v1/quote!(')*";
  const snippets = beforePaySnippets(nasty);
  const curl = snippets.find((s) => s.id === "curl")!;
  assert.match(curl.code, /%21|%28|%29|%2A/);
  assert.doesNotMatch(curl.code, /[!'()*]/);
});
test("handleFind: the cached body does not echo the pasted query string or userinfo", async () => {
  const withUser = await handleFind(
    new Request(`https://vet402.com/api/v1/find?url=${encodeURIComponent("https://user:secret@api.example.com/v1/weather")}`),
    deps(async () => ({ fetchedAt: new Date().toISOString(), listings: [] })),
  );
  assert.equal(withUser.status, 400);
  assert.doesNotMatch(await withUser.text(), /secret/);
  const pasted = "https://api.example.com/v1/weather?key=sk_live_x&email=a%40b.example#frag";
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?url=${encodeURIComponent(pasted)}`), deps(async () => ({
    fetchedAt: new Date().toISOString(),
    listings: [],
  })));
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.doesNotMatch(text, /secret|sk_live_x|a%40b|a@b|frag|user:/);
  assert.equal(JSON.parse(text).input, "https://api.example.com/v1/weather");
});
test("handleFind: delivered_rate_pct and order leave result-not-seen rows (202 Accepted, no HTTP answer) out (v1.1-wilson95)", async () => {
  const res = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=search"),
    deps(async () => ({
      fetchedAt: "2026-12-08T11:00:00.000Z",
      listings: [
        // 9 of 10 judged (90%).
        row({ url: "https://a.example/search", resourceKey: "a.example/search", delivered30d: 9, paidAttempts30d: 10, resultUnseen30d: 0 }),
        // 9 of 12 paid, 3 not seen: 9 of 9 judged (100%) ranks first (v1.0 read 75% and dropped it below the 80% floor).
        row({ url: "https://b.example/search", resourceKey: "b.example/search", delivered30d: 9, paidAttempts30d: 12, resultUnseen30d: 3 }),
      ],
    })),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.rate_formula, "v1.1-wilson95");
  assert.deepEqual(
    body.alternatives.map((a: { url: string; delivered_rate_pct: number; result_unseen_30d: number; paid_attempts_30d: number }) => [
      a.url,
      a.delivered_rate_pct,
      a.result_unseen_30d,
      a.paid_attempts_30d,
    ]),
    [
      ["https://b.example/search", 100, 3, 12],
      ["https://a.example/search", 90, 0, 10],
    ],
  );
});
