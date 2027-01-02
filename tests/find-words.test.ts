// find-words (2026-12-27): 45 uses, path + description match, legacy jobs unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FIND_WORDS_RULES_ROW } from "@/lib/decision/rules-version";
import { FIND_RULE } from "@/lib/find/find-handler";
import { listingMatchesUse, listingFit } from "@/lib/find/fit";
import { PAY_WITH_POOL_SIZE, readPlanOfJob } from "@/lib/find/pool";
import { FIND_POOL_SIZE, rankFindAlternatives } from "@/lib/find/rank";
import type { FindListing } from "@/lib/find/reads";
import { inferUseBucket } from "@/lib/price-reference/infer-bucket";
import { KNOWN_JOBS, USE_TOPICS, pathRegexOfUse } from "@/lib/find/topics";
import { jobOf, jobOfPath, redactFindInput, termsOfJob } from "@/lib/find/terms";
import { handleFind } from "@/lib/find/find-handler";
import { originMainFindUrlOrder } from "./helpers/find-origin-main-legacy";
import { searchLikePattern } from "@/lib/observatory/reader";

const DESC_OVERRIDES: Record<string, string> = {
  "market brief": "Market briefs every morning",
  "image generation": "Generate an image from a text prompt.",
  "real estate": "Property and rental value data",
  summarize: "Summary of a page or PDF document",
  transcription: "Transcribe audio to text.",
  "sec filing": "SEC filing and EDGAR search",
  "token risk": "Token honeypot and rug check",
  "stock price": "Stock price and share quote",
  "phone number": "Phone number validation",
  "ip address": "IPv4 IP address lookup",
  "gas price": "Gas price and gwei estimate",
  "exchange rate": "Foreign exchange rate for currency",
  "company financials": "Income statement and balance sheet company financials",
  "smart money": "Smart money whale flow",
  "liquidity pool": "DEX liquidity pool trending pools",
  "chat model": "Chat completion LLM",
  "prediction market": "Polymarket prediction market odds",
  "flight status": "Flight status tracker",
  "time zone": "Time zone conversion",
  tweet: "Twitter tweet lookup",
  "email check": "Email validation",
  company: "Company profile lookup",
  geocode: "Latitude and longitude of a place",
};

function sampleDesc(key: string, describes: string): string {
  if (DESC_OVERRIDES[key]) return DESC_OVERRIDES[key]!;
  const plain = describes
    .split("|")
    .map((p) => p.replace(/\([^)]*\)/g, "").trim())
    .find((p) => p.length >= 3);
  return `API for ${plain ?? key}`;
}

function listing(url: string, description: string | null): { url: string; description: string | null } {
  return { url, description };
}

test("rules row 2026-12-27.1 is find-only", () => {
  assert.equal(FIND_WORDS_RULES_ROW.version, "2026-12-27.1");
  assert.equal(FIND_WORDS_RULES_ROW.effectiveAtUtc, "2026-12-27T08:30:00.000Z");
});

test("design table: legacy jobs stay the same in query_terms", () => {
  assert.deepEqual(termsOfJob("web search for an AI agent"), ["search"]);
  assert.deepEqual(termsOfJob("convert this png to webp"), ["convert", "image"]);
  assert.deepEqual(termsOfJob("translate this email"), ["translate"]);
  assert.deepEqual(termsOfJob("what is the token price right now"), ["token price"]);
});

test("design table: news and search news", () => {
  assert.deepEqual(termsOfJob("news"), ["news"]);
  assert.deepEqual(termsOfJob("search news"), ["news"]);
  assert.deepEqual(termsOfJob("crypto news"), ["news"]);
});

test("design table: price uses exclude the other coin", () => {
  assert.deepEqual(termsOfJob("bitcoin price"), ["bitcoin price"]);
  assert.deepEqual(termsOfJob("ethereum price"), ["ethereum price"]);
});

test("design table: empty jobs expose known_jobs on find", async () => {
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=tell%20me%20a%20joke"), {
    findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [] }),
  });
  const body = await res.json();
  assert.equal(body.query_terms.length, 0);
  assert.ok(Array.isArray(body.known_jobs));
  assert.ok(body.known_jobs.includes("news"));
  assert.ok(body.known_jobs.includes("search"));
});

test("design table: exchange rate and company", () => {
  assert.deepEqual(termsOfJob("currency conversion"), ["exchange rate"]);
  assert.deepEqual(termsOfJob("company info"), ["company"]);
  assert.deepEqual(termsOfJob("verify an email address"), ["email check"]);
});

test("email check for a domain names both uses in order", () => {
  assert.deepEqual(termsOfJob("email check for a domain"), ["email check", "domain"]);
});

test("pasted news URL reads news from path", () => {
  assert.deepEqual(jobOfPath("https://a.example/v1/news").terms, ["news"]);
});

test("FIND_RULE names uses the same way as methodology", () => {
  assert.match(FIND_RULE, /A job can also name one of these uses:/);
  assert.match(FIND_RULE, /news/);
  assert.doesNotMatch(FIND_RULE, /—/);
  assert.doesNotMatch(FIND_RULE, /; /);
});

function fitRow(url: string, desc: string, delivered = 8, attempts = 10): FindListing {
  return {
    observatoryId: url,
    resourceKey: url.replace(/^https:\/\//, ""),
    url,
    description: desc,
    priceAsset: null, priceAmount: "1000",
    network: "eip155:8453",
    method: "GET",
    delivered30d: delivered,
    paidAttempts30d: attempts,
    lastAttemptAt: "2026-12-01T00:00:00.000Z",
  };
}

test("each listed use has a matching listing and three near misses", () => {
  for (const [key, topic] of Object.entries(USE_TOPICS)) {
    const seg = topic.path[0]!.replace(/_/g, "-");
    const good = listing(`https://match.example/v1/${seg}`, sampleDesc(key, topic.describes));
    assert.equal(listingMatchesUse(good, key), true, key);

    const pathOnly = listing(`https://path-only.example/v1/${seg}`, null);
    assert.equal(listingMatchesUse(pathOnly, key), false, `${key} path-only`);

    const descOnly = listing("https://desc-only.example/v1/other", sampleDesc(key, topic.describes));
    assert.equal(listingMatchesUse(descOnly, key), false, `${key} desc-only`);

    const notPath =
      topic.not_path.length > 0
        ? listing(
            `https://bad.example/v1/${seg}-${topic.not_path[0]}`,
            sampleDesc(key, topic.describes),
          )
        : listing(`https://bad.example/v1/${seg}`, `"${sampleDesc(key, topic.describes)}"`);
    assert.equal(listingMatchesUse(notPath, key), false, `${key} not-path or quoted`);
  }
});

test("a page that reports the status of chat models is not a chat model", () => {
  assert.equal(listingMatchesUse(listing("https://a.example/ai/llm-status", "LLM uptime status"), "chat model"), false);
  assert.equal(listingMatchesUse(listing("https://a.example/ai/llm", "LLM chat completion"), "chat model"), true);
});

test("a word that rules a use out leaves it out", () => {
  const cases: [string, string[], string | undefined][] = [
    ["not news", [], undefined],
    ["non-news", [], undefined],
    ["without the news", [], undefined],
    ["not bitcoin", [], undefined],
    ["email check without a domain", ["email check"], "email check"],
    ["companies except jobs", ["company"], "company"],
    ["news not sentiment", ["news"], "news"],
    ["sentiment of not reddit", ["sentiment"], "sentiment"],
    ["email check for a domain", ["email check", "domain"], "email check"],
  ];
  for (const [q, terms, required] of cases) {
    const job = jobOf(q);
    assert.deepEqual(job.terms, terms, q);
    assert.equal(job.uses.find((u) => u.required)?.key, required, q);
  }
});

test("the required use is always one of the words the answer shows", () => {
  const job = jobOf("holiday dns domain email news company jobs");
  assert.deepEqual(job.terms, ["holiday", "dns", "domain", "email check", "news", "jobs"]);
  assert.deepEqual(job.uses.filter((u) => u.required).map((u) => u.key), ["jobs"]);
});

test("a description that only shares letters or a side word does not name the use", () => {
  const rows: [string, string, string, boolean][] = [
    ["email check", "/v1/email", "Send email fast", false],
    ["email check", "/v1/email/verify", "Privacy-conscious email preflight", true],
    ["exchange rate", "/currency", "Buy currency packs", false],
    ["exchange rate", "/fx-rate", "Convert an amount between any two of 30 currencies", true],
    ["sec filing", "/v1/edgar", "form data export", false],
    ["geocode", "/geocode", "Available later", false],
    ["token risk", "/rug", "Risky weather", false],
    ["company", "/company", "Companion app", false],
  ];
  for (const [use, path, description, want] of rows) {
    assert.equal(listingMatchesUse(listing(`https://a.example${path}`, description), use), want, `${use} ${description}`);
  }
});

test("jobs that act on something else, and jobs with a side topic", () => {
  assert.deepEqual(termsOfJob("latest news headlines"), ["news"]);
  assert.deepEqual(termsOfJob("news about stocks"), ["news"]);
  assert.deepEqual(termsOfJob("create a wallet"), []);
  assert.deepEqual(termsOfJob("register a domain"), []);
  const eighty = "please buying bitcoin please please please please please please please please!!!";
  assert.equal(eighty.length, 80);
  for (const q of ["sending an email", "sent an email", "creating a wallet", "generated a wallet", "booking a flight", "buying bitcoin",
    "bought bitcoin", "transferring eth", "hiring for jobs", "posting a tweet", eighty]) {
    assert.equal(jobOf(q).uses.length, 0, q);
    assert.deepEqual(termsOfJob(q), q === "generated a wallet" ? ["generate"] : [], q);
  }
  // The past forms count as the action in the words that come back, as before this change.
  assert.deepEqual(termsOfJob("generated an image"), ["generate", "image"]);
  assert.deepEqual(termsOfJob("converted this png to webp"), ["convert", "image"]);
  assert.deepEqual(termsOfJob("scraped an image"), ["scrape", "image"]);
  assert.deepEqual(termsOfJob("generating a wallet"), ["generate"]);
  assert.match(FIND_RULE, /order, create or update something, also as sending or booking,/);
  const coin = (path: string) => listing(`https://a.example${path}`, "Bitcoin and Ethereum price");
  assert.equal(listingMatchesUse(coin("/v1/eth_price"), "bitcoin price"), false);
  assert.equal(listingMatchesUse(coin("/v1/btc_price"), "ethereum price"), false);
  const kept: [string, string][] = [["creating a qr code", "qr code"], ["generated a qr code", "qr code"], ["converting currency", "exchange rate"],
    ["calling a phone number", "phone number"], ["scheduled flight status", "flight status"], ["paid news", "news"],
    ["updated exchange rate", "exchange rate"], ["companies hiring", "company"]];
  for (const [q, use] of kept) assert.equal(jobOf(q).uses.find((u) => u.required)?.key, use, q);
});

test("company use drops jobs stack and procurement paths", () => {
  const job = jobOf("company info");
  const good = fitRow("https://corp.example/v1/company", "Company profile lookup");
  const jobs = fitRow("https://corp.example/v1/company/jobs", "Company jobs board");
  for (const side of ["stack", "procurement"]) {
    assert.equal(listingFit(fitRow(`https://corp.example/v1/company/${side}`, "Company profile lookup"), job).kind, "none", side);
  }
  assert.equal(listingFit(good, job).kind, "full");
  assert.equal(listingFit(jobs, job).kind, "none");
});

test("the path expression reads exactly the listings the path check accepts", () => {
  const paths = [
    "/v1/ip", "/v1/ship", "/v1/recipient", "/ip-lookup", "/api/geoip", "/v1/description", "/v1/crypto/price", "/v1/crypto-price",
    "/v1/crypto/market/price", "/token/price", "/v1/tokens/prices", "/v1/news", "/newsletter", "/v1/companies", "/company/jobs",
    "/v1/rug-check", "/v1/rugs", "/fx", "/v1/fx_rate", "/v1/effects", "/QR", "/v1/qrcode.png", "/v1/time-zone", "/v1/timezones/x",
  ];
  const everything = Object.entries(USE_TOPICS).map(([key, t]) => sampleDesc(key, t.describes)).join(". ");
  let hits = 0;
  for (const [key, topic] of Object.entries(USE_TOPICS)) {
    if (topic.not_path.length > 0) continue;
    for (const path of paths) {
      const js = listingMatchesUse(listing(`https://a.example${path}`, `${everything} lat rental`), key);
      const sqlSide = new RegExp(pathRegexOfUse(key)!, "i").test(`a.example${path}`);
      assert.equal(sqlSide, js, `${key} ${path}`);
      if (js) hits++;
    }
  }
  assert.ok(hits > 10);
});

test("a job with a use is read once, on the path, with the wide pool", async () => {
  const seen: { limit: number; pathRegex?: string }[] = [];
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=email%20check%20for%20a%20domain"), {
    findAlternatives: async (_like, limit, ctx) => {
      seen.push({ limit, pathRegex: ctx?.pathRegex });
      return { fetchedAt: "2026-12-27T12:00:00.000Z", listings: [fitRow("https://a.example/v1/verify-email", "Email validation")] };
    },
  });
  const body = await res.json();
  assert.deepEqual(seen, [{ limit: PAY_WITH_POOL_SIZE, pathRegex: pathRegexOfUse("email check")! }]);
  assert.equal(body.alternatives[0].url, "https://a.example/v1/verify-email");
});

test("a job without a use keeps one read per word and the small pool", async () => {
  const seen: { like: string; limit: number; ctx: unknown }[] = [];
  await handleFind(new Request("https://vet402.com/api/v1/find?q=convert%20this%20png%20to%20webp"), {
    findAlternatives: async (like, limit, ctx) => {
      seen.push({ like, limit, ctx });
      return { fetchedAt: "2026-12-27T12:00:00.000Z", listings: [] };
    },
  });
  assert.deepEqual(seen, [
    { like: searchLikePattern("convert")!, limit: FIND_POOL_SIZE, ctx: undefined },
    { like: searchLikePattern("image")!, limit: FIND_POOL_SIZE, ctx: undefined },
  ]);
  assert.deepEqual(readPlanOfJob(jobOf("weather")), { likes: [searchLikePattern("weather")!] });
});

test("the main use is the last one before the first preposition", () => {
  const main = (q: string) => jobOf(q).uses.filter((u) => u.required).map((u) => u.key);
  assert.deepEqual(main("company jobs"), ["jobs"]);
  assert.deepEqual(main("company jobs in Tokyo"), ["jobs"]);
  assert.deepEqual(main("sentiment of reddit posts"), ["sentiment"]);
  assert.deepEqual(main("summarize this pdf"), ["summarize"]);
  assert.deepEqual(main("from pdf to markdown"), ["markdown"]);
});

test("making, converting and collecting keep the use they are about", () => {
  assert.deepEqual(termsOfJob("create a qr code"), ["qr code"]);
  assert.deepEqual(termsOfJob("generate a qr code"), ["qr code"]);
  assert.deepEqual(termsOfJob("convert text to speech"), ["speech"]);
  assert.deepEqual(termsOfJob("convert currency"), ["exchange rate"]);
  assert.deepEqual(termsOfJob("scrape reddit"), ["reddit"]);
  assert.deepEqual(termsOfJob("make a phone call"), []);
  assert.deepEqual(termsOfJob("create a company"), []);
  assert.deepEqual(termsOfJob("generate an image of a stock price"), ["image generation"]);
});

test("a verb right after a use is read as a noun, and one before it is not", () => {
  assert.deepEqual(termsOfJob("reddit post"), ["reddit"]);
  assert.deepEqual(termsOfJob("news update"), ["news"]);
  assert.deepEqual(termsOfJob("post to reddit"), []);
  assert.deepEqual(termsOfJob("post a tweet"), []);
});

test("every known job works when it is written alone, and every use is listed", () => {
  for (const name of KNOWN_JOBS) assert.deepEqual(termsOfJob(name), [name], name);
  for (const key of Object.keys(USE_TOPICS)) assert.ok(KNOWN_JOBS.includes(key), key);
});

test("a word that is also an object property name is just a word", () => {
  for (const q of ["constructor news", "news toString", "__proto__ news"]) assert.deepEqual(termsOfJob(q), ["news"], q);
  assert.deepEqual(termsOfJob("constructor"), []);
});

test("a lone word names a use only when the job names nothing else", () => {
  assert.deepEqual(termsOfJob("stocks"), ["stock price"]);
  assert.deepEqual(termsOfJob("search bitcoin"), ["bitcoin price"]);
  assert.deepEqual(termsOfJob("bitcoin news"), ["news"]);
  assert.deepEqual(termsOfJob("buy bitcoin"), []);
  assert.deepEqual(termsOfJob("draw a stock chart"), ["draw"]);
  assert.deepEqual(jobOfPath("https://a.example/v1/crypto").terms, []);
});

test("a path use needs its words side by side", () => {
  assert.equal(listingMatchesUse(listing("https://a.example/v1/crypto/price", "Crypto price"), "crypto price"), true);
  assert.equal(listingMatchesUse(listing("https://a.example/v1/crypto/market/price", "Crypto price"), "crypto price"), false);
});

test("the echoed job drops a name and password inside a pasted address", async () => {
  assert.equal(redactFindInput("scrape https://user:secret@a.example/x"), "scrape https://a.example/x");
  assert.equal(redactFindInput("mail me@a.example"), "mail me@a.example");
  assert.equal(redactFindInput("scrape https://a.example/x?password=secret&q=1#secret now"), "scrape https://a.example/x now");
  assert.equal(redactFindInput("scrape a.example/x?access_token=secret"), "scrape a.example/x");
  assert.equal(redactFindInput("scrape https:/user:secret@a.example/x"), "scrape https:/a.example/x");
  assert.equal(redactFindInput("what is the weather?"), "what is the weather?");
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?q=${encodeURIComponent("https://user:secret@a.example/x")}`), {
    findAlternatives: async () => ({ fetchedAt: new Date().toISOString(), listings: [] }),
  });
  assert.doesNotMatch(await res.text(), /secret/);
});

test("infer-bucket for news company and gas paths is unchanged", () => {
  const baseline = JSON.parse(
    readFileSync("tests/fixtures/find-words-infer-bucket-baseline.json", "utf8"),
  ) as Record<string, string | null>;
  for (const [url, bucket] of Object.entries(baseline)) {
    assert.equal(inferUseBucket(url, null), bucket, url);
  }
});

// 期待値は、この変更の前のコードに同じ20の仕事と同じ出品を通した時の順。
test("twenty jobs without a use keep the order the previous code gave", () => {
  const fix = JSON.parse(readFileSync("tests/fixtures/find-words-legacy-order.json", "utf8")) as {
    jobs: { q: string; urls: string[] }[];
  };
  const poolsFix = JSON.parse(
    readFileSync("tests/fixtures/find-sentence-pools-2026-12-12.json", "utf8"),
  ) as {
    pools: Record<string, { url: string; delivered_30d: number; paid_attempts_30d: number; last_paid_test_at: string }[]>;
  };
  const pool: FindListing[] = [];
  for (const [term, rows] of Object.entries(poolsFix.pools)) {
    for (const item of rows) {
      pool.push({
        ...fitRow(item.url, term, item.delivered_30d, item.paid_attempts_30d),
        lastAttemptAt: item.last_paid_test_at,
      });
    }
  }
  for (const job of fix.jobs) {
    const order = originMainFindUrlOrder(pool, job.q, null, 3);
    assert.deepEqual(order, job.urls, job.q);
  }
});

test("FW01 describes: listingMatchesUse requires a description", () => {
  assert.equal(listingMatchesUse(listing("https://x.example/v1/news", null), "news"), false);
});

test("FW02 not_path: company jobs path is rejected", () => {
  assert.equal(
    listingMatchesUse(listing("https://x.example/v1/company/jobs", "Company data"), "company"),
    false,
  );
});

test("FW03 job verbs: send skips uses", () => {
  assert.deepEqual(termsOfJob("send an email"), []);
});

test("FW04 two uses: domain after for is optional for fit", () => {
  const job = jobOf("email check for a domain");
  const emailOnly = fitRow("https://mail.example/v1/verify-email", "Email validation API");
  const both = fitRow("https://mail.example/v1/verify-email/domain", "Email and domain check");
  assert.equal(listingFit(emailOnly, job).kind, "full");
  assert.equal(listingFit(both, job).score >= listingFit(emailOnly, job).score, true);
});

test("FW06 infer-bucket ignores use topics on path", () => {
  assert.equal(inferUseBucket("https://vendor.example/v1/news", null), "news-feed");
  assert.deepEqual(jobOfPath("https://vendor.example/v1/news").terms, ["news"]);
});

test("rank: optional second use raises score", () => {
  const job = jobOf("email check for a domain");
  const pool = [
    fitRow("https://a.example/v1/email", "Email check"),
    fitRow("https://b.example/v1/email/domain", "Email and domain validation"),
  ];
  const ranked = rankFindAlternatives(pool, null, 2, job, null);
  assert.equal(ranked.alternatives[0]!.url, pool[1]!.url);
});

test("MCP search: at most three untested sellers, picked after the match is read, and no login from a pasted URL in the answer", async () => {
  const { findSellers } = await import("@/lib/mcp/tools");
  const row = (id: string, path: string, description: string) => ({
    observatoryId: id, url: `https://${id}.example${path}`, description, priceAmount: "1000", payTo: null, capabilityTags: [],
    network: "eip155:8453", delivered30d: 0, paidAttempts30d: 0, lastAttemptAt: null,
  });
  const rows = [
    ...["a", "b", "c"].map((id) => row(id, "/v1/ip", "Ship only")),
    ...["d", "e", "f", "g"].map((id) => row(id, "/v2/ip", "IP address lookup")),
  ];
  const seen: (string | undefined)[] = [];
  const deps = {
    findAlternatives: async () => ({ fetchedAt: "2026-12-27T00:00:00.000Z", listings: [] }),
    findUntested: async (_like: string, ctx?: { pathRegex?: string }) => (seen.push(ctx?.pathRegex), rows),
    payWithRecords: async () => new Map(),
  };
  const out = await findSellers(deps as never, { query: "ip address https://user:secret@a.example/x" });
  assert.ok(typeof out === "object");
  assert.deepEqual(out.untested.map((s) => s.url), ["https://d.example/v2/ip", "https://e.example/v2/ip", "https://f.example/v2/ip"]);
  assert.ok(seen[0]);
  assert.doesNotMatch(JSON.stringify(out), /secret/);
  const empty = await findSellers(deps as never, { query: "tell me a joke https://a.example/x?key=secret" });
  assert.ok(typeof empty === "object" && empty.known_jobs);
  assert.doesNotMatch(JSON.stringify(empty), /secret/);
});

test("the untested read takes the wide pool only for a listed use", async () => {
  const { findUntestedSql } = await import("@/lib/mcp/reads");
  const { PgDialect } = await import("drizzle-orm/pg-core");
  const limitOf = (q: ReturnType<typeof findUntestedSql>) => new PgDialect().sqlToQuery(q).params.at(-1);
  assert.equal(limitOf(findUntestedSql("%weather%")), 3);
  assert.equal(limitOf(findUntestedSql("%news%", pathRegexOfUse("news")!)), PAY_WITH_POOL_SIZE);
});
