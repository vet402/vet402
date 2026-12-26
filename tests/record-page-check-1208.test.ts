// 2026-12-08 audit N-2 / N-4: the record page draws the verdict on the server, and the free probe line
// no longer reads like the verdict.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import { readRecordPageCheck, recordCardDeps } from "@/lib/verdict/record-page-check";
import type { CheckJson } from "@/lib/verdict/fetch-check";

const PAGE = readFileSync("src/app/observatory/e/[id]/page.tsx", "utf8");
const CARD = readFileSync("src/components/site/verdict/SellerVerdictCard.tsx", "utf8");
const body = { recommendation: "ALLOW", reason_codes: [] } as unknown as CheckJson;

test("server read returns the check body", async () => {
  assert.equal(await readRecordPageCheck("https://api.example.com/v1/x", { reader: async () => body }), body);
});

test("a slow read gives null so the page never waits past the timeout", async (t) => {
  // Fake timers: under a loaded `npm test` the real 20 ms timeout can fire late and look like a hang.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const slow = () => new Promise<CheckJson>((r) => setTimeout(() => r(body), 200));
  const pending = readRecordPageCheck("https://api.example.com/v1/x", { reader: slow, timeoutMs: 20 });
  t.mock.timers.tick(20);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await pending, null);
  t.mock.timers.reset();
});

test("a failed read gives null (the card falls back to the browser read)", async () => {
  assert.equal(
    await readRecordPageCheck("https://api.example.com/v1/x", {
      reader: async () => {
        throw new Error("db down");
      },
    }),
    null,
  );
});

test("path templates are not read (one URL cannot stand for them)", async () => {
  let called = false;
  const r = await readRecordPageCheck("https://api.example.com/v1/{id}", {
    reader: async () => {
      called = true;
      return body;
    },
  });
  assert.equal(r, null);
  assert.equal(called, false);
});

test("the card skips the browser fetch when the server passed a check", () => {
  assert.match(CARD, /if \(initial\) return;/);
  assert.match(CARD, /initial \? \{ kind: "ok"/);
});

test("the free probe line says it is the free probe, and keeps the canary's words", () => {
  assert.match(PAGE, /Free probe \(no payment\), published state:/);
  assert.doesNotMatch(PAGE, /<span>Endpoint record \(L0 · L1\)<\/span>/);
  assert.match("Free probe (no payment), published state: pass", /Published state:\s*([a-z]+)/i);
});

// 2026-12-21: the record page read the alternatives and the other listings of the same URL on every view, although
// the card draws neither. Each of them runs one full decision per candidate.
test("the record card deps drop the two reads the card does not draw and keep the verdict reads", async () => {
  const boom = async (): Promise<never> => {
    throw new Error("must not be read");
  };
  const base = {
    decide: async () => null,
    l1Purchases: async () => [],
    resolve: async () => ({ query: { kind: "url", value: "" }, resource: null, disclaimer: "" }),
    verdictAlternativesIndex: boom,
    sameResourceListings: boom,
  } as unknown as CheckSellerDeps;
  const deps = recordCardDeps(base);
  assert.equal(deps.verdictAlternativesIndex, undefined);
  assert.deepEqual(await deps.sameResourceListings!("00", "id"), []);
  assert.equal(deps.decide, base.decide);
  assert.equal(deps.l1Purchases, base.l1Purchases);
});

test("the card data has no field for alternatives or same-resource listings", () => {
  const card = readFileSync("src/lib/verdict/card-data.ts", "utf8") + readFileSync("src/components/site/verdict/VerdictCardView.tsx", "utf8");
  assert.doesNotMatch(card, /check\.alternatives|same_resource_listings/);
});

test("no page render fetches this site's own state document", () => {
  const settled = readFileSync("src/lib/observatory/public-settled-count.ts", "utf8");
  assert.doesNotMatch(settled, /fetch\(/);
  const og = readFileSync("src/app/opengraph-image.tsx", "utf8");
  const meta = og.slice(og.indexOf("export async function generateImageMetadata"));
  assert.ok(meta.length > 0);
  assert.doesNotMatch(meta, /await|homeDescription/, "it runs on every page that inherits the root share image");
});

// 2026-12-22: the card's document has no alternatives, so it must never be stored under the API's key.
test("the record card uses its own 60 second cache key, and the API keeps its own", async () => {
  const mod = await import("@/lib/api/check-seller-cache");
  const keys: string[][] = [];
  const revalidate: unknown[] = [];
  const stored = { out: { not_in_catalog: false, recommendation: null }, cacheReadAt: new Date().toISOString() };
  mod.__setCheckSellerCacheForTests(((_fn: unknown, k: string[], o: { revalidate?: number }) => {
    keys.push(k);
    revalidate.push(o.revalidate);
    return async () => stored;
  }) as never);
  try {
    const input = { url: "https://api.example.com/v1/x", method: "GET", observatoryId: "00000000-0000-4000-8000-000000000001" };
    const stubDeps = {
      omitManualListOnCheck: true,
      endpointById: async () => ({
        ref: { observatory_id: input.observatoryId, canonical_url: input.url, method: "GET", payee_id: null },
        network: "eip155:8453",
      }),
      resolve: async () => ({
        query: { kind: "url", value: input.url },
        resource: { observatory_id: input.observatoryId, canonical_url: input.url, method: "GET", payee_id: null },
        disclaimer: "",
      }),
      decide: async () => null,
      l1Purchases: async () => [],
    } as unknown as CheckSellerDeps;
    await mod.getCheckSellerCached(stubDeps, input);
    await mod.getRecordCardCheckCached(stubDeps, input);
    await readRecordPageCheck(input.url, { observatoryId: input.observatoryId, method: "GET" });
  } finally {
    mod.__setCheckSellerCacheForTests(null);
  }
  // v6: 控えに listWallets と sibling/alternative の財布を載せる（名簿用）。
  assert.deepEqual(keys.map((k) => k[0]), ["check-seller:v6", "check-seller-card:v1", "check-seller-card:v1"]);
  assert.deepEqual(keys[0].slice(1), keys[1].slice(1));
  assert.deepEqual(revalidate, [60, 60, 60]);
});
