// REST find と MCP find_x402_sellers の並び・別鎖の案内・90 日窓（0102）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleFind } from "@/lib/find/find-handler";
import { findSellers } from "@/lib/mcp/tools";
import type { FindAlternativesReadContext, FindListing } from "@/lib/find/reads";
import type { FoundListing } from "@/lib/mcp/reads";
import { FIND_FALLBACK_WINDOW_DAYS, FIND_WINDOW_NOTE_90 } from "@/lib/find/rank";
import { answerText } from "@/lib/mcp/answer-text";
import { findSellersOutput } from "@/lib/mcp/schemas";

const AS_OF = "2026-12-20T00:00:00.000Z";
const BASE = "eip155:8453";
const CELO = "eip155:42220";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

function seller(path: string, description: string, delivered = 10, attempts = 10, network = BASE, id = path): FindListing {
  const url = `https://shop.example${path}`;
  return {
    observatoryId: id,
    resourceKey: `shop.example${path}`,
    url,
    description,
    priceAsset: "USDC",
    priceAmount: "1000",
    network,
    method: "GET",
    delivered30d: delivered,
    paidAttempts30d: attempts,
    resultUnseen30d: 0,
    lastAttemptAt: "2026-12-15T00:00:00.000Z",
  };
}

function untestedRow(path: string, description: string, id = path): FoundListing {
  const url = `https://shop.example${path}`;
  return {
    observatoryId: id,
    url,
    description,
    priceAsset: "USDC",
    priceAmount: "1000",
    payTo: "0x1",
    capabilityTags: [],
    network: BASE,
    delivered30d: 0,
    paidAttempts30d: 0,
    lastAttemptAt: null,
  };
}

type World = {
  /** window_days → 読める掲載。 */
  listings?: (windowDays: number) => FindListing[];
  untested?: FoundListing[];
  verdicts?: Record<string, "ALLOW" | "WARN" | "BLOCK" | null>;
  byNetwork?: Record<string, Record<string, number>>;
  /** 90 日で数えた時の、網ごとの届いた数。 */
  byNetwork90?: Record<string, Record<string, number>>;
  payable?: string[];
  checksFail?: boolean;
  detailsFail?: boolean;
};

/** REST と MCP に同じ世界を渡す。 */
function world(w: World) {
  const seen = { windows: [] as number[], detailWindows: [] as (number | undefined)[], networks: [] as (string | null | undefined)[] };
  const findAlternatives = async (_l: string, _n: number, ctx?: FindAlternativesReadContext) => {
    const days = ctx?.windowDays ?? 30;
    seen.windows.push(days);
    return { fetchedAt: AS_OF, listings: w.listings?.(days) ?? [] };
  };
  const findUntested = async () => w.untested ?? [];
  const listingDetails = async (ids: readonly string[], windowDays?: number) => {
    seen.detailWindows.push(windowDays);
    if (w.detailsFail) throw new Error("details");
    return new Map(ids.map((id) => [id, { declared: { declaredSchema: null, declaredInput: null }, deliveredByNetwork: (windowDays === FIND_FALLBACK_WINDOW_DAYS ? w.byNetwork90 : w.byNetwork)?.[id] ?? {}, lastDeliveredAt: AS_OF, lastDeliveredNetwork: BASE }]));
  };
  const check = async (rows: readonly { observatoryId: string }[], network?: string | null) => {
    seen.networks.push(network);
    if (w.checksFail && network) throw new Error("checks");
    return new Map(rows.map((r) => [r.observatoryId, { recommendation: w.verdicts && r.observatoryId in w.verdicts ? w.verdicts[r.observatoryId]! : ("ALLOW" as const), reason_codes: ["l0_pass"], checked_at: AS_OF }]));
  };
  const payWithRecords = async (ids: readonly string[]) =>
    new Map(
      ids.filter((id) => w.payable?.includes(id)).map((id) => [
        id,
        { accept: { network: BASE, asset: USDC, amount: "1000", payTo: "0x1", scheme: "exact" }, paidAttemptsOnAsset30d: 10, deliveredOnAsset30d: 10, lastDeliveredOnAssetAt: AS_OF, lastDeliveredOnAssetTx: null, lastDeliveredOnAssetNetwork: BASE },
      ]),
    );
  const shared = { findAlternatives, findUntested, listingDetails, payWithRecords };
  const rest = async (q: string, extra = "") => {
    const res = await handleFind(new Request(`https://vet402.com/api/v1/find?q=${encodeURIComponent(q)}${extra}`), { ...shared, checkRows: check, db: null } as never, { allowLimit: true, completeUrl: true, shortRule: true, lookBack: true });
    assert.equal(res.status, 200);
    return (await res.json()) as Record<string, unknown>;
  };
  const mcp = async (query: string, extra: Record<string, unknown> = {}) => {
    const out = await findSellers({ ...shared, checkFindRows: check, now: () => new Date(AS_OF) } as never, { query, ...extra });
    assert.notEqual(typeof out, "string");
    findSellersOutput.parse(out); // 宣言した形から外れた欄があれば落ちる
    return out as unknown as Record<string, unknown>;
  };
  return { seen, rest, mcp };
}

const urls = (rows: unknown) => ((rows ?? []) as { url: string }[]).map((r) => r.url.replace("https://shop.example", ""));
const pay = { rest: "&pay_network=eip155:8453&pay_asset=USDC", mcp: { pay_network: BASE, pay_asset: "USDC" } };

test("untested: 用件に一番合う掲載が、id の順より先に出る（REST と MCP で同じ 3 件）", async () => {
  const w = world({
    untested: [
      untestedRow("/v1/a/liquidity-pool", "Liquidity pool depth"),
      untestedRow("/v1/b/liquidity-pools", "Liquidity pools"),
      untestedRow("/v1/c/dex-pools", "DEX liquidity pools"),
      untestedRow("/v1/z/trending_pools", "Trending pools"),
    ],
  });
  const rest = urls((await w.rest("trending pools")).untested);
  assert.deepEqual(rest, urls((await w.mcp("trending pools")).untested));
  assert.equal(rest[0], "/v1/z/trending_pools");
  assert.equal(rest.length, 3);
});

test("untested: 用途の式が無い仕事でも、並べてから 3 件に切る", async () => {
  const w = world({ untested: ["a", "b", "c"].map((id) => untestedRow(`/v1/${id}/data`, "Forecast of weather")).concat(untestedRow("/v1/z/weather", "Weather")) });
  const rest = urls((await w.rest("weather")).untested);
  assert.deepEqual(rest, urls((await w.mcp("weather")).untested));
  assert.deepEqual([rest[0], rest.length], ["/v1/z/weather", 3]);
});

test("untested: 合い方が同じなら読んだ順のまま", async () => {
  const w = world({ untested: [untestedRow("/v1/b/trending-pools", "Trending pools"), untestedRow("/v1/a/trending-pools", "Trending pools")] });
  for (const rows of [(await w.rest("trending pools")).untested, (await w.mcp("trending pools")).untested]) assert.deepEqual(urls(rows), ["/v1/b/trending-pools", "/v1/a/trending-pools"]);
});

test("untested: URL に値を入れる所がある掲載にだけ path_template を付ける", async () => {
  const w = world({ untested: [untestedRow("/v1/:network/trending-pools", "Trending pools"), untestedRow("/v1/trending-pools", "Trending pools")] });
  for (const rows of [(await w.rest("trending pools")).untested, (await w.mcp("trending pools")).untested]) {
    const marks = new Map((rows as { url: string; path_template?: true }[]).map((r) => [r.url.includes(":network"), r.path_template]));
    assert.deepEqual([marks.get(true), marks.get(false)], [true, undefined]);
  }
});

const ngn = seller("/v1/exchange-rate/ngn", "NGN exchange rate", 10, 10, CELO, "ngn");
const eur = seller("/v1/exchange-rate/eur", "EUR exchange rate", 10, 10, "eip155:137", "eur");
const both = async (w: ReturnType<typeof world>, q = "USDT NGN exchange rate") => {
  const [rest, mcp] = [await w.rest(q, pay.rest), await w.mcp(q, pay.mcp)];
  assert.deepEqual(mcp.other_networks, rest.other_networks);
  return rest.other_networks;
};

test("pay_network で 0 件の時、届いた店のある網と、その店が持つ通貨を返す", async () => {
  const w = world({ listings: () => [ngn, eur], byNetwork: { ngn: { [CELO]: 5 }, eur: { "eip155:137": 3, [BASE]: 2 } } });
  assert.deepEqual(await both(w), [
    { network: CELO, network_name: "Celo", job_symbols: ["ngn"] },
    { network: "eip155:137", network_name: "Polygon" },
  ]);
  assert.ok(w.seen.networks.includes(CELO), "判定は、その網を払う網として読む");
});

test("その網の店が全部 BLOCK か、判定が無い時は、その網を出さない", async () => {
  const byNetwork = { ngn: { [CELO]: 5 }, eur: { "eip155:137": 3 } };
  assert.deepEqual(await both(world({ listings: () => [ngn, eur], byNetwork, verdicts: { ngn: "BLOCK" } })), [{ network: "eip155:137", network_name: "Polygon" }]);
  assert.equal(await both(world({ listings: () => [ngn], byNetwork, verdicts: { ngn: "BLOCK" } })), undefined);
  assert.equal(await both(world({ listings: () => [ngn], byNetwork, verdicts: { ngn: null } })), undefined);
});

test("WARN の網は出す", async () => {
  const w = world({ listings: () => [ngn], byNetwork: { ngn: { [CELO]: 5 } }, verdicts: { ngn: "WARN" } });
  assert.deepEqual(await both(w), [{ network: CELO, network_name: "Celo", job_symbols: ["ngn"] }]);
});

test("詳細か判定を読めない時、届いた網が無い時、払える店がある時は、欄を出さない", async () => {
  const byNetwork = { ngn: { [CELO]: 5 } };
  assert.equal(await both(world({ listings: () => [ngn], byNetwork, detailsFail: true })), undefined);
  assert.equal(await both(world({ listings: () => [ngn], byNetwork, checksFail: true })), undefined);
  assert.equal(await both(world({ listings: () => [ngn], byNetwork: { ngn: { [BASE]: 5 } } })), undefined);
  const w = world({ listings: () => [ngn], byNetwork, payable: ["ngn"] });
  assert.equal(await both(w), undefined);
  assert.equal(((await w.mcp("USDT NGN exchange rate", pay.mcp)).sellers as unknown[]).length, 1);
});

const at = (id: string, lastAttemptAt: string, delivered = 9) => ({ ...seller(`/api/${id}/company-financials`, "Company financials", delivered, 10, BASE, id), lastAttemptAt });
const OLD = "2026-11-01T00:00:00.000Z";
const RECENT = "2026-12-10T00:00:00.000Z";

test("30 日が空の時だけ 90 日を読み、30 日の中で試した店は戻さない", async () => {
  const w = world({ listings: (days) => (days === 90 ? [at("recent", RECENT), at("old", OLD)] : []), byNetwork90: { old: { [BASE]: 9 } } });
  const mcp = await w.mcp("company financials");
  const rest = await w.rest("company financials");
  assert.deepEqual(w.seen.detailWindows, [FIND_FALLBACK_WINDOW_DAYS, FIND_FALLBACK_WINDOW_DAYS], "網ごとの数も、MCP と REST の両方で 90 日で数える");
  assert.deepEqual(urls(mcp.sellers), ["/api/old/company-financials"]);
  assert.deepEqual(urls(mcp.sellers), urls(rest.alternatives));
  assert.deepEqual([mcp.window_days, mcp.window_note], [90, FIND_WINDOW_NOTE_90]);
  assert.deepEqual([rest.window_days, rest.window_note], [90, FIND_WINDOW_NOTE_90]);
  assert.deepEqual((rest.alternatives as { delivered_by_network_90d?: unknown }[])[0]!.delivered_by_network_90d, { [BASE]: 9 });
  assert.deepEqual((mcp.sellers as { delivered_by_network?: unknown }[])[0]!.delivered_by_network, { [BASE]: 9 });
});

test("90 日も空なら、MCP の答えは 30 日の答えのまま", async () => {
  const w = world({ listings: (days) => (days === 90 ? [at("recent", RECENT)] : []) });
  const mcp = await w.mcp("company financials");
  assert.deepEqual(w.seen.windows, [30, 90]);
  assert.deepEqual([mcp.sellers, "window_days" in mcp, "window_note" in mcp, "no_match" in mcp], [[], false, false, true]);
});

test("30 日に店がある時・BLOCK で外れた時・払う網を絞った時は、90 日を読まない", async () => {
  const listed = world({ listings: () => [at("a", RECENT)] });
  assert.equal("window_days" in (await listed.mcp("company financials")), false);
  assert.equal((await listed.rest("company financials")).window_days, 30);
  const blocked = world({ listings: () => [at("a", RECENT)], verdicts: { a: "BLOCK" } });
  await blocked.mcp("company financials");
  await blocked.rest("company financials");
  const narrowed = world({});
  await narrowed.mcp("company financials", pay.mcp);
  await narrowed.rest("company financials", pay.rest);
  for (const w of [listed, blocked, narrowed]) assert.deepEqual(w.seen.windows, [30, 30]);
  for (const w of [listed, blocked]) assert.ok(w.seen.detailWindows.every((d) => d !== FIND_FALLBACK_WINDOW_DAYS));
});

test("文だけを読む相手にも、90 日の注意・ほかの網・値を入れる所の印が届く", async () => {
  const text = (out: Record<string, unknown>) => JSON.parse(answerText("find_x402_sellers", out)) as Record<string, unknown>;
  const old = text(await world({ listings: (days) => (days === 90 ? [at("old", OLD)] : []) }).mcp("company financials"));
  assert.deepEqual([old.window_days, old.window_note], [90, FIND_WINDOW_NOTE_90]);
  const other = text(await world({ listings: () => [ngn], byNetwork: { ngn: { [CELO]: 5 } } }).mcp("USDT NGN exchange rate", pay.mcp));
  assert.deepEqual(other.other_networks, [{ network: CELO, network_name: "Celo", job_symbols: ["ngn"] }]);
  const rows = text(await world({ untested: [untestedRow("/v1/:network/trending-pools", "Trending pools")] }).mcp("trending pools")).untested as { path_template?: true }[];
  assert.equal(rows[0]!.path_template, true);
});
