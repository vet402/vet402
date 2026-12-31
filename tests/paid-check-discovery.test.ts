// Discovery for GET /api/v1/paid/check and the RWA payTo move (2026-12-08 owner decisions).
// Pins the payment terms of all three paid routes against literal values taken from the
// production 402s on 2026-12-08 (only payTo of the RWA routes moves), and checks the
// Bazaar doc, the payload override, /.well-known/x402 and the revenue meter's matching.
//
// Run: env -u DATABASE_URL npx tsx --test tests/paid-check-discovery.test.ts
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { NextRequest } from "next/server";
import { GET as PAID_CHECK_GET } from "../src/app/api/v1/paid/check/route";
import { GET as RWA_BASE_GET } from "../src/app/api/v1/rwa/paid/base/facts/[address]/route";
import { GET as RWA_4663_GET } from "../src/app/api/v1/rwa/paid/facts/[address]/route";
import { GET as WELL_KNOWN_GET } from "../src/app/.well-known/x402/route";
import { paidCheckBazaarInfo, paidCheckBazaarSchema, paidCheckDiscovery } from "@/lib/paid-check/bazaar";
import { paidFindDiscovery } from "@/lib/paid-find/bazaar";
import { mergePayload } from "@/lib/x402/cdp-facilitator";
import type { BasePaymentPayload } from "@/lib/x402/base-usdc";
import { ANCHOR_OPERATOR, RWA_PAY_TO } from "../packages/rwa/addresses";
import { isOperatorPayTo, resetDerivedOperatorAddresses } from "@/lib/observatory/operator";
import { VET402_ANCHOR_OPERATOR_WALLET, vet402OwnPayerAddressesBase } from "@/lib/kpi/own-payers";
import { vet402BaseUsdcPayToAddresses, vet402LedgerMatchedPayToAddresses } from "@/lib/kpi/payto";
import { buildX402RevenueFromRaw, keepLedgerMatchedTransfers } from "@/lib/kpi/x402-revenue";

import { __resetFactsCacheForTest, cachedFactsWith } from "../packages/rwa/cache";
import { setRoutePaymentForTest } from "@/lib/paid-check/route-store";
import { createMemoryPaymentStore } from "@/lib/payments/core/store-memory";
import { b64json } from "@/lib/x402/base-usdc";
import { CDP_TEST_SECRET, freshAccount, signBasePayment } from "./helpers/receive-payment-signers";

const OWNER = "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986";
const ANCHOR = "0x973cD8a91A771C2C04C6036888F8175D6b4F6227";
const RWA_DEMO = "0xE9B08727131E34010b34006c660D4c1B436EC25f";
const SELLER = "https://api.example.org/x";
const EMPTY_ENV = {} as NodeJS.ProcessEnv;

const ENV = ["PAID_CHECK_BASE_PAYTO", "PAID_CHECK_SOLANA_RECIPIENT", "MPP_SECRET_KEY", "PAID_CHECK_PRICE_ATOMIC", "CDP_API_KEY_ID", "CDP_API_KEY_SECRET", "VET402_OPERATOR_PAYTO"];
let saved: Record<string, string | undefined> = {};
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of ENV) delete process.env[k];
  resetDerivedOperatorAddresses();
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

// ---- 1, 9: payment terms ----

test("paid/check 402: accepts is exactly the production terms of 2026-12-08", async () => {
  process.env.PAID_CHECK_BASE_PAYTO = OWNER;
  const res = await PAID_CHECK_GET(new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`));
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.deepEqual(body.accepts, [
    {
      scheme: "exact",
      network: "eip155:8453",
      amount: "2000",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      payTo: OWNER,
      maxTimeoutSeconds: 120,
      extra: { name: "USD Coin", version: "2" },
    },
  ]);
  // The facilitator is the CDP one: the handler only imports the CDP client.
  const handler = readFileSync("src/lib/paid-check/handler.ts", "utf8");
  assert.ok(handler.includes('from "@/lib/x402/cdp-facilitator"'));
});

test("RWA Base 402: payTo is the owner wallet; amount, asset, network unchanged", async () => {
  const res = await RWA_BASE_GET(
    new NextRequest(`https://vet402.com/api/v1/rwa/paid/base/facts/${RWA_DEMO}?chain=4663`),
    { params: Promise.resolve({ address: RWA_DEMO }) },
  );
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.deepEqual(body.accepts, [
    {
      scheme: "exact",
      network: "eip155:8453",
      amount: "10000",
      asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
      payTo: OWNER,
      maxTimeoutSeconds: 120,
      extra: { name: "USD Coin", version: "2" },
    },
  ]);
  assert.ok(body.extensions.bazaar, "the RWA lane keeps its Bazaar doc");
});

test("RWA 4663 402: payTo is the owner wallet; amount, asset, network, permit2 unchanged", async () => {
  const saved = process.env.RWA_USDG_LANE;
  process.env.RWA_USDG_LANE = "open";
  try {
  const res = await RWA_4663_GET(new NextRequest(`https://vet402.com/api/v1/rwa/paid/facts/${RWA_DEMO}`), {
    params: Promise.resolve({ address: RWA_DEMO }),
  });
  assert.equal(res.status, 402);
  const a = (await res.json()).accepts[0];
  assert.equal(a.scheme, "exact");
  assert.equal(a.network, "eip155:4663");
  assert.equal(a.amount, "10000");
  assert.equal(a.asset, "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168");
  assert.equal(a.payTo, OWNER);
  assert.equal(a.extra.assetTransferMethod, "permit2");
  const x402 = readFileSync("packages/rwa/x402.ts", "utf8");
  assert.ok(x402.includes('FACILITATOR_URL = "https://x402.dexter.cash"'), "facilitator is still Dexter");
  } finally {
    if (saved === undefined) delete process.env.RWA_USDG_LANE;
    else process.env.RWA_USDG_LANE = saved;
  }
});

// ---- 10: anchor sender ----

test("anchor wallet is unchanged and separate from the payTo", () => {
  assert.equal(ANCHOR_OPERATOR, ANCHOR);
  assert.equal(RWA_PAY_TO, OWNER);
  assert.equal(VET402_ANCHOR_OPERATOR_WALLET, ANCHOR);
  // The anchor script signs with RWA_ANCHOR_KEY and its dry-run default sender is the anchor wallet.
  const anchorScript = readFileSync("packages/rwa/scripts/anchor.ts", "utf8");
  assert.ok(anchorScript.includes(`const OPERATOR_0_1 = "${ANCHOR}"`));
  assert.ok(anchorScript.includes("RWA_ANCHOR_KEY"));
  assert.equal(anchorScript.includes("PAY_TO"), false, "the anchor script does not read the payTo");
  const onchain = JSON.parse(readFileSync("packages/rwa/contracts/onchain.json", "utf8"));
  assert.ok(JSON.stringify(onchain).toLowerCase().includes(ANCHOR.toLowerCase()));
});

test("both addresses are vet402's own: KPI own payers (code), operator denylist via PAID_CHECK_BASE_PAYTO", () => {
  const own = vet402OwnPayerAddressesBase(EMPTY_ENV);
  assert.ok(own.has(OWNER.toLowerCase()));
  assert.ok(own.has(ANCHOR.toLowerCase()));
  // operator.ts is unchanged: the owner wallet enters the denylist through the paid/check env,
  // which production sets (its 402 names that payTo).
  process.env.PAID_CHECK_BASE_PAYTO = OWNER;
  assert.equal(isOperatorPayTo(OWNER), true);
  assert.equal(isOperatorPayTo("0x36038e1d712c5e39f35952164ec58ec2b96caee7"), false);
});

// ---- 2: Bazaar doc ----

function matchesSchema(schema: Record<string, unknown>, data: unknown): boolean {
  if (schema.type === "object" && typeof data === "object" && data !== null) {
    const d = data as Record<string, unknown>;
    for (const key of (schema.required as string[] | undefined) ?? []) {
      if (!(key in d)) return false;
      const sub = (schema.properties as Record<string, Record<string, unknown>>)[key];
      if (sub && !matchesSchema(sub, d[key])) return false;
    }
    if (schema.additionalProperties === false) {
      const allowed = Object.keys((schema.properties as Record<string, unknown>) ?? {});
      if (Object.keys(d).some((k) => !allowed.includes(k))) return false;
    }
    return true;
  }
  if (schema.const !== undefined) return data === schema.const;
  if (Array.isArray(schema.enum)) return schema.enum.includes(data);
  if (schema.type === "string") return typeof data === "string";
  return true;
}

test("paid/check 402 carries extensions.bazaar whose info validates against its schema", async () => {
  process.env.PAID_CHECK_BASE_PAYTO = OWNER;
  const res = await PAID_CHECK_GET(new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`));
  const body = await res.json();
  assert.deepEqual(body.extensions.bazaar, { info: paidCheckBazaarInfo(), schema: paidCheckBazaarSchema() });
  assert.ok(matchesSchema(body.extensions.bazaar.schema, body.extensions.bazaar.info));
  assert.equal(body.extensions.bazaar.info.output.example.recommendation, "ALLOW");
  assert.ok(body.resource.tags.length <= 5 && body.resource.tags.every((t: string) => /^[\x20-\x7e]{1,32}$/.test(t)));
  assert.equal(/each .* tx linked/i.test(body.resource.description), false, "no overclaim");
  assert.equal(
    body.resource.description,
    "Did this x402 seller deliver when vet402 paid it? Check a seller's reputation and reliability before payment. The answer is an endpoint delivery record from purchases vet402 made with its own money, transaction linked where one exists, with ALLOW, WARN or BLOCK. It has no 0 to 100 rating and no user reviews. No cap per day, unlike the free check. 0.002 USDC per check on Base, no account. Not charged when vet402 has no record of the URL.",
  );
  const openapi = readFileSync("docs/openapi.yaml", "utf8");
  const docs = readFileSync("src/lib/docs/api-endpoints-data.tsx", "utf8");
  const llms = readFileSync("public/llms.txt", "utf8");
  assert.ok(openapi.includes(body.resource.description));
  assert.ok(docs.includes(body.resource.description));
  assert.ok(llms.includes(body.resource.description));
  // PAYMENT-REQUIRED header is the same document as the body.
  const hdr = JSON.parse(Buffer.from(res.headers.get("PAYMENT-REQUIRED")!, "base64").toString("utf8"));
  assert.deepEqual(hdr, body);
});

test("both paid listings fit the catalog limits and name nothing the answer does not have", () => {
  for (const d of [paidCheckDiscovery("https://vet402.com/api/v1/paid/check"), paidFindDiscovery("https://vet402.com/api/v1/paid/find")]) {
    const r = d.resource;
    assert.ok(r.description.length <= 500, `${r.url}: ${r.description.length} characters`);
    assert.match(r.serviceName, /^[\x20-\x7e]{1,32}$/);
    assert.ok(r.tags.length <= 5 && r.tags.every((t) => /^[\x20-\x7e]{1,32}$/.test(t)));
    // The answers carry no score, no rating and no fraud detection. The one sentence that says so is taken out first.
    const words = [r.serviceName, r.description, ...r.tags].join(" ").replace("no 0 to 100 rating", "");
    assert.doesNotMatch(words, /\b(scores?|ratings?|scams?|fraud)\b/i);
  }
});

// ---- 3: payer resource replaced ----

test("mergePayload with the route's discovery replaces the payer's resource and bazaar", () => {
  const url = `https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`;
  const discovery = paidCheckDiscovery(url);
  const payment = {
    x402Version: 2,
    accepted: { payTo: OWNER, amount: "2000" },
    payload: { signature: "0xabc" },
    resource: { url: "https://evil.example/", description: "spoof" },
    extensions: { bazaar: { info: "payer" }, other: { kept: true } },
  } as unknown as BasePaymentPayload;
  const out = mergePayload(payment, url, { discovery });
  assert.deepEqual(out.resource, discovery.resource);
  assert.deepEqual((out.extensions as Record<string, unknown>).bazaar, discovery.bazaar);
  assert.equal((out.extensions as Record<string, unknown>).other, undefined, "payer extensions outside the signature are not forwarded");
  assert.deepEqual(out.accepted, payment.accepted, "the accepted terms are not touched");
  assert.deepEqual(out.payload, payment.payload, "the signature is not touched");
});

test("mergePayload default (RWA) and bazaar:false never forward the payer's resource or bazaar", () => {
  const payment = { x402Version: 2, accepted: {}, payload: {}, resource: { url: "x" }, extensions: { bazaar: { info: "p" } } } as unknown as BasePaymentPayload;
  const off = mergePayload(payment, "https://vet402.com/r", { bazaar: false });
  assert.equal(off.extensions, undefined);
  const rwa = mergePayload({ ...payment, resource: undefined, extensions: undefined }, "https://vet402.com/r");
  assert.ok((rwa.resource as { serviceName?: string }).serviceName === "vet402 RWA facts");
  assert.deepEqual(off.resource, { url: "https://vet402.com/r", description: "vet402 purchase", mimeType: "application/json" });
  const echoed = mergePayload(payment, "https://vet402.com/r");
  assert.deepEqual(echoed.resource, rwa.resource);
  assert.deepEqual((echoed.extensions as Record<string, unknown>).bazaar, (rwa.extensions as Record<string, unknown>).bazaar);
});

// ---- 4: /.well-known/x402 ----

test("/.well-known/x402 answers 200 and lists paid/check and both RWA paid routes", async () => {
  const saved = process.env.RWA_USDG_LANE;
  process.env.RWA_USDG_LANE = "open";
  try {
  const res = WELL_KNOWN_GET(new Request("https://vet402.com/.well-known/x402") as import("next/server").NextRequest);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.version, 1);
  assert.ok(body.resources.includes("https://vet402.com/api/v1/paid/check"));
  assert.ok(body.resources.some((u: string) => u.includes("/api/v1/rwa/paid/base/facts/")));
  assert.ok(body.resources.some((u: string) => u.includes("/api/v1/rwa/paid/facts/")));
  for (const u of body.resources) assert.ok(u.startsWith("https://vet402.com/"));
  } finally {
    if (saved === undefined) delete process.env.RWA_USDG_LANE;
    else process.env.RWA_USDG_LANE = saved;
  }
});

// ---- 5: openapi ----

test("openapi documents paid/check as a paid operation (x402scan: x-payment-info + 402)", () => {
  const { load } = createRequire(import.meta.url)("js-yaml") as { load: (s: string) => unknown };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const spec = load(readFileSync("docs/openapi.yaml", "utf8")) as any;
  const op = spec.paths["/api/v1/paid/check"].get;
  assert.deepEqual(op["x-payment-info"].price, { mode: "fixed", currency: "USD", amount: "0.002" });
  // x402scan の読み取り（@agentcash/discovery）は、文字列の並びだと価格も支払い方式も落とす。どの有料の口もオブジェクトで書く。
  const priced: Record<string, unknown> = {};
  for (const [path, item] of Object.entries(spec.paths) as [string, Record<string, Record<string, unknown>>][]) {
    for (const [method, o] of Object.entries(item)) {
      const info = o?.["x-payment-info"] as { price: unknown; protocols: Record<string, unknown>[] } | undefined;
      if (!info) continue;
      priced[`${method} ${path}`] = info.price;
      assert.ok(info.protocols.length > 0 && info.protocols.every((p) => typeof p === "object" && p !== null && Object.keys(p).length === 1), path);
      assert.deepEqual(info.protocols[0], { x402: {} }, path);
    }
  }
  assert.deepEqual(priced, {
    "get /api/v1/paid/check": { mode: "fixed", currency: "USD", amount: "0.002" },
    "get /api/v1/paid/find": { mode: "fixed", currency: "USD", amount: "0.002" },
    "get /api/v1/rwa/paid/base/facts/{address}": { mode: "fixed", currency: "USD", amount: "0.01" },
    "post /api/v1/billing/pro/keyless": { mode: "fixed", currency: "USD", amount: "49" },
    "post /api/v1/billing/seller-plan": { mode: "dynamic", currency: "USD", min: "29", max: "299" },
  });
  assert.ok(op.responses["402"]);
  assert.deepEqual(op.security, []);
  const dexter = spec.paths["/api/v1/rwa/paid/facts/{address}"].get.description as string;
  assert.ok(dexter.includes("payment_lane_closed"));
});

// ---- 6: revenue meter ----

test("KPI: the owner wallet is read only with ledger matching; the anchor wallet is read in full", () => {
  assert.deepEqual(vet402BaseUsdcPayToAddresses(), [ANCHOR]);
  assert.deepEqual(vet402LedgerMatchedPayToAddresses(EMPTY_ENV), [OWNER]);
  assert.deepEqual(vet402LedgerMatchedPayToAddresses({ PAID_CHECK_BASE_PAYTO: OWNER.toLowerCase() } as unknown as NodeJS.ProcessEnv), [OWNER]);
});

test("KPI: counts only outside x402 settlements to the owner wallet; personal deposits and own-wallet payments are not revenue", () => {
  const OUTSIDE = "0x1111111111111111111111111111111111111111";
  const OWN_WALLET = "0x2222222222222222222222222222222222222222";
  const row = (txHash: string, from: string, to: string, value: string, ts = "1765180800") => ({
    txHash, blockNumber: "1", timeStamp: ts, from, to, value,
  });
  const raw = [
    row("0xa1", OUTSIDE, OWNER, "2000"), // paid/check settlement by an outside payer → counted
    row("0xa2", OUTSIDE, OWNER, "5000000"), // personal deposit, no ledger row → not counted at all
    row("0xa3", OWN_WALLET, OWNER, "2000"), // settlement flagged is_own_wallet → excluded
    row("0xa4", OUTSIDE, OWNER, "9999"), // ledger tx but amount differs → not counted
    row("0xb1", OUTSIDE, ANCHOR, "10000"), // anchor wallet: read in full as before
  ];
  const ledger = [
    { tx: "0xA1", amountAtomic: "2000", isOwnWallet: false },
    { tx: "0xa3", amountAtomic: "2000", isOwnWallet: true },
    { tx: "0xa4", amountAtomic: "2000", isOwnWallet: false },
  ];
  const matched = keepLedgerMatchedTransfers(raw, [OWNER], ledger);
  assert.deepEqual(matched.kept.map((r) => r.txHash), ["0xa1", "0xa3", "0xb1"]);
  assert.equal(matched.droppedUnmatched, 2);

  const agg = buildX402RevenueFromRaw("2025-12-08", "2025-12-09", raw, new Set(), "alchemy", null, ledger, EMPTY_ENV);
  assert.deepEqual(agg.ledgerMatchedPayToAddresses, [OWNER]);
  assert.deepEqual(agg.payToAddresses, [ANCHOR, OWNER]);
  assert.equal(agg.totals.transferCount, 3);
  assert.equal(agg.totals.includedTransferCount, 2);
  assert.equal(agg.totals.includedAmountUnits, "12000");
  const own = agg.transfers.find((t) => t.txHash === "0xa3")!;
  assert.equal(own.excluded, true);
  assert.equal(own.exclusionReason, "own_wallet_ledger");
});

test("KPI: with no ledger rows, nothing sent to the owner wallet counts", () => {
  const raw = [{ txHash: "0xc1", blockNumber: "1", timeStamp: "1765180800", from: "0x1111111111111111111111111111111111111111", to: OWNER, value: "2000" }];
  const agg = buildX402RevenueFromRaw("2025-12-08", "2025-12-09", raw, new Set(), "alchemy", null, [], EMPTY_ENV);
  assert.equal(agg.totals.transferCount, 0);
  assert.equal(agg.totals.includedAmountUnits, "0");
});

test("RWA Base settle writes the settlement row the meter matches", async () => {
  // route を動かし、200 を返した時に台帳の行があり、その行で売上の計器が同じ送金を数えることを見る（2026-12-23）。
  const store = createMemoryPaymentStore();
  const tx = `0x${"d1".repeat(32)}`;
  const account = freshAccount();
  const order: string[] = [];
  const finishSettled = store.finishSettled.bind(store);
  store.finishSettled = async (...args) => {
    order.push("recorded");
    return finishSettled(...args);
  };
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
  __resetFactsCacheForTest();
  await cachedFactsWith(RWA_DEMO, async () => ({ address: RWA_DEMO.toLowerCase(), chain_id: 4663, r1_status: "partial" }) as never);
  setRoutePaymentForTest({ store, resolver: null });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request) => {
    const path = new URL(String(url instanceof Request ? url.url : url)).pathname;
    if (path.endsWith("/verify")) return new Response(JSON.stringify({ isValid: true }));
    assert.ok(path.endsWith("/settle"), path);
    order.push("settled");
    return new Response(JSON.stringify({ success: true, transaction: tx, payer: account.address }));
  }) as typeof fetch;
  try {
    const header = b64json(await signBasePayment({ amount: "10000", payTo: OWNER, account }));
    const res = await RWA_BASE_GET(
      new NextRequest(`https://vet402.com/api/v1/rwa/paid/base/facts/${RWA_DEMO}`, { headers: { "PAYMENT-SIGNATURE": header } }),
      { params: Promise.resolve({ address: RWA_DEMO }) },
    );
    order.push("answered");
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(res.headers.get("X-Payment-Status"), "settled");
  } finally {
    globalThis.fetch = realFetch;
    setRoutePaymentForTest(null);
  }
  assert.deepEqual(order, ["settled", "recorded", "answered"]);
  const rows = [...store.ledger.values()];
  assert.equal(rows.length, 1);
  const row = rows[0]!;
  assert.deepEqual(
    [row.rail, row.route, row.payer?.toLowerCase(), row.tx, row.amountAtomic, row.network, row.isOwnWallet],
    ["x402", "rwa:paid:base", account.address.toLowerCase(), tx, "10000", "eip155:8453", false],
  );
  const onChain = { txHash: tx, blockNumber: "1", timeStamp: "1765180800", from: account.address, to: OWNER, value: "10000" };
  const agg = buildX402RevenueFromRaw("2025-12-08", "2025-12-09", [onChain], new Set(), "alchemy", null, rows, EMPTY_ENV);
  assert.equal(agg.totals.includedAmountUnits, "10000");
});

test("discovery resource.url drops the payer's query and fragment", () => {
  const a = paidCheckDiscovery("https://vet402.com/api/v1/paid/check?method=GET&url=https%3A%2F%2Fapi.exa.ai%2Fsearch%3Fref%3Danything");
  const b = paidCheckDiscovery("https://vet402.com/api/v1/paid/check?url=https%3A%2F%2Fother.example%2Fx#frag");
  assert.equal((a.resource as { url: string }).url, "https://vet402.com/api/v1/paid/check");
  assert.equal((b.resource as { url: string }).url, (a.resource as { url: string }).url);
});
