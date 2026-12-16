// ============================================================
// 402 Index discovery — ページ上限・失敗時の complete・source 402index。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fetch402IndexDiscovery,
  INDEX402_MAX_PAGES_PER_RUN,
  INDEX402_MAX_PROBES_PER_RUN,
  parseIndex402Service,
  sync402IndexDiscovery,
} from "@/lib/observatory/402index-discovery";
import { INDEX402_DISCOVERY_SOURCE, INDEX402_DISCOVERY_URL, LISTING_SOURCES, LISTING_SYNC_CRON_PATHS } from "@/lib/observatory/listing-sources";
import { BASE_USDC } from "@/lib/observatory/x402-payer";

const ROOT = process.cwd();
const FIXTURE = join(ROOT, "tests/fixtures/402index-services-page.json");
const PAGE = JSON.parse(readFileSync(FIXTURE, "utf8")) as { services: unknown[]; total: number };

const ACCEPT = {
  scheme: "exact",
  network: "eip155:8453",
  amount: "10000",
  asset: BASE_USDC,
  payTo: "0x1111111111111111111111111111111111111111",
  maxTimeoutSeconds: 60,
};

function mock402(url: string): Response {
  const body = { x402Version: 2, accepts: [ACCEPT], resource: url };
  return new Response(JSON.stringify({}), {
    status: 402,
    headers: { "payment-required": Buffer.from(JSON.stringify(body)).toString("base64") },
  });
}

test("parseIndex402Service: x402 かつ https だけ通す", () => {
  assert.ok(parseIndex402Service(PAGE.services[0]));
  assert.equal(parseIndex402Service({ url: "http://bad.example/x", protocol: "x402" }), null);
  assert.equal(parseIndex402Service({ url: "https://ok.example/x", protocol: "mpp" }), null);
});

test("parseIndex402Service: SSRF 向き URL と過長 URL は弾く", () => {
  assert.equal(parseIndex402Service({ url: "https://127.0.0.1/x", protocol: "x402" }), null);
  assert.equal(parseIndex402Service({ url: "https://metadata.google.internal/x", protocol: "x402" }), null);
  assert.equal(parseIndex402Service({ url: `https://evil.example/${"a".repeat(2040)}`, protocol: "x402" }), null);
});

test("fetch402IndexDiscovery: 内部向き URL にはプローブを出さない", async () => {
  let probes = 0;
  const r = await fetch402IndexDiscovery({
    maxPages: 1,
    maxProbes: 5,
    fetchImpl: async (url) => {
      const u = new URL(url);
      if (u.pathname.endsWith("/services")) {
        return new Response(
          JSON.stringify({
            services: [
              { url: "https://127.0.0.1/evil", protocol: "x402", http_method: "GET" },
              PAGE.services[0],
            ],
            total: 2,
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      probes++;
      return mock402(url);
    },
  });
  assert.equal(probes, 1);
  assert.ok(r.items.every((i) => !i.resourceUrl.includes("127.0.0.1")));
});

test("fetch402IndexDiscovery: プローブ上限は失敗試行も数える", async () => {
  const probedUrls = new Set<string>();
  const many = Array.from({ length: 6 }, (_, i) => ({
    url: `https://probe-fail-${i}.example/x`,
    protocol: "x402",
    http_method: "GET",
  }));
  await fetch402IndexDiscovery({
    maxPages: 1,
    maxProbes: 3,
    fetchImpl: async (url, init) => {
      const u = new URL(url);
      if (u.pathname.endsWith("/services")) {
        return new Response(JSON.stringify({ services: many, total: many.length }), {
          headers: { "content-type": "application/json" },
        });
      }
      if ((init?.method ?? "GET").toUpperCase() === "GET") probedUrls.add(url);
      return new Response("nope", { status: 404 });
    },
  });
  assert.equal(probedUrls.size, 3);
});

test("fetch402IndexDiscovery: total 欠落やページ失敗では complete を真にしない", async () => {
  const noTotal = await fetch402IndexDiscovery({
    maxPages: 1,
    maxProbes: 0,
    fetchImpl: async (url) => {
      if (new URL(url).pathname.endsWith("/services")) {
        return new Response(JSON.stringify({ services: PAGE.services.slice(0, 1) }), {
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("", { status: 500 });
    },
  });
  assert.equal(noTotal.complete, false);
  assert.ok(noTotal.stoppedBecause);
});

test("fetch402IndexDiscovery: ページ上限とプローブ上限を守る", async () => {
  let pages = 0;
  let probes = 0;
  const r = await fetch402IndexDiscovery({
    maxPages: 1,
    maxProbes: 2,
    fetchImpl: async (url) => {
      const u = new URL(url);
      if (u.pathname.endsWith("/services")) {
        pages++;
        return new Response(JSON.stringify(PAGE), { headers: { "content-type": "application/json" } });
      }
      probes++;
      return mock402(url);
    },
  });
  assert.equal(pages, 1);
  assert.equal(r.complete, false);
  assert.equal(r.totalCount, 400);
  assert.ok(r.items.length >= PAGE.services.length);
  const probed = r.items.filter((i) => i.payTo);
  assert.ok(probed.length <= INDEX402_MAX_PROBES_PER_RUN);
  assert.equal(probed.length, 2);
  assert.ok(probes <= 2);
});

test("fetch402IndexDiscovery: ページ失敗でも読めた stub は残し complete=false", async () => {
  const r = await fetch402IndexDiscovery({
    maxPages: 2,
    maxProbes: 0,
    fetchImpl: async (url) => {
      const offset = Number(new URL(url).searchParams.get("offset"));
      if (offset === 0) {
        return new Response(JSON.stringify({ services: PAGE.services.slice(0, 2), total: 400, limit: 200, offset: 0 }), {
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("fail", { status: 500 });
    },
  });
  assert.equal(r.complete, false);
  assert.ok(r.items.length >= 2);
  assert.ok(r.items.every((i) => i.resourceUrl.startsWith("https://")));
  const mod = readFileSync(join(ROOT, "src/lib/observatory/catalog-sync.ts"), "utf8");
  assert.match(mod, /delisting withheld today/);
});

test("出どころの正典と aux cron", () => {
  const src = LISTING_SOURCES.find((s) => s.source === INDEX402_DISCOVERY_SOURCE);
  assert.ok(src);
  assert.equal(src.url, INDEX402_DISCOVERY_URL);
  assert.deepEqual(src.sync_times_utc, ["01:30"]);
  assert.equal(LISTING_SYNC_CRON_PATHS[INDEX402_DISCOVERY_SOURCE], "/api/cron/catalog-sync-aux");
  const route = readFileSync(join(ROOT, "src/app/api/cron/catalog-sync-aux/route.ts"), "utf8");
  assert.match(route, /sync402IndexDiscovery/);
});

test("sync402IndexDiscovery は source=402index で syncCatalog に渡す", () => {
  const mod = readFileSync(join(ROOT, "src/lib/observatory/402index-discovery.ts"), "utf8");
  assert.match(mod, /source: INDEX402_DISCOVERY_SOURCE/);
  assert.ok(INDEX402_MAX_PAGES_PER_RUN > 0);
});