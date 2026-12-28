// 1語も文も、用途の語だけを残す。語形と png/webp は用途へ畳む。joke と abc は用途ではない。
import { rulesVersionAt } from "@/lib/decision/rules-version";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { jobOf, jobOfPath, termsOfJob } from "@/lib/find/terms";
import { handleFind } from "@/lib/find/find-handler";
import { callWithFor, CALL_WITH_REASON_EXAMPLE_NOT_STORED, CALL_WITH_REASON_PURCHASE_VALUES_NOT_STORED } from "@/lib/find/call-with";
import { searchLikePattern } from "@/lib/observatory/reader";
import { rankFindAlternatives } from "@/lib/find/rank";
import type { FindListing } from "@/lib/find/reads";

test("a job sentence keeps the use words in the order they appear", () => {
  assert.deepEqual(termsOfJob("web search for an AI agent"), ["search"]);
  assert.deepEqual(termsOfJob("get the current weather in Tokyo"), ["weather"]);
  assert.deepEqual(termsOfJob("convert this png to webp"), ["convert", "image"]);
  assert.deepEqual(termsOfJob("what is the token price right now"), ["token price"]);
  assert.deepEqual(termsOfJob("searching for images"), ["search", "image"]);
  assert.deepEqual(termsOfJob("translate this paragraph into Japanese"), ["translate"]);
  assert.deepEqual(termsOfJob("scrape the article text from this page"), ["scrape", "article", "text"]);
  assert.deepEqual(termsOfJob("draw an image from this description"), ["draw", "image"]);
  assert.deepEqual(termsOfJob("get a weather forecast for tomorrow"), ["weather"]);
  assert.deepEqual(termsOfJob("search the web for recent papers"), ["search"]);
  assert.deepEqual(termsOfJob("Search the web for recent papers"), ["search"]);
  assert.deepEqual(termsOfJob("Convert this PNG to WEBP"), ["convert", "image"]);
});

test("a sentence with no use word is empty, so it cannot match an unrelated listing", () => {
  assert.deepEqual(termsOfJob("tell me a joke"), []);
  assert.deepEqual(termsOfJob("book a flight to Osaka"), []);
});

test("summarize and pdf name listed uses (2026-12-27 find-words)", () => {
  assert.deepEqual(termsOfJob("summarize this pdf into bullet points"), ["summarize", "pdf"]);
});

test("one word is read the same way as a sentence, and a spelling of a use word folds", () => {
  assert.deepEqual(termsOfJob("search"), ["search"]);
  assert.deepEqual(termsOfJob("weather"), ["weather"]);
  assert.deepEqual(jobOf("weather").objects, ["weather"]);
  assert.deepEqual(jobOfPath("https://seller.example/api/weather").terms, ["weather"]);
  assert.deepEqual(termsOfJob("abc"), []);
  assert.deepEqual(termsOfJob("x"), []);
  assert.deepEqual(termsOfJob("searching"), ["search"]);
  assert.deepEqual(termsOfJob("png"), ["image"]);
  assert.deepEqual(termsOfJob("token price"), ["token price"]);
});

const baseListing: FindListing = {
  observatoryId: "1",
  resourceKey: "seller.example/search",
  url: "https://seller.example/search",
  description: "Search",
  priceAsset: null, priceAmount: "1000",
  network: "eip155:8453",
  method: "get",
  delivered30d: 8,
  paidAttempts30d: 10,
  lastAttemptAt: "2026-12-01T00:00:00.000Z",
};

test("call_with prefers the purchase shape over the catalog example", () => {
  const call = callWithFor({
    ...baseListing,
    bazaarInput: { method: "POST", queryParams: { q: "from-catalog" }, body: { prompt: "catalog" } },
    paidRequest: { method: "GET", query: { q: "from-purchase" }, body: null },
  });
  assert.equal(call.source, "purchase");
  assert.equal(call.method, "GET");
  assert.equal(call.url, baseListing.url);
  assert.deepEqual(call.query, { q: "from-purchase" });
  assert.equal(call.body, null);
  assert.equal(call.reason, null);
});

test("call_with keeps a purchase with no stored values ahead of a catalog example", () => {
  const call = callWithFor({
    ...baseListing,
    bazaarInput: { method: "GET", queryParams: { q: "tokyo" } },
    paidRequest: { query: null, body: null },
  });
  assert.equal(call.source, "purchase");
  assert.equal(call.query, null);
  assert.equal(call.body, null);
  assert.equal(call.reason, CALL_WITH_REASON_PURCHASE_VALUES_NOT_STORED);
  assert.equal(call.method, "GET");
});

test("call_with reads a bazaar input example and rejects a type-name placeholder", () => {
  const call = callWithFor({
    ...baseListing,
    bazaarInput: {
      extensions: { bazaar: { info: { input: { method: "POST", queryParams: { q: "tokyo" }, body: { prompt: "a cat" } } } } },
    },
  });
  assert.equal(call.source, "catalog");
  assert.equal(call.method, "POST");
  assert.deepEqual(call.query, { q: "tokyo" });
  assert.deepEqual(call.body, { prompt: "a cat" });
  assert.equal(call.reason, null);

  const placeholder = callWithFor({
    ...baseListing,
    bazaarInput: { method: "GET", queryParams: { q: "string" } },
  });
  assert.equal(placeholder.source, null);
  assert.equal(placeholder.query, null);
  assert.equal(placeholder.body, null);
  assert.equal(placeholder.reason, CALL_WITH_REASON_EXAMPLE_NOT_STORED);
});

test("call_with without a catalog example or a purchase shape names the method and the reason", () => {
  const call = callWithFor(baseListing);
  assert.equal(call.method, "GET");
  assert.equal(call.url, baseListing.url);
  assert.equal(call.query, null);
  assert.equal(call.body, null);
  assert.equal(call.source, null);
  assert.equal(call.reason, CALL_WITH_REASON_EXAMPLE_NOT_STORED);
});

type PoolRow = {
  url: string;
  delivered_30d: number;
  paid_attempts_30d: number;
  result_unseen_30d: number;
  last_paid_test_at: string;
  price_usd: number | null;
  network: string | null;
};

test("ten job sentences on the 2026-12-12 public pools: before was 0, after follows the use words", async () => {
  const fix = JSON.parse(readFileSync("tests/fixtures/find-sentence-pools-2026-12-12.json", "utf8")) as {
    jobs: { q: string; terms: string[]; before: number; after: number }[];
    pools: Record<string, PoolRow[]>;
  };
  const toListing = (row: PoolRow, term: string): FindListing => ({
    observatoryId: row.url,
    resourceKey: row.url,
    url: row.url,
    description: term,
    priceAsset: null, priceAmount: null,
    network: row.network,
    method: "GET",
    delivered30d: row.delivered_30d,
    paidAttempts30d: row.paid_attempts_30d,
    resultUnseen30d: row.result_unseen_30d,
    lastAttemptAt: row.last_paid_test_at,
  });

  for (const job of fix.jobs) {
    assert.equal(job.before, 0, job.q);
    assert.deepEqual(termsOfJob(job.q), job.terms, job.q);
    const pool = job.terms.flatMap((term) => (fix.pools[term] ?? []).map((row) => toListing(row, term)));
    const parsed = jobOf(job.q);
    assert.equal(
      rankFindAlternatives(pool, null, undefined, parsed).alternatives.length,
      job.after,
      job.q,
    );

    let calls = 0;
    const res = await handleFind(new Request(`https://vet402.com/api/v1/find?q=${encodeURIComponent(job.q)}`), {
      findAlternatives: async (like) => {
        calls++;
        const term = job.terms.find((item) => like === searchLikePattern(item));
        return {
          fetchedAt: "2026-12-12T00:14:23.000Z",
          listings: term ? (fix.pools[term] ?? []).map((row) => toListing(row, term)) : [],
        };
      },
    });
    assert.equal(res.status, 200, job.q);
    const body = await res.json();
    assert.deepEqual(body.query_terms, job.terms, job.q);
    assert.equal(body.alternatives.length, job.after, job.q);
    assert.equal(calls, job.terms.length, job.q);
    assert.equal(body.rules_version, job.terms.length === 0 ? rulesVersionAt(new Date()) : "2026-12-12.2", job.q);
    if (job.after === 0) {
      assert.deepEqual(body.alternatives, []);
      continue;
    }
    assert.equal(body.alternatives[0].rank, 1);
    assert.equal(body.alternatives[0].next, job.after > 1 ? 2 : null);
    assert.equal(body.alternatives.at(-1).next, null);
    assert.equal(body.alternatives[0].call_with.method, "GET");
    assert.equal(body.alternatives[0].call_with.url, body.alternatives[0].url);
    assert.equal(body.alternatives[0].call_with.query, null);
    assert.equal(body.alternatives[0].call_with.reason, CALL_WITH_REASON_EXAMPLE_NOT_STORED);
    const ranks = body.alternatives.map((row: { rank: number }) => row.rank);
    assert.deepEqual(ranks, ranks.map((_: number, i: number) => i + 1));
  }
});
