// find-two-jobs (2026-12-31): news+summarize の必須用途と、宣言の説明文を見本と誤読しない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { jobOf, searchedAs, unreadWordsOf } from "@/lib/find/terms";
import { listingFit, listingMatchesUse } from "@/lib/find/fit";
import { rankFindAlternatives } from "@/lib/find/rank";
import type { FindListing } from "@/lib/find/reads";
import { declaredCallOf, valueLooksLikeFieldDescription } from "@/lib/find/declared-call";
import { callWithFromDeclaration, namedUnmarked } from "@/lib/find/call-with";
import { sendLine } from "@/lib/short-url/find-answer";
import { FIND_USES_RULE, handleFind } from "@/lib/find/find-handler";
import { findSellers, type McpDeps } from "@/lib/mcp/tools";
import { searchLikePattern } from "@/lib/observatory/reader";
import { assertFindSellersOk } from "./helpers/find-origin-main-legacy";

delete process.env.DATABASE_URL;

const newsRow = (url: string, description: string, key: string): FindListing => ({
  observatoryId: key,
  resourceKey: key,
  url,
  description,
  priceAsset: null,
  priceAmount: "1000",
  network: "eip155:8453",
  method: "get",
  delivered30d: 8,
  paidAttempts30d: 10,
  lastAttemptAt: "2026-12-01T00:00:00.000Z",
});

const poolNewsSummarize: FindListing[] = [
  { ...newsRow("https://news.halowerk.com/news", "News summary of a topic", "halowerk"), delivered30d: 7, paidAttempts30d: 10 },
  {
    ...newsRow("https://headlines.example/api/v1/news", "Latest headlines and breaking news feeds", "headlines"),
    delivered30d: 10,
    paidAttempts30d: 10,
  },
  newsRow("https://agents.aiscale.pro/api/v1/news/summary", "AiScale News Summary", "aiscale"),
];

const infoSummarizeCases = [
  "news summary",
  "summary of news",
  "summarize news",
  "news summary api",
  "crypto news summary",
  "weather summary",
] as const;

for (const q of infoSummarizeCases) {
  test(`info side is required for ${q}`, () => {
    const job = jobOf(q);
    const uses = job.uses;
    const required = uses.filter((u) => u.required).map((u) => u.key);
    if (q === "weather summary") assert.ok(job.objects.includes("weather") && job.terms.includes("weather"), q);
    else assert.ok(required.some((k) => k !== "summarize"), q);
    assert.equal(uses.some((u) => u.key === "summarize" && u.required), false, q);
  });
}

const keepSummarizeCases = [
  "summarize this pdf",
  "summarize a web page",
  "pdf summary",
  "youtube summary",
  "text summarization",
] as const;

for (const q of keepSummarizeCases) {
  test(`summarize-led jobs stay the same for ${q}`, () => {
    const uses = jobOf(q).uses;
    assert.equal(uses.find((u) => u.key === "summarize")?.required ?? false, uses.some((u) => u.key === "summarize"), q);
    if (q === "summarize this pdf") {
      assert.equal(uses.find((u) => u.key === "summarize")?.required, true);
      assert.equal(uses.find((u) => u.key === "pdf")?.required, false);
    }
  });
}

test("news summary ranks a news-summary seller above a higher-rate headline feed", () => {
  const job = jobOf("news summary");
  const ranked = rankFindAlternatives(poolNewsSummarize, null, 3, job).alternatives;
  assert.ok(ranked.length >= 2);
  assert.match(ranked[0]!.url, /halowerk|aiscale|summary/);
  assert.doesNotMatch(ranked[0]!.url, /headlines\.example/);
});

test("halowerk listing matches required news, not required summarize with not_path", () => {
  const listing = poolNewsSummarize[0]!;
  assert.equal(listingMatchesUse(listing, "news"), true);
  assert.equal(listingMatchesUse(listing, "summarize"), false);
  assert.equal(listingFit(listing, jobOf("news summary")).kind, "full");
});

test("searched_as and words_not_used agree for news summary across entry points", async () => {
  const q = "news summary api";
  const job = jobOf(q);
  const unread = unreadWordsOf(q, job);
  const sa = searchedAs(q, job.terms);
  assert.deepEqual(job.terms.includes("news"), true);
  const listings = poolNewsSummarize;
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?q=${encodeURIComponent(q)}`), {
    findAlternatives: async () => ({ fetchedAt: "2026-12-31T00:00:00.000Z", listings }),
  });
  const body = await res.json();
  assert.equal(body.query_terms.includes("news"), true);
  if (sa.searched_as) assert.ok(Array.isArray(sa.searched_as));
  if (body.words_not_used) assert.ok(unread.every((w) => body.words_not_used.includes(w)) || unread.length === 0);
});

test("MCP find and REST share query_terms for news summary api", async () => {
  const q = "news summary api";
  const listings = poolNewsSummarize;
  const alt = async (like: string) => ({
    fetchedAt: "2026-12-31T00:00:00.000Z",
    listings: like === searchLikePattern("news") ? listings : [],
  });
  const rest = await (await handleFind(new Request(`https://vet402.com/api/v1/find?q=${encodeURIComponent(q)}`), { findAlternatives: alt })).json();
  const deps = { findAlternatives: alt, findUntested: async () => [] } as unknown as McpDeps;
  const mcpOut = await findSellers(deps, { query: q, limit: 3 });
  assertFindSellersOk(mcpOut);
  assert.deepEqual(
    mcpOut.sellers.map((s) => s.url),
    rest.alternatives.map((a: { url: string }) => a.url),
  );
});

const Q_TEXT = "Topic or search query, e.g. 'AI regulation', 'semiconductor exports'";
const LIMIT_TEXT = "Number of articles to summarize (default: 5, max: 20)";

test("実物（AiScale・2026-12-31 の 402）: 見本の欄の説明文を値として出さず、説明として添える", () => {
  // 売り手の宣言は queryParams に説明文を書き、schema の properties は空。
  const declaredSchema = {
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: { type: { type: "string", const: "http" }, method: { type: "string", enum: ["GET"] }, queryParams: { type: "object", properties: {} } },
        required: ["type", "method"],
        additionalProperties: false,
      },
    },
    required: ["input"],
  };
  const declared = { declaredSchema, declaredInput: { type: "http", method: "GET", queryParams: { q: Q_TEXT, limit: LIMIT_TEXT } } };
  const url = "https://seller.example/api/v1/news/summary";
  const c = declaredCallOf({ url, method: "GET", declared })!;
  assert.equal(c.query, null);
  assert.equal(c.ready, false);
  assert.match(c.reason!, /^required_not_marked/);
  assert.deepEqual(c.unmarked?.map((u) => [u.name, u.example]), [["q", undefined], ["limit", undefined]]);
  assert.match(c.unmarked![0]!.note!, /Topic or search query/);
  const call = namedUnmarked(callWithFromDeclaration(newsRow(url, "News Summary", "x"), declared)!);
  assert.notEqual(call.ready_with_your_values, true);
  assert.equal(sendLine(call), "Send: the inputs you need of query q, limit. The seller marks none as required");
  // 本物の見本なら、今までどおり値として出す。
  const real = declaredCallOf({ url, method: "GET", declared: { declaredSchema, declaredInput: { queryParams: { q: "AI regulation", limit: "5" } } } })!;
  assert.deepEqual(real.query, { q: "AI regulation", limit: "5" });
});

test("必須と書かれた入力の見本が説明文の時は、必須のまま「選んで」と言う", () => {
  const schema = {
    type: "object",
    properties: { input: { type: "object", properties: { queryParams: {
      type: "object", required: ["q", "limit"],
      properties: { q: { type: "string", description: Q_TEXT, example: Q_TEXT }, limit: { type: "integer", example: LIMIT_TEXT } },
    } } } },
  };
  const c = declaredCallOf({ url: "https://seller.example/v1/news", method: "GET", declared: { declaredSchema: schema, declaredInput: null } })!;
  assert.equal(c.query, null);
  assert.equal(c.ready, false);
  assert.deepEqual(c.required.map((r) => [r.name, r.example]), [["q", undefined], ["limit", undefined]]);
  assert.match(c.reason!, /^values_needed\. Choose a value for: q, limit/);
  const call = namedUnmarked(callWithFromDeclaration(newsRow("https://seller.example/v1/news", "News API", "x"), { declaredSchema: schema, declaredInput: null })!);
  assert.match(sendLine(call), /ready is false until you fill in query q, limit/);
});

test("real examples still fill query and allow ready_with_your_values", () => {
  const schema = {
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: {
          queryParams: {
            type: "object",
            required: ["city"],
            properties: { city: { type: "string", example: "Osaka" } },
          },
        },
      },
    },
  };
  const c = declaredCallOf({ url: "https://seller.example/v1/weather", method: "GET", declared: { declaredSchema: schema, declaredInput: null } })!;
  assert.deepEqual(c.query, { city: "Osaka" });
  assert.equal(c.ready, true);
});

test("valueLooksLikeFieldDescription leaves ambiguous values alone", () => {
  const field = { type: "string", description: "City name" };
  assert.equal(valueLooksLikeFieldDescription(field, "Tokyo"), false);
  assert.equal(valueLooksLikeFieldDescription(field, "City name"), true);
});
for (const q of ["weather summary", "summarize weather", "summary of weather", "please summarize the weekly weather report now"]) {
  test(`weather is the word that must match for ${q}`, () => {
    const job = jobOf(q);
    assert.ok(job.terms.includes("weather"), job.terms.join(","));
    assert.equal(job.uses?.some((u) => u.required), false);
    assert.notEqual(listingFit({ url: "https://summary.example/summarize", description: "Summarize any document" }, job).kind, "full");
    assert.equal(listingFit({ url: "https://weather.example/weather", description: "Weather in Osaka" }, job).kind, "full");
  });
}

test("the published rule names every information use the code treats this way", () => {
  for (const use of ["news", "stock price", "crypto price", "bitcoin price", "ethereum price", "sec filing", "company", "reddit", "tweet", "sentiment"]) {
    assert.ok(FIND_USES_RULE.includes(use), use);
    for (const q of [`${use} summary`, `summarize ${use}`, `summary of ${use}`]) {
      const uses = jobOf(q).uses ?? [];
      assert.equal(uses.find((u) => u.required)?.key, use, q);
      assert.equal(uses.find((u) => u.key === "summarize")?.required, false, q);
    }
  }
  assert.match(FIND_USES_RULE, /Summarize is different beside news, .* or the word weather: that word must match in any word order/);
});

const LIMIT_NOTE = "Number of articles to summarize (default: 5, max: 20)";
for (const place of ["queryParams", "body", "headers"] as const) {
  test(`a description in the schema example of ${place} becomes the note of a required input`, () => {
    const type = place === "headers" ? "string" : "integer";
    const call = declaredCallOf({
      url: "https://seller.example/v1/news",
      method: place === "body" ? "POST" : "GET",
      declared: {
        declaredSchema: {
          type: "object",
          properties: { input: { type: "object", properties: { [place]: { type: "object", required: ["limit"], properties: { limit: { type, example: LIMIT_NOTE } } } } } },
        },
        declaredInput: null,
      },
    } as never)!;
    const all = [...(call.required ?? []), ...(call.unmarked ?? [])].filter((i) => i.name === "limit");
    assert.equal(call.ready, false, JSON.stringify(call));
    assert.equal(all.length, 1, JSON.stringify(call));
    assert.equal(all[0]!.example, undefined);
    assert.match(String(all[0]!.note), /Number of articles to summarize/);
  });
}

test("a plain city example is still sent as the value", () => {
  const call = declaredCallOf({
    url: "https://seller.example/v1/weather",
    method: "GET",
    declared: {
      declaredSchema: {
        type: "object",
        properties: { input: { type: "object", properties: { queryParams: { type: "object", required: ["city"], properties: { city: { type: "string", description: "City name", example: "Tokyo" } } } } } },
      },
      declaredInput: null,
    },
  } as never)!;
  assert.equal(call.ready, true);
  assert.deepEqual(call.query, { city: "Tokyo" });
});
