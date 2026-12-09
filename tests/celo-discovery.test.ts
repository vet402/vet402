// ============================================================
// Celo facilitator discovery — 目録の行が x402_endpoints の形になるか。
// 形は 2026-12-09 に https://api.x402.celo.org/discovery/resources で実測した 5 件の写し。
// ネットワークには出ない。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCatalogItem } from "@/lib/observatory/catalog-source";
import { fetchCeloDiscovery, CELO_DISCOVERY_SOURCE, CELO_DISCOVERY_URL } from "@/lib/observatory/celo-discovery";
import { LISTING_SOURCES, LISTING_SYNC_CRON_PATHS } from "@/lib/observatory/listing-sources";

const ROOT = process.cwd();
const FIXTURE = join(ROOT, "tests/fixtures/celo-discovery-2026-12-09.json");
const PAGE = JSON.parse(readFileSync(FIXTURE, "utf8")) as { items: unknown[]; pagination: { total: number } };

test("Celo の写し 5 件: network・payTo・資産が upsert の形に読める", () => {
  assert.equal(PAGE.items.length, 5);
  for (const raw of PAGE.items) {
    const p = parseCatalogItem(raw);
    assert.equal(p.network, "eip155:42220");
    assert.ok(p.payTo?.startsWith("0x"), p.resourceUrl);
    assert.ok(p.priceAsset?.startsWith("0x"), p.resourceUrl);
    assert.ok(p.priceAmount, p.resourceUrl);
  }
});

test("fetchCeloDiscovery: 写しを 1 ページで読み complete=true", async () => {
  const seen: string[] = [];
  const r = await fetchCeloDiscovery({
    fetchImpl: async (url: string) => {
      seen.push(url);
      return new Response(JSON.stringify(PAGE), { headers: { "content-type": "application/json" } });
    },
  });
  assert.equal(r.complete, true);
  assert.equal(r.totalCount, 5);
  assert.equal(r.items.length, 5);
  assert.equal(r.items.every((i) => i.network === "eip155:42220"), true);
  assert.ok(seen[0]?.startsWith(CELO_DISCOVERY_URL));
});

test("fetchCeloDiscovery: 途中で失敗しても読めた分は残り complete=false（delist 判断は出さない）", async () => {
  const one = PAGE.items[0];
  const fetchImpl = async (url: string) => {
    const u = new URL(url);
    const offset = Number(u.searchParams.get("offset"));
    if (offset === 0) {
      return new Response(JSON.stringify({ items: [one], pagination: { limit: 100, offset: 0, total: 400 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("no", { status: 500 });
  };
  const result = await fetchCeloDiscovery({ fetchImpl, maxRetriesPerPage: 0, sleepMs: 0 });
  assert.equal(result.complete, false);
  assert.equal(result.items.length, 1);
  const src = readFileSync(join(ROOT, "src/lib/observatory/catalog-sync.ts"), "utf8");
  assert.match(src, /delisting withheld today/);
});

test("出どころの正典: 本番は掲載の出どころ（aux の cron）", () => {
  const src = LISTING_SOURCES.find((s) => s.source === CELO_DISCOVERY_SOURCE);
  assert.ok(src);
  assert.equal(src.name, "Celo facilitator (api.x402.celo.org)");
  assert.equal(src.url, "https://api.x402.celo.org/discovery/resources");
  assert.deepEqual(src.sync_times_utc, ["01:30"]);
  assert.equal(LISTING_SYNC_CRON_PATHS[CELO_DISCOVERY_SOURCE], "/api/cron/catalog-sync-aux");
});

test("syncCeloDiscovery は celo_discovery を source に syncCatalog へ渡す", () => {
  const mod = readFileSync(join(ROOT, "src/lib/observatory/celo-discovery.ts"), "utf8");
  assert.match(mod, /syncCatalog\(\{ fetchResult, today: options\.today, source: CELO_DISCOVERY_SOURCE \}\)/);
});