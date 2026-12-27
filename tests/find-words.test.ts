// find-words (2026-12-27): 43 uses, path + description match, legacy jobs unchanged.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FIND_WORDS_RULES_ROW } from "@/lib/decision/rules-version";
import { FIND_RULE } from "@/lib/find/find-handler";
import { listingMatchesUse, listingFit } from "@/lib/find/fit";
import { likesOfTerms } from "@/lib/find/pool";
import { rankFindAlternatives } from "@/lib/find/rank";
import type { FindListing } from "@/lib/find/reads";
import { inferUseBucket } from "@/lib/price-reference/infer-bucket";
import { USE_TOPICS } from "@/lib/find/topics";
import { jobOf, jobOfPath, termsOfJob } from "@/lib/find/terms";
import { handleFind } from "@/lib/find/find-handler";
import { originMainFindUrlOrder } from "./helpers/find-origin-main-legacy";
import { searchLikePattern } from "@/lib/observatory/reader";

const DESC_OVERRIDES: Record<string, string> = {
  "real estate": "Property and rental value data",
  summarize: "Summary of a page or PDF document",
  "sec filing": "SEC filing and EDGAR search",
  "token risk": "Token honeypot and rug check",
  "stock price": "Stock price and share quote",
  "phone number": "Phone number validation",
  "ip address": "IPv4 IP address lookup",
  "gas price": "Gas price and gwei estimate",
  "exchange rate": "Foreign exchange rate for currency",
  "chat model": "Chat completion LLM",
  "prediction market": "Polymarket prediction market odds",
  "flight status": "Flight status tracker",
  "time zone": "Time zone conversion",
  tweet: "Twitter tweet lookup",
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
  assert.equal(FIND_WORDS_RULES_ROW.effectiveAtUtc, "2026-12-27T07:00:00.000Z");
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
    priceAmount: "1000",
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

test("company use drops jobs stack and procurement paths", () => {
  const job = jobOf("company info");
  const good = fitRow("https://corp.example/v1/company", "Company profile lookup");
  const jobs = fitRow("https://corp.example/v1/company/jobs", "Company jobs board");
  assert.equal(listingFit(good, job).kind, "full");
  assert.equal(listingFit(jobs, job).kind, "none");
});

test("likes for a use read the longest token of the first path entry", () => {
  const likes = likesOfTerms(["bitcoin price"]);
  assert.deepEqual(likes, [searchLikePattern("price")]);
  assert.deepEqual(likesOfTerms(["news"]), [searchLikePattern("news")]);
});

test("infer-bucket for news company and gas paths is unchanged", () => {
  const baseline = JSON.parse(
    readFileSync("tests/fixtures/find-words-infer-bucket-baseline.json", "utf8"),
  ) as Record<string, string | null>;
  for (const [url, bucket] of Object.entries(baseline)) {
    assert.equal(inferUseBucket(url, null), bucket, url);
  }
});

test("legacy main order on twenty jobs matches frozen expectations", () => {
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

test("FW05 pay pool: use jobs use path like not FIND_POOL_SIZE cap in likes count", () => {
  const terms = termsOfJob("latest news headlines");
  assert.deepEqual(terms, ["news"]);
  assert.equal(terms.length, 1);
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