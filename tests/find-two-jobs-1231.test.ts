// find-two-jobs (2026-12-31): news+summarize の必須用途と、宣言の説明文を見本と誤読しない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { jobOf, searchedAs, unreadWordsOf } from "@/lib/find/terms";
import { listingFit, listingMatchesUse } from "@/lib/find/fit";
import { rankFindAlternatives } from "@/lib/find/rank";
import type { FindListing } from "@/lib/find/reads";
import { declaredCallOf, describedWithoutExampleNames, valueLooksLikeFieldDescription } from "@/lib/find/declared-call";
import { callWithFromDeclaration, namedUnmarked } from "@/lib/find/call-with";
import { sendLine } from "@/lib/short-url/find-answer";
import { handleFind } from "@/lib/find/find-handler";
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
    const infoLed =
      required.some((k) => k !== "summarize") ||
      (q === "weather summary" && job.objects.includes("weather"));
    assert.ok(infoLed, q);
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

test("description text in example is not sent as query and is listed in unmarked", () => {
  const qDesc = "Topic or search query, e.g. 'AI regulation' or 'climate change'";
  const limitDesc = "Number of articles to summarize (default: 5, max: 20)";
  const fieldQ = { type: "string", description: qDesc, example: qDesc };
  const fieldLimit = { type: "integer", description: limitDesc, example: limitDesc };
  const schema = {
    type: "object",
    properties: {
      input: {
        type: "object",
        properties: {
          queryParams: {
            type: "object",
            required: ["q", "limit"],
            properties: { q: fieldQ, limit: fieldLimit },
          },
        },
      },
    },
  };
  const c = declaredCallOf({ url: "https://seller.example/v1/news", method: "GET", declared: { declaredSchema: schema, declaredInput: null } })!;
  assert.equal(c.query, null);
  assert.equal(c.ready, false);
  assert.equal("ready_with_your_values" in c, false);
  assert.ok(c.unmarked?.some((u) => u.name === "q" && u.note?.includes("AI regulation")));
  assert.ok(c.unmarked?.some((u) => u.name === "limit"));
  assert.deepEqual(describedWithoutExampleNames(c), ["q", "limit"]);
  const row = newsRow("https://seller.example/v1/news", "News API", "x");
  const call = namedUnmarked(callWithFromDeclaration(row, { declaredSchema: schema, declaredInput: null })!);
  assert.equal(call.ready_with_your_values, undefined);
  assert.match(sendLine(call), /describes q.*limit but gives no example value/);
  assert.doesNotMatch(sendLine(call), /JSON has an example/);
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