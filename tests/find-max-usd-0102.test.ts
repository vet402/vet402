// max_usd 単独（0102）: 掲載額・最後の払い・limit の順・MCP 一致。
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleFind } from "@/lib/find/find-handler";
import type { ListingDetail } from "@/lib/find/declared-schema-read";
import type { FindListing } from "@/lib/find/reads";
import { findSellers } from "@/lib/mcp/tools";
import type { PayWithRecord } from "@/lib/find/pay-with";

delete process.env.DATABASE_URL;

const AS_OF = "2026-12-20T00:00:00.000Z";
const BASE = "eip155:8453";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const FREE = { allowLimit: true, completeUrl: true, shortRule: true, lookBack: true } as const;

const row = (id: string, over: Partial<FindListing> = {}): FindListing => ({
  observatoryId: id,
  url: `https://${id}.example/weather`,
  resourceKey: `${id}.example/weather`,
  description: "Weather API",
  priceAsset: over.priceAsset ?? USDC,
  priceAmount: over.priceAmount ?? "30000",
  network: over.network ?? BASE,
  method: "GET",
  delivered30d: over.delivered30d ?? 20,
  paidAttempts30d: over.paidAttempts30d ?? 20,
  resultUnseen30d: 0,
  lastAttemptAt: over.lastAttemptAt ?? AS_OF,
  ...over,
});

const detail = (paid: number | undefined): ListingDetail => ({
  declared: { declaredSchema: null, declaredInput: null },
  deliveredByNetwork: { [BASE]: 10 },
  lastDeliveredAt: AS_OF,
  lastDeliveredNetwork: BASE,
  ...(paid === undefined ? {} : { lastDeliveredPaidUsd: paid }),
});

const rec = (amount: string): PayWithRecord => ({
  accept: { network: BASE, asset: USDC, amount, payTo: "payee", scheme: "exact" },
  paidAttemptsOnAsset30d: 1,
  deliveredOnAsset30d: 1,
  lastDeliveredOnAssetAt: null,
  lastDeliveredOnAssetTx: null,
  lastDeliveredOnAssetNetwork: null,
});

const allowCheck = (ids: readonly string[]) =>
  new Map(ids.map((id) => [id, { recommendation: "ALLOW" as const, reason_codes: ["l0_pass"], checked_at: AS_OF }]));

function world(listings: FindListing[], details: Map<string, ListingDetail>, records = new Map<string, PayWithRecord>()) {
  return {
    findAlternatives: async () => ({ fetchedAt: AS_OF, listings }),
    findUntested: async () => [],
    listingDetails: async (ids: readonly string[]) => new Map(ids.filter((id) => details.has(id)).map((id) => [id, details.get(id)!])),
    declaredSchemas: async () => new Map<string, unknown>(),
    checkFindRows: async (rows: readonly { observatoryId: string }[]) => allowCheck(rows.map((r) => r.observatoryId)),
    payWithRecords: async () => records,
    db: null,
  };
}

const rest = (q: string, listings: FindListing[], details: Map<string, ListingDetail>, extra = "") =>
  handleFind(new Request(`https://vet402.com/api/v1/find?q=${encodeURIComponent(q)}&${extra}`), world(listings, details) as never, FREE);

const mcp = (q: string, listings: FindListing[], details: Map<string, ListingDetail>, args: Record<string, unknown> = {}) =>
  findSellers({ ...world(listings, details), now: () => new Date(AS_OF) } as never, { query: q, ...args });

test("max_usd 単独は 200。上限以下・読めない価格・最後の払い超えを分ける", async () => {
  const listings = [
    row("cheap", { priceAmount: "20000", delivered30d: 25 }),
    row("dear", { priceAmount: "60000", delivered30d: 24 }),
    row("noprice", { priceAsset: null, priceAmount: null, delivered30d: 23 }),
    row("paidhigh", { priceAmount: "30000", delivered30d: 22 }),
  ];
  const details = new Map([
    ["cheap", detail(0.02)],
    ["dear", detail(0.06)],
    ["noprice", detail(0.01)],
    ["paidhigh", detail(0.08)],
  ]);
  const res = await rest("weather", listings, details, "max_usd=0.05");
  assert.equal(res.status, 200);
  const body = (await res.json()) as { alternatives: { url: string }[]; left_out: { over_max: number; bad_amount: number }; max_usd: string };
  assert.deepEqual(
    body.alternatives.map((a) => a.url),
    ["https://cheap.example/weather"],
  );
  assert.equal(body.max_usd, "0.05");
  assert.equal(body.left_out.over_max, 2);
  assert.equal(body.left_out.bad_amount, 1);
});

test("limit の前に上限が効く（上位が高くても下位の安い店が limit まで出る）", async () => {
  const listings = [
    row("rank1", { priceAmount: "100000", delivered30d: 30 }),
    row("rank2", { priceAmount: "90000", delivered30d: 29 }),
    row("cheapA", { priceAmount: "10000", delivered30d: 20 }),
    row("cheapB", { priceAmount: "10000", delivered30d: 20 }),
  ];
  const details = new Map(listings.map((l) => [l.observatoryId, detail(0.01)]));
  const res = await rest("weather", listings, details, "max_usd=0.05&limit=2");
  assert.equal(res.status, 200);
  const body = (await res.json()) as { alternatives: { url: string }[] };
  assert.deepEqual(body.alternatives.map((a) => a.url), ["https://cheapA.example/weather", "https://cheapB.example/weather"]);
});

test("0 件のとき none_within_filters と over_max", async () => {
  const listings = [row("dear", { priceAmount: "100000" })];
  const details = new Map([["dear", detail(0.1)]]);
  const res = await rest("weather", listings, details, "max_usd=0.05");
  const body = (await res.json()) as { alternatives: unknown[]; no_match: { reason: string }; left_out: { over_max: number } };
  assert.equal(body.alternatives.length, 0);
  assert.equal(body.no_match.reason, "none_within_filters");
  assert.equal(body.left_out.over_max, 1);
});

test("untested も max_usd で絞る", async () => {
  const dear = row("dear", { priceAmount: "100000" });
  const w = {
    findAlternatives: async () => ({ fetchedAt: AS_OF, listings: [dear] }),
    findUntested: async () => [
      {
        observatoryId: "u-cheap",
        url: "https://u-cheap.example/weather",
        resourceKey: "u-cheap.example/weather",
        description: "Weather API",
        priceAsset: USDC,
        priceAmount: "10000",
        network: BASE,
      },
      {
        observatoryId: "u-dear",
        url: "https://u-dear.example/weather",
        resourceKey: "u-dear.example/weather",
        description: "Weather API",
        priceAsset: USDC,
        priceAmount: "100000",
        network: BASE,
      },
    ],
    listingDetails: async () => new Map([["dear", detail(0.1)]]),
    declaredSchemas: async () => new Map(),
    checkFindRows: async () => allowCheck(["dear", "u-cheap", "u-dear"]),
    db: null,
  };
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=weather&max_usd=0.05&limit=1"), w as never, FREE);
  const body = (await res.json()) as { untested?: { url: string }[] };
  assert.deepEqual((body.untested ?? []).map((u) => u.url), ["https://u-cheap.example/weather"]);
});

test("悪い max_usd は REST と MCP で同じ reason", async () => {
  for (const cap of ["0", "-1", "1.2345678"]) {
    const res = await rest("weather", [], new Map(), `max_usd=${cap}`);
    assert.equal(res.status, 400);
    const j = (await res.json()) as { reason: string };
    assert.equal(j.reason, "invalid_max_usd");
    const out = await mcp("weather", [], new Map(), { max_usd: cap });
    assert.equal(out, "invalid_pay_with");
  }
});

test("pay_network 付き・plain_get・有料 find は今までどおり", async () => {
  const listings = [row("a")];
  const details = new Map([["a", detail(0.03)]]);
  const records = new Map([["a", rec("30000")]]);
  const withNet = await handleFind(
    new Request("https://vet402.com/api/v1/find?q=weather&max_usd=0.05&pay_network=base"),
    { ...world(listings, details, records), db: null } as never,
    FREE,
  );
  assert.equal(withNet.status, 200);

  const plain = await handleFind(new Request("https://vet402.com/api/v1/find?q=weather&call=plain_get&max_usd=0.05&pay_network=base&pay_asset=USDC"), world(listings, details, records) as never, FREE);
  assert.equal(plain.status, 200);

  const paid = await handleFind(new Request("https://vet402.com/api/v1/paid/find?q=weather&max_usd=0.05"), world(listings, details) as never, { allowLimit: true });
  assert.equal(paid.status, 400);

  const paidNet = await handleFind(
    new Request("https://vet402.com/api/v1/paid/find?q=weather&max_usd=0.05&pay_network=solana"),
    world(listings, details) as never,
    { allowLimit: true },
  );
  assert.equal(paidNet.status, 400);
});

test("MCP と REST の並びが同じ", async () => {
  const listings = [row("cheap", { priceAmount: "20000" }), row("mid", { priceAmount: "40000" })];
  const details = new Map(listings.map((l) => [l.observatoryId, detail(0.02)]));
  const r = await rest("weather", listings, details, "max_usd=0.05&limit=5");
  assert.equal(r.status, 200);
  const rb = (await r.json()) as { alternatives: { url: string }[] };
  const m = await mcp("weather", listings, details, { max_usd: "0.05", limit: 5 });
  if (typeof m === "string") assert.fail(m);
  assert.deepEqual(
    m.sellers.map((s) => s.url),
    rb.alternatives.map((a) => a.url),
  );
});

test("上限ちょうどは残り、最小単位が1つ上なら外れる", async () => {
  const listings = [row("equal", { priceAmount: "50000" }), row("above", { priceAmount: "50001" }), row("paidequal"), row("paidabove")];
  const details = new Map([["paidequal", detail(0.05)], ["paidabove", detail(0.050001)]]);
  const body = (await (await rest("weather", listings, details, "max_usd=0.05&limit=10")).json()) as { alternatives: { url: string }[] };
  assert.deepEqual(body.alternatives.map((a) => a.url).sort(), ["https://equal.example/weather", "https://paidequal.example/weather"]);
});

test("払った額が読めない時は掲載の額だけで絞り、そう書く。読めた時は書かない", async () => {
  const listings = [row("cheap", { priceAmount: "20000" }), row("dear", { priceAmount: "60000" })];
  const broken = { ...world(listings, new Map()), listingDetails: async () => Promise.reject(new Error("down")) };
  const r = (await (await handleFind(new Request("https://vet402.com/api/v1/find?q=weather&max_usd=0.05"), broken as never, FREE)).json()) as { alternatives: { url: string }[]; max_usd_note?: string };
  assert.deepEqual(r.alternatives.map((a) => a.url), ["https://cheap.example/weather"]);
  assert.match(String(r.max_usd_note), /listed price alone/);
  const m = await findSellers({ ...broken, now: () => new Date(AS_OF) } as never, { query: "weather", max_usd: "0.05" });
  if (typeof m === "string") assert.fail(m);
  assert.deepEqual([m.sellers.map((s) => s.url), m.max_usd_note, m.over_max_usd], [["https://cheap.example/weather"], r.max_usd_note, 1]);
  const ok = (await (await rest("weather", listings, new Map(), "max_usd=0.05")).json()) as { max_usd_note?: string };
  assert.equal(ok.max_usd_note, undefined);
});

test("MCP の untested も同じ上限で絞り、読めない額は出さない", async () => {
  const u = (id: string, priceAmount: string | null) => ({ observatoryId: id, url: `https://${id}.example/weather`, resourceKey: `${id}.example/weather`, description: "Weather API", priceAsset: USDC, priceAmount, network: BASE });
  const w = { ...world([], new Map()), findUntested: async () => [u("u-cheap", "10000"), u("u-dear", "100000"), u("u-none", null)], now: () => new Date(AS_OF) };
  const m = await findSellers(w as never, { query: "weather", max_usd: "0.05" });
  if (typeof m === "string") assert.fail(m);
  assert.deepEqual(m.untested.map((s) => s.url), ["https://u-cheap.example/weather"]);
});

test("REST と MCP は広い幅で候補を読み、払った額は掲載の額が上限以下の店だけ読む", async () => {
  const listings = [row("cheap", { priceAmount: "20000" }), row("dear", { priceAmount: "60000" }), row("other", { url: "https://other.example/translate", resourceKey: "other.example/translate", description: "Translate text" })];
  for (const mouth of ["rest", "mcp"]) {
    const wide: unknown[] = [];
    const ids: string[][] = [];
    const w = {
      ...world(listings, new Map()),
      findAlternatives: async (_l: string, a: unknown, b?: unknown) => {
        const ctx = (b ?? a) as { payWithActive?: boolean } | undefined;
        wide.push(ctx?.payWithActive);
        return { fetchedAt: AS_OF, listings };
      },
      listingDetails: async (i: readonly string[]) => (ids.push([...i]), new Map()),
      now: () => new Date(AS_OF),
    };
    if (mouth === "rest") await handleFind(new Request("https://vet402.com/api/v1/find?q=weather&max_usd=0.05"), w as never, FREE);
    else await findSellers(w as never, { query: "weather", max_usd: "0.05" });
    assert.ok(wide.length > 0 && wide.every((x) => x === true), mouth);
    assert.deepEqual(ids[0], ["cheap"], mouth);
  }
});

test("上位が BLOCK で外れても、上限以下の次の店で埋め、上限を超える店では埋めない", async () => {
  const id = (i: number) => `s${String(i).padStart(2, "0")}`;
  const listings = Array.from({ length: 40 }, (_, i) => row(id(i), { priceAmount: i % 2 === 0 ? "20000" : "90000", delivered30d: 90 - i, paidAttempts30d: 90 - i }));
  const check = async (rows: readonly { observatoryId: string }[]) =>
    new Map(rows.map((r) => [r.observatoryId, { recommendation: Number(r.observatoryId.slice(1)) < 10 ? ("BLOCK" as const) : ("ALLOW" as const), reason_codes: [], checked_at: AS_OF }]));
  // REST は checkRows、MCP は checkFindRows という名で受ける。
  const w = { ...world(listings, new Map()), checkRows: check, checkFindRows: check, now: () => new Date(AS_OF) };
  const want = [10, 12, 14].map((i) => `https://${id(i)}.example/weather`);
  const r = (await (await handleFind(new Request("https://vet402.com/api/v1/find?q=weather&max_usd=0.05&limit=3"), w as never, FREE)).json()) as { alternatives: { url: string }[] };
  assert.deepEqual(r.alternatives.map((a) => a.url), want);
  const m = await findSellers(w as never, { query: "weather", max_usd: "0.05", limit: 3 });
  if (typeof m === "string") assert.fail(m);
  assert.deepEqual(m.sellers.map((a) => a.url), want);
});

test("MCP も、額で外した数と額が読めない数を分けて返す", async () => {
  const listings = [row("noprice", { priceAsset: null, priceAmount: null }), row("paidhigh")];
  const m = await findSellers({ ...world(listings, new Map([["paidhigh", detail(0.08)]])), now: () => new Date(AS_OF) } as never, { query: "weather", max_usd: "0.05" });
  if (typeof m === "string") assert.fail(m);
  assert.deepEqual([m.sellers.length, m.over_max_usd, m.left_out], [0, 1, { over_max: 1, bad_amount: 1 }]);
});
