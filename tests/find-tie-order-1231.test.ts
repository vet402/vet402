// 同点の掲載の順は、DB が返した順に左右されない（2026-12-31 に CI で1回だけ答えが変わった）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { rankFindAlternatives } from "@/lib/find/rank";
import { rankPayable } from "@/lib/find/pay-with";
import type { FindListing } from "@/lib/find/reads";

const row = (id: string, network: string, key = "shop.example/weather"): FindListing =>
  ({ observatoryId: id, resourceKey: key, url: `https://${key}`, description: "Weather forecast.", priceAmount: "2000", priceAsset: null, network, method: "GET", delivered30d: 1, paidAttempts30d: 1, resultUnseen30d: 0, lastAttemptAt: "2026-12-30T00:00:00Z" }) as unknown as FindListing;
const BASE = row("a-base", "eip155:8453");
const CELO = row("b-celo", "eip155:42220");

test("two listings of one URL that tie: the same one is chosen whatever order the rows arrive in", () => {
  const pick = (pool: FindListing[]) => rankFindAlternatives(pool, null, 5).alternatives.map((r) => r.observatoryId);
  assert.deepEqual(pick([BASE, CELO]), ["a-base"]);
  assert.deepEqual(pick([CELO, BASE]), ["a-base"]);
});

test("with a named pay network, the listing that delivered there is chosen on a tie", async () => {
  for (const pool of [[BASE, CELO], [CELO, BASE]]) {
    const out = await rankPayable(pool, {
      excludeUrl: null, job: null, protectRanking: null, cap: 5, payWith: { network: "eip155:42220", asset: null }, plainGet: null,
      reader: async () => new Map([["a-base", { deliveredOnAsset30d: 0 }], ["b-celo", { deliveredOnAsset30d: 1 }]]),
    } as never);
    assert.deepEqual(out.alternatives.map((r) => r.observatoryId), ["b-celo"]);
  }
});

test("a better record still wins over the pay network preference", async () => {
  const better = { ...BASE, delivered30d: 3, paidAttempts30d: 3 };
  const out = await rankPayable([CELO, better], {
    excludeUrl: null, job: null, protectRanking: null, cap: 5, payWith: { network: "eip155:42220", asset: null }, plainGet: null,
    reader: async () => new Map([["a-base", { deliveredOnAsset30d: 0 }], ["b-celo", { deliveredOnAsset30d: 1 }]]),
  } as never);
  assert.deepEqual(out.alternatives.map((r) => r.observatoryId), ["a-base"]);
});
