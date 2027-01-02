// find-words-0102: 使わなかった語を先頭の行で言う、残った語で並べる、market brief、URL の通貨の組。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FIND_USES_RULE, handleFind } from "@/lib/find/find-handler";
import { listingFit } from "@/lib/find/fit";
import { FX_PAIR_URL, fxPairOf } from "@/lib/find/fx-pair";
import { readPlanOfJob } from "@/lib/find/pool";
import { rankFindAlternatives } from "@/lib/find/rank";
import type { FindAlternativesReadContext, FindListing } from "@/lib/find/reads";
import { jobOf, leftoverHits, matchWordsOf, NEUTRAL, unreadWordsOf } from "@/lib/find/terms";
import { TOOL_TEXT } from "@/lib/mcp/text";
import { findSellers } from "@/lib/mcp/tools";

const PAIR = "https://fx.example/api/quote?from=USDT&to=NGN&amount=100";
function row(url: string, description: string | null, delivered = 10, attempts = 10): FindListing {
  const full = url.startsWith("https://") ? url : `https://shop.example${url}`;
  return {
    observatoryId: full, resourceKey: full.slice(8).split("?")[0]!, url: full, description, priceAsset: "USDC", priceAmount: "1000", network: "eip155:8453", method: "GET",
    delivered30d: delivered, paidAttempts30d: attempts, resultUnseen30d: 0, lastAttemptAt: "2026-12-15T00:00:00.000Z",
  };
}
type Answer = { alternatives: { url: string; pair?: string }[]; words_not_used?: string[]; words_not_used_note: string };
const terms = (q: string) => jobOf(q).terms;
const unread = (q: string) => unreadWordsOf(q, jobOf(q));
const fits = (q: string, url: string, description: string | null) => listingFit(row(url, description), jobOf(q)).kind === "full";

async function find(q: string, listings: FindListing[], shortRule = true) {
  const reads: (FindAlternativesReadContext | undefined)[] = [];
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?q=${encodeURIComponent(q)}`), {
    findAlternatives: async (_like, _limit, ctx) => {
      reads.push(ctx);
      return { fetchedAt: "2026-12-20T00:00:00.000Z", listings };
    },
    listingDetails: async () => new Map(),
    db: null,
  }, shortRule ? { allowLimit: true, completeUrl: true, shortRule: true } : {});
  assert.equal(res.status, 200);
  return { body: (await res.json()) as Answer, reads };
}

test("読み方: 市況のまとめと、通貨 2 つの rate", () => {
  for (const q of ["market brief", "crypto market brief", "crypto market summary", "crypto market overview today", "daily market briefing", "the market summary of crypto", "monthly market recap", "hourly market brief", "early market briefing", "opening market snapshot", "pre market brief", "quarterly market overview", "annual market recap"]) assert.deepEqual(terms(q), ["market brief"], q);
  for (const q of ["NGN to USD rate", "USDT to NGN rate", "USD to USDT rate", "USD to KES exchange rate", "USD NGN exchange rate"]) assert.deepEqual(terms(q), ["exchange rate"], q);
  for (const q of ["trending pools", "top pools", "top dex pools on base", "hot liquidity pools"]) assert.deepEqual(terms(q), ["liquidity pool"], q);
});

test("読み方: 別の市場・別の用途・今まで読めていた文は変えない", () => {
  for (const q of ["energy market brief", "pokemon market brief", "ai market overview", "no market brief", "without a market brief", "NGN rate", "swimming pools", "car pool", "spool price", "NGN to USD rate limit", "USDT to USDC rate", "USD to USD rate", "try all rates"]) assert.deepEqual(terms(q), [], q);
  for (const q of ["market summary", "stock market summary", "job market summary", "energy market summary", "quarterly market summary", "summarize this article"]) assert.deepEqual(terms(q), ["summarize"], q);
  assert.deepEqual(terms("crypto news market summary"), ["news", "summarize"]);
  assert.deepEqual(terms("market summary of crypto news"), ["summarize", "news"]);
  assert.deepEqual(terms("prediction market overview"), ["prediction market"]);
  assert.deepEqual(terms("crypto market data"), ["crypto price"]);
});

test("使わなかった語: どれを返すかを決める語は、用途の言い方の中にあっても言う", () => {
  assert.deepEqual(unread("trending liquidity pools"), ["trending"]);
  assert.deepEqual(unread("trending pools"), ["trending"]);
  assert.deepEqual(unread("top pools"), ["top"]);
  assert.deepEqual(unread("crypto market brief"), []);
  assert.deepEqual(unread("market summary"), ["market"]);
  assert.deepEqual(unread("transcribe audio to text"), [], "用途の言い方の語は、今までどおり言わない");
  assert.deepEqual(unread("naira exchange rate"), ["naira"]);
});

test("market brief: crypto と言った文には、crypto と言う掲載だけ", () => {
  const url = "/api/skill/market-brief";
  assert.equal(fits("crypto market brief", url, "Quick crypto market snapshot"), true);
  assert.equal(fits("crypto market brief", url, "Market snapshot with BTC and ETH levels"), true);
  assert.equal(fits("crypto market brief", url, "Market snapshot of weather bets"), false);
  assert.equal(fits("market brief", url, "Market snapshot of weather bets"), true);
  assert.equal(fits("crypto market brief", "/api/prediction/market-brief", "Crypto market snapshot"), false);
  assert.equal(fits("crypto market brief", "/api/price", "Crypto market snapshot"), false);
});

test("通貨の組: 片方が国の通貨、もう片方が国の通貨か安定通貨", () => {
  const of = (query: string) => fxPairOf(`https://fx.example/q?${query}`);
  assert.equal(fxPairOf(PAIR), "USDT/NGN");
  assert.equal(of("base=usd&quote=kes"), "USD/KES");
  assert.equal(of("to=NGN&x=1&from=USD"), "USD/NGN");
  for (const query of ["from=USDC&to=USDT", "from=USD&to=USD", "from=NGN", "from=NGN&quote=USD", "from=2026&to=2027", "from=NRT&to=LAX", "from=USD&to=BTC", ""]) assert.equal(of(query), null, query);
  assert.equal(fxPairOf("not a url"), null);
  const sqlReads = new RegExp(FX_PAIR_URL, "i");
  for (const query of ["from=USDT&to=NGN", "from=usdt&amount=1&to=ngn&x=2", "a=1&to=NGN&from=USD", "base=USD&quote=KES", "quote=KES&base=USD#a"]) assert.match(`https://fx.example/q?${query}`, sqlReads);
  for (const query of ["from=USD", "xfrom=USD&to=NGN", "from=USD&to=", "from=Tokyo-Station&to=NGN", "from=NGN&quote=USD"]) assert.doesNotMatch(`https://fx.example/q?${query}`, sqlReads);
});

test("通貨の組を持つ掲載は、道と説明に為替の語が無くても exchange rate に合う", () => {
  for (const d of [null, "", "Live quote"]) assert.equal(fits("USD NGN exchange rate", PAIR, d), true);
  for (const q of ["weather", "crypto news"]) assert.equal(fits(q, PAIR, null), false, q);
  assert.deepEqual(matchWordsOf("USD NGN exchange rate", row(PAIR, null)), ["ngn"], "USDT は USD と数えない");
});

test("残った語: 同じ合い方の中だけで、多く持つ行が先。届いた率の足切りは変えない", () => {
  const job = { ...jobOf("trending liquidity pools"), leftover: ["trending"] };
  const plain = row("/v1/dex-pool-liquidity", "DEX liquidity pool depth", 30, 30);
  const hot = row("/v1/liquidity-pool", "Trending liquidity pool list", 3, 3);
  const weak = row("/v2/liquidity-pool", "Trending liquidity pool list", 7, 10);
  const urls = (pool: FindListing[], j: Parameters<typeof rankFindAlternatives>[3]) => rankFindAlternatives(pool, null, 3, j).alternatives.map((r) => r.url);
  assert.deepEqual(urls([plain, weak, hot], job), [hot.url, plain.url]);
  assert.deepEqual(urls([plain, weak, hot], jobOf("trending liquidity pools")), [plain.url, hot.url], "残った語を渡さなければ、届いた実績の順");
  const spool = row("/v1/liquidity-pool", "Liquidity pool, nontrending", 3, 3);
  assert.deepEqual(urls([plain, spool], job), [plain.url, spool.url], "語の一部では当たらない");
  // address だけでは、会社の住所か財布かが決まらない。
  const at = (url: string, description: string) => ({ url: `https://${url}`, description });
  assert.equal(leftoverHits(at("w.example/v1/sanctions", "Screening for a wallet address"), ["address", "addresses", "wallet"]), 1);
});

test("無料の答え: 先頭の行に無い語を言い、下の行が持つ語も隠さない", async () => {
  const a = row("/v1/liquidity-pool", "Trending liquidity pool list on Solana", 3, 3);
  const b = row("/v1/dex-pool-liquidity", "DEX liquidity pool depth on Base", 30, 30);
  const { body } = await find("trending liquidity pools on base", [b, a]);
  // trending と base を 1 つずつ持つので、届いた実績の多い b が先。trending は下の行にだけ在る。
  assert.deepEqual(body.alternatives.map((r) => r.url), [b.url, a.url]);
  assert.deepEqual(body.words_not_used, ["trending"]);
  assert.match(body.words_not_used_note, /^The first seller below does not have/);
  const only = await find("trending liquidity pools", [b, a]);
  assert.equal(only.body.alternatives[0]!.url, a.url);
  assert.equal("words_not_used" in only.body, false);
});

test("無料の答えだけが通貨の組を読み、組を行に出す。有料の答えは候補も並びも変えない", async () => {
  const free = await find("USD NGN exchange rate", [row(PAIR, null)]);
  assert.equal(free.reads[0]?.fxPairInUrl, true);
  assert.equal(free.body.alternatives[0]!.pair, "USDT/NGN");
  assert.deepEqual(free.body.words_not_used, ["usd"]);
  const list = [row("/v1/dex-pool-liquidity", "DEX liquidity pool depth", 30, 30), row("/v1/liquidity-pool", "Trending liquidity pool list", 3, 3)];
  const paid = await find("USD NGN exchange rate", [row(PAIR, null)], false);
  assert.equal(paid.reads[0]?.fxPairInUrl, undefined);
  assert.equal("pair" in (paid.body.alternatives[0] ?? {}), false);
  const order = await find("trending liquidity pools", list, false);
  assert.equal(order.body.alternatives[0]!.url, list[0]!.url);
  const weather = await find("crypto news", [row("/news?from=USD&to=NGN", "Crypto news")]);
  assert.equal(weather.reads[0]?.fxPairInUrl, undefined);
  assert.equal("pair" in weather.body.alternatives[0]!, false);
  assert.equal(readPlanOfJob(jobOf("USD NGN exchange rate")).fxPairInUrl, true);
});

test("MCP も同じ: 組を読み、残った語で並べ、先頭の行に無い語を言う", async () => {
  const reads: (FindAlternativesReadContext | undefined)[] = [];
  const ask = async (query: string, listings: FindListing[]) =>
    (await findSellers({
      now: () => new Date("2026-12-20T00:00:00.000Z"),
      findAlternatives: async (_like: string, _limit: number, ctx?: FindAlternativesReadContext) => (reads.push(ctx), { fetchedAt: "2026-12-20T00:00:00.000Z", listings }),
      findUntested: async (_like: string, ctx?: FindAlternativesReadContext) => (reads.push(ctx), []),
    } as never, { query })) as { sellers: { url: string; pair?: string }[]; words_not_used?: string[] };
  const fx = await ask("USD NGN exchange rate", [row(PAIR, null)]);
  assert.deepEqual([fx.sellers.map((s) => [s.url, s.pair]), fx.words_not_used], [[[PAIR, "USDT/NGN"]], ["usd"]]);
  assert.deepEqual(reads.map((r) => r?.fxPairInUrl), [true, true]);
  const plain = row("/v1/dex-pool-liquidity", "DEX liquidity pool depth", 30, 30);
  const hot = row("/v1/liquidity-pool", "Trending liquidity pool list", 3, 3);
  const pools = await ask("trending liquidity pools", [plain, hot]);
  assert.deepEqual([pools.sellers.map((s) => s.url), pools.words_not_used], [[hot.url, plain.url], undefined]);
  assert.ok(pools.sellers.every((s) => !("pair" in s)));
});

test("market brief と一緒に頼んだ別の用途は、そちらを読む", () => {
  for (const [q, terms] of [
    ["market brief liquidity pool", ["liquidity pool"]],
    ["crypto market brief liquidity pool", ["crypto price"]], // 今までの読み方のまま
    ["market snapshot smart money", ["smart money"]],
    ["market recap company financials", ["company financials"]],
    ["daily market briefing", ["market brief"]],
    ["crypto market summary", ["market brief"]],
    ["market summary", ["summarize"]],
  ] as const) assert.deepEqual(jobOf(q).terms, terms, q);
});

test("market brief: 語の途中の market や crypto には合わない", () => {
  const fit = (q: string, path: string, description: string) => listingFit({ url: `https://a.example${path}`, description }, jobOf(q)).kind;
  assert.equal(fit("market brief", "/market-summary", "A short summary of supermarket prices"), "none");
  assert.equal(fit("market brief", "/market-summary", "Marketing plan summary"), "none");
  for (const said of ["The market briefly recovered on Monday", "Debrief of the market after earnings", "Recapture the market share", "A market debrief"]) assert.equal(fit("market brief", "/market-summary", said), "none", said);
  for (const said of ["Market briefs every morning", "A briefing on crypto markets", "Market snapshots every morning", "Weekly recaps of the market", "Daily overviews of the market", "Daily summaries of the stock market"]) assert.equal(fit("market brief", "/market-summary", said), "full", said);
  assert.equal(fit("market brief", "/market-summary", "Daily summary of the stock market"), "full");
  assert.equal(fit("crypto market brief", "/market-brief", "Market snapshot of cryptography research"), "none");
  assert.equal(fit("crypto market brief", "/market-brief", "Cryptocurrency market snapshot"), "full");
});

test("有料の読み方では、URL の組だけで為替に合う掲載は無い", () => {
  const listing = { url: PAIR, description: null };
  assert.equal(listingFit(listing, jobOf("USD NGN exchange rate")).kind, "full");
  assert.equal(listingFit(listing, { ...jobOf("USD NGN exchange rate"), pathOnly: true }).kind, "none");
  const named = { url: "https://fx.example/v1/exchange-rate?from=USD&to=EUR", description: null };
  assert.equal(listingFit(named, { ...jobOf("exchange rate"), pathOnly: true }).kind, "none");
});

test("順番: 記号を持つ行が、残った語を持つ行より先", () => {
  const symbol = row("/v1/exchange-rate", "NGN exchange rate", 20, 20);
  const word = row("/v2/exchange-rate", "Trending exchange rate", 20, 20);
  const job = { ...jobOf("NGN trending exchange rate"), leftover: ["trending"] };
  const order = (list: FindListing[]) => rankFindAlternatives(list, null, 2, job).alternatives.map((s) => s.url);
  assert.deepEqual([order([word, symbol]), order([symbol, word])], [[symbol.url, word.url], [symbol.url, word.url]]);
});

test("有料の答え: URL の組だけの掲載は候補にならず、記号で並べ替えない", async () => {
  const urls = async (list: FindListing[], free: boolean) => (await find("USD NGN exchange rate", list, free)).body.alternatives.map((r) => r.url);
  const many = row("/v1/exchange-rate", "Exchange rate of any currency", 30, 30);
  const ngn = row("/v2/exchange-rate", "NGN exchange rate", 10, 10);
  assert.deepEqual(await urls([row(PAIR, null), many, ngn], false), [many.url, ngn.url]);
  assert.deepEqual((await urls([many, ngn], true))[0], ngn.url);
});

test("market brief: 仕事の crypto は語そのもの。説明は market の直後の語だけ", () => {
  const fit = (q: string, said: string) => listingFit({ url: "https://a.example/market-brief", description: said }, jobOf(q)).kind;
  for (const q of ["market brief cryptography", "daily market brief cryptography"]) for (const said of ["Market briefs every morning", "Bitcoin market briefs every morning"]) assert.equal(fit(q, said), "full", q);
  assert.equal(fit("cryptocurrency market summary", "Daily summary of the stock market"), "none");
  assert.equal(fit("cryptocurrency market summary", "Cryptocurrency market snapshot"), "full");
  for (const said of ["Markets snapshots every morning", "Market: daily", "Market - brief", "Market 2026 recap"]) assert.equal(fit("market brief", said), said === "Market: daily" ? "none" : "full", said);
  for (const said of ["The market is brief", "The market, in summary, closed early", "Market daily snapshots"]) assert.equal(fit("market brief", said), "none", said);
});

test("語が9つ以上でも、先頭の行に在る語を無いと言わない", async () => {
  const nine = "aaab bbbb cccc dddd eeee ffff gggg hhhh";
  const q = `liquidity pools trending ${nine}`;
  const all = { ...row("/v1/liquidity-pool", `Trending ${nine} liquidity pool`), url: "https://a.example/v1/liquidity-pool" };
  assert.ok(matchWordsOf(q, all).includes("hhhh"));
  assert.ok(!matchWordsOf(q, { ...all, description: all.description!.replace(" hhhh", "") }).includes("hhhh"));
  assert.ok(unread(q).includes("hhhh"));
  const { body: has } = await find(q, [all]);
  assert.ok(!("words_not_used" in has) && !JSON.stringify(has).includes("not_matched"));
  const { body: lacks } = await find(q, [{ ...all, description: all.description!.replace(" hhhh", "") }]);
  assert.deepEqual(lacks.words_not_used, ["hhhh"]);
});

test("規則の全文: crypto の語と、並びに数えない語を、コードと同じに書く", () => {
  const listed = /has ([a-z, ]+) or defi as a whole word\./.exec(FIND_USES_RULE)![1]!.split(", ");
  for (const word of [...listed, "defi"]) assert.ok(fits("crypto market brief", "https://a.example/market-brief", `Market brief with ${word} levels`), word);
  assert.ok(!fits("crypto market brief", "https://a.example/market-brief", "Market brief with weather levels"));
  assert.match(FIND_USES_RULE, /except address and addresses/);
});

test("match: URL にも説明にも無い語は、vet402 の付けた用途の札から来る。公開の説明もそう言う", () => {
  const tagged = { url: "https://a.example/v1/liquidity-pool", description: "Trending liquidity pool list", capabilityTags: ["solana"] };
  assert.ok(matchWordsOf("trending liquidity pools solana", tagged).includes("solana"));
  assert.ok(!matchWordsOf("trending liquidity pools solana", { ...tagged, capabilityTags: [] }).includes("solana"));
  for (const file of ["docs/openapi.yaml", "data/listings/openapi.json"]) assert.match(readFileSync(file, "utf8"), /Words of q in the URL path, URL query, description or vet402 use tags of this row\./, file);
});

test("規則の全文: market の直前の語の決まりを、コードと同じに書く", async () => {
  const said = /can be crypto or cryptocurrency, or one of these: ([a-z, ]+)\. Small words such as the and best are skipped, and the word before them is read the same way\. After any other word .*?, as in (job market summary), (energy market brief) or (energy the market brief)\./.exec(FIND_USES_RULE)!;
  const listed = said[1]!.split(", ");
  assert.deepEqual(listed, [...NEUTRAL]);
  for (const word of ["crypto", "cryptocurrency", "the", "best", "the best", "quick the", ...listed]) assert.deepEqual(terms(`${word} market brief`), ["market brief"], word);
  for (const q of [...said.slice(2), "please energy market brief", "pokemon the best market brief"]) {
    assert.ok(!terms(q).includes("market brief"), q);
    assert.doesNotMatch(JSON.stringify((await find(q, [row("/market-brief", "Market briefs every morning")])).body), /a\.example/, q);
  }
});

test("売り手のホスト名にある語は数えない。その事を答えの文が言う", async () => {
  const host = { ...row("/v1/liquidity-pool", "Trending liquidity pool list"), url: "https://solana.example/v1/liquidity-pool" };
  const { body } = await find("trending liquidity pools solana", [host]);
  assert.deepEqual(body.words_not_used, ["solana"]);
  assert.match(body.words_not_used_note, /in its URL path, URL query, description or use tags\. The host is not read\./);
  const query = await find("trending liquidity pools solana", [{ ...host, url: "https://a.example/v1/liquidity-pool?chain=solana" }]);
  assert.equal("words_not_used" in query.body, false);
});

test("pools の言い方: 読める言い方の掲載は、道と説明の同じ言い方でも当たる。水泳と別の語の一部は当たらない", () => {
  for (const [q, path, description] of [["top pools", "/top-pools", "Top pools by volume"], ["hot pools", "/hot-pools", "Hot pools right now"], ["trending pools", "/pools-trending", "Pools trending today"], ["hot pools", "/pools-hot", "Pools that are hot"]] as const)
    assert.ok(fits(q, `https://a.example${path}`, description), description);
  for (const [path, description, want] of [
    ["/liquidity-pool", "Pools for swimming are hot", false], ["/hot-pools", "Hot pools open daily for swimming", false], ["/pools-hot", "Swimming pools that are hot", false],
    ["/liquidity-pool", "Hot non-swimming pools by volume", true], ["/liquidity-pool", "Deep liquidity pool, not a swimming pool", true],
    ["/hot-pools", "Hot non swimming pools by volume", true], ["/hot-pools", "Hot pools, but not a swimming pool", true], ["/hot-pools", "Hot pools not far from the swimming beach", false],
  ] as const) assert.equal(fits("hot pools", `https://a.example${path}`, description), want, description);
  const inPath = (q: string, description: string) => listingFit(row("/liquidity-pool", description), { ...jobOf(q), pathOnly: true }).kind;
  assert.ok(fits("trending pools", "https://a.example/liquidity-pool", "Trending pool list, not a swimming pool"));
  assert.equal(inPath("trending pools", "Trending pool list, not a swimming pool"), "full");
  assert.equal(inPath("hot pools", "Pools for swimming are hot"), "none");
  for (const description of ["Top swimming pools near you", "Desktop pool repair", "Laptop pools", "Hot tub and swimming pools"]) assert.ok(!fits("top pools", "https://a.example/top-pools", description), description);
});

test("MCP の説明: 合い方と並びを、コードと同じに書く", () => {
  const said = TOOL_TEXT.find_x402_sellers.detail;
  assert.match(said, /such as search, translate or weather must be in the URL path or the description\. A use such as news or market brief must be named by both\. A market brief job that says crypto or cryptocurrency also needs crypto, cryptocurrency, cryptocurrencies, bitcoin, btc, ethereum, eth or defi as a whole word in the URL path or the description\./);
  for (const [description, want] of [["Market briefs every morning", false], ["Bitcoin market briefs every morning", true]] as const) assert.equal(fits("crypto market brief", "https://a.example/market-brief", description), want, description);
  assert.ok(fits("market brief", "https://a.example/market-brief", "Market briefs every morning"));
  for (const q of ["search", "translate", "weather"]) {
    assert.ok(fits(q, `https://a.example/${q}`, null), q);
    assert.ok(fits(q, "https://a.example/v1/x", { search: "Search the web", translate: "Translate a page", weather: "Weather forecast" }[q]!), q);
  }
  for (const [q, path, description] of [["news", "/news", "Latest news"], ["market brief", "/market-brief", "Market brief of the day"]] as const) {
    assert.ok(fits(q, `https://a.example${path}`, description), q);
    assert.ok(!fits(q, `https://a.example${path}`, null), q);
    assert.ok(!fits(q, "https://a.example/v1/x", description), q);
  }
  assert.ok(fits("USD NGN exchange rate", PAIR.replace("USDT", "USD"), null));
  const order = ["URL path segment made of words", "currency or ticker symbols", "words that no use was read from, except address and addresses", "95% Wilson", "deliveries in the last 30 days", "latest paid test"].map((part) => said.indexOf(part));
  assert.ok(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1]!)), order.join());
  const many = row("/v1/exchange-rate", "Exchange rate of any currency", 30, 30);
  const held = row("/v2/exchange-rate", "NGN exchange rate", 10, 10);
  assert.equal(rankFindAlternatives([many, held], null, 2, jobOf("USD NGN exchange rate")).alternatives[0]!.url, held.url);
});
