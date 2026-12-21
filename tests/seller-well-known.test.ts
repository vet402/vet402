import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fetchSellerWellKnown, wellKnownResources, catalogItemFrom402 } from "@/lib/observatory/seller-well-known";
import { SELLER_WELL_KNOWN_HOSTS } from "@/lib/observatory/listing-sources";

const fx = JSON.parse(readFileSync(join(__dirname, "fixtures/seller-well-known-aigora-2026-12-10.json"), "utf8"));
const b64 = Buffer.from(JSON.stringify(fx.paymentRequired)).toString("base64");

test("well-known は同じホストの https だけを取る（他ホスト・http は捨てる）", () => {
  assert.deepEqual(wellKnownResources("agents.aigora.org", fx.wellKnown), [
    "https://agents.aigora.org/extract",
    "https://agents.aigora.org/x/search",
  ]);
  assert.deepEqual(wellKnownResources("agents.aigora.org", { resources: "nope" }), []);
});

test("402 の本文を目録の 1 件にする（Celo・POST・payTo）", () => {
  const item = catalogItemFrom402("https://agents.aigora.org/extract", fx.paymentRequired);
  assert.equal(item.resourceUrl, "https://agents.aigora.org/extract");
  assert.equal(item.network, "eip155:42220");
  assert.equal(item.method, "POST");
  assert.match(item.payTo ?? "", /^0x[0-9a-f]{40}$/);
});

test("Aigora が既定のホストに入っている", () => {
  assert.ok(SELLER_WELL_KNOWN_HOSTS.includes("agents.aigora.org"));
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
