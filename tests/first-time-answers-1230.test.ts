// 初めて使った AI が詰まった所（2026-12-30・10 巡目）。検索の答えと呼び方の文を、公開の口の関数で確かめる。DB の要る物は first-time-answers-1230.pg.test.ts。
import test from "node:test";
import assert from "node:assert/strict";
import { beforePaySummary } from "@/lib/answer-summary/before-pay";
import { OTHERS_NOTE } from "@/lib/answer-summary/others";
import { callWithFromDeclaration, namedUnmarked } from "@/lib/find/call-with";
import { handleFind, type FindDeps } from "@/lib/find/find-handler";
import type { PayWithRecord } from "@/lib/find/pay-with";
import { fitInputFirst, inputNote } from "@/lib/find/input-fit";
import { listingMatchesUse } from "@/lib/find/fit";
import type { FindListing } from "@/lib/find/reads";
import { jobOf, matchWordsOf } from "@/lib/find/terms";
import { findSellers } from "@/lib/mcp/tools";
import { templateNext } from "@/lib/resolve/related-listings";

const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const SOL_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const BASE = "eip155:8453";
const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
type Extra = Partial<FindListing> & { capabilityTags?: string[] };
const row = (path: string, description: string, extra: Extra = {}): FindListing => ({
  observatoryId: path, url: `https://${path}`, resourceKey: path, description, priceAsset: BASE_USDC, priceAmount: "20000",
  network: BASE, method: "GET", delivered30d: 20, paidAttempts30d: 20, lastAttemptAt: "2026-12-29T10:00:00.000Z", ...extra,
});
type Untested = Awaited<ReturnType<NonNullable<FindDeps["findUntested"]>>>;
const untestedRow = (path: string, description: string) => ({ ...row(path, description), status: "active" }) as unknown as Untested[number];
const deps = (pool: FindListing[], more: Partial<FindDeps> = {}): FindDeps => ({
  findAlternatives: async () => ({ fetchedAt: "2026-12-30T00:00:00.000Z", listings: pool }), db: null, declaredSchemas: async () => new Map(), ...more,
});
const FREE = { allowLimit: true, completeUrl: true, shortRule: true } as const;
type Row = Record<string, unknown> & { url: string; match: string[]; match_note?: string };
type Body = Record<string, unknown> & { alternatives: Row[]; untested?: { url: string }[]; no_match?: { reason?: string; reason_code?: string } };
async function find(q: string, d: FindDeps, query = ""): Promise<Body> {
  const res = await handleFind(new Request(`https://vet402.com/api/v1/find?q=${encodeURIComponent(q)}${query}`), d, FREE);
  assert.equal(res.status, 200, q);
  return (await res.json()) as Body;
}
const mcp = (pool: FindListing[], input: Parameters<typeof findSellers>[1], more: Record<string, unknown> = {}) =>
  findSellers({ findAlternatives: async () => ({ fetchedAt: "2026-12-30T00:00:00.000Z", listings: pool }), findUntested: async () => [], ...more } as never, input) as Promise<{ sellers: { url: string; price_usd: number | null }[]; no_match?: unknown }>;

// ---- 237・248 ----
const SANCTIONS = [
  row("people.example/v1/sanctions-screening", "Sanctions screening for a person or company name", { delivered30d: 30, paidAttempts30d: 30 }),
  row("wallets.example/v1/sanctions-screening", "OFAC sanctions screening for a wallet address", { delivered30d: 9, paidAttempts30d: 9 }),
];
const SPEECH = [
  row("tube.example/v1/transcribe", "Transcribe a YouTube video by its link", { delivered30d: 30, paidAttempts30d: 30 }),
  row("audio.example/v1/transcribe", "Transcribe an mp3 or wav audio file to text", { delivered30d: 9, paidAttempts30d: 9 }),
];
test("237・248: 頼んだ入力を取ると読めない売り手は、消さずに後ろへ下げ、そう言う。REST と MCP で同じ順", async () => {
  for (const [q, pool, first] of [["wallet address sanctions screening", SANCTIONS, "wallets.example"], ["transcribe audio file", SPEECH, "audio.example"]] as const) {
    const a = (await find(q, deps([...pool]))).alternatives;
    assert.equal(a.length, 2, q);
    assert.ok(a[0]!.url.includes(first), `${q}: ${a[0]!.url}`);
    assert.equal(a[0]!.match_note, undefined);
    assert.match(a[1]!.match_note ?? "", /does not say that it takes/);
    assert.deepEqual((await mcp([...pool], { query: q })).sellers.map((s) => s.url), a.map((s) => s.url));
  }
  // 入力の種類を言っていない問いは、実績の順のまま。
  assert.ok((await find("sanctions screening", deps([...SANCTIONS]))).alternatives[0]!.url.includes("people.example"));
});

// ---- 238・239・270 ----
test("238: 単数と複数・語形・用途の札を同じ語と読む", () => {
  const l = { url: "https://x.example/v1/address-screening", description: "Transcripts of calls", capabilityTags: ["risk"] };
  assert.deepEqual(matchWordsOf("screen wallet addresses", l), ["screen", "addresses"]);
  assert.deepEqual(matchWordsOf("transcribe", l), ["transcribe"]);
  assert.deepEqual(matchWordsOf("risks", l), ["risks"]);
  assert.deepEqual(matchWordsOf("news", { url: "https://x.example/new", description: null }), []);
});
test("239・270: 検索に使わなかった語とその扱い、近い用途の名を、候補がある時も言う", async () => {
  const b = await find("wallet address sanctions screening", deps([...SANCTIONS]));
  assert.match(String(b.query_terms_note), /^vet402 searched for .+\. It has no use named .+, so .+ left no seller out\./);
  const near = await find("solana token price liquidity zzqq", deps([row("p.example/v1/token-price", "Token price")]));
  assert.ok((near.words_not_used as string[]).includes("liquidity"));
  assert.ok((near.closest_jobs as string[]).includes("token risk"), JSON.stringify(near.closest_jobs));
});

// ---- 240・241・261 ----
const inputs = (names: string[], values: Record<string, string> = {}, required?: string[]) =>
  namedUnmarked(
    callWithFromDeclaration(
      { url: "https://x.example/v1/a", method: "GET" },
      { declaredSchema: { properties: { input: { properties: { queryParams: { ...(required ? { required } : {}), properties: Object.fromEntries(names.map((n) => [n, { type: "string" }])) } } } } }, declaredInput: { queryParams: values } } as never,
    )!,
    new Date("2026-12-30T00:00:00.000Z"),
  );
test("240: 送れるかを言う欄は 1 つだけ", () => {
  const seen = new Set<string>();
  for (const c of [inputs(["q"]), inputs(["q"], {}, ["q"]), inputs(["q"], { q: "a" }), inputs(["q"], { q: "a" }, ["q"]), inputs([])]) {
    const said = ["ready", "ready_with_your_values"].filter((k) => k in c);
    assert.equal(said.length, 1, JSON.stringify(c));
    seen.add(said[0]!);
  }
  assert.equal(seen.size, 2);
});
test("241・261: 必須の印の無い入力を「埋めろ」と言わず、見本の欄は付けるなと言う。必須の印があれば「埋めろ」", () => {
  const about = String(inputs(["sample", "country", "cursor"]).about);
  assert.doesNotMatch(about, /Fill in/);
  assert.match(about, /country \(query\), cursor \(query\) and does not mark any of them as required/);
  assert.match(about, /Leave sample out for a real answer/);
  assert.match(String(inputs(["country"], {}, ["country"]).about), /^Fill in before you send: country/);
  assert.doesNotMatch(String(inputs(["sample"], { sample: "a" }, ["sample"]).about), /Leave sample out/);
});

// ---- 243・252 ----
test("243・252: 割合の隣に何回中何回か、値段が入力で変わると売り手が言う時の注", async () => {
  const b = await find("transcribe audio file", deps([row("audio.example/v1/transcribe", "Transcribe audio. $0.01 per minute", { delivered30d: 1, paidAttempts30d: 1 })]));
  const r = b.alternatives[0]!;
  assert.equal(r.delivered_rate, "1 of 1");
  assert.match(String(r.price_note), /The live 402 has the price\.$/);
  assert.equal((await find("transcribe audio file", deps([SPEECH[1]!]))).alternatives[0]!.price_note, undefined);
});

// ---- 249・257 ----
test("249・257: 候補が足りない時、まだ払っていない掲載を分けて出す。BLOCK は出さない。足りる時は出さない", async () => {
  const rows = [1, 2, 3, 4].map((n) => untestedRow(`new${n}.example/v1/transcribe`, "Transcribe audio to text"));
  const findUntested = async () => rows;
  const b = await find("transcribe audio file", deps([SPEECH[1]!], { findUntested }));
  assert.equal(b.untested!.length, 3);
  assert.match(String(b.untested_note), /^4 listings fit these words and show no paid test now\. untested shows 3\. This answer cannot say whether they deliver\. Check one before you pay it\.$/);
  const checkRows = async (r: readonly { observatoryId: string }[]) => new Map(r.map((x) => [x.observatoryId, { recommendation: x.observatoryId.startsWith("new1.") ? "BLOCK" : "ALLOW", reasonCodes: [] }]));
  const screened = await find("transcribe audio file", deps([SPEECH[1]!], { findUntested, checkRows: checkRows as never }));
  assert.ok(screened.untested!.length > 0 && !screened.untested!.some((s) => s.url.includes("new1.")), JSON.stringify(screened.untested));
  assert.equal((await find("transcribe audio file", deps([SPEECH[1]!], { findUntested }), "&limit=1")).untested, undefined);
  // 値段と網を頼んだ時は、掲載の網・資産・値段が入る物だけ。
  const mixed = [rows[0]!, { ...rows[1]!, priceAmount: "900000" }, { ...rows[2]!, network: SOL, priceAsset: SOL_USDC }, { ...rows[3]!, priceAsset: "0x" + "9".repeat(40) }];
  const none = { findUntested: async () => mixed, payWithRecords: async () => new Map<string, PayWithRecord>() };
  const hosts = async (query: string) => ((await find("transcribe audio file", deps([], none), query)).untested ?? []).map((s) => s.url.split("/")[2]!.split(".")[0]);
  assert.deepEqual(await hosts("&pay_network=base&max_usd=0.05"), ["new1"]);
  assert.deepEqual(await hosts("&pay_network=solana&max_usd=0.05"), ["new3"]);
  assert.deepEqual(await hosts("&pay_network=base&pay_asset=USDC"), ["new1", "new2"]);
  assert.match(String((await find("transcribe audio file", deps([], none), "&pay_network=base&max_usd=0.05")).untested_note), /The network and price are from the listing\./);
  const two = await find("transcribe audio file", deps([SPEECH[1]!], { findUntested: async () => rows.slice(0, 2) }));
  assert.equal(two.untested_note, "vet402 shows no paid test of these listings now, so this answer cannot say whether they deliver. Check one before you pay it.");
  const down = await find("transcribe audio file", deps([SPEECH[1]!], { findUntested: async () => { throw new Error("db"); } }));
  assert.equal(down.alternatives.length, 1);
});

// ---- 250・271 ----
test("250・271: 音声の文字起こしと、トークンの危険の言い方を用途に読む", () => {
  for (const q of ["whisper", "mp3 to text", "file to text"]) assert.ok(jobOf(q).uses.some((u) => u.key === "transcription"), q);
  assert.ok(jobOf("token scan").uses.length > 0);
});

// ---- 256 ----
const rec = (amount: string): PayWithRecord => ({
  accept: { network: SOL, asset: SOL_USDC, amount, payTo: "payee", scheme: "exact" },
  paidAttemptsOnAsset30d: 1, deliveredOnAsset30d: 1, lastDeliveredOnAssetAt: null, lastDeliveredOnAssetTx: null, lastDeliveredOnAssetNetwork: null,
});
test("256: 条件の前に候補が無い時は、条件のせいと言わない。REST と MCP の両方", async () => {
  const none = { payWithRecords: async () => new Map<string, PayWithRecord>() };
  const said = (b: unknown) => JSON.stringify((b as Body).no_match);
  const q = "&pay_network=solana&max_usd=0.05";
  const input = { query: "weather", pay_network: "solana", max_usd: "0.05" };
  const w = [row("w.example/weather", "Weather API")];
  for (const [empty, filtered] of [
    [await find("weather", deps([], none), q), await find("weather", deps(w, none), q)],
    [await mcp([], input, none), await mcp(w, input, none)],
  ]) {
    assert.match(said(empty), /no_delivered_seller/);
    assert.doesNotMatch(said(empty), /none_within_filters/);
    assert.match(said(filtered), /none_within_filters/);
  }
});

// ---- 272 ----
test("272: 払う網を名指しした時の値段は、その網の 402 の額。REST と MCP で同じ", async () => {
  const pool = [row("w.example/weather", "Weather API")];
  const pay = { payWithRecords: async () => new Map([["w.example/weather", rec("10000")]]) };
  const b = await find("weather", deps(pool, pay), "&pay_network=solana&max_usd=0.05");
  assert.equal(b.alternatives[0]!.price_usd, 0.01);
  assert.match(String((b.pay_with as Record<string, unknown>).price_note), /price_usd on each row is the price on this network\./);
  assert.equal((await mcp(pool, { query: "weather", pay_network: "solana", max_usd: "0.05" }, pay)).sellers[0]!.price_usd, 0.01);
  assert.equal((await find("weather", deps(pool))).alternatives[0]!.price_usd, 0.02);
});

// ---- 260・262 ----
test("260: others_30d は 1 つの掲載の数だと言う", () => assert.match(OTHERS_NOTE, /this one listing \(one URL and method\)/));
test("262: 判定の要約の next に、ホストの無い道を書かない", () => {
  let paths = 0;
  for (const recommendation of ["ALLOW", "WARN", "BLOCK", null]) for (const not_in_catalog of [false, true]) for (const mouth of ["rest", "mcp"]) {
    const s = beforePaySummary({
      recommendation, reason_codes: [], not_in_catalog, verified_terms: null, pay_to_flags: [], verified_pay_to_by_network: [],
      delivery: { paid_attempts: 0, delivered: 0, settled_not_delivered: 0, window_days: 30, last_attempt_at: null }, evidence_age: { last_delivered_at: null },
    } as never, { mouth, sent: {}, asked: { url: "https://x.example/v1/a", method: "GET", listed: null } } as never);
    const text = `${s.answer} ${s.next}`;
    assert.doesNotMatch(text, /(?:GET|POST|with|call|open) \/api\/v1\//i, text);
    paths += (text.match(/https:\/\/vet402\.com\/api\/v1\//g) ?? []).length;
  }
  assert.ok(paths > 0);
});

// ---- 用途の広い語・入力の種類・網の別名・型の案内 ----
test("271: scan と quick だけの道は、説明がトークンの点検の物だけ", () => {
  const at = (url: string, description: string) => listingMatchesUse({ url: `https://${url}`, description }, "token risk");
  for (const [url, d] of [
    ["gl1tchbased.xyz/api/x402/quick", "Quick token check: a compact, low-cost token safety and rug check for one Solana or EVM token."],
    ["gl1tchbased.xyz/api/x402/scan", "Token safety and rug check for one Solana or EVM token. Returns a verdict from CLEAN to RUG-SHAPED."],
    ["agentrisk.dev/scan", "Pre-trade token risk check on Base for AI agents and autonomous trading bots. Detects honeypots, rug pulls."],
    ["api.endpointrecord.com/scan", "Token safety check on Base before buying: honeypot, rug pull and scam detection."],
    ["hexscan.xyz/scan", "Is this token safe to buy? Honeypot detection, rug-pull and scam check for any ERC-20 token contract."],
    ["onchaincheck.dev/token/quick", "Quick rug check for a token on Base, Ethereum or Solana."],
    ["api.youraitools.co/tokenverdict/v1/quick", "Token safety report API for Base (honeypot, tax and liquidity check)."],
  ] as const) assert.ok(at(url, d), url);
  for (const [url, d] of [
    ["api.sys84.org/scan/tokens", "Base pool market shortlist. Not token safety or verified trading alpha. A honeypot token may be listed."],
    ["api.agentstools.dev/mcp/scan", "Static security scan of an MCP manifest or tool list. Detects tool poisoning and post-approval rug-pull drift."],
    ["x.example/x402scan/v1/scan", "Pre-payment trust check of any x402 endpoint, so an agent can filter unknown (honeypot) endpoints before spending."],
    ["seenly.example/api/mcp-scan", "Scan a live remote MCP server. Catches silent changes (MCP rug pulls)."],
    ["kb.example/smart-contract-quick-audit-checklist", "A 20-minute smart contract red-flag checklist: proxy admin, honeypot signs, oracles."],
  ] as const) assert.ok(!at(url, d), url);
  // 道が用途を名指す時は、今までどおり説明の式だけ。
  assert.ok(at("x.example/v1/token-risk", "Checks a contract for honeypot signs"));
});

test("237・248: 会社の住所と YouTube の問いでは、並びも注も変えない", async () => {
  for (const [q, pool] of [
    ["company address sanctions screening", SANCTIONS],
    ["sanctions check by business address", SANCTIONS],
    ["transcribe video audio", SPEECH],
    ["transcribe audio from a video file", SPEECH],
  ] as const) {
    const a = (await find(q, deps([...pool]))).alternatives;
    assert.deepEqual(a.map((r) => r.url), pool.map((r) => r.url), q);
    for (const r of a) assert.doesNotMatch(r.match_note ?? "", /does not say that it takes/, q);
  }
  for (const q of ["transcribe youtube audio", "youtube video voice to text"]) {
    assert.deepEqual(fitInputFirst(q, SPEECH), SPEECH, q);
    for (const r of SPEECH) assert.equal(inputNote(q, r), null, q);
  }
  for (const q of ["crypto address sanctions", "sanctions check for 0x6246eee0355dd7a93c888fe59e1151388a0cc5a1", "sanctions for a solana address"])
    assert.ok((await find(q, deps([...SANCTIONS]))).alternatives[0]!.url.includes("wallets.example"), q);
});

test("267: 別名の網（bsc）でも、上限だけで 200", async () => {
  const b = await find("weather", deps([], { payWithRecords: async () => new Map() }), "&network=bsc&max_usd=0.05");
  assert.equal((b.pay_with as { network: string }).network, "eip155:56");
});

test("274: 型の判定が無い時は、判定があるとは言わない", () => {
  assert.match(templateNext({ recommendation: "WARN" }), /with recommendation as the verdict on the pattern\. /);
  assert.doesNotMatch(templateNext({}), /recommendation/);
  assert.match(templateNext({}), /no verdict on your URL\. Open its check_url before you pay\.$/);
});

test("最初の答えの大きさ: 無料の説明は 240 字まで。語の一致は説明の全部を読み、有料の説明は前のまま", async () => {
  const long = `${"Audio tools for calls and meetings with timestamps. ".repeat(8)}Podcast transcribe endpoint.`;
  const pool = [row("long.example/v1/transcribe", long)];
  const free = (await find("transcribe podcast", deps(pool))).alternatives[0]!;
  assert.ok(String(free.seller_description).length <= 240, String(String(free.seller_description).length));
  assert.ok(free.match.includes("podcast"));
  const paid = (await (await handleFind(new Request("https://vet402.com/api/v1/paid/find?q=transcribe%20podcast"), deps(pool), {})).json()) as Body;
  assert.ok(String(paid.alternatives[0]!.seller_description).length > 240);
});

test("最初の答えの大きさ: 失敗しても請求するという売り手の注意は、候補でも untested でも残る", async () => {
  const listings = [
    ["funda-nl", "$0.003/row for the first 3 rows, then $0.001/row; 3 rows = $0.009, 5 rows = $0.011. Zero rows or failures are free. Funda Netherlands Property Listings: Search Funda.nl Dutch property listings. Search Dutch homes for sale, rent or new construction by selected area, postal code or detail URLs. This quote: 1 row = $0.003 (inputs x maxResults, maxResults default 3, up to 5 rows per call). upto charges only delivered rows; exact settles the full quote even if fewer rows arrive.", /exact settles the full quote even if fewer rows arrive/],
    ["geotiff", "Decodes a GeoTIFF/COG (https URL or inline base64), reads the selected RGB bands via windowed overview reads, applies a tone-map stretch, and returns a PNG/WebP plus georeference metadata (CRS, bounds, pixel scale) and source stats. Limits: 20 MB source, 2048 px output width. Billed per attempt: payment settles after structural validation, before decode, so decode-time failures (e.g. a bands_rgb band the source lacks) are still charged.", /Billed per attempt.+still charged/],
  ] as const;
  // 用途の語で引けるよう、説明の頭を音声の文に替え、注意のある後ろは実物のまま使う。
  for (const [name, text, warning] of listings) {
    const said = `Transcribe audio. ${text.slice(60)}`;
    const free = await find("transcribe audio file", deps([row("audio.example/v1/transcribe", said)]));
    assert.match(String(free.alternatives[0]!.seller_description), warning, name);
    const none = await find("transcribe audio file", deps([], { findUntested: async () => [untestedRow("audio.example/v1/transcribe", said)] }));
    assert.match(String((none.untested![0] as unknown as Row).seller_description), warning, `untested ${name}`);
  }
});
