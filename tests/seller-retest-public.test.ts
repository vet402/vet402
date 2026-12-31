// 2026-12-06: 売り手頁の「測り直しの申し込み」。売り手の申し込みだけを、その host の頁に出す。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { displayRetestUrl, publicRetestRequestsForHost } from "@/lib/observatory/seller-retest-public";
import { SELLER_RETEST_PAYER_PLACEHOLDER, SELLER_RETEST_REQUESTS } from "@/lib/observatory/seller-retest-requests";
import { retestNoPurchaseSentence, retestOutcomeSentence } from "@/app/sellers/[host]/RetestRequestsSection";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

test("the list's chain constants equal the payer's (the list no longer imports x402-payer)", async () => {
  const payer = await import("@/lib/observatory/x402-payer");
  const src = read("src/lib/observatory/seller-retest-requests.ts");
  assert.ok(src.includes(`const BASE_CAIP2 = "${payer.BASE_CAIP2}";`));
  assert.ok(src.includes(`const BASE_USDC = "${payer.BASE_USDC}";`));
  assert.ok(src.includes(`const CELO_CAIP2 = "${payer.CELO_CAIP2}";`));
  assert.ok(!/from\s+["']\.\/x402-payer["']/.test(src));
  const kristo = SELLER_RETEST_REQUESTS.find((r) => r.id === "kristo-2026-12-06-signal");
  assert.equal(kristo?.network, payer.BASE_CAIP2);
});

test("a host with seller requests gets them, newest first", () => {
  const goldsky = publicRetestRequestsForHost("edge.goldsky.com");
  assert.equal(goldsky.length, 9);
  assert.ok(goldsky.every((r) => r.requestedOn === "2026-10-30"));
  const kristo = publicRetestRequestsForHost("Kristo-Intelligence-API.onrender.com");
  assert.deepEqual(
    kristo.map((r) => [r.id, r.requestedOn, r.displayUrl]),
    [["kristo-2026-12-06-signal", "2026-12-06", "https://kristo-intelligence-api.onrender.com/api/v1/signal"]],
  );
  assert.deepEqual(
    publicRetestRequestsForHost("agentdata-api.com").map((r) => [r.id, r.requestedOn, r.method, r.displayUrl, r.expiresOn]),
    [
      ["agentdata-2026-12-11-chain-balances", "2026-12-11", "GET", "https://agentdata-api.com/api/chain/balances", "2027-01-11"],
      ["agentdata-2026-12-11-dex-prices", "2026-12-11", "GET", "https://agentdata-api.com/api/dex-prices", "2027-01-11"],
    ],
  );
  assert.deepEqual(
    publicRetestRequestsForHost("agent402.tools").map((r) => [r.id, r.requestedOn, r.displayUrl]),
    [
      ["agent402-2026-12-10-macro-snapshot", "2026-12-10", "https://agent402.tools/api/skill/macro-snapshot"],
      ["agent402-2026-12-10-qr", "2026-12-10", "https://agent402.tools/api/qr"],
      ["agent402-2026-11-14-image-convert", "2026-11-14", "https://agent402.tools/api/image-convert"],
      ["agent402-2026-11-14-qr", "2026-11-14", "https://agent402.tools/api/qr?text=https%3A%2F%2Fagent402.tools&size=256"],
    ],
  );
  assert.deepEqual(
    publicRetestRequestsForHost("agents.aigora.org").map((r) => [r.id, r.requestedOn, r.method, r.displayUrl, r.expiresOn]),
    [
      ["aigora-2026-12-12-celo-explain", "2026-12-12", "POST", "https://agents.aigora.org/celo/explain", "2027-01-12"],
      ["aigora-2026-12-12-extract", "2026-12-12", "POST", "https://agents.aigora.org/extract", "2027-01-12"],
      ["aigora-2026-12-12-tube-summary", "2026-12-12", "POST", "https://agents.aigora.org/tube/summary", "2027-01-12"],
      ["aigora-2026-12-12-web-brief", "2026-12-12", "POST", "https://agents.aigora.org/web/brief", "2027-01-12"],
      ["aigora-2026-12-12-x-search", "2026-12-12", "POST", "https://agents.aigora.org/x/search", "2027-01-12"],
      ["aigora-2026-12-12-x-user-posts", "2026-12-12", "POST", "https://agents.aigora.org/x/user/posts", "2027-01-12"],
    ],
  );
});

test("the 2026-12-29 and 2026-12-30 requests are shown as the sellers' own", () => {
  assert.deepEqual(
    publicRetestRequestsForHost("hurdlerz-route.worker.beacon.host").map((r) => [r.id, r.requestedOn, r.displayUrl]),
    [
      ["hurdlerz-2026-12-31-split", "2026-12-31", "https://hurdlerz-route.worker.beacon.host/v1/split"],
      ["hurdlerz-2026-12-30-route-r2", "2026-12-30", "https://hurdlerz-route.worker.beacon.host/v1/route"],
      ["hurdlerz-2026-12-30-schedule", "2026-12-30", "https://hurdlerz-route.worker.beacon.host/v1/schedule"],
      ["hurdlerz-2026-12-29-route", "2026-12-29", "https://hurdlerz-route.worker.beacon.host/v1/route"],
    ],
  );
  assert.deepEqual(
    publicRetestRequestsForHost("shop.lordevo.com").map((r) => [r.id, r.requestedOn]),
    [
      ["lordevo-2026-12-31-dns-lookup", "2026-12-31"],
      ["lordevo-2026-12-31-email-auth", "2026-12-31"],
      ["lordevo-2026-12-31-page-markdown", "2026-12-31"],
    ],
  );
  const rank = publicRetestRequestsForHost("x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev");
  assert.equal(rank.length, 20);
  assert.equal(rank.filter((r) => r.id.startsWith("bazaar-rank-2026-12-29-")).length, 12);
  assert.ok(rank.filter((r) => r.id.startsWith("bazaar-rank-2026-12-29-")).every((r) => r.requestedOn === "2026-12-29"));
  const rankDec30 = rank.filter((r) => r.id.startsWith("bazaar-rank-2026-12-30-"));
  assert.equal(rankDec30.length, 8);
  assert.deepEqual(
    rankDec30.map((r) => r.id),
    [
      "bazaar-rank-2026-12-30-current-weather",
      "bazaar-rank-2026-12-30-exchange-rates",
      "bazaar-rank-2026-12-30-latest-block",
      "bazaar-rank-2026-12-30-random-number",
      "bazaar-rank-2026-12-30-read-web-page",
      "bazaar-rank-2026-12-30-time-r2",
      "bazaar-rank-2026-12-30-uuid-generator",
      "bazaar-rank-2026-12-30-weather-api",
    ],
  );
});

test("one-off purchases vet402 chose itself are not shown as seller requests", () => {
  for (const host of [
    "search.agent.s.brave.app",
    "api.blockscout.com",
    "x402atlas.xyz",
    "agent-embassy-celo.fly.dev",
    "agentguard-brief.onrender.com",
    "gateway.usebuy.ai",
    "landingen24h.com",
    "a-identity.xyz",
    "usemeet.website",
    "upswing-brlrail.upswing-labs.workers.dev",
    "anon.sterntalerapp.xyz",
    "vigia-celo.netlify.app",
    "penny-celo-fx.netlify.app",
    "open-rails-data-agent.shablony-pro.workers.dev",
  ]) {
    assert.deepEqual(publicRetestRequestsForHost(host), [], host);
  }
  assert.deepEqual(publicRetestRequestsForHost("no-requests.example"), []);
  assert.deepEqual(publicRetestRequestsForHost(""), []);
});

test("placeholders are shown as {payer} and {usdc}, never as the raw marker", () => {
  assert.equal(displayRetestUrl(`https://x.example/a?address=${SELLER_RETEST_PAYER_PLACEHOLDER}`), "https://x.example/a?address={payer}");
  for (const r of publicRetestRequestsForHost("edge.goldsky.com")) assert.ok(!r.displayUrl.includes("__"), r.displayUrl);
});

test("outcome sentences", () => {
  const p = { endpointId: "e", attemptedAt: "2026-12-06T01:02:03Z", httpStatusPaid: 200, delivered: true, status: "settled" };
  assert.match(retestOutcomeSentence(p), /^Delivered\. .*HTTP 200 with a body\.$/);
  assert.match(retestOutcomeSentence({ ...p, delivered: false, httpStatusPaid: 500 }), /settled on-chain.*HTTP 500/);
  assert.match(retestOutcomeSentence({ ...p, delivered: false, status: "no_eligible_accept", httpStatusPaid: null }), /^The 402 offered no payment option/);
  assert.equal(retestOutcomeSentence({ ...p, delivered: false, status: "something_new" }), "Recorded as something_new.");
  assert.equal(
    retestNoPurchaseSentence({ expiresOn: "2026-12-01" }, "2026-12-06"),
    "No public result was recorded before the request closed on 2026-12-01.",
  );
  assert.equal(
    retestNoPurchaseSentence({ expiresOn: "2027-01-06" }, "2026-12-06"),
    "No public result yet. The request is open until 2027-01-06.",
  );
});

test("the seller page renders the section in both page kinds and shows no mail text or dispute body", () => {
  const page = read("src/app/sellers/[host]/page.tsx");
  assert.match(page, /<RetestRequestsSection host=\{detail\.host\} \/>/);
  assert.match(page, /<RetestRequestsSection host=\{data\.other\.host\} \/>/);
  const section = read("src/app/sellers/[host]/RetestRequestsSection.tsx");
  assert.ok(!/tx_hash|txHash|dispute/i.test(section.replace(/\/\*[\s\S]*?\*\//g, "")));
});
