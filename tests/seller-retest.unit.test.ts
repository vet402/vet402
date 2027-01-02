// ============================================================
// 売り手依頼リスト — 402 照合（DB 不要）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SellerRetestRequest } from "@/lib/observatory/seller-retest-requests";

function retestRow(catalog: readonly SellerRetestRequest[], id: string): SellerRetestRequest {
  const row = catalog.find((r) => r.id === id);
  assert.ok(row, id);
  return row;
}

function retestRowsFrom(catalog: readonly SellerRetestRequest[], startId: string, count: number): SellerRetestRequest[] {
  const i = catalog.findIndex((r) => r.id === startId);
  assert.ok(i >= 0, startId);
  const rows = catalog.slice(i, i + count);
  assert.equal(rows.length, count, startId);
  return rows;
}

function assertRetestNext(catalog: readonly SellerRetestRequest[], id: string, nextId: string): void {
  const i = catalog.findIndex((r) => r.id === id);
  assert.ok(i >= 0, id);
  assert.equal(catalog[i + 1]?.id, nextId);
}

/** 2027-01-02 に足した音・動画・3D・HTML の公開の 9 本: id・URL・受取先・額。 */
const MEDIA_0102 = [
  ["recastai-2027-01-02-sfx", "https://recastai.xyz/x402/v1/sfx", "0x317a0027e16a7a15ba414dfc627b7f4025f9d44c", "10000"],
  ["aispace-2027-01-02-sound-effects", "https://x402.aispace.bot/api/v1/audio/queue/elevenlabs-sound-effects-v2", "0xA7f3Ad0E69F61864092FAbBa6Cee00AF6e584689", "30000"],
  ["libertatem-2027-01-02-audio-clean", "https://ai.libertatem.pro/v1/audio/clean", "0x7b13107779CfDA1bEba3289d0Fbe27310436f3E3", "100000"],
  ["rengi-2027-01-02-voice", "https://rengi.dev/v1/audio-tools/voice", "0x301D463c666cCb40801e11e78bc6538e671018D7", "100000"],
  ["freeq-2027-01-02-photo-to-3d", "https://x402.freeq.one/tools/photo_to_3d_fast_job", "0x90b0dC893406d6eA63bb077ED59F5e8340f98d84", "150000"],
  ["html-publish-2027-01-02-publish", "https://x402-paywall.huntercarver24.workers.dev/publish", "0xf18bD01dF01542D5cE1C213abefe353c515b8908", "10000"],
  ["m3o-2027-01-02-apps-publish", "https://m3o.com/api/v1/apps/publish", "0x438408df3239ffd43f535f373f8ba05ab72a1848", "50000"],
  ["aispace-2027-01-02-video-upscale", "https://x402.aispace.bot/api/v1/video/queue/topaz-video-upscale", "0xA7f3Ad0E69F61864092FAbBa6Cee00AF6e584689", "125000"],
  ["aispace-2027-01-02-stable-audio", "https://x402.aispace.bot/api/v1/audio/queue/stable-audio-25", "0xA7f3Ad0E69F61864092FAbBa6Cee00AF6e584689", "95000"],
] as const;

test("validateSellerRequest402: payTo / network / cap", async () => {
  const { validateSellerRequest402 } = await import("@/lib/observatory/seller-retest");
  const { BASE_USDC } = await import("@/lib/observatory/x402-payer");
  const gate = {
    id: "t",
    expectedPayTo: "0x87aB362fEF2106d24762289410a18e7c42304C68",
    network: "eip155:8453",
    maxAmountUnits: 5000n,
  };
  const ok = validateSellerRequest402(
    {
      x402Version: 2,
      accepts: [
        {
          scheme: "exact",
          network: "eip155:8453",
          amount: "5000",
          asset: BASE_USDC,
          payTo: "0x87aB362fEF2106d24762289410a18e7c42304C68",
        },
      ],
    },
    gate,
  );
  assert.equal(ok.ok, true);

  const badPayTo = validateSellerRequest402(
    {
      x402Version: 2,
      accepts: [
        {
          scheme: "exact",
          network: "eip155:8453",
          amount: "5000",
          asset: BASE_USDC,
          payTo: "0x0000000000000000000000000000000000000001",
        },
      ],
    },
    gate,
  );
  assert.equal(badPayTo.ok, false);
  if (!badPayTo.ok) assert.equal(badPayTo.reason, "seller_request_payto_mismatch");

  const noNet = validateSellerRequest402({ x402Version: 2, accepts: [{ scheme: "exact", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", amount: "5000", asset: "x", payTo: gate.expectedPayTo }] }, gate);
  assert.equal(noNet.ok, false);
  if (!noNet.ok) assert.equal(noNet.reason, "seller_request_network_missing");
});

test("pendingSellerRetestRequests: expiry and completion", async () => {
  const { pendingSellerRetestRequests, isSellerRetestRequestActive } = await import("@/lib/observatory/seller-retest");
  const req = {
    id: "a",
    requestedOn: "2026-10-30",
    sellerDomain: "x.example",
    url: "https://x.example/a",
    method: "GET" as const,
    network: "eip155:8453",
    payTo: "0x1",
    expiresOn: "2026-10-29",
  };
  assert.equal(isSellerRetestRequestActive(req, "2026-10-30"), false);
  const pending = pendingSellerRetestRequests([{ ...req, expiresOn: "2027-01-01" }], new Set(["a"]), "2026-10-30");
  assert.equal(pending.length, 0);
  const pending2 = pendingSellerRetestRequests([{ ...req, id: "b", expiresOn: "2027-01-01" }], new Set(), "2026-10-30", new Set(), 10);
  assert.equal(pending2.length, 1);
});

const BLOCKSCOUT_CELO_ID = "blockscout-2026-11-12-celo-addresses";
const BLOCKSCOUT_PAY_TO = "0x242ba6d68ffeb4a098b591b32d370f973ff882b7";
const BLOCKSCOUT_NOTE =
  "Prezenti M3 のための Celo の1回。売り手の依頼ではない。402 は 2026-11-12 14:3x JST に読んで照合（accepts は Celo・Arc・Base の3つ）";

test("blockscout celo request is on the seller retest list and Base requests stay Base", async () => {
  const { readFileSync } = await import("node:fs");
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { BASE_CAIP2, CELO_CAIP2, CELO_USDC } = await import("@/lib/observatory/x402-payer");
  const src = readFileSync(new URL("../src/lib/observatory/seller-retest-requests.ts", import.meta.url), "utf8");
  assert.equal(src.includes(BLOCKSCOUT_NOTE), true);
  assert.equal(CELO_USDC, "0xcebA9300f2b948710d2653dD7B07f33A8B32118C");
  const req = SELLER_RETEST_REQUESTS.find((r) => r.id === BLOCKSCOUT_CELO_ID);
  assert.ok(req);
  assert.equal(req?.requestedOn, "2026-11-12");
  assert.equal(req?.sellerDomain, "api.blockscout.com");
  assert.equal(req?.url, "https://api.blockscout.com/42220/api/v2/addresses");
  assert.equal(req?.method, "GET");
  assert.equal(req?.network, CELO_CAIP2);
  assert.equal(req?.network, "eip155:42220");
  assert.equal(req?.payTo, BLOCKSCOUT_PAY_TO);
  assert.equal(req?.amountUnits, "2000");
  assert.equal(req?.expiresOn, "2026-12-12");
  assert.equal(req?.body, undefined);
  const baseIds = [
    "goldsky-2026-10-30-evm-rpc",
    "goldsky-2026-10-30-feeds-wallets-balances",
    "lupapago-2026-11-10-fx-ar",
    "agent402-2026-11-14-qr",
    "agent402-2026-11-14-image-convert",
  ];
  for (const id of ["agent402-2026-11-14-qr", "agent402-2026-11-14-image-convert"]) {
    const row = SELLER_RETEST_REQUESTS.find((r) => r.id === id);
    assert.equal(row?.payTo, "0xaBF4FAbd7c416fB67202E5f9002389Fc75e2a9D0", id);
    assert.ok(BigInt(row?.amountUnits ?? "0") <= 5000n, id);
    assert.equal(row?.expiresOn, "2026-12-14", id);
  }
  for (const id of baseIds) {
    const row = SELLER_RETEST_REQUESTS.find((r) => r.id === id);
    assert.equal(row?.network, BASE_CAIP2, id);
  }
  const m3CeloIds = [
    "agent-embassy-2026-11-12-celo-verify",
    "blockscout-2026-11-12-celo-addresses",
    "blockscout-2026-11-13-celo-addresses-noquery",
    "landingen24h-2026-11-13-celo-ar-dolar",
    "open-rails-2026-11-12-celo-block",
    "paycrawl-2026-11-12-celo-article",
    "x402atlas-2026-11-27-celo-erc20-balance",
    "x402atlas-2026-11-27-celo-erc721-tokens",
  ];
  const celoIds = SELLER_RETEST_REQUESTS.filter((r) => r.network === CELO_CAIP2).map((r) => r.id).sort();
  assert.deepEqual(celoIds, [
    ...m3CeloIds,
    "aigora-2026-12-12-celo-explain",
    "aigora-2026-12-12-extract",
    "aigora-2026-12-12-tube-summary",
    "aigora-2026-12-12-web-brief",
    "aigora-2026-12-12-x-search",
    "aigora-2026-12-12-x-user-posts",
    ...SELLER_RETEST_REQUESTS.filter((r) => r.id.startsWith("celofeed-")).map((r) => r.id),
    "agentguard-2026-12-21-celo-market-brief",
    "aidentity-2026-12-24-celo-risk-check",
    "meet-2026-12-24-celo-rates",
    "upswing-2026-12-24-celo-fx-quote",
    "usebuy-2026-12-21-youtube-videos-search",
    "landingen24h-2026-12-21-celo-ar-dolar-casa-all",
    "exchange-2026-12-26-legible-check-seller-history",
    "exchange-2026-12-26-legible-check-x402check",
    "anon-2026-12-30-celo-index-report",
    "vigia-2026-12-30-celo-check",
    "penny-2026-12-30-celo-quote",
    "open-rails-2026-12-30-celo-block",
    "webintel-2026-12-30-celo-reuters",
    "x402-weather-2026-12-30-celo-markets",
    "bazaar-rank-2026-12-30-celo-weather",
    "agent402-2026-12-30-celo-climate",
    "sipiteno-2027-01-01-fx-rate",
    "sipiteno-2027-01-01-x402-jokes",
    "sipiteno-2027-01-01-x402-define",
  ].sort());
  for (const row of SELLER_RETEST_REQUESTS.filter((r) => m3CeloIds.includes(r.id))) {
    // Celo の M3 の1回は 1 セント（10000）まで。全体の上限 MAX_PER_PURCHASE_UNITS（$1）とは別の、この表だけの線。
    assert.ok(BigInt(row.amountUnits ?? "0") <= 10000n, row.id);
    assert.equal(row.expiresOn, "2026-12-12", row.id);
  }
});

test("celo seller request selects the Celo USDC accept among Celo, Arc, and Base", async () => {
  const { sellerRequestAccepts, sellerRequestGateOf, validateSellerRequest402 } = await import("@/lib/observatory/seller-retest");
  const { ARC_CAIP2, ARC_USDC, BASE_CAIP2, BASE_USDC, CELO_CAIP2, CELO_USDC, encodePaymentHeader } = await import(
    "@/lib/observatory/x402-payer"
  );
  const { challengeEvidenceForRow, paymentPayloadEvidence, x402ChallengeEvidence } = await import(
    "@/lib/observatory/purchase-evidence"
  );
  const gate = sellerRequestGateOf({
    id: BLOCKSCOUT_CELO_ID,
    requestedOn: "2026-11-12",
    sellerDomain: "api.blockscout.com",
    url: "https://api.blockscout.com/42220/api/v2/addresses",
    method: "GET",
    network: CELO_CAIP2,
    payTo: BLOCKSCOUT_PAY_TO,
    expiresOn: "2026-12-12",
    amountUnits: "2000",
  });
  const wrongAsset = {
    scheme: "exact",
    network: CELO_CAIP2,
    amount: "2000",
    asset: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e",
    payTo: BLOCKSCOUT_PAY_TO,
  };
  const arc = { scheme: "exact", network: ARC_CAIP2, amount: "2000", asset: ARC_USDC, payTo: BLOCKSCOUT_PAY_TO };
  const base = {
    scheme: "exact",
    network: BASE_CAIP2,
    amount: "2000",
    asset: BASE_USDC,
    payTo: BLOCKSCOUT_PAY_TO,
    extra: { name: "USD Coin", version: "2" },
  };
  const celo = {
    scheme: "exact",
    network: CELO_CAIP2,
    amount: "2000",
    asset: CELO_USDC,
    payTo: "0x242bA6d68ffeb4a098b591b32d370f973ff882B7",
    maxTimeoutSeconds: 60,
    extra: { name: "USDC", version: "2" },
  };
  const accepts = [wrongAsset, arc, base, celo];
  const verdict = validateSellerRequest402({ x402Version: 2, accepts }, gate);
  assert.equal(verdict.ok, true);
  if (!verdict.ok) return;
  assert.equal(verdict.amountUnits, 2000n);
  assert.equal(verdict.payTo, celo.payTo);
  assert.equal(verdict.asset?.toLowerCase(), CELO_USDC.toLowerCase());
  const picked = sellerRequestAccepts(accepts, gate);
  assert.equal(picked.length, 1);
  assert.equal(picked[0]?.network, CELO_CAIP2);
  assert.equal(picked[0]?.asset.toLowerCase(), CELO_USDC.toLowerCase());
  assert.equal(picked[0]?.amount, "2000");
  const onlyWrongAsset = validateSellerRequest402({ x402Version: 2, accepts: [wrongAsset, arc, base] }, gate);
  assert.equal(onlyWrongAsset.ok, false);

  const body = JSON.stringify({ x402Version: 2, accepts });
  const challenge402 = challengeEvidenceForRow(
    x402ChallengeEvidence({
      httpStatus: 402,
      headers: new Headers({ "content-type": "application/json" }),
      bodyText: body,
      selectedAccept: picked[0],
    }),
  );
  const header = encodePaymentHeader({
    x402Version: 2,
    accept: picked[0]!,
    payload: {
      signature: "0x" + "ab".repeat(65),
      authorization: {
        from: "0x0000000000000000000000000000000000000001",
        to: picked[0]!.payTo,
        value: picked[0]!.amount,
        validAfter: "0",
        validBefore: "1",
        nonce: "0x" + "11".repeat(32),
      },
    },
    resourceUrl: "https://api.blockscout.com/42220/api/v2/addresses",
  });
  const paymentPayload = paymentPayloadEvidence(header);
  assert.equal(challenge402.protocol, "x402");
  assert.equal((challenge402.selectedAccept as { network?: string }).network, CELO_CAIP2);
  assert.equal(paymentPayload.headerName, "PAYMENT-SIGNATURE");
  const decoded = paymentPayload.decoded as { accepted?: { network?: string; asset?: string; amount?: string } };
  assert.equal(decoded.accepted?.network, CELO_CAIP2);
  assert.equal(decoded.accepted?.asset?.toLowerCase(), CELO_USDC.toLowerCase());
  assert.equal(decoded.accepted?.amount, "2000");
});

test("celo seller request does not buy when payTo or amount differs", async () => {
  const { sellerRequestAccepts, sellerRequestGateOf, validateSellerRequest402 } = await import("@/lib/observatory/seller-retest");
  const { ARC_CAIP2, ARC_USDC, BASE_CAIP2, BASE_USDC, CELO_CAIP2, CELO_USDC } = await import("@/lib/observatory/x402-payer");
  const gate = sellerRequestGateOf({
    id: BLOCKSCOUT_CELO_ID,
    requestedOn: "2026-11-12",
    sellerDomain: "api.blockscout.com",
    url: "https://api.blockscout.com/42220/api/v2/addresses",
    method: "GET",
    network: CELO_CAIP2,
    payTo: BLOCKSCOUT_PAY_TO,
    expiresOn: "2026-12-12",
    amountUnits: "2000",
  });
  const celo = {
    scheme: "exact" as const,
    network: CELO_CAIP2,
    amount: "2000",
    asset: CELO_USDC,
    payTo: BLOCKSCOUT_PAY_TO,
    extra: { name: "USDC", version: "2" },
  };
  const decoys = [
    { scheme: "exact", network: ARC_CAIP2, amount: "2000", asset: ARC_USDC, payTo: BLOCKSCOUT_PAY_TO },
    { scheme: "exact", network: BASE_CAIP2, amount: "2000", asset: BASE_USDC, payTo: BLOCKSCOUT_PAY_TO },
  ];
  const badPayTo = validateSellerRequest402(
    { x402Version: 2, accepts: [{ ...celo, payTo: "0x0000000000000000000000000000000000000002" }, ...decoys] },
    gate,
  );
  assert.equal(badPayTo.ok, false);
  if (!badPayTo.ok) assert.equal(badPayTo.reason, "seller_request_payto_mismatch");
  assert.equal(
    sellerRequestAccepts([{ ...celo, payTo: "0x0000000000000000000000000000000000000002" }, ...decoys], gate).length,
    0,
  );

  const low = validateSellerRequest402({ x402Version: 2, accepts: [{ ...celo, amount: "1999" }, ...decoys] }, gate);
  assert.equal(low.ok, false);
  assert.equal(sellerRequestAccepts([{ ...celo, amount: "1999" }, ...decoys], gate).length, 0);

  const high = validateSellerRequest402({ x402Version: 2, accepts: [{ ...celo, amount: "2001" }, ...decoys] }, gate);
  assert.equal(high.ok, false);
  assert.equal(sellerRequestAccepts([{ ...celo, amount: "2001" }, ...decoys], gate).length, 0);

  const overCap = validateSellerRequest402({ x402Version: 2, accepts: [{ ...celo, amount: "1000001" }] }, gate);
  assert.equal(overCap.ok, false);
  if (!overCap.ok) assert.equal(overCap.reason, "seller_request_over_cap");
});

test("base seller request keeps the current accept rules", async () => {
  const { sellerRequestAccepts, validateSellerRequest402 } = await import("@/lib/observatory/seller-retest");
  const { BASE_USDC, CELO_CAIP2, CELO_USDC } = await import("@/lib/observatory/x402-payer");
  const gate = {
    id: "t",
    expectedPayTo: "0x87aB362fEF2106d24762289410a18e7c42304C68",
    network: "eip155:8453",
    maxAmountUnits: 5000n,
  };
  const cheaper = {
    scheme: "exact",
    network: "eip155:8453",
    amount: "4000",
    asset: BASE_USDC,
    payTo: gate.expectedPayTo,
    extra: { name: "USD Coin", version: "2" },
  };
  const exact = { ...cheaper, amount: "5000" };
  const celo = {
    scheme: "exact",
    network: CELO_CAIP2,
    amount: "5000",
    asset: CELO_USDC,
    payTo: gate.expectedPayTo,
    extra: { name: "USDC", version: "2" },
  };
  const underCap = validateSellerRequest402({ x402Version: 2, accepts: [celo, cheaper] }, gate);
  assert.equal(underCap.ok, true);
  if (underCap.ok) {
    assert.equal(underCap.amountUnits, 4000n);
    assert.equal(underCap.payTo, gate.expectedPayTo);
  }
  const picked = sellerRequestAccepts([celo, cheaper, exact], gate);
  assert.equal(picked.length, 2);
  assert.ok(picked.every((a) => a.network === "eip155:8453"));
  const badPayTo = validateSellerRequest402(
    { x402Version: 2, accepts: [{ ...exact, payTo: "0x0000000000000000000000000000000000000001" }] },
    gate,
  );
  assert.equal(badPayTo.ok, false);
  if (!badPayTo.ok) assert.equal(badPayTo.reason, "seller_request_payto_mismatch");
});

test("seller request on a network other than Base or Celo is refused", async () => {
  const { sellerRequestAccepts, validateSellerRequest402 } = await import("@/lib/observatory/seller-retest");
  const networks = ["eip155:42161", "eip155:5042", "eip155:56", "eip155:43114", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"];
  for (const network of networks) {
    const gate = {
      id: "other",
      expectedPayTo: BLOCKSCOUT_PAY_TO,
      network,
      maxAmountUnits: 2000n,
    };
    const accept = { scheme: "exact", network, amount: "2000", asset: "0x" + "22".repeat(20), payTo: BLOCKSCOUT_PAY_TO };
    const verdict = validateSellerRequest402({ x402Version: 2, accepts: [accept] }, gate);
    assert.equal(verdict.ok, false, network);
    if (!verdict.ok) assert.equal(verdict.reason, "seller_request_network_unsupported", network);
    assert.equal(sellerRequestAccepts([accept], gate).length, 0, network);
  }
});

test("x402atlas Celo requests carry the required query and match the 402 read on 2026-11-27", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf, sellerRequestUnpaidOf, validateSellerRequest402 } = await import("@/lib/observatory/seller-retest");
  const { BASE_CAIP2, BASE_USDC, CELO_CAIP2, CELO_USDC } = await import("@/lib/observatory/x402-payer");
  const payTo = "0x2632a66e376090565F84794705970B96E75C5C2A";
  const cases = [
    { id: "x402atlas-2026-11-27-celo-erc20-balance", path: "/api/chain/erc20-balance", amount: "2000", required: ["address", "contract"] },
    { id: "x402atlas-2026-11-27-celo-erc721-tokens", path: "/api/chain/erc721-tokens", amount: "5000", required: ["contract", "owner"] },
  ];
  for (const c of cases) {
    const req = SELLER_RETEST_REQUESTS.find((r) => r.id === c.id);
    assert.ok(req, c.id);
    const url = new URL(sellerRequestUnpaidOf(req!, "0x0000000000000000000000000000000000000001").url);
    assert.equal(url.origin + url.pathname, `https://x402atlas.xyz${c.path}`, c.id);
    // 02:44 UTC の 422 は必須のクエリが空だった。値は 0x の 20 バイト（プレースホルダや型の名前ではない）。
    for (const name of c.required) assert.match(url.searchParams.get(name) ?? "", /^0x[0-9a-fA-F]{40}$/, `${c.id} ${name}`);
    // Celo の USDC（Ethereum にコードが無い）は送らない。売り手は Ethereum を読む。
    assert.ok(!url.search.toLowerCase().includes(CELO_USDC.toLowerCase()), c.id);
    const gate = sellerRequestGateOf(req!);
    // 402（2026-11-27 04:25 UTC）の accepts から Base と Celo の 3 つ（USDC・USDT・USDT-America）だけ。
    const accepts = [
      { scheme: "exact", network: BASE_CAIP2, amount: c.amount, asset: BASE_USDC, payTo: "0x299cb831e8580f559e58064d4F145389dB418eCE", extra: { name: "USD Coin", version: "2" } },
      { scheme: "exact", network: CELO_CAIP2, amount: c.amount, asset: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C", payTo, maxTimeoutSeconds: 3600, extra: { name: "USDC", version: "2" } },
      { scheme: "exact", network: CELO_CAIP2, amount: c.amount, asset: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e", payTo, maxTimeoutSeconds: 3600, extra: { name: "Tether USD", version: "1" } },
      { scheme: "exact", network: CELO_CAIP2, amount: c.amount, asset: "0xD2ab3C9A02DBBAB236BfEC45D1d755DF4267F771", payTo, maxTimeoutSeconds: 3600, extra: { name: "Tether America USD", version: "1" } },
    ];
    const verdict = validateSellerRequest402({ x402Version: 2, accepts }, gate);
    assert.equal(verdict.ok, true, c.id);
    if (!verdict.ok) continue;
    assert.equal(verdict.amountUnits, BigInt(c.amount), c.id);
    assert.equal(verdict.asset?.toLowerCase(), CELO_USDC.toLowerCase(), c.id);
    const over = validateSellerRequest402({ x402Version: 2, accepts: accepts.map((a) => ({ ...a, amount: String(BigInt(c.amount) + 1n) })) }, gate);
    assert.equal(over.ok, false, c.id);
  }
});

test("kristo signal request matches the 402 read on 2026-12-06 and the September payTo is refused by the signing gate", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestAccepts, sellerRequestGateOf, sellerRequestUnpaidOf, validateSellerRequest402 } = await import(
    "@/lib/observatory/seller-retest"
  );
  const { BASE_CAIP2, BASE_USDC, MAX_PER_PURCHASE_UNITS, selectAccept } = await import("@/lib/observatory/x402-payer");
  const req = SELLER_RETEST_REQUESTS.find((r) => r.id === "kristo-2026-12-06-signal");
  assert.ok(req);
  assert.equal(req!.network, BASE_CAIP2);
  assert.equal(req!.method, "GET");
  assert.equal(req!.body, undefined);
  assert.equal(req!.expiresOn, "2027-01-06");
  // 1 回の実行は表の先頭から 10 件。先頭に置いて、失敗の続く前の依頼に押し出されないようにする。
  assert.equal(SELLER_RETEST_REQUESTS[0]?.id, "kristo-2026-12-06-signal");
  assert.equal(sellerRequestUnpaidOf(req!, "0x0000000000000000000000000000000000000001").url, "https://kristo-intelligence-api.onrender.com/api/v1/signal");
  const gate = sellerRequestGateOf(req!);
  assert.equal(gate.maxAmountUnits, 10000n);
  assert.ok(gate.maxAmountUnits <= MAX_PER_PURCHASE_UNITS);
  // 2026-12-06 に直接読んだ 402 の accept そのまま。
  const accept = {
    scheme: "exact",
    network: BASE_CAIP2,
    amount: "10000",
    payTo: "0xB4FcF8ef52b5DC275924AeD2baE94FE6cb7fC844",
    asset: BASE_USDC,
    maxTimeoutSeconds: 60,
    extra: { name: "USD Coin", version: "2" },
  };
  const verdict = validateSellerRequest402({ x402Version: 2, accepts: [accept] }, gate);
  assert.equal(verdict.ok, true);
  const accepts = sellerRequestAccepts([accept], gate);
  assert.equal(accepts.length, 1);
  // purchaseOne の selectAccept に渡るのは依頼行の price と payTo（ensureSellerRetestEndpoint が書く）。
  const sel = selectAccept(accepts, { declaredAmount: req!.amountUnits ?? null, declaredPayTo: req!.payTo, declaredNetwork: BASE_CAIP2 });
  assert.equal(sel.reason, null);
  assert.equal(sel.accept?.amount, "10000");
  // 額が 1 単位でも上がれば買わない。
  const over = validateSellerRequest402({ x402Version: 2, accepts: [{ ...accept, amount: "10001" }] }, gate);
  assert.equal(over.ok, false);
  // 9/23 の 402 の payTo（EIP-55 のチェックサムが合わない大小混在）は署名の関門で落ちる（当時の no_eligible_accept）。
  const sept = { ...accept, amount: "3000", payTo: "0xd4cdA900839C0FED4374EE37EA0DBE8e4c6fd08f" };
  assert.equal(selectAccept([sept], { declaredAmount: "3000", declaredPayTo: "0xd4cda900839c0fed4374ee37ea0dbe8e4c6fd08f" }).reason, "no_eligible_accept");
  assert.equal(
    selectAccept([{ ...sept, payTo: sept.payTo.toLowerCase() }], { declaredAmount: "3000", declaredPayTo: "0xd4cda900839c0fed4374ee37ea0dbe8e4c6fd08f" }).reason,
    null,
  );
});

test("December 2026 seller_retest rows match the 402 read on 2026-12-11 and leave the November agent402 ids unchanged", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestAccepts, sellerRequestGateOf, sellerRequestUnpaidOf, validateSellerRequest402 } = await import(
    "@/lib/observatory/seller-retest"
  );
  const { BASE_CAIP2, BASE_USDC, CELO_CAIP2, CELO_USDC, selectAccept } = await import("@/lib/observatory/x402-payer");
  const novQr = SELLER_RETEST_REQUESTS.find((r) => r.id === "agent402-2026-11-14-qr");
  const novImage = SELLER_RETEST_REQUESTS.find((r) => r.id === "agent402-2026-11-14-image-convert");
  assert.equal(novQr?.url, "https://agent402.tools/api/qr?text=https%3A%2F%2Fagent402.tools&size=256");
  assert.equal(novQr?.amountUnits, "1000");
  assert.equal(novQr?.expiresOn, "2026-12-14");
  assert.equal(novImage?.url, "https://agent402.tools/api/image-convert");
  assert.equal(novImage?.expiresOn, "2026-12-14");
  // Kristo は先頭のまま。新しい4件はその直後で、1回の先頭10件に入る。
  assert.equal(SELLER_RETEST_REQUESTS[0]?.id, "kristo-2026-12-06-signal");
  assert.deepEqual(
    SELLER_RETEST_REQUESTS.slice(1, 5).map((r) => r.id),
    [
      "agentdata-2026-12-11-chain-balances",
      "agentdata-2026-12-11-dex-prices",
      "agent402-2026-12-10-qr",
      "agent402-2026-12-10-macro-snapshot",
    ],
  );
  const cases = [
    {
      id: "agentdata-2026-12-11-chain-balances",
      url: "https://agentdata-api.com/api/chain/balances",
      method: "GET" as const,
      requestedOn: "2026-12-11",
      expiresOn: "2027-01-11",
      amount: "2000",
      payTo: "0xe511284Bc9659341C3e5F6398EE5f8f29d6aFe1d",
    },
    {
      id: "agentdata-2026-12-11-dex-prices",
      url: "https://agentdata-api.com/api/dex-prices",
      method: "GET" as const,
      requestedOn: "2026-12-11",
      expiresOn: "2027-01-11",
      amount: "2000",
      payTo: "0xe511284Bc9659341C3e5F6398EE5f8f29d6aFe1d",
    },
    {
      id: "agent402-2026-12-10-qr",
      url: "https://agent402.tools/api/qr",
      method: "GET" as const,
      requestedOn: "2026-12-10",
      expiresOn: "2027-01-10",
      amount: "1000",
      payTo: "0xaBF4FAbd7c416fB67202E5f9002389Fc75e2a9D0",
    },
    {
      id: "agent402-2026-12-10-macro-snapshot",
      url: "https://agent402.tools/api/skill/macro-snapshot",
      method: "POST" as const,
      requestedOn: "2026-12-10",
      expiresOn: "2027-01-10",
      amount: "1000",
      payTo: "0xaBF4FAbd7c416fB67202E5f9002389Fc75e2a9D0",
      body: "{}",
    },
  ];
  for (const c of cases) {
    const req = SELLER_RETEST_REQUESTS.find((r) => r.id === c.id);
    assert.ok(req, c.id);
    assert.equal(req!.requestedBy, undefined, c.id);
    assert.equal(req!.requestedOn, c.requestedOn, c.id);
    assert.equal(req!.expiresOn, c.expiresOn, c.id);
    assert.equal(req!.method, c.method, c.id);
    assert.equal(req!.url, c.url, c.id);
    assert.equal(req!.network, BASE_CAIP2, c.id);
    assert.equal(req!.payTo, c.payTo, c.id);
    assert.equal(req!.amountUnits, c.amount, c.id);
    assert.ok(BigInt(c.amount) <= 100_000n, c.id);
    assert.equal(sellerRequestUnpaidOf(req!, "0x0000000000000000000000000000000000000001").url, c.url, c.id);
    if (c.method === "POST") assert.equal(req!.body, c.body, c.id);
    const gate = sellerRequestGateOf(req!);
    const base = {
      scheme: "exact",
      network: BASE_CAIP2,
      amount: c.amount,
      asset: BASE_USDC,
      payTo: c.payTo,
      maxTimeoutSeconds: 300,
      extra: { name: "USD Coin", version: "2" },
    };
    const permit2 = { ...base, extra: { name: "USD Coin", version: "2", assetTransferMethod: "permit2" } };
    const celo = {
      scheme: "exact",
      network: CELO_CAIP2,
      amount: c.amount,
      asset: CELO_USDC,
      payTo: c.payTo,
      maxTimeoutSeconds: 300,
      extra: { name: "USDC", version: "2" },
    };
    const accepts = c.id.startsWith("agent402-") ? [base, celo, permit2] : [base, permit2];
    const verdict = validateSellerRequest402({ x402Version: 2, accepts }, gate);
    assert.equal(verdict.ok, true, c.id);
    if (!verdict.ok) continue;
    assert.equal(verdict.amountUnits, BigInt(c.amount), c.id);
    const picked = sellerRequestAccepts(accepts, gate);
    const sel = selectAccept(picked, { declaredAmount: c.amount, declaredPayTo: c.payTo, declaredNetwork: BASE_CAIP2 });
    assert.equal(sel.reason, null, c.id);
    assert.equal(sel.accept?.amount, c.amount, c.id);
    assert.equal(sel.accept?.network, BASE_CAIP2, c.id);
    assert.equal(sel.accept?.extra?.assetTransferMethod, undefined, c.id);
  }
});

test("Aigora 2026-12-12 seller_retest rows match the Celo 402 read that morning and stay behind the December four", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestAccepts, sellerRequestBodiesEqual, sellerRequestGateOf, sellerRequestUnpaidOf, validateSellerRequest402 } =
    await import("@/lib/observatory/seller-retest");
  const { CELO_CAIP2, CELO_CHAIN, CELO_USDC, hasCanonicalUsdcDomain } = await import("@/lib/observatory/x402-payer");
  const { isAddress } = await import("viem");
  const payTo = "0x9478B729d8FE37575fE79FDe6259e0179a839d15";
  assert.equal(isAddress(payTo, { strict: true }), true);
  assert.equal(SELLER_RETEST_REQUESTS[0]?.id, "kristo-2026-12-06-signal");
  assert.deepEqual(
    SELLER_RETEST_REQUESTS.slice(1, 5).map((r) => r.id),
    [
      "agentdata-2026-12-11-chain-balances",
      "agentdata-2026-12-11-dex-prices",
      "agent402-2026-12-10-qr",
      "agent402-2026-12-10-macro-snapshot",
    ],
  );
  const cases = [
    {
      id: "aigora-2026-12-12-extract",
      url: "https://agents.aigora.org/extract",
      amount: "10000",
      body: '{"url":"https://docs.celo.org/"}',
      contentVersion: "2",
    },
    {
      id: "aigora-2026-12-12-celo-explain",
      url: "https://agents.aigora.org/celo/explain",
      amount: "10000",
      body: '{"tx_hash":"0xabababababababababababababababababababababababababababababababab"}',
      contentVersion: "1",
    },
    {
      id: "aigora-2026-12-12-x-search",
      url: "https://agents.aigora.org/x/search",
      amount: "3750",
      body: '{"query":"example query"}',
      contentVersion: "1",
    },
    {
      id: "aigora-2026-12-12-x-user-posts",
      url: "https://agents.aigora.org/x/user/posts",
      amount: "3938",
      body: '{"username":"@example"}',
      contentVersion: "1",
    },
    {
      id: "aigora-2026-12-12-tube-summary",
      url: "https://agents.aigora.org/tube/summary",
      amount: "10000",
      body: '{"url":"https://www.youtube.com/watch?v=abcdefghijk","language":"en"}',
      contentVersion: "2",
    },
    {
      id: "aigora-2026-12-12-web-brief",
      url: "https://agents.aigora.org/web/brief",
      amount: "40000",
      body: '{"url":"https://acme.dev/"}',
      contentVersion: "2",
    },
  ];
  assert.deepEqual(
    SELLER_RETEST_REQUESTS.slice(5, 11).map((r) => r.id),
    cases.map((c) => c.id),
  );
  for (const c of cases) {
    const req = SELLER_RETEST_REQUESTS.find((r) => r.id === c.id);
    assert.ok(req, c.id);
    assert.equal(req!.requestedBy, undefined, c.id);
    assert.equal(req!.requestedOn, "2026-12-12", c.id);
    assert.equal(req!.expiresOn, "2027-01-12", c.id);
    assert.equal(req!.method, "POST", c.id);
    assert.equal(req!.url, c.url, c.id);
    assert.equal(req!.network, CELO_CAIP2, c.id);
    assert.equal(req!.payTo, payTo, c.id);
    assert.equal(req!.amountUnits, c.amount, c.id);
    assert.ok(BigInt(c.amount) <= 100_000n, c.id);
    assert.equal(req!.body, c.body, c.id);
    const unpaid = sellerRequestUnpaidOf(req!, "0x0000000000000000000000000000000000000001");
    assert.equal(unpaid.url, c.url, c.id);
    assert.equal(unpaid.body, c.body, c.id);
    assert.equal(sellerRequestBodiesEqual(c.body, c.body), true, c.id);
    const gate = sellerRequestGateOf(req!);
    const extra = { name: "USDC", version: "2", aigoraContentVersion: c.contentVersion };
    assert.equal(hasCanonicalUsdcDomain(extra, CELO_CHAIN), true, c.id);
    const accept = {
      scheme: "exact",
      network: CELO_CAIP2,
      amount: c.amount,
      asset: CELO_USDC,
      payTo,
      maxTimeoutSeconds: 120,
      extra,
    };
    const verdict = validateSellerRequest402({ x402Version: 2, accepts: [accept] }, gate);
    assert.equal(verdict.ok, true, c.id);
    if (!verdict.ok) continue;
    assert.equal(verdict.amountUnits, BigInt(c.amount), c.id);
    assert.equal(verdict.asset?.toLowerCase(), CELO_USDC.toLowerCase(), c.id);
    const picked = sellerRequestAccepts([accept], gate);
    assert.equal(picked.length, 1, c.id);
    assert.equal(picked[0]?.network, CELO_CAIP2, c.id);
    const over = validateSellerRequest402({ x402Version: 2, accepts: [{ ...accept, amount: String(BigInt(c.amount) + 1n) }] }, gate);
    assert.equal(over.ok, false, c.id);
  }
});

test("Celo facilitator feed rows: 25 one-time Celo rebuys (24 from 2026-12-14, 1 missed and added 2026-12-16) inside the existing caps, after all earlier requests", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestAccepts, sellerRequestGateOf, sellerRequestUnpaidOf, validateSellerRequest402 } = await import(
    "@/lib/observatory/seller-retest"
  );
  const { CELO_CAIP2, CELO_USDC, MAX_PER_PURCHASE_UNITS } = await import("@/lib/observatory/x402-payer");
  const { isAddress } = await import("viem");
  const rows = SELLER_RETEST_REQUESTS.filter((r) => r.id.startsWith("celofeed-"));
  assert.equal(rows.length, 25);
  assert.equal(rows.filter((r) => r.id.startsWith("celofeed-2026-12-14-")).length, 24);
  assert.equal(rows[24]?.id, "celofeed-2026-12-16-usebuy-x-post-comments");
  assert.equal(new Set(rows.map((r) => r.id)).size, 25);
  assert.equal(new Set(rows.map((r) => r.url)).size, 25);
  // Earlier requests keep their places: the block sits right after City Hour and before the older Brave / Goldsky rows.
  const firstIdx = SELLER_RETEST_REQUESTS.findIndex((r) => r.id === rows[0]!.id);
  assert.equal(SELLER_RETEST_REQUESTS[firstIdx - 1]?.id, "cityhour-2026-12-13-windows");
  assert.equal(SELLER_RETEST_REQUESTS[firstIdx + 25]?.id, "brave-2026-11-17-web-search");
  let total = 0n;
  for (const req of rows) {
    // Not the seller's own request: kept off the seller pages' re-measure list.
    assert.equal(req.requestedBy, "vet402", req.id);
    const added1216 = req.id.startsWith("celofeed-2026-12-16-");
    assert.equal(req.requestedOn, added1216 ? "2026-12-16" : "2026-12-14", req.id);
    assert.equal(req.expiresOn, added1216 ? "2027-01-16" : "2027-01-14", req.id);
    assert.equal(req.network, CELO_CAIP2, req.id);
    assert.equal(isAddress(req.payTo, { strict: true }), true, req.id);
    assert.equal(new URL(req.url).host, req.sellerDomain, req.id);
    const amount = BigInt(req.amountUnits ?? "0");
    assert.ok(amount > 0n && amount <= 50_000n && amount <= MAX_PER_PURCHASE_UNITS, req.id);
    total += amount;
    if (req.method === "POST") JSON.parse(req.body ?? "");
    else assert.equal(req.body, undefined, req.id);
    const unpaid = sellerRequestUnpaidOf(req, "0x0000000000000000000000000000000000000001");
    assert.equal(unpaid.url, req.url, req.id);
    const gate = sellerRequestGateOf(req);
    const accept = { scheme: "exact", network: CELO_CAIP2, amount: req.amountUnits!, asset: CELO_USDC, payTo: req.payTo, maxTimeoutSeconds: 300 };
    assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [accept] }, gate).ok, true, req.id);
    assert.equal(sellerRequestAccepts([accept], gate).length, 1, req.id);
    // A different price or payTo on the wall is not paid.
    assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [{ ...accept, amount: String(amount + 1n) }] }, gate).ok, false, req.id);
    assert.equal(
      validateSellerRequest402({ x402Version: 2, accepts: [{ ...accept, payTo: "0x0000000000000000000000000000000000000002" }] }, gate).ok,
      false,
      req.id,
    );
  }
  // Whole block: 0.194879 USDC (0.189879 + 0.005), well inside the Celo lane's $2/day.
  assert.equal(total, 194_879n);
});

test("Lone Star Oracle re-measure (2026-12-20): 8 one-time Base rebuys with the seller's own examples, RattlerAI left out over the line", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestAccepts, sellerRequestGateOf, sellerRequestUnpaidOf, validateSellerRequest402 } = await import(
    "@/lib/observatory/seller-retest"
  );
  const { BASE_CAIP2, BASE_USDC } = await import("@/lib/observatory/x402-payer");
  const { isAddress } = await import("viem");
  const rows = SELLER_RETEST_REQUESTS.filter((r) => r.id.startsWith("lonestaroracle-"));
  assert.deepEqual(
    rows.map((r) => [r.id.replace("lonestaroracle-2026-12-20-", ""), r.amountUnits]),
    [
      ["stake-report", "50000"],
      ["aero-pool", "50000"],
      ["contract-verify", "50000"],
      ["conflict", "50000"],
      ["doc-convert", "50000"],
      ["portfolio-analyze", "100000"],
      ["bundle-scan", "100000"],
      ["content-repurpose", "150000"],
    ],
  );
  // RattlerAI asks 2.00 USDC: over the 0.25 USDC line for one re-measure, so it is not in the list.
  assert.equal(SELLER_RETEST_REQUESTS.some((r) => r.url.includes("rattler.lonestaroracle.xyz")), false);
  // The block sits after every earlier request. Only the ZapToll block (2026-12-20) follows it.
  const lsoLast = SELLER_RETEST_REQUESTS.findIndex((r) => r.id === "lonestaroracle-2026-12-20-content-repurpose");
  const tailDec20SellerBlocks = SELLER_RETEST_REQUESTS.filter(
    (r) =>
      r.id.startsWith("zaptoll-") ||
      r.id.startsWith("delynith-") ||
      r.id.startsWith("lotcost-") ||
      r.id.startsWith("relayrace-") ||
      r.id.startsWith("scriptmasterlabs-") ||
      r.id.startsWith("cartcheck-") ||
      r.id === "agentguard-2026-12-21-celo-market-brief" ||
      r.id === "usebuy-2026-12-21-youtube-videos-search" ||
      r.id === "landingen24h-2026-12-21-celo-ar-dolar-casa-all" ||
      r.id.startsWith("zaptoll-2026-12-24-") ||
      r.id.startsWith("aidentity-") ||
      r.id.startsWith("meet-") ||
      r.id.startsWith("upswing-") ||
      r.id.startsWith("rowmeridian-") ||
      r.id.startsWith("manyshore-") ||
      r.id.startsWith("agenda-") ||
      r.id.startsWith("stabledomains-") ||
      r.id.startsWith("exchange-") ||
      r.id.startsWith("402comtr-") ||
      r.id.startsWith("tideglass-") ||
      r.id.startsWith("routebench-") ||
      r.id.startsWith("tensorust-") ||
      r.id.startsWith("receiptscope-") ||
      r.id.includes("-2026-12-30-celo-") ||
      r.id.startsWith("hurdlerz-") ||
      r.id.startsWith("bazaar-rank-") ||
      r.id.startsWith("turnstitch-") ||
      r.id.startsWith("variant-tally-") ||
      r.id.startsWith("packlens-") ||
      r.id.startsWith("rowlens-") ||
      r.id.startsWith("lordevo-") ||
      r.id.startsWith("boternity-") ||
      r.id.startsWith("clawfetch-2027-01-01-") ||
      r.id.startsWith("sipiteno-2027-01-01-") ||
      r.id.startsWith("xynaptic-") ||
      MEDIA_0102.some(([id]) => r.id === id),
  ).length;
  assert.equal(lsoLast, SELLER_RETEST_REQUESTS.length - 1 - tailDec20SellerBlocks);
  assert.equal(SELLER_RETEST_REQUESTS[lsoLast + 1]?.id, "zaptoll-2026-12-20-token-verdict");
  // Seller examples as published in each 402 (extensions.bazaar.info.input), not made up here.
  const byId = new Map(rows.map((r) => [r.id, r]));
  assert.equal(byId.get("lonestaroracle-2026-12-20-stake-report")?.url, "https://stake.lonestaroracle.xyz/report?symbol=ETH");
  assert.equal(byId.get("lonestaroracle-2026-12-20-conflict")?.url, "https://conflict.lonestaroracle.xyz/conflict?country=Sudan");
  assert.deepEqual(JSON.parse(byId.get("lonestaroracle-2026-12-20-doc-convert")!.body!), { url: "https://bitcoin.org/bitcoin.pdf" });
  assert.deepEqual(JSON.parse(byId.get("lonestaroracle-2026-12-20-content-repurpose")!.body!), {
    url: "https://ethereum.org/what-is-ethereum/",
    tone: "professional",
  });
  let total = 0n;
  for (const req of rows) {
    assert.equal(req.requestedBy, undefined, req.id);
    assert.equal(req.requestedOn, "2026-12-20", req.id);
    assert.equal(req.expiresOn, "2027-01-20", req.id);
    assert.equal(req.network, BASE_CAIP2, req.id);
    assert.equal(req.payTo, "0x52Ab53912D37759B2ad364f22dD06B16714b6C06", req.id);
    assert.equal(isAddress(req.payTo, { strict: true }), true, req.id);
    assert.equal(new URL(req.url).host, req.sellerDomain, req.id);
    const amount = BigInt(req.amountUnits ?? "0");
    assert.ok(amount > 0n && amount <= 250_000n, req.id);
    total += amount;
    if (req.method === "POST") JSON.parse(req.body ?? "");
    else assert.equal(req.body, undefined, req.id);
    assert.equal(sellerRequestUnpaidOf(req, "0x0000000000000000000000000000000000000001").url, req.url, req.id);
    const gate = sellerRequestGateOf(req);
    const accept = { scheme: "exact", network: BASE_CAIP2, amount: req.amountUnits!, asset: BASE_USDC, payTo: req.payTo, maxTimeoutSeconds: 300 };
    // The live 402 also lists Solana and Arc testnet. Only the Base USDC accept is taken.
    const solana = { ...accept, network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", payTo: "3nmeVj5m9Uq2hSTfsVsn3tJMHRJQNMKR1AjzyUJbrSgw" };
    assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [solana, accept] }, gate).ok, true, req.id);
    assert.deepEqual(sellerRequestAccepts([solana, accept], gate), [accept], req.id);
    assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [{ ...accept, amount: String(amount + 1n) }] }, gate).ok, false, req.id);
    assert.equal(
      validateSellerRequest402({ x402Version: 2, accepts: [{ ...accept, payTo: "0x0000000000000000000000000000000000000002" }] }, gate).ok,
      false,
      req.id,
    );
  }
  // Whole block: 0.60 USDC, under 1 USDC and under the $2 per-payTo day.
  assert.equal(total, 600_000n);
});

test("ZapToll re-measure (2026-12-20): 4 one-time Base GET rebuys with the seller's own examples, slipcheck, fieldpanel and /v1/ left out", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestAccepts, sellerRequestGateOf, sellerRequestUnpaidOf, validateSellerRequest402 } = await import(
    "@/lib/observatory/seller-retest"
  );
  const { BASE_CAIP2, BASE_USDC } = await import("@/lib/observatory/x402-payer");
  const { isAddress } = await import("viem");
  const rows = SELLER_RETEST_REQUESTS.filter((r) => r.id.startsWith("zaptoll-2026-12-20-"));
  assert.deepEqual(
    rows.map((r) => [r.id.replace("zaptoll-2026-12-20-", ""), r.amountUnits]),
    [
      ["token-verdict", "20000"],
      ["property-lookup", "50000"],
      ["stock-quote", "3000"],
      ["crypto-quote", "3000"],
    ],
  );
  // slipcheck is a POST that needs a receipt image, fieldpanel asks 2 to 10 USDC (over the 0.25 USDC line),
  // and the /v1/ routes have no x402 accepts (ZapToll credits with an API key). None of them is in the list.
  assert.equal(SELLER_RETEST_REQUESTS.some((r) => /zaptoll\.com\/(x402\/(slipcheck|fieldpanel)|v1\/)/.test(r.url)), false);
  // The four ZapToll rows sit together right after Lone Star Oracle (later 2026-12-20 blocks follow).
  const ztFirst = SELLER_RETEST_REQUESTS.findIndex((r) => r.id === "zaptoll-2026-12-20-token-verdict");
  assert.deepEqual(SELLER_RETEST_REQUESTS.slice(ztFirst, ztFirst + 4).map((r) => r.id), rows.map((r) => r.id));
  // Seller examples as published in each 402 (bazaar input for token-verdict, example.request for the other three).
  const byId = new Map(rows.map((r) => [r.id, r]));
  assert.equal(
    byId.get("zaptoll-2026-12-20-token-verdict")?.url,
    "https://zaptoll.com/x402/token-verdict?address=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN&chain=solana",
  );
  assert.equal(byId.get("zaptoll-2026-12-20-property-lookup")?.url, "https://zaptoll.com/x402/property-lookup?address=350+5th+Ave%2C+New+York%2C+NY+10118");
  assert.equal(byId.get("zaptoll-2026-12-20-stock-quote")?.url, "https://zaptoll.com/x402/stock-quote?tickers=NVDA%2CAAPL");
  assert.equal(byId.get("zaptoll-2026-12-20-crypto-quote")?.url, "https://zaptoll.com/x402/crypto-quote?symbols=BTC%2CETH%2CSOL");
  let total = 0n;
  for (const req of rows) {
    assert.equal(req.requestedBy, undefined, req.id);
    assert.equal(req.requestedOn, "2026-12-20", req.id);
    assert.equal(req.expiresOn, "2027-01-20", req.id);
    assert.equal(req.method, "GET", req.id);
    assert.equal(req.body, undefined, req.id);
    assert.equal(req.network, BASE_CAIP2, req.id);
    assert.equal(req.payTo, "0xC37944C2d2328e7F3409b5feB9B21A2c762dC2dD", req.id);
    assert.equal(isAddress(req.payTo, { strict: true }), true, req.id);
    assert.equal(new URL(req.url).host, req.sellerDomain, req.id);
    const amount = BigInt(req.amountUnits ?? "0");
    // Inside the 0.25 USDC line, and inside the 0.10 USDC cap for a seller with no delivery record.
    assert.ok(amount > 0n && amount <= 100_000n, req.id);
    total += amount;
    assert.equal(sellerRequestUnpaidOf(req, "0x0000000000000000000000000000000000000001").url, req.url, req.id);
    const gate = sellerRequestGateOf(req);
    const accept = { scheme: "exact", network: BASE_CAIP2, amount: req.amountUnits!, asset: BASE_USDC, payTo: req.payTo, maxTimeoutSeconds: 60 };
    assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [accept] }, gate).ok, true, req.id);
    assert.deepEqual(sellerRequestAccepts([accept], gate), [accept], req.id);
    // Only Base is taken: the same terms on another chain are not signed.
    assert.deepEqual(sellerRequestAccepts([{ ...accept, network: "eip155:42161" }], gate), [], req.id);
    assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [{ ...accept, network: "eip155:42161" }] }, gate).ok, false, req.id);
    assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [{ ...accept, amount: String(amount + 1n) }] }, gate).ok, false, req.id);
    assert.equal(
      validateSellerRequest402({ x402Version: 2, accepts: [{ ...accept, payTo: "0x0000000000000000000000000000000000000002" }] }, gate).ok,
      false,
      req.id,
    );
  }
  // Whole block: 0.076 USDC, under 1 USDC and under the $2 per-payTo day.
  assert.equal(total, 76_000n);
});

test("Delynith re-measure (2026-12-20): 4 one-time Base GET rebuys with bazaar query examples from the live 402", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestAccepts, sellerRequestGateOf, sellerRequestUnpaidOf, validateSellerRequest402 } = await import(
    "@/lib/observatory/seller-retest"
  );
  const { BASE_CAIP2, BASE_USDC } = await import("@/lib/observatory/x402-payer");
  const { isAddress } = await import("viem");
  const rows = SELLER_RETEST_REQUESTS.filter((r) => r.id.startsWith("delynith-"));
  assert.deepEqual(
    rows.map((r) => [r.id.replace("delynith-2026-12-20-", ""), r.amountUnits]),
    [
      ["contract-risk", "10000"],
      ["token-risk", "10000"],
      ["calldata-risk", "10000"],
      ["eip7702-risk", "10000"],
    ],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  assert.equal(
    byId.get("delynith-2026-12-20-contract-risk")?.url,
    "https://x402.delynith.com/v1/contract-risk?chain=base&address=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  );
  assert.match(
    byId.get("delynith-2026-12-20-calldata-risk")?.url ?? "",
    /^https:\/\/x402\.delynith\.com\/v1\/calldata-risk\?data=0x095ea7b3/,
  );
  let total = 0n;
  for (const req of rows) {
    assert.equal(req.requestedBy, undefined, req.id);
    assert.equal(req.requestedOn, "2026-12-20", req.id);
    assert.equal(req.expiresOn, "2027-01-20", req.id);
    assert.equal(req.method, "GET", req.id);
    assert.equal(req.body, undefined, req.id);
    assert.equal(req.network, BASE_CAIP2, req.id);
    assert.equal(req.payTo, "0x22d16E70361597080E3354EbcA25bd1cD11bD6E2", req.id);
    assert.equal(isAddress(req.payTo, { strict: true }), true, req.id);
    assert.equal(new URL(req.url).host, req.sellerDomain, req.id);
    const amount = BigInt(req.amountUnits ?? "0");
    assert.ok(amount > 0n && amount <= 250_000n, req.id);
    total += amount;
    assert.equal(sellerRequestUnpaidOf(req, "0x0000000000000000000000000000000000000001").url, req.url, req.id);
    const gate = sellerRequestGateOf(req);
    const accept = { scheme: "exact", network: BASE_CAIP2, amount: req.amountUnits!, asset: BASE_USDC, payTo: req.payTo, maxTimeoutSeconds: 120 };
    assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [accept] }, gate).ok, true, req.id);
    assert.deepEqual(sellerRequestAccepts([accept], gate), [accept], req.id);
    assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [{ ...accept, amount: String(amount + 1n) }] }, gate).ok, false, req.id);
  }
  assert.equal(total, 40_000n);
});

test("LotCost re-measure (2026-12-20): 1 one-time Base POST rebuy with the bazaar body example", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf, validateSellerRequest402 } = await import("@/lib/observatory/seller-retest");
  const { BASE_CAIP2, BASE_USDC } = await import("@/lib/observatory/x402-payer");
  const { isAddress } = await import("viem");
  const rows = SELLER_RETEST_REQUESTS.filter((r) => r.id.startsWith("lotcost-"));
  assert.deepEqual(rows.map((r) => r.id), ["lotcost-2026-12-20-landed-check"]);
  const req = rows[0]!;
  assert.equal(req.requestedOn, "2026-12-20");
  assert.equal(req.expiresOn, "2027-01-20");
  assert.equal(req.sellerDomain, "lotcost.worker.beacon.host");
  assert.equal(req.method, "POST");
  assert.equal(req.amountUnits, "10000");
  assert.equal(req.payTo, "0x87c372788808f03E7250a335497EF3236aC949b2");
  assert.equal(isAddress(req.payTo, { strict: true }), true);
  const body = JSON.parse(req.body!);
  assert.equal(body.currency, "USD");
  assert.equal(body.rows.length, 2);
  const gate = sellerRequestGateOf(req);
  const accept = { scheme: "exact", network: BASE_CAIP2, amount: req.amountUnits!, asset: BASE_USDC, payTo: req.payTo, maxTimeoutSeconds: 300 };
  assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [accept] }, gate).ok, true);
});

test("CartCheck re-measure (2026-12-14 application): 1 one-time Base GET with no query, 0.08 USDC under the unproven cap", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf, sellerRequestUnpaidOf, validateSellerRequest402 } = await import("@/lib/observatory/seller-retest");
  const { BASE_CAIP2, BASE_USDC } = await import("@/lib/observatory/x402-payer");
  const { UNPROVEN_PURCHASE_CAP_USD_DEFAULT } = await import("@/lib/observatory/budget");
  const { isAddress } = await import("viem");
  const rows = SELLER_RETEST_REQUESTS.filter((r) => r.id.startsWith("cartcheck-"));
  // 2026-12-22: 1 行目は settle_failed で完了扱い（残す）。2 行目は同じ条件のやり直しで、宣言の例のクエリを足さない。
  assert.deepEqual(rows.map((r) => r.id), ["cartcheck-2026-12-14-cases", "cartcheck-2026-12-22-cases-r2"]);
  assert.equal(rows[0]!.sendDeclaredQuery, undefined);
  assert.equal(rows[1]!.sendDeclaredQuery, false);
  assert.equal(sellerRequestGateOf(rows[1]!).sendDeclaredQuery, false);
  assert.equal(Object.prototype.hasOwnProperty.call(sellerRequestGateOf(rows[0]!), "sendDeclaredQuery"), false);
  const { id: _id0, sendDeclaredQuery: _s0, ...same0 } = rows[0]!;
  const { id: _id1, sendDeclaredQuery: _s1, ...same1 } = rows[1]!;
  assert.deepEqual(same1, same0, "やり直しは id と欄のほかは元の依頼と同じ");
  for (const req of rows) {
    assert.equal(req.requestedBy, undefined);
    assert.equal(req.requestedOn, "2026-12-14");
    assert.equal(req.expiresOn, "2027-01-14");
    assert.equal(req.sellerDomain, "cartcheck-cases.worker.beacon.host");
    assert.equal(new URL(req.url).host, req.sellerDomain);
    assert.equal(new URL(req.url).search, "");
    assert.equal(req.method, "GET");
    assert.equal(req.body, undefined);
    assert.equal(req.network, BASE_CAIP2);
    assert.equal(req.amountUnits, "80000");
    assert.ok(BigInt(req.amountUnits!) <= BigInt(Math.round(UNPROVEN_PURCHASE_CAP_USD_DEFAULT * 1e6)));
    assert.equal(req.payTo, "0xdA89C4b801F86d21522225DFA7988a7E7Ac1d403");
    assert.equal(isAddress(req.payTo, { strict: true }), true);
    assert.equal(sellerRequestUnpaidOf(req, "0x0000000000000000000000000000000000000001").url, req.url);
    const gate = sellerRequestGateOf(req);
    const accept = { scheme: "exact", network: BASE_CAIP2, amount: "80000", asset: BASE_USDC, payTo: req.payTo, maxTimeoutSeconds: 120 };
    assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [accept] }, gate).ok, true);
    // 額が上がったら買わない（依頼の額が上限）。
    const pricier = { ...accept, amount: "80001" };
    assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [pricier] }, gate).ok, false);
  }
});

test("RelayRace re-measure (2026-12-20): 4 one-time Base POST rebuys with manifest examples, cheapest four SKUs", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestAccepts, sellerRequestGateOf, validateSellerRequest402 } = await import(
    "@/lib/observatory/seller-retest"
  );
  const { BASE_CAIP2, BASE_USDC } = await import("@/lib/observatory/x402-payer");
  const { isAddress } = await import("viem");
  const rows = SELLER_RETEST_REQUESTS.filter((r) => r.id.startsWith("relayrace-"));
  assert.deepEqual(
    rows.map((r) => [r.id.replace("relayrace-2026-12-20-", ""), r.amountUnits]),
    [
      ["crypto-price", "2000"],
      ["crypto-gas", "2000"],
      ["crypto-hash", "2000"],
      ["geo-distance", "2000"],
    ],
  );
  const byId = new Map(rows.map((r) => [r.id, r]));
  assert.deepEqual(JSON.parse(byId.get("relayrace-2026-12-20-crypto-price")!.body!), { pair: "BTC-USD" });
  assert.deepEqual(JSON.parse(byId.get("relayrace-2026-12-20-geo-distance")!.body!), {
    lat1: 41.9,
    lon1: 12.5,
    lat2: 45.46,
    lon2: 9.19,
  });
  let total = 0n;
  for (const req of rows) {
    assert.equal(req.requestedOn, "2026-12-20", req.id);
    assert.equal(req.expiresOn, "2027-01-20", req.id);
    assert.equal(req.method, "POST", req.id);
    assert.equal(req.network, BASE_CAIP2, req.id);
    assert.equal(req.payTo, "0x175562431dFcb38aB3a1762B7fc1fbC08A93BbbB", req.id);
    assert.equal(isAddress(req.payTo, { strict: true }), true, req.id);
    assert.equal(new URL(req.url).host, req.sellerDomain, req.id);
    const amount = BigInt(req.amountUnits ?? "0");
    assert.ok(amount > 0n && amount <= 250_000n, req.id);
    total += amount;
    JSON.parse(req.body ?? "");
    const gate = sellerRequestGateOf(req);
    const accept = { scheme: "exact", network: BASE_CAIP2, amount: req.amountUnits!, asset: BASE_USDC, payTo: req.payTo, maxTimeoutSeconds: 120 };
    assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [accept] }, gate).ok, true, req.id);
    assert.deepEqual(sellerRequestAccepts([accept], gate), [accept], req.id);
  }
  assert.equal(total, 8_000n);
  assert.deepEqual(
    retestRowsFrom(SELLER_RETEST_REQUESTS, "relayrace-2026-12-20-crypto-price", 4).map((r) => r.id),
    rows.map((r) => r.id),
  );
  assertRetestNext(SELLER_RETEST_REQUESTS, "relayrace-2026-12-20-geo-distance", "scriptmasterlabs-2026-12-21-delivery-check-kit");
  assertRetestNext(SELLER_RETEST_REQUESTS, "scriptmasterlabs-2026-12-21-delivery-check-kit", "cartcheck-2026-12-14-cases");
  assertRetestNext(SELLER_RETEST_REQUESTS, "cartcheck-2026-12-14-cases", "cartcheck-2026-12-22-cases-r2");
  assertRetestNext(SELLER_RETEST_REQUESTS, "cartcheck-2026-12-22-cases-r2", "agentguard-2026-12-21-celo-market-brief");
  assertRetestNext(SELLER_RETEST_REQUESTS, "agentguard-2026-12-21-celo-market-brief", "usebuy-2026-12-21-youtube-videos-search");
  assertRetestNext(SELLER_RETEST_REQUESTS, "usebuy-2026-12-21-youtube-videos-search", "landingen24h-2026-12-21-celo-ar-dolar-casa-all");
  assertRetestNext(SELLER_RETEST_REQUESTS, "landingen24h-2026-12-21-celo-ar-dolar-casa-all", "zaptoll-2026-12-24-crypto-quote-a");
});

const CELO_RETEST_1221 = [
  {
    id: "agentguard-2026-12-21-celo-market-brief",
    url: "https://agentguard-brief.onrender.com/market-brief",
    method: "GET" as const,
    payTo: "0x00D96E0A1b77ff3f6EA5BF5Df1b5A177f75d1319",
    amount: "1000",
  },
  {
    id: "usebuy-2026-12-21-youtube-videos-search",
    url: "https://gateway.usebuy.ai/v1/social/youtube/videos/search",
    method: "POST" as const,
    payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
    amount: "5000",
    body: '{"query":"example"}',
  },
  {
    id: "landingen24h-2026-12-21-celo-ar-dolar-casa-all",
    url: "https://landingen24h.com/celo/ar/dolar?casa=all",
    method: "GET" as const,
    payTo: "0xb6d00A148AD63Fd9CCDd484B687c6012bA1561E1",
    amount: "10000",
  },
] as const;

test("Celo retest 2026-12-21: three vet402 rows sit after seller applications and match the unpaid 402", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestAccepts, sellerRequestGateOf, sellerRequestUnpaidOf, validateSellerRequest402 } = await import(
    "@/lib/observatory/seller-retest"
  );
  const { CELO_CAIP2, CELO_USDC } = await import("@/lib/observatory/x402-payer");
  const { isAddress } = await import("viem");
  assert.equal(SELLER_RETEST_REQUESTS[0]?.id, "kristo-2026-12-06-signal");
  const scriptIdx = SELLER_RETEST_REQUESTS.findIndex((r) => r.id === "scriptmasterlabs-2026-12-21-delivery-check-kit");
  assert.ok(scriptIdx >= 0);
  // 売り手の申し込みの最後は CartCheck（2026-12-14 申し込み・2026-12-22 に表へ）。vet402 の Celo の3行はその後。
  assert.equal(SELLER_RETEST_REQUESTS[scriptIdx + 1]?.id, "cartcheck-2026-12-14-cases");
  assert.equal(SELLER_RETEST_REQUESTS[scriptIdx + 2]?.id, "cartcheck-2026-12-22-cases-r2");
  assert.deepEqual(
    SELLER_RETEST_REQUESTS.slice(scriptIdx + 3, scriptIdx + 6).map((r) => r.id),
    CELO_RETEST_1221.map((c) => c.id),
  );
  assert.deepEqual(
    SELLER_RETEST_REQUESTS.slice(scriptIdx + 6).map((r) => r.id),
    [
      "zaptoll-2026-12-24-crypto-quote-a",
      "zaptoll-2026-12-24-stock-quote",
      "zaptoll-2026-12-24-crypto-quote-b",
      "aidentity-2026-12-24-celo-risk-check",
      "meet-2026-12-24-celo-rates",
      "upswing-2026-12-24-celo-fx-quote",
      "rowmeridian-2026-12-23-work-windows",
      "manyshore-2026-12-23-receipt-check",
      "agenda-2026-12-24-output-verification",
      "agenda-2026-12-25-output-verification-r2",
      "stabledomains-2026-12-25-drops-full",
      "stabledomains-2026-12-25-valuation",
      "agenda-2026-12-25-output-verification-r3",
      "exchange-2026-12-26-legible-check-seller-history",
      "exchange-2026-12-26-legible-check-x402check",
      "402comtr-2026-12-25-base-block",
      "tideglass-2026-12-26-batch-audit",
      "routebench-2026-12-26-tour",
      "tensorust-2026-12-27-rate-move",
      "tensorust-2026-12-28-rate-move-r2",
      "receiptscope-2026-12-28-transfers",
      "anon-2026-12-30-celo-index-report",
      "vigia-2026-12-30-celo-check",
      "penny-2026-12-30-celo-quote",
      "open-rails-2026-12-30-celo-block",
      "hurdlerz-2026-12-29-route",
      "bazaar-rank-2026-12-29-evm-block",
      "bazaar-rank-2026-12-29-company-lei",
      "bazaar-rank-2026-12-29-csv-to-json",
      "bazaar-rank-2026-12-29-iban-validate",
      "bazaar-rank-2026-12-29-package-risk",
      "bazaar-rank-2026-12-29-meta-extract",
      "bazaar-rank-2026-12-29-time",
      "bazaar-rank-2026-12-29-gas-oracle",
      "bazaar-rank-2026-12-29-geocode",
      "bazaar-rank-2026-12-29-npm-package-info",
      "bazaar-rank-2026-12-29-weather",
      "bazaar-rank-2026-12-29-currency-convert",
      "webintel-2026-12-30-celo-reuters",
      "x402-weather-2026-12-30-celo-markets",
      "bazaar-rank-2026-12-30-celo-weather",
      "agent402-2026-12-30-celo-climate",
      "hurdlerz-2026-12-30-route-r2",
      "turnstitch-2026-12-30-joint-days",
      "hurdlerz-2026-12-30-schedule",
      "variant-tally-2026-12-30-catalog-tests",
      "packlens-2026-12-30-withdrawals",
      "packlens-2026-12-30-fee-bands",
      "rowlens-2026-12-30-settlement-csv",
      "hurdlerz-2026-12-31-split",
      "bazaar-rank-2026-12-30-weather-api",
      "bazaar-rank-2026-12-30-latest-block",
      "bazaar-rank-2026-12-30-random-number",
      "bazaar-rank-2026-12-30-exchange-rates",
      "bazaar-rank-2026-12-30-read-web-page",
      "bazaar-rank-2026-12-30-time-r2",
      "bazaar-rank-2026-12-30-uuid-generator",
      "bazaar-rank-2026-12-30-current-weather",
      "lordevo-2026-12-31-dns-lookup",
      "lordevo-2026-12-31-email-auth",
      "lordevo-2026-12-31-page-markdown",
      "boternity-2027-01-01-x402-ping",
      "clawfetch-2027-01-01-fetch",
      "clawfetch-2027-01-01-company",
      "clawfetch-2027-01-01-extract",
      "clawfetch-2027-01-01-render",
      "clawfetch-2027-01-01-parse",
      "clawfetch-2027-01-01-research",
      "clawfetch-2027-01-01-domains-check",
      "clawfetch-2027-01-01-domains-suggest",
      "clawfetch-2027-01-01-extractors",
      "sipiteno-2027-01-01-fx-rate",
      "sipiteno-2027-01-01-x402-jokes",
      "sipiteno-2027-01-01-x402-define",
      "xynaptic-2027-01-02-company-kyb",
      ...MEDIA_0102.map(([id]) => id),
    ],
  );
  for (const c of CELO_RETEST_1221) {
    const req = SELLER_RETEST_REQUESTS.find((r) => r.id === c.id);
    assert.ok(req, c.id);
    assert.equal(req!.requestedBy, "vet402", c.id);
    assert.equal(req!.requestedOn, "2026-12-21", c.id);
    assert.equal(req!.expiresOn, "2027-01-21", c.id);
    assert.equal(req!.url, c.url, c.id);
    assert.equal(req!.method, c.method, c.id);
    assert.equal(req!.network, CELO_CAIP2, c.id);
    assert.equal(req!.payTo, c.payTo, c.id);
    assert.equal(req!.amountUnits, c.amount, c.id);
    assert.equal(isAddress(req!.payTo, { strict: true }), true, c.id);
    if (c.method === "POST") assert.equal(req!.body, c.body, c.id);
    else assert.equal(req!.body, undefined, c.id);
    const unpaid = sellerRequestUnpaidOf(req!, "0x0000000000000000000000000000000000000001");
    assert.equal(unpaid.url, c.url, c.id);
    const gate = sellerRequestGateOf(req!);
    const accept = {
      scheme: "exact",
      network: CELO_CAIP2,
      amount: c.amount,
      asset: CELO_USDC,
      payTo: c.payTo,
      maxTimeoutSeconds: 300,
      extra: { name: "USDC", version: "2" },
    };
    assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [accept] }, gate).ok, true, c.id);
    assert.equal(sellerRequestAccepts([accept], gate).length, 1, c.id);
  }
});

test("landingen24h 2026-12-21 new id stays pending after the 2026-11-13 id completed, and shares the endpoint resource key", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { pendingSellerRetestRequests } = await import("@/lib/observatory/seller-retest");
  const { normalizeResourceKey } = await import("@/lib/observatory/catalog-source");
  const oldReq = SELLER_RETEST_REQUESTS.find((r) => r.id === "landingen24h-2026-11-13-celo-ar-dolar");
  const newReq = SELLER_RETEST_REQUESTS.find((r) => r.id === "landingen24h-2026-12-21-celo-ar-dolar-casa-all");
  assert.ok(oldReq);
  assert.ok(newReq);
  assert.equal(oldReq!.url, "https://landingen24h.com/celo/ar/dolar");
  assert.equal(newReq!.url, "https://landingen24h.com/celo/ar/dolar?casa=all");
  assert.equal(normalizeResourceKey(oldReq!.url), "landingen24h.com/celo/ar/dolar");
  assert.equal(normalizeResourceKey(newReq!.url), normalizeResourceKey(oldReq!.url));
  const pending = pendingSellerRetestRequests(
    [oldReq!, newReq!],
    new Set(["landingen24h-2026-11-13-celo-ar-dolar"]),
    "2026-12-21",
  );
  assert.deepEqual(
    pending.map((r) => r.id),
    ["landingen24h-2026-12-21-celo-ar-dolar-casa-all"],
  );
  const urlIsNotTheCompletionKey = pendingSellerRetestRequests(
    [newReq!],
    new Set([oldReq!.url, newReq!.url]),
    "2026-12-21",
  );
  assert.deepEqual(
    urlIsNotTheCompletionKey.map((r) => r.id),
    ["landingen24h-2026-12-21-celo-ar-dolar-casa-all"],
  );
});

test("Celo retest 2026-12-21 picks only the Celo USDC accept when the 402 lists several", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestAccepts, sellerRequestGateOf, validateSellerRequest402 } = await import("@/lib/observatory/seller-retest");
  const { CELO_CAIP2, CELO_USDC } = await import("@/lib/observatory/x402-payer");
  const youtube = SELLER_RETEST_REQUESTS.find((r) => r.id === "usebuy-2026-12-21-youtube-videos-search");
  const land = SELLER_RETEST_REQUESTS.find((r) => r.id === "landingen24h-2026-12-21-celo-ar-dolar-casa-all");
  assert.ok(youtube);
  assert.ok(land);
  const youtubeAccepts = [
    {
      scheme: "exact",
      network: CELO_CAIP2,
      amount: "5000",
      asset: CELO_USDC,
      payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
      maxTimeoutSeconds: 300,
      extra: { name: "USDC", version: "2" },
    },
    {
      scheme: "exact",
      network: CELO_CAIP2,
      amount: "5000",
      asset: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e",
      payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
      maxTimeoutSeconds: 300,
      extra: { name: "Tether USD", version: "1" },
    },
    {
      scheme: "exact",
      network: CELO_CAIP2,
      amount: "5000",
      asset: "0xD2ab3C9A02DBBAB236BfEC45D1d755DF4267F771",
      payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
      maxTimeoutSeconds: 300,
      extra: { name: "Tether America USD", version: "1" },
    },
    {
      scheme: "exact",
      network: "eip155:11142220",
      amount: "5000",
      asset: "0x01C5C0122039549AD1493B8220cABEdD739BC44E",
      payTo: "0x20faAca5F980E29639A0FCC6dcA6988E18ed333B",
      maxTimeoutSeconds: 300,
      extra: { name: "USDC", version: "2" },
    },
  ];
  const youtubeGate = sellerRequestGateOf(youtube!);
  const youtubePicked = sellerRequestAccepts(youtubeAccepts, youtubeGate);
  assert.equal(youtubePicked.length, 1);
  assert.equal(youtubePicked[0]?.asset.toLowerCase(), CELO_USDC.toLowerCase());
  assert.equal(youtubePicked[0]?.network, CELO_CAIP2);
  const youtubeVerdict = validateSellerRequest402({ x402Version: 2, accepts: youtubeAccepts }, youtubeGate);
  assert.equal(youtubeVerdict.ok, true);
  if (youtubeVerdict.ok) assert.equal(youtubeVerdict.asset?.toLowerCase(), CELO_USDC.toLowerCase());

  const landAccepts = [
    {
      scheme: "exact",
      network: CELO_CAIP2,
      amount: "15000000000000000000",
      asset: "0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D",
      payTo: "0xb6d00A148AD63Fd9CCDd484B687c6012bA1561E1",
      maxTimeoutSeconds: 300,
      extra: { name: "Peso Argentino", version: "1", assetTransferMethod: "permit2" },
    },
    {
      scheme: "exact",
      network: CELO_CAIP2,
      amount: "10000",
      asset: CELO_USDC,
      payTo: "0xb6d00A148AD63Fd9CCDd484B687c6012bA1561E1",
      maxTimeoutSeconds: 300,
      extra: { name: "USDC", version: "2" },
    },
    {
      scheme: "exact",
      network: CELO_CAIP2,
      amount: "10000",
      asset: "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e",
      payTo: "0xb6d00A148AD63Fd9CCDd484B687c6012bA1561E1",
      maxTimeoutSeconds: 300,
      extra: { name: "Tether USD", version: "1" },
    },
    {
      scheme: "exact",
      network: CELO_CAIP2,
      amount: "10000",
      asset: "0xD2ab3C9A02DBBAB236BfEC45D1d755DF4267F771",
      payTo: "0xb6d00A148AD63Fd9CCDd484B687c6012bA1561E1",
      maxTimeoutSeconds: 300,
      extra: { name: "Tether America USD", version: "1" },
    },
  ];
  const landGate = sellerRequestGateOf(land!);
  const landPicked = sellerRequestAccepts(landAccepts, landGate);
  assert.equal(landPicked.length, 1);
  assert.equal(landPicked[0]?.asset.toLowerCase(), CELO_USDC.toLowerCase());
  assert.equal(landPicked[0]?.amount, "10000");
  const landVerdict = validateSellerRequest402({ x402Version: 2, accepts: landAccepts }, landGate);
  assert.equal(landVerdict.ok, true);
  if (landVerdict.ok) {
    assert.equal(landVerdict.asset?.toLowerCase(), CELO_USDC.toLowerCase());
    assert.equal(landVerdict.amountUnits, 10000n);
  }
});

test("approved re-measure 2026-12-24: ZapToll triple plus A-Identity Celo POST at list tail", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const {
    pendingSellerRetestRequests,
    sellerRequestAccepts,
    sellerRequestBodiesEqual,
    sellerRequestGateOf,
    sellerRequestUnpaidOf,
    validateSellerRequest402,
  } = await import("@/lib/observatory/seller-retest");
  const { BASE_CAIP2, BASE_USDC, CELO_CAIP2, CELO_USDC } = await import("@/lib/observatory/x402-payer");
  const { getAddress, isAddress } = await import("viem");

  const ids = [
    "zaptoll-2026-12-24-crypto-quote-a",
    "zaptoll-2026-12-24-stock-quote",
    "zaptoll-2026-12-24-crypto-quote-b",
    "aidentity-2026-12-24-celo-risk-check",
    "meet-2026-12-24-celo-rates",
    "upswing-2026-12-24-celo-fx-quote",
  ] as const;
  const rows = ids.map((id) => {
    const row = SELLER_RETEST_REQUESTS.find((r) => r.id === id);
    assert.ok(row, id);
    return row!;
  });
  assert.deepEqual(retestRowsFrom(SELLER_RETEST_REQUESTS, ids[0]!, ids.length).map((r) => r.id), [...ids]);
  const cryptoUrl = "https://zaptoll.com/x402/crypto-quote?symbols=BTC%2CETH%2CSOL";
  assert.equal(rows[0]!.url, cryptoUrl);
  assert.equal(rows[2]!.url, cryptoUrl);
  assert.notEqual(rows[0]!.id, rows[2]!.id);

  const pending = pendingSellerRetestRequests(rows, new Set(), "2026-12-24", new Set(), 10);
  assert.deepEqual(
    pending.map((r) => r.id),
    [...ids],
  );

  let total = 0n;
  for (const req of rows.slice(0, 3)) {
    assert.equal(req.requestedBy, undefined, req.id);
    assert.equal(req.requestedOn, "2026-12-24", req.id);
    assert.equal(req.sellerDomain, "zaptoll.com", req.id);
    assert.equal(req.expiresOn, "2027-01-24", req.id);
    assert.equal(req.method, "GET", req.id);
    assert.equal(req.body, undefined, req.id);
    assert.equal(req.network, BASE_CAIP2, req.id);
    assert.equal(req.payTo, "0xC37944C2d2328e7F3409b5feB9B21A2c762dC2dD", req.id);
    assert.equal(isAddress(req.payTo, { strict: true }), true, req.id);
    assert.equal(req.amountUnits, "3000", req.id);
    total += 3000n;
    const gate = sellerRequestGateOf(req);
    const accept = {
      scheme: "exact",
      network: BASE_CAIP2,
      amount: "3000",
      asset: BASE_USDC,
      payTo: req.payTo,
      maxTimeoutSeconds: 60,
      extra: { name: "USD Coin", version: "2" },
    };
    assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [accept] }, gate).ok, true, req.id);
    assert.deepEqual(sellerRequestAccepts([accept], gate), [accept], req.id);
    assert.equal(sellerRequestUnpaidOf(req, "0x1").url, req.url, req.id);
  }
  assert.equal(rows[1]!.url, "https://zaptoll.com/x402/stock-quote?tickers=NVDA%2CAAPL");

  const celo = rows[3]!;
  assert.equal(celo.requestedBy, "vet402");
  assert.equal(celo.requestedOn, "2026-12-24");
  assert.equal(celo.url, "https://a-identity.xyz/api/celo/tools/risk_check");
  assert.equal(celo.sellerDomain, "a-identity.xyz");
  assert.equal(celo.method, "POST");
  assert.equal(celo.body, '{"agentId":"#1"}');
  assert.equal(celo.network, CELO_CAIP2);
  assert.equal(celo.expiresOn, "2027-01-24");
  assert.equal(celo.amountUnits, "5000");
  total += 5000n;
  assert.equal(celo.payTo, getAddress("0xcb8824ffaf30687e36374c08ec52298b62871bdf"));
  assert.equal(isAddress(celo.payTo, { strict: true }), true);

  const declaredBody = '{"agentId":"#1"}';
  assert.equal(sellerRequestBodiesEqual(celo.body!, declaredBody), true);
  const celoGate = sellerRequestGateOf(celo);
  const celoAccept = {
    scheme: "exact",
    network: CELO_CAIP2,
    amount: "5000",
    asset: CELO_USDC,
    payTo: celo.payTo,
    maxTimeoutSeconds: 600,
    extra: { name: "USDC", version: "2" },
  };
  assert.equal(validateSellerRequest402({ x402Version: 2, accepts: [celoAccept] }, celoGate).ok, true);
  assert.deepEqual(sellerRequestAccepts([celoAccept], celoGate), [celoAccept]);
  assert.equal(sellerRequestUnpaidOf(celo, "0x1").body, celo.body);

  assert.equal(total, 14_000n);
});

test("seller requests 2026-12-23: RowMeridian and Manyshore, one Base GET each, 0.022 USDC in total", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf, validateSellerRequest402 } = await import("@/lib/observatory/seller-retest");
  const { BASE_CAIP2, BASE_USDC, parseChallenge } = await import("@/lib/observatory/x402-payer");
  const { isAddress } = await import("viem");

  // payTo, amount and extra as read from each unpaid 402 on 2026-12-24.
  const expected = [
    {
      id: "rowmeridian-2026-12-23-work-windows",
      url: "https://rowmeridian.worker.beacon.host/v1/work-windows",
      payTo: "0xdf5fa53CD44C9E7FFd885090fBFAC4BA7214Ba6C",
      amount: "2000",
      maxTimeoutSeconds: 60,
      extra: { name: "USD Coin", version: "2" },
    },
    {
      id: "manyshore-2026-12-23-receipt-check",
      url: "https://manyshore.smokyanvil4.chatgpt.site/api/labs/check/receipt?tx=0xaf6f43015cc7e976f06e31ce2b1be9edd4d80a030c0af7779628657eb11a4a80",
      payTo: "0x47955fCDF2aCF09617db24BF41E0C6BCa74F4045",
      amount: "20000",
      maxTimeoutSeconds: 120,
      extra: { name: "USD Coin", version: "2", assetTransferMethod: "eip3009" },
    },
  ];
  assert.deepEqual(
    retestRowsFrom(SELLER_RETEST_REQUESTS, expected[0]!.id, expected.length).map((r) => r.id),
    expected.map((e) => e.id),
  );

  let total = 0n;
  for (const e of expected) {
    const req = SELLER_RETEST_REQUESTS.find((r) => r.id === e.id)!;
    assert.equal(req.url, e.url);
    assert.equal(new URL(req.url).hostname, req.sellerDomain);
    assert.equal(req.method, "GET");
    assert.equal(req.body, undefined);
    assert.equal(req.network, BASE_CAIP2);
    assert.equal(req.requestedBy, undefined);
    assert.ok(isAddress(req.payTo));
    total += BigInt(req.amountUnits!);

    const accept = {
      scheme: "exact",
      network: BASE_CAIP2,
      amount: e.amount,
      asset: BASE_USDC,
      payTo: e.payTo,
      maxTimeoutSeconds: e.maxTimeoutSeconds,
      extra: e.extra,
    };
    const verdictOf = (a: Record<string, unknown>) => {
      const body = JSON.stringify({ x402Version: 2, resource: { url: e.url }, accepts: [a] });
      const challenge = parseChallenge({ bodyText: body, headers: new Headers() });
      assert.ok(challenge);
      return validateSellerRequest402(challenge, sellerRequestGateOf(req));
    };
    assert.equal(verdictOf(accept).ok, true, e.id);
    assert.equal(verdictOf({ ...accept, payTo: "0x000000000000000000000000000000000000dEaD" }).ok, false);
    assert.equal(verdictOf({ ...accept, amount: String(BigInt(e.amount) + 1n) }).ok, false);
  }
  assert.equal(total, 22000n);
  // Manyshore's 402 shows an all-zero example tx, so the declared query must stay out of the paid URL.
  assert.equal(SELLER_RETEST_REQUESTS.find((r) => r.id === expected[1]!.id)!.sendDeclaredQuery, false);
});

test("seller request 2026-12-24: Agenda Output Verification, one Base POST, 0.01 USDC", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf, validateSellerRequest402 } = await import("@/lib/observatory/seller-retest");
  const { BASE_CAIP2, BASE_USDC, parseChallenge } = await import("@/lib/observatory/x402-payer");
  const { isAddress } = await import("viem");

  const req = retestRow(SELLER_RETEST_REQUESTS, "agenda-2026-12-24-output-verification");
  assert.equal(req.url, "https://output-verification.agendamcp.dpdns.org/v1/agent-output/verification");
  assert.equal(new URL(req.url).hostname, req.sellerDomain);
  assert.equal(req.method, "POST");
  assert.equal(req.network, BASE_CAIP2);
  assert.equal(req.amountUnits, "10000");
  assert.equal(req.requestedBy, undefined);
  assert.ok(isAddress(req.payTo));
  // The body is the seller's own fictional example from its 402.
  assert.deepEqual(JSON.parse(req.body!), {"claims":[{"claim_id":"c1","claim":"Fictional report says 120 participants.","support_level":"direct","evidence_ids":["e1"],"supporting_quotes":[{"evidence_id":"e1","quote":"120 participants"}]}],"evidence":[{"evidence_id":"e1","name":"Synthetic source excerpt","source_type":"official_document","content":"102 participants"}]});

  // The accept as read from the unpaid 402 on 2026-12-24.
  const accept = {
    scheme: "exact",
    network: BASE_CAIP2,
    amount: "10000",
    asset: BASE_USDC,
    payTo: "0x5b5296A3a7bAc0F5F096F93b60C1c121f2e5c663",
    maxTimeoutSeconds: 120,
    extra: { name: "USD Coin", version: "2" },
  };
  const verdictOf = (a: Record<string, unknown>) => {
    const challenge = parseChallenge({
      bodyText: JSON.stringify({ x402Version: 2, resource: { url: req.url }, accepts: [a] }),
      headers: new Headers(),
    });
    assert.ok(challenge);
    return validateSellerRequest402(challenge, sellerRequestGateOf(req));
  };
  assert.equal(verdictOf(accept).ok, true);
  assert.equal(verdictOf({ ...accept, payTo: "0x000000000000000000000000000000000000dEaD" }).ok, false);
  assert.equal(verdictOf({ ...accept, amount: "10001" }).ok, false);
});

test("seller request 2026-12-25: Agenda Output Verification again, the same purchase once after the seller's fix", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const first = retestRow(SELLER_RETEST_REQUESTS, "agenda-2026-12-24-output-verification");
  const again = retestRow(SELLER_RETEST_REQUESTS, "agenda-2026-12-25-output-verification-r2");
  assertRetestNext(SELLER_RETEST_REQUESTS, "agenda-2026-12-24-output-verification", "agenda-2026-12-25-output-verification-r2");
  assert.deepEqual(again, {
    ...first,
    id: "agenda-2026-12-25-output-verification-r2",
    requestedOn: "2026-12-25",
    expiresOn: "2027-01-25",
  });
  assert.equal(SELLER_RETEST_REQUESTS.filter((r) => r.sellerDomain === first.sellerDomain).length, 3);
});

test("retest list: the two StableDomains requests keep the seller's own query", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const [drops, valuation] = retestRowsFrom(SELLER_RETEST_REQUESTS, "stabledomains-2026-12-25-drops-full", 2);
  const common = {
    requestedOn: "2026-12-25",
    sellerDomain: "stabledomains.net",
    method: "GET",
    network: "eip155:8453",
    payTo: "0xf773ea4A371114f12A4b82B6dE0b5ED3A6e2504B",
    expiresOn: "2027-01-25",
    sendDeclaredQuery: false,
  };
  assert.deepEqual(drops, {
    id: "stabledomains-2026-12-25-drops-full",
    url: "https://stabledomains.net/api/v1/drops/full?tld=com&status=available&sort=score&limit=10",
    amountUnits: "10000",
    ...common,
  });
  assert.deepEqual(valuation, {
    id: "stabledomains-2026-12-25-valuation",
    url: "https://stabledomains.net/api/v1/valuation?domain=acme.ai",
    amountUnits: "20000",
    ...common,
  });
});

test("retest list: the third Agenda row is the second row with a new id", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const second = SELLER_RETEST_REQUESTS.find((r) => r.id === "agenda-2026-12-25-output-verification-r2")!;
  assert.deepEqual(retestRow(SELLER_RETEST_REQUESTS, "agenda-2026-12-25-output-verification-r3"), {
    ...second,
    id: "agenda-2026-12-25-output-verification-r3",
  });
});

test("Legible Check の 2 行は交換の申し出で、Celo・0.02 USDC・書いた URL のまま 1 回ずつ（2026-12-26 承認の計 0.04）", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const rows = SELLER_RETEST_REQUESTS.filter((r) => r.requestedBy === "exchange");
  assert.deepEqual(rows, retestRowsFrom(SELLER_RETEST_REQUESTS, "exchange-2026-12-26-legible-check-seller-history", 2));
  assert.deepEqual(
    rows.map((r) => ({ url: r.url, method: r.method, network: r.network, payTo: r.payTo, amountUnits: r.amountUnits, sendDeclaredQuery: r.sendDeclaredQuery })),
    [
      "https://legible-check.ezealfa.workers.dev/x402/seller?url=https%3A%2F%2Fsol.blockrun.ai%2Fapi%2Fv1%2Fchat%2Fcompletions",
      "https://legible-check.ezealfa.workers.dev/x402check?url=https%3A%2F%2Fusebuy.ai%2Fgoogle%2Fvm",
    ].map((url) => ({
      url,
      method: "GET",
      network: "eip155:42220",
      payTo: "0xc8844b6D05f5758A355E765e9f9841D5D1953E16",
      amountUnits: "20000",
      sendDeclaredQuery: false,
    })),
  );
  assert.equal(rows.reduce((n, r) => n + BigInt(r.amountUnits!), 0n), 40_000n);
});

test("402.com.tr の測り直しは、申し込みの例に出た口を Base で1回・0.002 USDC", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  assert.deepEqual(retestRow(SELLER_RETEST_REQUESTS, "402comtr-2026-12-25-base-block"), {
    id: "402comtr-2026-12-25-base-block",
    requestedOn: "2026-12-25",
    sellerDomain: "402.com.tr",
    url: "https://402.com.tr/api/x402/base-block",
    method: "GET",
    network: "eip155:8453",
    payTo: "0x973a31858f4d2125f48c880542da11a2796f12d6",
    expiresOn: "2027-01-25",
    amountUnits: "2000",
  });
});

test("測り直し 2026-12-26: Tideglass と Routebench を Base で1回ずつ・計 0.04 USDC・申し込みの URL と本文のまま", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const rows = retestRowsFrom(SELLER_RETEST_REQUESTS, "tideglass-2026-12-26-batch-audit", 2);
  const common = { requestedOn: "2026-12-26", network: "eip155:8453", expiresOn: "2027-01-26" };
  assert.deepEqual(rows, [
    {
      ...common,
      id: "tideglass-2026-12-26-batch-audit",
      sellerDomain: "tideglass-batches.worker.beacon.host",
      url: "https://tideglass-batches.worker.beacon.host/v1/batch-audit",
      method: "GET",
      payTo: "0x68cfdead2a083f29a726ebd2437f890025428177",
      amountUnits: "10000",
      sendDeclaredQuery: false,
    },
    {
      ...common,
      id: "routebench-2026-12-26-tour",
      sellerDomain: "routebench-tours.worker.beacon.host",
      url: "https://routebench-tours.worker.beacon.host/v1/tour",
      method: "POST",
      body: '{"mode":"seconds","roundTrip":true,"costs":[[0,360,40,100,430],[350,0,245,160,65],[48,260,0,54,300],[110,150,65,0,170],[280,70,310,185,0]]}',
      payTo: "0x8BCeFca68E7C4EFCa8610e4F61ef2e0B84743F76",
      amountUnits: "30000",
    },
  ]);
  assert.equal(rows.reduce((n, r) => n + BigInt(r.amountUnits!), 0n), 40_000n);
  for (const host of rows.map((r) => r.sellerDomain)) {
    assert.equal(SELLER_RETEST_REQUESTS.filter((r) => r.sellerDomain === host).length, 1);
  }
});

test("測り直し 2026-12-27: Tensorust を Base で1回・0.05 USDC・申し込みの URL のまま（引数なし）", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  assert.deepEqual(retestRow(SELLER_RETEST_REQUESTS, "tensorust-2026-12-27-rate-move"), {
    id: "tensorust-2026-12-27-rate-move",
    requestedOn: "2026-12-27",
    sellerDomain: "prices.tensorust.com",
    url: "https://prices.tensorust.com/v1/rate-move",
    method: "GET",
    network: "eip155:8453",
    payTo: "0x5f2dAbA9EA8B95d86195412A24F3Ab0168791696",
    expiresOn: "2027-01-27",
    amountUnits: "50000",
    sendDeclaredQuery: false,
  });
  assert.equal(SELLER_RETEST_REQUESTS.filter((r) => r.sellerDomain === "prices.tensorust.com").length, 2);
});

test("測り直し 2026-12-28: Tensorust をもう1回と ReceiptScope を1回・合計 0.06 USDC・申し込みの URL のまま", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const rows = retestRowsFrom(SELLER_RETEST_REQUESTS, "tensorust-2026-12-28-rate-move-r2", 2);
  const common = {
    requestedOn: "2026-12-28",
    method: "GET",
    network: "eip155:8453",
    expiresOn: "2027-01-28",
    sendDeclaredQuery: false,
  };
  assert.deepEqual(rows, [
    {
      ...common,
      id: "tensorust-2026-12-28-rate-move-r2",
      sellerDomain: "prices.tensorust.com",
      url: "https://prices.tensorust.com/v1/rate-move",
      payTo: "0x5f2dAbA9EA8B95d86195412A24F3Ab0168791696",
      amountUnits: "50000",
    },
    {
      ...common,
      id: "receiptscope-2026-12-28-transfers",
      sellerDomain: "receiptscope-check.changteresa313.workers.dev",
      url: "https://receiptscope-check.changteresa313.workers.dev/v1/transfers?chain=base&tx=0xec2f8758d25e774229273048a61ccf38e6aa783a15a0f02b5afdc4ac1745f133",
      payTo: "0xd1e7f6ba2bb6bdf82de4ecec5ad0c56257220761",
      amountUnits: "10000",
    },
  ]);
  for (const r of rows) assert.equal(new URL(r.url).hostname, r.sellerDomain);
  assert.equal(rows.reduce((n, r) => n + BigInt(r.amountUnits!), 0n), 60_000n);
});

test("Celo 2026-12-30: four purchases vet402 chose, one each, 0.1115 USDC in total", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { isAddress } = await import("viem");
  const rows = retestRowsFrom(SELLER_RETEST_REQUESTS, "anon-2026-12-30-celo-index-report", 4);
  const common = { requestedBy: "vet402", requestedOn: "2026-12-30", network: "eip155:42220", expiresOn: "2027-01-06" };
  const get = { ...common, method: "GET", sendDeclaredQuery: false };
  assert.deepEqual(rows, [
    {
      ...get,
      id: "anon-2026-12-30-celo-index-report",
      sellerDomain: "anon.sterntalerapp.xyz",
      url: "https://anon.sterntalerapp.xyz/v1/index/report",
      payTo: "0xA137b7886F13B9903564B7B9236d12a7A7732E0f",
      amountUnits: "100000",
    },
    {
      ...common,
      id: "vigia-2026-12-30-celo-check",
      sellerDomain: "vigia-celo.netlify.app",
      url: "https://vigia-celo.netlify.app/api/check",
      method: "POST",
      body: '{"input":"0xcebA9300f2b948710d2653dD7B07f33A8B32118C","network":"mainnet"}',
      payTo: "0xA92fa55fA1a1E70334B6351Bc6457BEA6C8aeda2",
      amountUnits: "10000",
    },
    {
      ...get,
      id: "penny-2026-12-30-celo-quote",
      sellerDomain: "penny-celo-fx.netlify.app",
      url: "https://penny-celo-fx.netlify.app/api/quote?from=USDT&to=NGN&amount=100",
      payTo: "0xC766D0De525d2e39c1b21D2062E57D47cA4d2127",
      amountUnits: "1000",
    },
    {
      ...get,
      id: "open-rails-2026-12-30-celo-block",
      sellerDomain: "open-rails-data-agent.shablony-pro.workers.dev",
      url: "https://open-rails-data-agent.shablony-pro.workers.dev/celo/block",
      payTo: "0x5a8DbD4788584f9C4B59eB64087a1A18fc2f7952",
      amountUnits: "500",
    },
  ]);
  for (const r of rows) {
    assert.equal(new URL(r.url).hostname, r.sellerDomain);
    assert.ok(isAddress(r.payTo), r.id);
  }
  assert.equal(rows.reduce((n, r) => n + BigInt(r.amountUnits!), 0n), 111_500n);
});

test("測り直し 2026-12-29: Hurdlerz を1本と x402-bazaar-rank を12本・Base で1回ずつ・上限の合計 0.069453 USDC", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf } = await import("@/lib/observatory/seller-retest");
  const { isAddress } = await import("viem");
  const rows = retestRowsFrom(SELLER_RETEST_REQUESTS, "hurdlerz-2026-12-29-route", 13);
  const common = { requestedOn: "2026-12-29", method: "GET", network: "eip155:8453", expiresOn: "2027-01-29" };
  const host = "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev";
  const rank = (id: string, path: string, amountUnits: string) => ({
    ...common,
    id: `bazaar-rank-2026-12-29-${id}`,
    sellerDomain: host,
    url: `https://${host}${path}`,
    payTo: "0xECa891e34b3E5873181Fb779672564E198C55354",
    amountUnits,
  });
  assert.deepEqual(rows, [
    {
      ...common,
      id: "hurdlerz-2026-12-29-route",
      sellerDomain: "hurdlerz-route.worker.beacon.host",
      url: "https://hurdlerz-route.worker.beacon.host/v1/route",
      payTo: "0xeA7b6D643Fd3F7883936076F99938e23AC0406F6",
      amountUnits: "50000",
      sendDeclaredQuery: false,
    },
    rank("evm-block", "/evm/block", "1000"),
    rank("company-lei", "/company/lei", "1959"),
    rank("csv-to-json", "/x402/v2/csv-to-json", "1500"),
    rank("iban-validate", "/x402/v2/iban-validate", "1000"),
    rank("package-risk", "/package/risk", "2994"),
    rank("meta-extract", "/x402/meta-extract", "2000"),
    rank("time", "/time", "1000"),
    rank("gas-oracle", "/v1/gas-oracle", "2000"),
    rank("geocode", "/v1/geocode", "2000"),
    rank("npm-package-info", "/x402/npm-package-info", "1500"),
    rank("weather", "/weather", "1000"),
    rank("currency-convert", "/x402/currency-convert", "1500"),
  ]);
  for (const r of rows) {
    assert.equal(new URL(r.url).hostname, r.sellerDomain);
    assert.ok(isAddress(r.payTo), r.id);
    assert.equal(sellerRequestGateOf(r).requestedBy, "seller");
  }
  // 2件の合計は 0.07 USDC まで。実際に掛かる上限（gate）の合計で確かめる。
  const caps = rows.reduce((n, r) => n + sellerRequestGateOf(r).maxAmountUnits, 0n);
  assert.equal(caps, 69_453n);
  assert.ok(caps <= 70_000n);
});

test("Celo 2026-12-30: four listings that a Celo search returns, one purchase each, 0.093 USDC in total", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf } = await import("@/lib/observatory/seller-retest");
  const { isAddress } = await import("viem");
  const rows = retestRowsFrom(SELLER_RETEST_REQUESTS, "webintel-2026-12-30-celo-reuters", 4);
  const row = (id: string, host: string, path: string, payTo: string, amountUnits: string) => ({
    id,
    requestedBy: "vet402",
    requestedOn: "2026-12-30",
    sellerDomain: host,
    url: `https://${host}${path}`,
    method: "GET",
    network: "eip155:42220",
    payTo,
    expiresOn: "2027-01-06",
    amountUnits,
  });
  assert.deepEqual(rows, [
    row("webintel-2026-12-30-celo-reuters", "api.webintel-api.workers.dev", "/api/search/reuters-articles", "0xb8491F953e6860D3b5840b73c60883Ff099ceAfA", "2000"),
    row("x402-weather-2026-12-30-celo-markets", "x402-weather-agent.onrender.com", "/signal/weather-markets", "0x604052C4C5E1b179B24F470aC9eBdFcC2E8ADc51", "50000"),
    row("bazaar-rank-2026-12-30-celo-weather", "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev", "/weather-forecast", "0xECa891e34b3E5873181Fb779672564E198C55354", "1000"),
    row("agent402-2026-12-30-celo-climate", "agent402.tools", "/api/climate-risk-report", "0xaBF4FAbd7c416fB67202E5f9002389Fc75e2a9D0", "40000"),
  ]);
  for (const r of rows) {
    assert.equal(new URL(r.url).hostname, r.sellerDomain);
    assert.ok(isAddress(r.payTo), r.id);
    assert.equal(sellerRequestGateOf(r).requestedBy, "vet402");
  }
  assert.equal(rows.reduce((n, r) => n + BigInt(r.amountUnits!), 0n), 93_000n);
});

test("Hurdlerz 2026-12-30: the same purchase once more after the seller's fix", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf } = await import("@/lib/observatory/seller-retest");
  const first = SELLER_RETEST_REQUESTS.find((r) => r.id === "hurdlerz-2026-12-29-route")!;
  const again = retestRow(SELLER_RETEST_REQUESTS, "hurdlerz-2026-12-30-route-r2");
  assert.deepEqual(again, { ...first, id: "hurdlerz-2026-12-30-route-r2", requestedOn: "2026-12-30", expiresOn: "2027-01-30" });
  assert.deepEqual(sellerRequestGateOf(again), { ...sellerRequestGateOf(first), id: "hurdlerz-2026-12-30-route-r2" });
});

test("seller requests 2026-12-30: Turnstitch, Hurdlerz Schedule and Variant Tally, one Base GET each, 0.07 USDC in total", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf } = await import("@/lib/observatory/seller-retest");
  const { isAddress } = await import("viem");
  const rows = retestRowsFrom(SELLER_RETEST_REQUESTS, "turnstitch-2026-12-30-joint-days", 3);
  const row = (id: string, host: string, path: string, payTo: string, amountUnits: string) => ({
    id,
    requestedOn: "2026-12-30",
    sellerDomain: host,
    url: `https://${host}${path}`,
    method: "GET",
    network: "eip155:8453",
    payTo,
    expiresOn: "2027-01-30",
    amountUnits,
    sendDeclaredQuery: false,
  });
  assert.deepEqual(rows, [
    row("turnstitch-2026-12-30-joint-days", "turnstitch-days.worker.beacon.host", "/v1/joint-days", "0xEd15dcfc0FBD65445a78EF4258dbfA4626BB215F", "10000"),
    row("hurdlerz-2026-12-30-schedule", "hurdlerz-route.worker.beacon.host", "/v1/schedule", "0xeA7b6D643Fd3F7883936076F99938e23AC0406F6", "10000"),
    row("variant-tally-2026-12-30-catalog-tests", "variant-tally.worker.beacon.host", "/v1/catalog-tests", "0xdF4354EBea12373E4D0F05a3644ae6fbDeEF7599", "50000"),
  ]);
  for (const r of rows) {
    assert.equal(new URL(r.url).hostname, r.sellerDomain);
    assert.ok(isAddress(r.payTo), r.id);
    assert.equal(sellerRequestGateOf(r).requestedBy, "seller");
  }
  assert.equal(rows.reduce((n, r) => n + sellerRequestGateOf(r).maxAmountUnits, 0n), 70_000n);
  assertRetestNext(SELLER_RETEST_REQUESTS, "variant-tally-2026-12-30-catalog-tests", "packlens-2026-12-30-withdrawals");
});

test("seller requests retest-0101: twelve new Base rows (penny-evidence omitted), 0.128 USDC total", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf } = await import("@/lib/observatory/seller-retest");
  const { isAddress, getAddress } = await import("viem");
  const host = "x402-bazaar-rank.x402-bazaar-rank-worker.workers.dev";
  const bazaarPayTo = "0xECa891e34b3E5873181Fb779672564E198C55354";
  const packPayTo = "0x43D35C7F43aEB76bAD3B39cE556B0a9C724c33Ca";
  const expected: SellerRetestRequest[] = [
    {
      id: "packlens-2026-12-30-withdrawals",
      requestedOn: "2026-12-30",
      sellerDomain: "packlens-swarm.run402.com",
      url: "https://packlens-swarm.run402.com/v1/withdrawals",
      method: "GET",
      network: "eip155:8453",
      payTo: packPayTo,
      expiresOn: "2027-01-30",
      amountUnits: "50000",
      sendDeclaredQuery: false,
    },
    {
      id: "packlens-2026-12-30-fee-bands",
      requestedOn: "2026-12-30",
      sellerDomain: "packlens-swarm.run402.com",
      url: "https://packlens-swarm.run402.com/v1/fee-bands",
      method: "GET",
      network: "eip155:8453",
      payTo: packPayTo,
      expiresOn: "2027-01-30",
      amountUnits: "10000",
      sendDeclaredQuery: false,
    },
    {
      id: "rowlens-2026-12-30-settlement-csv",
      requestedOn: "2026-12-30",
      sellerDomain: "rowlens-fixtures.worker.beacon.host",
      url: "https://rowlens-fixtures.worker.beacon.host/v1/settlement-csv",
      method: "GET",
      network: "eip155:8453",
      payTo: "0xE9Ebbb1d6F569C91d61B5B5a1C4c7eDC5B826C96",
      expiresOn: "2027-01-30",
      amountUnits: "10000",
      sendDeclaredQuery: false,
    },
    {
      id: "hurdlerz-2026-12-31-split",
      requestedOn: "2026-12-31",
      sellerDomain: "hurdlerz-route.worker.beacon.host",
      url: "https://hurdlerz-route.worker.beacon.host/v1/split",
      method: "GET",
      network: "eip155:8453",
      payTo: "0xeA7b6D643Fd3F7883936076F99938e23AC0406F6",
      expiresOn: "2027-01-31",
      amountUnits: "50000",
      sendDeclaredQuery: false,
    },
    ...[
      ["weather-api", "/weather-api"],
      ["latest-block", "/latest-block"],
      ["random-number", "/random-number"],
      ["exchange-rates", "/exchange-rates"],
      ["read-web-page", "/read-web-page"],
      ["time-r2", "/time"],
      ["uuid-generator", "/uuid-generator"],
      ["current-weather", "/current-weather"],
    ].map(([suffix, path]) => ({
      id: `bazaar-rank-2026-12-30-${suffix}`,
      requestedOn: "2026-12-30",
      sellerDomain: host,
      url: `https://${host}${path}`,
      method: "GET" as const,
      network: "eip155:8453",
      payTo: bazaarPayTo,
      expiresOn: "2027-01-30",
      amountUnits: "1000",
    })),
  ];
  const ids = expected.map((r) => r.id);
  assert.deepEqual(retestRowsFrom(SELLER_RETEST_REQUESTS, ids[0]!, ids.length).map((r) => r.id), ids);
  for (let i = 0; i < expected.length; i++) {
    assert.deepEqual(retestRow(SELLER_RETEST_REQUESTS, expected[i]!.id), expected[i]);
  }
  const rows = ids.map((id) => retestRow(SELLER_RETEST_REQUESTS, id));
  for (const r of rows) {
    assert.equal(new URL(r.url).hostname, r.sellerDomain, r.id);
    assert.ok(isAddress(r.payTo), r.id);
    assert.equal(r.payTo, getAddress(r.payTo), r.id);
    assert.equal(sellerRequestGateOf(r).requestedBy, "seller");
    if (r.id.startsWith("bazaar-rank-2026-12-30-")) {
      assert.equal(r.sendDeclaredQuery, undefined, r.id);
    }
  }
  assert.equal(rows.reduce((n, r) => n + BigInt(r.amountUnits!), 0n), 128_000n);
  assertRetestNext(SELLER_RETEST_REQUESTS, "bazaar-rank-2026-12-30-uuid-generator", "bazaar-rank-2026-12-30-current-weather");
});

test("seller requests lordevo 2026-12-31: three Base rows, 0.0061 USDC total, one purchase each", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf } = await import("@/lib/observatory/seller-retest");
  const { getAddress } = await import("viem");
  const payTo = "0x0876A79Bb5A88Bf338E6b47b4530359527b01d73";
  assert.equal(getAddress(payTo), payTo);
  const expected: SellerRetestRequest[] = (
    [
      ["dns-lookup", "2000"],
      ["email-auth", "2100"],
      ["page-markdown", "2000"],
    ] as const
  ).map(([name, amountUnits]) => ({
    id: `lordevo-2026-12-31-${name}`,
    requestedOn: "2026-12-31",
    sellerDomain: "shop.lordevo.com",
    url: `https://shop.lordevo.com/api/quick/${name}`,
    method: "GET",
    network: "eip155:8453",
    payTo,
    expiresOn: "2027-01-31",
    amountUnits,
  }));
  const rows = retestRowsFrom(SELLER_RETEST_REQUESTS, "lordevo-2026-12-31-dns-lookup", 3);
  assert.deepEqual(rows, expected);
  assert.equal(SELLER_RETEST_REQUESTS.filter((r) => r.sellerDomain === "shop.lordevo.com").length, 3);
  assertRetestNext(SELLER_RETEST_REQUESTS, "bazaar-rank-2026-12-30-current-weather", "lordevo-2026-12-31-dns-lookup");
  assert.equal(rows.reduce((sum, r) => sum + BigInt(r.amountUnits!), 0n), 6_100n);
  for (const r of rows) {
    const gate = sellerRequestGateOf(r);
    assert.equal(gate.requestedBy, "seller");
    assert.equal(gate.expectedPayTo, payTo);
    assert.equal(gate.maxAmountUnits, BigInt(r.amountUnits!));
    assert.equal(r.sendDeclaredQuery, undefined);
  }
});

test("x402-ping 2027-01-01: one Base row to the seller's new payTo, 0.002 USDC, decided by vet402", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf } = await import("@/lib/observatory/seller-retest");
  const { publicRetestRequestsForHost } = await import("@/lib/observatory/seller-retest-public");
  const { getAddress } = await import("viem");
  const payTo = "0xC38df5C342281de85120d97df5eB1FD6F0233B9a";
  assert.equal(getAddress(payTo), payTo);
  const expected: SellerRetestRequest = {
    id: "boternity-2027-01-01-x402-ping",
    requestedBy: "vet402",
    requestedOn: "2027-01-01",
    sellerDomain: "boternity.com",
    url: "https://boternity.com/agent-services/x402-ping",
    method: "POST",
    body: '{"echo":"integration test 42"}',
    network: "eip155:8453",
    payTo,
    expiresOn: "2027-02-01",
    amountUnits: "2000",
  };
  assert.deepEqual(SELLER_RETEST_REQUESTS.filter((r) => r.sellerDomain === "boternity.com"), [expected]);
  assertRetestNext(SELLER_RETEST_REQUESTS, "boternity-2027-01-01-x402-ping", "clawfetch-2027-01-01-fetch");
  const gate = sellerRequestGateOf(expected);
  assert.equal(gate.requestedBy, "vet402");
  assert.equal(gate.expectedPayTo, payTo);
  assert.equal(gate.maxAmountUnits, 2_000n);
  assert.deepEqual(publicRetestRequestsForHost("boternity.com"), []);
});

test("2027-01-01: ClawFetch の 9 本は売り手のメールの順・本文・値段のままで、合計 0.066 USDC", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf } = await import("@/lib/observatory/seller-retest");
  const want = [
    ["fetch", "POST", "/fetch", '{"url":"https://example.com"}', "1000"],
    ["company", "POST", "/company", '{"domain":"vercel.com"}', "20000"],
    ["extract", "POST", "/extract", '{"url":"https://github.com/coinbase/x402","type":"github"}', "8000"],
    ["render", "POST", "/render", '{"url":"https://example.com"}', "5000"],
    ["parse", "POST", "/parse", '{"url":"https://api.clawfetch.ai/samples/clawfetch-sample.docx"}', "5000"],
    ["research", "POST", "/research", '{"query":"latest AI developments","maxResults":5}', "20000"],
    ["domains-check", "POST", "/domains/check", '{"domains":["example.com","test.ai"]}', "3000"],
    ["domains-suggest", "POST", "/domains/suggest", '{"keywords":["agent","grid"],"tlds":["com","ai"],"maxCheck":20}', "3000"],
    ["extractors", "GET", "/extractors?domain=github.com", null, "1000"],
  ] as const;
  const rows = SELLER_RETEST_REQUESTS.filter((r) => r.sellerDomain === "api.clawfetch.ai" && r.requestedOn === "2027-01-01");
  assert.deepEqual(
    rows,
    want.map(([id, method, path, body, amountUnits]) => ({
      id: `clawfetch-2027-01-01-${id}`,
      requestedOn: "2027-01-01",
      sellerDomain: "api.clawfetch.ai",
      url: `https://api.clawfetch.ai${path}`,
      method,
      ...(body === null ? {} : { body }),
      network: "eip155:8453",
      payTo: "0xc2afB91833f4dE19542A025872C6085cC29185eB",
      expiresOn: "2027-02-01",
      amountUnits,
      ...(body === null ? { sendDeclaredQuery: false } : {}),
    })),
  );
  assert.equal(rows.reduce((n, r) => n + Number(r.amountUnits), 0), 66_000);
  for (const r of rows) {
    const gate = sellerRequestGateOf(r);
    assert.equal(gate.requestedBy, "seller");
    assert.equal(gate.expectedPayTo, "0xc2afB91833f4dE19542A025872C6085cC29185eB");
    assert.equal(gate.maxAmountUnits, BigInt(r.amountUnits!));
  }
});

test("2027-01-01: sipiteno の 3 本は Celo USDC 2000 ずつで、受取先は 402 のまま", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf } = await import("@/lib/observatory/seller-retest");
  const { publicRetestRequestsForHost } = await import("@/lib/observatory/seller-retest-public");
  const { getAddress } = await import("viem");
  const payTo = "0xD9F5d6c343cD83e1B35D5ae4039A1213cB9c3ef2";
  assert.equal(getAddress(payTo), payTo);
  const rows = SELLER_RETEST_REQUESTS.filter((r) => r.sellerDomain === "sipiteno.com");
  assert.deepEqual(
    rows,
    ["fx-rate", "x402-jokes", "x402-define"].map((name) => ({
      id: `sipiteno-2027-01-01-${name}`,
      requestedBy: "vet402",
      requestedOn: "2027-01-01",
      sellerDomain: "sipiteno.com",
      url: `https://sipiteno.com/api/x402/${name}`,
      method: "GET",
      network: "eip155:42220",
      payTo,
      expiresOn: "2027-02-01",
      amountUnits: "2000",
    })),
  );
  for (const r of rows) {
    const gate = sellerRequestGateOf(r);
    assert.equal(gate.requestedBy, "vet402");
    assert.equal(gate.expectedPayTo, payTo);
    assert.equal(gate.network, "eip155:42220");
    assert.equal(gate.maxAmountUnits, 2_000n);
  }
  assert.deepEqual(publicRetestRequestsForHost("sipiteno.com"), []);
});

test("2027-01-02: Xynaptic の 1 本は Base の 0.10 USDC で、売り手の申し込みとして出る", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf } = await import("@/lib/observatory/seller-retest");
  const { publicRetestRequestsForHost } = await import("@/lib/observatory/seller-retest-public");
  const { getAddress } = await import("viem");
  const payTo = "0xA8dC430237B350aC4A0f7947230533B3F6A68Ca9";
  assert.equal(getAddress(payTo), payTo);
  const expected: SellerRetestRequest = {
    id: "xynaptic-2027-01-02-company-kyb",
    requestedOn: "2027-01-01",
    sellerDomain: "api.xynaptic.io",
    url: "https://api.xynaptic.io/v1/company-kyb?siren=552032534",
    method: "GET",
    network: "eip155:8453",
    payTo,
    expiresOn: "2027-02-01",
    amountUnits: "100000",
    sendDeclaredQuery: false,
  };
  assert.deepEqual(SELLER_RETEST_REQUESTS.filter((r) => r.sellerDomain === "api.xynaptic.io"), [expected]);
  const gate = sellerRequestGateOf(expected);
  assert.equal(gate.requestedBy, "seller");
  assert.equal(gate.expectedPayTo, payTo);
  assert.equal(gate.network, "eip155:8453");
  assert.equal(gate.maxAmountUnits, 100_000n);
  assert.equal(publicRetestRequestsForHost("api.xynaptic.io").length, 1);
});

test("2027-01-02: 音・動画・3D・HTML の公開の 9 本は Base で、期限を切った 1 本を除き合計 0.57 USDC、本文は JSON で、素材は売り手の見本だけ", async () => {
  const { SELLER_RETEST_REQUESTS } = await import("@/lib/observatory/seller-retest-requests");
  const { sellerRequestGateOf } = await import("@/lib/observatory/seller-retest");
  const { publicRetestRequestsForHost } = await import("@/lib/observatory/seller-retest-public");
  const { isAddress } = await import("viem");
  const rows = SELLER_RETEST_REQUESTS.slice(-MEDIA_0102.length);
  assert.deepEqual(rows.map((r) => [r.id, r.url, r.payTo, r.amountUnits]), MEDIA_0102.map((row) => [...row]));
  // libertatem settles only with a signature of 3600 seconds, and L1 signs for 300 at most: its row is ended, not bought.
  const ended = (r: (typeof rows)[number]) => r.sellerDomain === "ai.libertatem.pro";
  assert.equal(rows.filter((r) => !ended(r)).reduce((n, r) => n + Number(r.amountUnits), 0), 570_000);
  for (const r of rows) {
    const gate = sellerRequestGateOf(r);
    assert.deepEqual([gate.requestedBy, gate.network, gate.expectedPayTo, gate.maxAmountUnits], ["vet402", "eip155:8453", r.payTo, BigInt(r.amountUnits!)], r.id);
    assert.ok(isAddress(r.payTo), r.id);
    assert.deepEqual([r.method, r.expiresOn, r.sellerDomain], ["POST", ended(r) ? "2027-01-02" : "2027-01-09", new URL(r.url).host], r.id);
    const body = JSON.parse(r.body!) as Record<string, unknown>;
    for (const key of ["url", "audioUrl", "image_url", "video_url"]) if (body[key] !== undefined) assert.equal(new URL(String(body[key])).host, r.sellerDomain, `${r.id} ${key}`);
    if (body.html !== undefined) assert.doesNotMatch(String(body.html), /vet402|<script|https?:/i, r.id);
    assert.deepEqual(publicRetestRequestsForHost(r.sellerDomain), [], r.id);
  }
});
