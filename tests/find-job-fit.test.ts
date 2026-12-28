// 仕事の文は、動作と対象の両方に合う掲載だけを先に返す。
// 説明に語がたまたま入るだけでは残さない。両方に合う物が無いときは 0 件。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleFind } from "@/lib/find/find-handler";
import { searchLikePattern } from "@/lib/observatory/reader";
import type { FindListing } from "@/lib/find/reads";

const AT = "2026-12-12T00:14:23.000Z";

function row(
  url: string,
  description: string | null,
  delivered: number,
  attempts: number,
  last: string,
): FindListing {
  return {
    observatoryId: url,
    resourceKey: url.replace(/^https:\/\//, ""),
    url,
    description,
    priceAsset: null, priceAmount: "1000",
    network: "eip155:8453",
    method: "GET",
    delivered30d: delivered,
    paidAttempts30d: attempts,
    resultUnseen30d: 0,
    lastAttemptAt: last,
  };
}

const VERDICT = row(
  "https://gl1tchbased.xyz/api/x402/verdict",
  "Token verdict card for one Solana or EVM token. Links to a shareable image of the grade.",
  3,
  3,
  "2026-12-04T12:01:38.000Z",
);
const DESCRIBE = row(
  "https://api.sitecheck-api.workers.dev/api/describe-image",
  "Describes an image from an https URL or base64 (JPEG, PNG, GIF or WEBP, up to 4 MB).",
  3,
  3,
  "2026-11-30T12:01:26.000Z",
);
const TIMEZONE = row(
  "https://api.vextorium.com/v1/timezone-convert",
  "Convert a date and time from one IANA time zone to up to 25 others.",
  2,
  2,
  "2026-11-21T18:00:32.000Z",
);
const SLUG = row(
  "https://slug.openverbs.com/v1/create",
  "Convert text into a URL-safe slug.",
  1,
  1,
  "2026-12-11T00:02:13.000Z",
);
const CONVERTER = row(
  "https://img.example/v1/convert/png-webp",
  "Convert a png image to webp.",
  1,
  1,
  "2026-12-01T00:00:00.000Z",
);
const TEXT_DIFF = row(
  "https://api.vextorium.com/v1/text-diff",
  "Compare two texts by lines or words. For contract versions, prompts, configs or scraped pages.",
  2,
  2,
  "2026-11-19T12:00:58.000Z",
);
const WECHAT = row(
  "https://api.gattycheng.cloud/v1/wechat/raw",
  "Ultra-fast anti-bot bypass scraper and raw text extractor for WeChat Official Account articles.",
  1,
  1,
  "2026-12-09T06:02:27.000Z",
);
const WEB_SCRAPE = row(
  "https://next.moonbeam.network/api/acp/x402/class/web.scrape",
  "Web page to text: send url and get the page as readable text.",
  1,
  1,
  "2026-12-07T12:01:48.000Z",
);
const GENERATE = row(
  "https://img.example/v1/generate",
  "Generate an image from a text prompt.",
  1,
  1,
  "2026-12-02T00:00:00.000Z",
);
const AVIATION = row(
  "https://api.healthtravel-api.workers.dev/api/travel/aviationweather-metar-taf",
  "Current airport weather from NOAA Aviation Weather Center: latest METAR and the TAF forecast text.",
  3,
  3,
  "2026-12-03T06:01:15.000Z",
);
const FIZZL = row(
  "https://buy.fizzl.eu/v1/find-and-buy-api",
  'Find and buy the best paid API. Say what you need ("weather forecast Amsterdam tomorrow", "BTC price").',
  2,
  2,
  "2026-12-03T18:01:10.000Z",
);
const ORBIT = row(
  "https://orbit-geo.orbit-builder.workers.dev/v1/weather",
  "Weather now plus a 7-day forecast for any point on Earth.",
  1,
  1,
  "2026-12-11T12:02:08.000Z",
);
const SEARCH = row(
  "https://aws-bedrock.grok.me/api/v1/search",
  "",
  48,
  48,
  "2026-12-10T13:34:11.000Z",
);

const POOLS: Record<string, FindListing[]> = {
  image: [VERDICT, DESCRIBE],
  convert: [TIMEZONE, SLUG],
  scrape: [TEXT_DIFF, WECHAT, WEB_SCRAPE],
  draw: [],
  generate: [GENERATE],
  weather: [AVIATION, FIZZL, ORBIT],
  search: [SEARCH],
  article: [],
  text: [],
};

async function ask(q: string, extra: Record<string, FindListing[]> = {}) {
  const pools = { ...POOLS, ...extra };
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?q=${encodeURIComponent(q)}`), {
    findAlternatives: async (like) => {
      const term = Object.keys(pools).find((item) => like === searchLikePattern(item));
      return { fetchedAt: AT, listings: term ? (pools[term] ?? []) : [] };
    },
  });
  assert.equal(res.status, 200, q);
  return (await res.json()) as { query_terms: string[]; alternatives: { url: string; rank: number }[]; rules_version: string };
}

test("a png to webp job with no image converter returns nothing, not the verdict", async () => {
  const body = await ask("convert this png to webp");
  assert.deepEqual(body.query_terms, ["convert", "image"]);
  assert.deepEqual(body.alternatives, []);
});

test("a png to webp job returns the image converter first, ahead of a higher Wilson verdict", async () => {
  const body = await ask("convert this png to webp", { convert: [TIMEZONE, SLUG, CONVERTER] });
  assert.equal(body.alternatives[0]?.url, CONVERTER.url);
  assert.equal(body.alternatives[0]?.rank, 1);
  assert.ok(!body.alternatives.some((row) => row.url === VERDICT.url && row.rank === 1));
});

test("scrape the article text returns the page scraper, not the text diff", async () => {
  const body = await ask("scrape the article text from this page");
  assert.deepEqual(body.query_terms, ["scrape", "article", "text"]);
  assert.equal(body.alternatives[0]?.url, WEB_SCRAPE.url);
  assert.equal(body.alternatives.some((row) => row.url === TEXT_DIFF.url), false);
});

test("draw an image accepts a generate endpoint and drops a verdict that only mentions image", async () => {
  const body = await ask("draw an image from this description", { image: [VERDICT, DESCRIBE, GENERATE] });
  assert.deepEqual(body.query_terms, ["draw", "image"]);
  assert.equal(body.alternatives[0]?.url, GENERATE.url);
  assert.ok(!body.alternatives.some((row) => row.url === VERDICT.url && row.rank === 1));
});

test("draw an image with no depict endpoint returns nothing", async () => {
  const body = await ask("draw an image from this description");
  assert.deepEqual(body.alternatives, []);
});

test("weather in a quoted example is dropped, and a path match outranks a higher Wilson description", async () => {
  const body = await ask("get the current weather in Tokyo");
  assert.deepEqual(body.query_terms, ["weather"]);
  assert.equal(body.alternatives[0]?.url, ORBIT.url);
  assert.ok(!body.alternatives.some((row) => row.url === FIZZL.url));
});

test("one word q=image uses the same gate, so a path match outranks a description", async () => {
  const body = await ask("image");
  assert.deepEqual(body.query_terms, ["image"]);
  assert.equal(body.alternatives[0]?.url, DESCRIBE.url);
  assert.equal(body.alternatives.some((row) => row.url === VERDICT.url), true);
});

const QUOTED = row(
  "https://buy.fizzl.eu/v1/find-and-buy-api",
  'Find and buy an API. Say what you need ("weather forecast Amsterdam tomorrow").',
  40,
  40,
  "2026-12-03T18:01:10.000Z",
);
const PATH_WEATHER = row(
  "https://orbit-geo.orbit-builder.workers.dev/v1/weather",
  "Weather now plus a 7-day forecast.",
  8,
  10,
  "2026-12-11T12:02:08.000Z",
);

async function askUrl(url: string, listings: FindListing[]) {
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?url=${encodeURIComponent(url)}`), {
    findAlternatives: async (like) => ({
      fetchedAt: AT,
      listings: like === searchLikePattern("weather") ? listings : [],
    }),
  });
  assert.equal(res.status, 200, url);
  return (await res.json()) as { query_terms: string[]; alternatives: { url: string; rank: number }[] };
}

test("one word q=weather drops a listing whose only weather is inside quotes", async () => {
  const body = await ask("weather", { weather: [QUOTED, PATH_WEATHER] });
  assert.deepEqual(body.query_terms, ["weather"]);
  assert.equal(body.alternatives[0]?.url, PATH_WEATHER.url);
  assert.equal(body.alternatives.some((row) => row.url === QUOTED.url), false);
});

test("a pasted weather URL uses the path word and drops a quote-only listing", async () => {
  const body = await askUrl("https://seller.example/api/weather", [QUOTED, PATH_WEATHER]);
  assert.deepEqual(body.query_terms, ["weather"]);
  assert.equal(body.alternatives[0]?.url, PATH_WEATHER.url);
  assert.equal(body.alternatives.some((row) => row.url === QUOTED.url), false);
});

test("one word q=weather with only a quote-only listing returns nothing", async () => {
  const body = await ask("weather", { weather: [QUOTED] });
  assert.deepEqual(body.alternatives, []);
});

test("a pasted weather URL with only a quote-only listing returns nothing", async () => {
  const body = await askUrl("https://seller.example/api/weather", [QUOTED]);
  assert.deepEqual(body.alternatives, []);
});

test("rank 2 and 3 are full matches, so a one-sided listing is left out", async () => {
  const body = await ask("convert this png to webp", { convert: [TIMEZONE, SLUG, CONVERTER] });
  assert.deepEqual(
    body.alternatives.map((row) => row.url),
    [CONVERTER.url],
  );
});

// 公開の GET /api/v1/find が 2026-12-12 に返した説明（応答は 200 字で切る）。支払いはしていない。
const PUBLIC_DESC: Record<string, string> = {
  "https://gl1tchbased.xyz/api/x402/verdict":
    "Token verdict card for one Solana or EVM token: a grade from CLEAN to RUG-SHAPED, a 0-100 safety score, a one-line summary, the top three risk reasons, a one-line Glitchy quip, and links to a shareabl",
  "https://api.sitecheck-api.workers.dev/api/describe-image":
    "Describes an image from an https URL or base64 (JPEG, PNG, GIF or WEBP, up to 4 MB): a short description, visible objects, whether it contains text, and the answer to an optional question. Uses Llama",
  "https://x402.twit.sh/articles/by/id":
    "Retrieve the full content of an X Article by the tweet ID of the post that hosts it. Returns article title, preview text, cover image, publish date, and full article_content as Markdown (headings, bol",
  "https://api.vextorium.com/v1/timezone-convert":
    "Convert a date and time (or now) from one IANA time zone to up to 25 others: local time, UTC offset, abbreviation, daylight saving flag, weekday, hour difference, UTC and Unix timestamp.",
  "https://json-suite.underscoredone.com/json":
    "Every agent and developer hits broken or confusing JSON. This tool handles the common headaches in one place: check whether JSON is valid with the exact error location, repair near-JSON with typos, pr",
  "https://slug.openverbs.com/v1/create":
    "Convert text into a URL-safe slug: transliterate accents, apply a locale character map, and join with a separator.",
  "https://api.vextorium.com/v1/text-diff":
    "Compare two texts by lines or words: similarity %, added and removed items, list of changes with positions, and a unified diff. For contract versions, prompts, configs or scraped pages.",
  "https://api.gattycheng.cloud/v1/wechat/raw":
    "Ultra-fast (<2s) anti-bot bypass scraper & raw text extractor ($0.008) for WeChat Official Account articles (mp.weixin.qq.com), China news, Hong Kong regulatory links, and PDFs. Optional ocr_images=tr",
  "https://next.moonbeam.network/api/acp/x402/class/web.scrape":
    "Web page to text: send url (an https address) and get the page as readable text. Charged only when the page was read and has text. 0.001714 USDC a call.",
  "https://api.healthtravel-api.workers.dev/api/travel/aviationweather-metar-taf":
    "Current airport weather from NOAA Aviation Weather Center: latest METAR (observed temperature, dewpoint, wind, visibility, altimeter, flight category) and the TAF forecast text for a 4-letter ICAO air",
  "https://buy.fizzl.eu/v1/find-and-buy-api":
    'Find and buy the best paid API for your agent in one call: say what you need ("weather forecast Amsterdam tomorrow", "BTC price", "search the web for x402"). Fizzl picks the x402 service x402 Doctor h',
  "https://orbit-geo.orbit-builder.workers.dev/v1/weather":
    "Weather now + 7-day forecast, $0.001 USDC per call: Weather for any point on Earth from MET Norway (Norwegian Meteorological Institute): current temperature °C, wind m/s + direction, humidity, cloud %",
  "https://x402.ochinimus.app/api/translate":
    "Translation: up to 4,000 characters translated into the language code given (de, fr, ja, pt-BR), keeping line breaks, numbers and URLs, plus the detected source language. Use when you need to answer:",
  "https://leetspeak-translator.underscoredone.com/translate":
    "Takes a piece of text and either turns it into leetspeak (swapping some letters for numbers and symbols, like 'hello' becoming 'h3110') or turns leetspeak back into normal, easy-to-read words. The sam",
  "https://medien.halowerk.com/v1/msds-extract":
    "Downloads one public PDF up to 5 MiB through SSRF-safe redirect checks or accepts extracted text, runs pdftotext in a private temporary directory, and deterministically extracts the requested codes wi",
  "https://www.toknwrks.com/api/agent/price":
    "ToknWrks token price: live USD price and 24-hour change of one token",
  "https://mcp.hassan-bot.com/api/price-feed":
    "Cross-exchange crypto price comparison and spot arbitrage check. Use when you need to compare BTC, ETH or other token prices across Coinbase, Binance and Kraken: returns per-venue spot prices and the",
  "https://coord.taifoon.dev/v1/x402/class/market.price":
    "Crypto price, token price and market price in USD: the latest price feed value of BTC, ETH, SOL, NQ, ES, YM from the Taifoon venue tape, the close of the last closed 1-minute bar, with its time, age a",
};

const TWENTY: { q: string; first: string | null }[] = [
  { q: "web search for an AI agent", first: "https://aws-bedrock.grok.me/api/v1/search" },
  { q: "get the current weather in Tokyo", first: "https://orbit-geo.orbit-builder.workers.dev/v1/weather" },
  { q: "convert this png to webp", first: null },
  { q: "search the web for recent papers", first: "https://aws-bedrock.grok.me/api/v1/search" },
  { q: "what is the token price right now", first: "https://www.toknwrks.com/api/agent/price" },
  { q: "translate this paragraph into Japanese", first: "https://x402.ochinimus.app/api/translate" },
  { q: "scrape the article text from this page", first: "https://next.moonbeam.network/api/acp/x402/class/web.scrape" },
  { q: "draw an image from this description", first: null },
  { q: "get a weather forecast for tomorrow", first: "https://orbit-geo.orbit-builder.workers.dev/v1/weather" },
  { q: "tell me a joke", first: null },
  { q: "generate an image of a red bicycle", first: null },
  { q: "convert this jpeg to png", first: null },
  { q: "search the web for x402 documentation", first: "https://aws-bedrock.grok.me/api/v1/search" },
  { q: "translate this sentence into French", first: "https://x402.ochinimus.app/api/translate" },
  { q: "scrape the readable text from this page", first: "https://next.moonbeam.network/api/acp/x402/class/web.scrape" },
  { q: "what is the token price of ETH", first: "https://www.toknwrks.com/api/agent/price" },
  { q: "get the weather in Osaka right now", first: "https://orbit-geo.orbit-builder.workers.dev/v1/weather" },
  { q: "draw a logo for this product", first: null },
  { q: "summarize this article into bullet points", first: null },
  { q: "search for recent papers on the web", first: "https://aws-bedrock.grok.me/api/v1/search" },
];

test("twenty job sentences on the public top-3 pools: first result fits or the list is empty", async () => {
  const fix = JSON.parse(readFileSync("tests/fixtures/find-sentence-pools-2026-12-12.json", "utf8")) as {
    pools: Record<string, { url: string; delivered_30d: number; paid_attempts_30d: number; last_paid_test_at: string }[]>;
  };
  const pools: Record<string, FindListing[]> = {};
  for (const [term, rows] of Object.entries(fix.pools)) {
    pools[term] = rows.map((item) =>
      row(item.url, PUBLIC_DESC[item.url] ?? null, item.delivered_30d, item.paid_attempts_30d, item.last_paid_test_at),
    );
  }
  pools.draw = [];
  pools.generate = [];
  pools.article = [];
  pools.text = [];
  assert.equal(TWENTY.length, 20);
  for (const job of TWENTY) {
    const body = await ask(job.q, pools);
    assert.equal(body.alternatives[0]?.url ?? null, job.first, job.q);
    for (const alt of body.alternatives) {
      assert.equal(alt.url === TEXT_DIFF.url, false, `${job.q} rank ${alt.rank}`);
      assert.equal(alt.url === FIZZL.url, false, `${job.q} rank ${alt.rank}`);
      assert.equal(alt.url === VERDICT.url, false, `${job.q} rank ${alt.rank}`);
      assert.equal(alt.url === TIMEZONE.url, false, `${job.q} rank ${alt.rank}`);
    }
  }
});
