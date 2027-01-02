// The list under the search box: a job is on it only when the search itself returns a seller for it.
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { HomeTryJob } from "@/components/site/home/HomeTryJob";
import { handleFind } from "@/lib/find/find-handler";
import type { PayWithRecord } from "@/lib/find/pay-with";
import type { FindListing } from "@/lib/find/reads";
import { HOME_LIMITS, jobsWithin } from "@/lib/home/home-jobs";
import { HOME_JOBS_REVALIDATE, homeJobsChecked, homeJobsFrom } from "@/lib/observatory/home-jobs";
import { HOME_FIRST_ANSWER_MAX_AGE_MS } from "@/lib/observatory/public-read-revalidate";

const PLAIN = { properties: { input: { properties: { type: { const: "http" }, method: { const: "GET" } }, required: ["type"] } } };
const NEEDS_INPUT = {
  properties: { input: { properties: { type: { const: "http" }, method: { const: "GET" }, queryParams: { type: "object", properties: { q: { type: "string" } }, required: ["q"] } }, required: ["type", "queryParams"] } },
};

function row(id: string, path: string, description: string, over: Partial<FindListing> = {}): FindListing {
  return {
    observatoryId: id,
    resourceKey: `${id}.example${path}`,
    url: `https://${id}.example${path}`,
    description,
    priceAsset: null, priceAmount: "1000",
    network: "eip155:8453",
    method: "GET",
    delivered30d: 9,
    paidAttempts30d: 10,
    lastAttemptAt: "2026-12-27T00:00:00.000Z",
    ...over,
  };
}
function paid(amount: string): PayWithRecord {
  return {
    accept: { network: "eip155:8453", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", amount, payTo: "0x1", scheme: "exact" },
    paidOnAsset30d: 10,
    deliveredOnAsset30d: 9,
  } as unknown as PayWithRecord;
}

const listings = [
  row("a", "/v1/news", "News headlines"),
  row("b", "/v1/dns", "DNS record lookup"),
  row("c", "/v1/gas-price", "Gas price in gwei"),
  row("d", "/v1/vat", "VAT number validation"),
  row("e", "/v1/iban", "IBAN validation", { method: "POST" }),
  row("f", "/v1/reddit", "Reddit posts"),
  row("g", "/v1/sanctions", "Sanctions screening", { delivered30d: 1 }),
];
const records = new Map([
  ["a", paid("1000")],
  ["b", paid("30000")],
  ["c", paid("5000000")],
  ["d", paid("1000")],
  ["e", paid("1000")],
  ["g", paid("1000")],
]);
const schemas = new Map<string, unknown>(["a", "b", "c", "e", "f", "g"].map((id) => [id, PLAIN]));
schemas.set("d", NEEDS_INPUT);

test("a job is listed from the smallest limit that finds a payable plain GET, and only then", () => {
  assert.deepEqual(homeJobsFrom({ listings, records, schemas }), [
    { name: "dns", from: "0.05" },
    { name: "news", from: "0.01" },
  ]);
});

test("the list agrees with GET /api/v1/find at every limit", async () => {
  const jobs = homeJobsFrom({ listings, records, schemas });
  for (const limit of HOME_LIMITS) {
    for (const name of ["news", "dns", "gas price", "vat", "iban", "reddit", "sanctions"]) {
      const q = new URLSearchParams({ q: name, call: "plain_get", max_usd: limit, pay_network: "base", pay_asset: "USDC" });
      const res = await handleFind(new Request(`https://vet402.com/api/v1/find?${q}`), {
        findAlternatives: async () => ({ fetchedAt: "2026-12-27T00:00:00.000Z", listings }),
        payWithRecords: async () => records,
        declaredSchemas: async () => schemas,
      });
      const found = ((await res.json()) as { alternatives: unknown[] }).alternatives.length > 0;
      assert.equal(jobsWithin(jobs, limit).includes(name), found, `${name} ${limit}`);
    }
  }
});

test("the box offers the listed jobs as links and as typing suggestions, within the chosen limit", () => {
  const s = new Proxy({}, { get: (_, k) => String(k) }) as Record<string, string>;
  const html = renderToStaticMarkup(
    createElement(HomeTryJob, { s, latest: null, jobs: [{ name: "news", from: "0.01" }, { name: "dns", from: "0.05" }, { name: "company", from: "0.25" }] }),
  );
  assert.match(html, /<summary>Jobs that find an API, up to \$0\.05 \(2\)<\/summary>/);
  assert.match(html, /<option value="news">/);
  assert.match(html, /<a [^>]*href="\/find\/dns"[^>]*>dns<\/a>/);
  assert.doesNotMatch(html, /company/);
});

test("an unreadable record shows no list, and nothing claims one", () => {
  const s = new Proxy({}, { get: (_, k) => String(k) }) as Record<string, string>;
  const html = renderToStaticMarkup(createElement(HomeTryJob, { s, latest: null, jobs: [] }));
  assert.doesNotMatch(html, /Jobs that find|<datalist|list="/);
});

test("a search with no result offers jobs to press, not a dead end", () => {
  const src = readFileSync("src/components/site/home/HomeTryJob.tsx", "utf8");
  assert.match(src, /text: "No delivered API found for this job and limit\.", empty: true/);
  assert.match(src, /<JobChips names=\{offered\} onPick=\{onPick\}/);
});

test("a key or signature in a pasted URL never reaches a request, the rest of the query does", async () => {
  const { urlOf, searchText } = await import("@/lib/home/typed-url");
  const typed = "https://a.example/v1?q=weather&api_key=SECRET&Token=SECRET&sig=SECRET#x";
  assert.equal(urlOf(typed)?.search, "?q=weather");
  assert.doesNotMatch(searchText(`news from ${typed}`), /SECRET|#x/);
  assert.equal(urlOf("https://a.example/v1?q=a%20b")?.href, "https://a.example/v1?q=a%20b");
});

test("the setup steps ask for a quote before a purchase", async () => {
  const { LP_STEPS } = await import("@/lib/home/lp-copy");
  assert.match(LP_STEPS[1], /quote.*Buy when/);
});

test("a job whose sellers are BLOCK leaves the list, and the next seller keeps a job on it", async () => {
  const rows = { listings: [...listings, row("h", "/v2/news", "News headlines", { delivered30d: 8 })], records: new Map([...records, ["h", paid("30000")]]), schemas: new Map([...schemas, ["h", PLAIN]]) };
  const asked: string[] = [];
  const check = (blocked: string[]) => async (batch: readonly { observatoryId: string }[]) => {
    asked.push(...batch.map((b) => b.observatoryId));
    return new Map(batch.map((b) => [b.observatoryId, { recommendation: blocked.includes(b.observatoryId) ? ("BLOCK" as const) : ("ALLOW" as const), reason_codes: [], checked_at: null }]));
  };
  const all = homeJobsFrom(rows);
  assert.deepEqual(await homeJobsChecked(rows, check([])), all);
  assert.equal(new Set(asked).size, asked.length, "each seller is checked once");
  const names = (await homeJobsChecked(rows, check(["b"]))).map((j) => j.name);
  assert.deepEqual(names, all.map((j) => j.name).filter((n) => !/dns/i.test(n)));
  const news = (await homeJobsChecked(rows, check(["a"]))).find((j) => /news/i.test(j.name));
  const before = all.find((j) => /news/i.test(j.name));
  assert.ok(news && before && news.from !== before.from, "the next seller asks for more, so the limit moves");
  assert.deepEqual(await homeJobsChecked(rows, check(["a", "b", "c", "d", "h"])), []);
  await assert.rejects(homeJobsChecked(rows, async () => { throw new Error("down"); }));
});

test("a job whose next seller was never checked is left out", async () => {
  const ids = ["n1", "n2", "n3", "n4", "n5", "n6"];
  const rows = {
    listings: ids.map((id, i) => row(id, `/v${i}/news`, "News headlines", { delivered30d: 30 - i })),
    records: new Map(ids.map((id) => [id, paid("10000")] as const)),
    schemas: new Map(ids.map((id) => [id, PLAIN] as const)),
  };
  assert.ok(homeJobsFrom(rows).length > 0);
  let asked = 0;
  const jobs = await homeJobsChecked(rows, async (batch) => {
    asked += batch.length;
    return new Map(batch.map((b) => [b.observatoryId, { recommendation: "BLOCK" as const, reason_codes: [], checked_at: null }]));
  });
  assert.deepEqual([jobs, asked < ids.length], [[], true]);
});

test("the list is refreshed twice within the age the page accepts, and the page does not say now", () => {
  assert.equal(HOME_JOBS_REVALIDATE * 1000 * 2, HOME_FIRST_ANSWER_MAX_AGE_MS);
  const src = readFileSync("src/lib/observatory/home-jobs.ts", "utf8");
  assert.equal(src.match(/revalidate: HOME_JOBS_REVALIDATE,/g)?.length, 1);
  assert.equal(src.match(/revalidate:/g)?.length, 1);
  for (const file of ["src/components/site/home/HomeTryJob.tsx", "src/lib/home/lp-copy.ts"]) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /find an API (right )?now|find one now/, file);
  }
});
