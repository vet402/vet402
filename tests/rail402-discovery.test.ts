import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCatalogItem } from "@/lib/observatory/catalog-source";
import {
  fetchRail402Discovery,
  rail402NetworkExcludedFromMeasuredPopulation,
  splitRail402CatalogItems,
  RAIL402_DISCOVERY_SOURCE,
  RAIL402_DISCOVERY_URL,
  RAIL402_TESTNET_DISCOVERY_SOURCE,
} from "@/lib/observatory/rail402-discovery";
import { LISTING_SOURCES, LISTING_SYNC_CRON_PATHS, SNAPSHOT_ONLY_SOURCES } from "@/lib/observatory/listing-sources";

const ITEM = {
  resource: "https://demo.rail402.dev/weather",
  type: "http",
  x402Version: 2,
  accepts: [
    {
      asset: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
      payTo: "GBSVTVRQ4AEFRNGH2MIOOWZSAVLZKOKNKI4UAGSMBZSNRP4I3FL3ELYP",
      amount: "10000",
      scheme: "exact",
      network: "stellar:testnet",
      maxTimeoutSeconds: 300,
    },
  ],
  extensions: { bazaar: { info: { input: { type: "http", method: "GET" } } } },
};

test("stellar:testnet は母集団から外し、試験網の写し用 source に分ける", () => {
  assert.equal(rail402NetworkExcludedFromMeasuredPopulation("stellar:testnet"), true);
  assert.equal(rail402NetworkExcludedFromMeasuredPopulation("stellar:pubnet"), false);
  const mainnetItem = parseCatalogItem({
    ...ITEM,
    resource: "https://main.rail402.dev/weather",
    accepts: [{ ...ITEM.accepts[0], network: "stellar:pubnet" }],
  });
  const { measured, testnet } = splitRail402CatalogItems([parseCatalogItem(ITEM), mainnetItem]);
  assert.equal(measured.length, 1);
  assert.equal(measured[0]?.network, "stellar:pubnet");
  assert.equal(testnet.length, 1);
  assert.equal(RAIL402_TESTNET_DISCOVERY_SOURCE, "rail402_testnet_discovery");
  const snap = SNAPSHOT_ONLY_SOURCES.find((s) => s.source === RAIL402_TESTNET_DISCOVERY_SOURCE);
  assert.ok(snap);
});

test("Rail402 の 1 件: stellar と payTo", () => {
  const p = parseCatalogItem(ITEM);
  assert.equal(p.network, "stellar:testnet");
  assert.equal(p.method, "GET");
});

test("fetchRail402Discovery: 本番 URL を読む", async () => {
  const seen: string[] = [];
  const r = await fetchRail402Discovery({
    fetchImpl: async (url: string) => {
      seen.push(url);
      return new Response(
        JSON.stringify({ x402Version: 2, items: [ITEM], pagination: { limit: 100, offset: 0, total: 34 } }),
        { headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.equal(r.totalCount, 34);
  assert.ok(seen[0]?.startsWith(RAIL402_DISCOVERY_URL));
});

test("出どころの正典: 掲載の出どころ（snapshot-only ではない）", () => {
  const src = LISTING_SOURCES.find((s) => s.source === RAIL402_DISCOVERY_SOURCE);
  assert.ok(src);
  assert.equal(src.url, RAIL402_DISCOVERY_URL);
  assert.equal(LISTING_SYNC_CRON_PATHS[RAIL402_DISCOVERY_SOURCE], "/api/cron/catalog-sync-aux");
  assert.equal(SNAPSHOT_ONLY_SOURCES.length, 3);
  assert.ok(
    SNAPSHOT_ONLY_SOURCES.some((s) => s.source === RAIL402_TESTNET_DISCOVERY_SOURCE && s.url === RAIL402_DISCOVERY_URL),
  );
  const route = readFileSync(join(process.cwd(), "src/app/api/cron/catalog-sync-aux/route.ts"), "utf8");
  assert.match(route, /await syncRail402Discovery\(\)/);
  const mod = readFileSync(join(process.cwd(), "src/lib/observatory/rail402-discovery.ts"), "utf8");
  assert.match(mod, /syncCatalog\(/);
});