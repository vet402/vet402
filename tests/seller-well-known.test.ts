import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  fetchSellerWellKnown,
  wellKnownResources,
  wellKnownResourceEntries,
  catalogItemFrom402,
} from "@/lib/observatory/seller-well-known";
import { parseCatalogItem } from "@/lib/observatory/catalog-source";
import { SELLER_WELL_KNOWN_HOSTS } from "@/lib/observatory/listing-sources";

const fx = JSON.parse(readFileSync(join(__dirname, "fixtures/seller-well-known-aigora-2026-12-10.json"), "utf8"));
const apixFx = JSON.parse(readFileSync(join(__dirname, "fixtures/seller-well-known-apix402data-2026-12-21.json"), "utf8"));
const b64 = Buffer.from(JSON.stringify(fx.paymentRequired)).toString("base64");

test("well-known は同じホストの https だけを取る（他ホスト・http は捨てる）", () => {
  assert.deepEqual(wellKnownResources("agents.aigora.org", fx.wellKnown), [
    "https://agents.aigora.org/extract",
    "https://agents.aigora.org/x/search",
  ]);
  assert.deepEqual(wellKnownResources("agents.aigora.org", { resources: "nope" }), []);
});

test("resource URL の userinfo・ポート・fragment は捨てる", () => {
  const entries = wellKnownResourceEntries("apix402data.com", {
    resources: ["https://user:pass@apix402data.com:8443/api/census#frag"],
  });
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.url, "https://apix402data.com/api/census");
});

test("accepts 付き well-known の body.resource も正規化した URL で目録に入る", async () => {
  const r = await fetchSellerWellKnown({
    hosts: ["agents.aigora.org"],
    fetchImpl: async (url) => {
      if (url.endsWith("/.well-known/x402")) {
        return new Response(
          JSON.stringify({
            resources: [
              {
                resource: "https://user:s3cret@agents.aigora.org:8443/extract#frag",
                method: "POST",
                extraUnknown: "should-not-persist",
                accepts: [
                  {
                    scheme: "exact",
                    network: "eip155:42220",
                    amount: "1000000",
                    payTo: "0x76e142933e3ca09d3108bfa02facfec7abd879ff",
                    asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C",
                  },
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("gone", { status: 410 });
    },
  });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0]?.resourceUrl, "https://agents.aigora.org/extract");
  assert.equal(JSON.stringify(r.items[0]).includes("s3cret"), false);
  assert.equal(JSON.stringify(r.items[0]).includes("user:"), false);
  assert.equal(JSON.stringify(r.items[0]).includes(":8443"), false);
  assert.equal(JSON.stringify(r.items[0]).includes("#frag"), false);
  assert.equal("extraUnknown" in (r.items[0] as object), false);
  assert.equal(JSON.stringify(r.items[0]).includes("should-not-persist"), false);
});

test("402 の本文を目録の 1 件にする（Celo・POST・payTo）", () => {
  const item = catalogItemFrom402("https://agents.aigora.org/extract", fx.paymentRequired);
  assert.equal(item.resourceUrl, "https://agents.aigora.org/extract");
  assert.equal(item.network, "eip155:42220");
  assert.equal(item.method, "POST");
  assert.match(item.payTo ?? "", /^0x[0-9a-f]{40}$/);
});

test("Aigora と apix402data が既定のホストに入っている", () => {
  assert.ok(SELLER_WELL_KNOWN_HOSTS.includes("agents.aigora.org"));
  assert.ok(SELLER_WELL_KNOWN_HOSTS.includes("apix402data.com"));
});

test("apix402data の fixture は accepts 付き resources を 9 件読める（402 実測なし）", () => {
  const entries = wellKnownResourceEntries("apix402data.com", apixFx);
  assert.equal(entries.length, 9);
  assert.ok(entries.every((e) => e.inline && Array.isArray(e.inline.accepts) && e.inline.accepts.length > 0));
  const item = parseCatalogItem(entries[0]!.inline!);
  assert.equal(item.method, "GET");
  assert.match(item.payTo ?? "", /^0x[0-9a-f]{40}$/);
  assert.ok(item.network?.startsWith("eip155:"));
});

test("apix402data fixture を模擬 fetch で 9 件取り込める", async () => {
  const r = await fetchSellerWellKnown({
    hosts: ["apix402data.com"],
    fetchImpl: async (url) => {
      if (url.endsWith("/.well-known/x402")) return new Response(JSON.stringify(apixFx), { status: 200 });
      return new Response("gone", { status: 410 });
    },
  });
  assert.equal(r.totalCount, 9);
  assert.equal(r.fetchedCount, 9);
  assert.equal(r.complete, true);
  assert.equal(r.items.length, 9);
});

test("GET が 200 の説明でも POST の 402 で取れる・1 つ読めないと complete=false", async () => {
  const calls: string[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.endsWith("/.well-known/x402")) return new Response(JSON.stringify(fx.wellKnown), { status: 200 });
    if (url.endsWith("/x/search")) return new Response("down", { status: 500 });
    if ((init?.method ?? "GET") === "GET") return new Response("{}", { status: 200 });
    return new Response("{}", { status: 402, headers: { "payment-required": b64 } });
  };
  const r = await fetchSellerWellKnown({ fetchImpl, hosts: ["agents.aigora.org"] });
  assert.equal(r.totalCount, 2);
  assert.equal(r.fetchedCount, 1);
  assert.equal(r.complete, false);
  assert.equal(r.items.length, 1);
  assert.ok(calls.includes("POST https://agents.aigora.org/extract"));
  assert.ok(!calls.some((c) => c.includes("evil.example")));
});

test("well-known が読めないホストは complete=false で delist を出させない", async () => {
  const r = await fetchSellerWellKnown({ fetchImpl: async () => new Response("x", { status: 404 }), hosts: ["agents.aigora.org"] });
  assert.equal(r.complete, false);
  assert.equal(r.items.length, 0);
});

test("既定の fetchImpl は safeFetch を使う", () => {
  const src = readFileSync(join(__dirname, "../src/lib/observatory/seller-well-known.ts"), "utf8");
  assert.ok(src.includes('safeFetch(u, i, { httpsOnly: true, crossOriginBody: "refuse" })'), "default fetch must go through safeFetch");
  assert.ok(!src.includes('redirect: "follow"'), 'redirect: "follow" must be gone');
});
