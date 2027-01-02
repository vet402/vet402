// 無料 find の last_delivered_paid_usd と price_usd_note（0102）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { handleFind } from "@/lib/find/find-handler";
import { LAST_DELIVERED_PAID_NOTE, findPriceUsdNote, lastDeliveredPaidFields } from "@/lib/find/last-delivered-paid";
import type { ListingDetail } from "@/lib/find/declared-schema-read";
import type { FindListing } from "@/lib/find/reads";
import { findSellers } from "@/lib/mcp/tools";

delete process.env.DATABASE_URL;

const AS_OF = "2026-12-20T00:00:00.000Z";
const BASE = "eip155:8453";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

const row = (over: Partial<FindListing> & Pick<FindListing, "url">): FindListing => ({
  observatoryId: over.observatoryId ?? over.url,
  resourceKey: over.resourceKey ?? new URL(over.url).host,
  description: over.description ?? "Weather for a city.",
  priceAsset: over.priceAsset ?? USDC,
  priceAmount: over.priceAmount ?? "30000",
  network: over.network ?? BASE,
  method: "GET",
  delivered30d: over.delivered30d ?? 10,
  paidAttempts30d: over.paidAttempts30d ?? 10,
  resultUnseen30d: 0,
  lastAttemptAt: over.lastAttemptAt ?? AS_OF,
  ...over,
});

const detail = (paid: number | undefined, over: Partial<ListingDetail> = {}): ListingDetail => ({
  declared: { declaredSchema: null, declaredInput: null },
  deliveredByNetwork: { [BASE]: 10 },
  lastDeliveredAt: AS_OF,
  lastDeliveredNetwork: BASE,
  ...(paid === undefined ? {} : { lastDeliveredPaidUsd: paid }),
  ...over,
});

test("deliveredPredicate は settled だけを届いたと数える（spent_units が動いた額と同じ前提）", async () => {
  const { deliveredPredicate } = await import("@/lib/observatory/delivery");
  assert.match(deliveredPredicate("pu"), /status = 'settled'/);
});

test("lastDeliveredPaidFields と findPriceUsdNote", () => {
  assert.deepEqual(lastDeliveredPaidFields(undefined), {});
  assert.deepEqual(lastDeliveredPaidFields(detail(0.01)), { last_delivered_paid_usd: 0.01 });
  assert.deepEqual(findPriceUsdNote([{ price_usd: 0.03, last_delivered_paid_usd: 0.01 }], undefined), { price_usd_note: LAST_DELIVERED_PAID_NOTE });
  assert.deepEqual(findPriceUsdNote([{ price_usd: 0.03, last_delivered_paid_usd: 0.03 }], undefined), {});
});

function mockWorld(listing: FindListing, d: ListingDetail) {
  const id = listing.observatoryId;
  return {
    findAlternatives: async () => ({ fetchedAt: AS_OF, listings: [listing] }),
    findUntested: async () => [],
    listingDetails: async (ids: readonly string[]) => new Map(ids.filter((x) => x === id).map((x) => [x, d])),
    checkFindRows: async () => new Map([[id, { recommendation: "ALLOW" as const, reason_codes: ["l0_pass"], checked_at: AS_OF }]]),
    payWithRecords: async () => new Map(),
  };
}

test("掲載 0.03 と払い 0.01 で別欄と注記。同額なら注記なし", async () => {
  const listing = row({ url: "https://shop.example/weather", priceAmount: "30000" });
  const res = await handleFind(new Request("https://vet402.com/api/v1/find?q=weather"), { ...mockWorld(listing, detail(0.01)), db: null } as never, {
    allowLimit: true,
    shortRule: true,
    lookBack: true,
  });
  const body = (await res.json()) as { alternatives: Record<string, unknown>[]; price_usd_note?: string };
  assert.equal(body.alternatives[0]!.price_usd, 0.03);
  assert.equal(body.alternatives[0]!.last_delivered_paid_usd, 0.01);
  assert.equal(body.price_usd_note, LAST_DELIVERED_PAID_NOTE);

  const same = await handleFind(new Request("https://vet402.com/api/v1/find?q=weather"), {
    ...mockWorld(listing, detail(0.03)),
    db: null,
  } as never, { allowLimit: true, shortRule: true, lookBack: true });
  const body2 = (await same.json()) as { price_usd_note?: string; alternatives: Record<string, unknown>[] };
  assert.equal(body2.alternatives[0]!.last_delivered_paid_usd, 0.03);
  assert.equal(body2.price_usd_note, undefined);
});

test("MCP find_x402_sellers に同じ欄", async () => {
  const listing = row({ url: "https://shop.example/weather", observatoryId: "w1" });
  const out = await findSellers(
    { ...mockWorld(listing, detail(0.01)), now: () => new Date(AS_OF) } as never,
    { query: "weather" },
  );
  if (typeof out === "string") assert.fail(out);
  assert.equal(out.sellers[0]!.last_delivered_paid_usd, 0.01);
  assert.equal(out.price_usd_note, LAST_DELIVERED_PAID_NOTE);
});

test("額が違う行が先頭でなくても注記を出す", () => {
  const same = { price_usd: 0.03, last_delivered_paid_usd: 0.03 };
  assert.deepEqual(findPriceUsdNote([same, { price_usd: 0.03, last_delivered_paid_usd: 0.01 }], undefined), { price_usd_note: LAST_DELIVERED_PAID_NOTE });
});

test("払う網を名指した答えでは、その網の注記だけにする", () => {
  assert.deepEqual(findPriceUsdNote([{ price_usd: 0.03, last_delivered_paid_usd: 0.01 }], "price_usd on each row is the price on this network."), {});
});

test("有料の find には欄も注記も出さない", async () => {
  const listing = row({ url: "https://shop.example/weather" });
  const res = await handleFind(new Request("https://vet402.com/api/v1/paid/find?q=weather"), { ...mockWorld(listing, detail(0.01)), db: null } as never, { allowLimit: true });
  const body = (await res.json()) as { alternatives: Record<string, unknown>[] };
  assert.equal(body.alternatives.length, 1);
  assert.equal(body.alternatives[0]!.last_delivered_at, AS_OF);
  assert.doesNotMatch(JSON.stringify(body), /last_delivered_paid_usd|price_usd_note/);
});
