// USDG 有料レーン開閉（2026-12-26）。組み合わせ表と refuseBeforeSettle。
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/rwa-usdg-lane-1226.test.ts
import { test, mock, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { GET as USDG_GET } from "../src/app/api/v1/rwa/paid/facts/[address]/route";
import { GET as BASE_GET } from "../src/app/api/v1/rwa/paid/base/facts/[address]/route";
import { x402WellKnownDocument } from "@/lib/x402/well-known";
import { __resetFactsCacheForTest, cachedFactsWith } from "../packages/rwa/cache";
import { RWA_USDG_LANE_CLOSED_DETAIL, rwaUsdgLanePayInsteadUrl } from "@/lib/rwa-usdg-lane";
import { withRwaUsdgLaneOpenAsync } from "./helpers/rwa-usdg-lane-env";
import { CDP_TEST_SECRET, signBasePayment, signUsdgPayment } from "./helpers/receive-payment-signers";
import { b64json as b64Base } from "@/lib/x402/base-usdc";
import { b64json } from "../packages/rwa/x402";

const ADDR = "0xE9B08727131E34010b34006c660D4c1B436EC25f";
const ctx = { params: Promise.resolve({ address: ADDR }) };
const ORIGIN = "http://localhost";
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

const callUsdg = (headers: Record<string, string> = {}, address = ADDR) =>
  USDG_GET(new NextRequest(`${ORIGIN}/api/v1/rwa/paid/facts/${address}`, { headers }), { params: Promise.resolve({ address }) });

function usdgFacilitator(verify: () => Response, settle: () => Response) {
  const calls: string[] = [];
  const all: string[] = [];
  const f = mock.method(globalThis, "fetch", async (url: string) => {
    const path = new URL(String(url)).pathname;
    all.push(String(url));
    if (path === "/") return json({ jsonrpc: "2.0", id: 0, error: { code: -32000, message: "no chain" } });
    calls.push(path);
    return path === "/verify" ? verify() : settle();
  });
  return { calls, all, restore: () => f.mock.restore() };
}

function baseFacilitator(verify: () => Response, settle: () => Response) {
  const f = mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof url === "string" ? url : url instanceof Request ? url.url : url.toString());
    if (!u.hostname.endsWith("cdp.coinbase.com")) return json({ jsonrpc: "2.0", id: 0, error: { code: -32000, message: "no chain" } });
    return u.pathname.endsWith("/verify") ? verify() : settle();
  });
  return { restore: () => f.mock.restore() };
}

let savedLane: string | undefined;
beforeEach(() => {
  __resetFactsCacheForTest();
  savedLane = process.env.RWA_USDG_LANE;
  delete process.env.RWA_USDG_LANE;
});
afterEach(() => {
  if (savedLane === undefined) delete process.env.RWA_USDG_LANE;
  else process.env.RWA_USDG_LANE = savedLane;
});

async function expectClosed(res: Response) {
  assert.equal(res.status, 503);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal(body.error, "payment_lane_closed");
  assert.equal(body.charged, false);
  assert.equal(body.pay_instead, rwaUsdgLanePayInsteadUrl(ORIGIN, ADDR));
  assert.equal(body.detail, RWA_USDG_LANE_CLOSED_DETAIL);
  assert.equal(res.headers.get("PAYMENT-REQUIRED"), null);
}

test("USDG closed: no payment header → 503 payment_lane_closed with Base pay_instead", async () => {
  const fx = usdgFacilitator(() => json({ isValid: true }), () => json({}));
  try {
    await expectClosed(await callUsdg());
    assert.deepEqual(fx.all, []); // neither the facilitator nor the chain
  } finally {
    fx.restore();
  }
  // The refusal comes before anything that builds the record.
  const src = readFileSync("src/app/api/v1/rwa/paid/facts/[address]/route.ts", "utf8");
  const closedAt = src.indexOf("if (!rwaUsdgLaneOpen())");
  const buildAt = src.indexOf("rwaResponders(", closedAt);
  assert.ok(closedAt > 0 && buildAt > closedAt);
  assert.match(src.slice(closedAt, buildAt), /return NextResponse\.json\(rwaUsdgLaneClosedBody/);
});

test("USDG closed: valid PAYMENT-SIGNATURE → same 503 and facilitator never called", async () => {
  const fx = usdgFacilitator(() => json({ isValid: true }), () => json({}));
  try {
    await expectClosed(await callUsdg({ "PAYMENT-SIGNATURE": b64json(await signUsdgPayment()) }));
    assert.deepEqual(fx.all, []); // neither the facilitator nor the chain
  } finally {
    fx.restore();
  }
});

test("USDG closed: broken PAYMENT-SIGNATURE → same 503 without facilitator", async () => {
  const fx = usdgFacilitator(() => json({ isValid: true }), () => json({}));
  try {
    await expectClosed(await callUsdg({ "PAYMENT-SIGNATURE": "not-valid-base64!!!" }));
    assert.deepEqual(fx.all, []); // neither the facilitator nor the chain
  } finally {
    fx.restore();
  }
});

test("USDG closed: invalid address still 400 with or without payment header", async () => {
  const noHeader = await callUsdg({}, "not-an-address");
  assert.equal(noHeader.status, 400);
  assert.equal((await noHeader.json()).error, "invalid_address");
  const withHeader = await callUsdg({ "PAYMENT-SIGNATURE": "x" }, "not-an-address");
  assert.equal(withHeader.status, 400);
  assert.equal((await withHeader.json()).error, "invalid_address");
});

test("USDG open: no header still 402 with PAYMENT-REQUIRED (unchanged)", async () => {
  await withRwaUsdgLaneOpenAsync(async () => {
    const res = await callUsdg();
    assert.equal(res.status, 402);
    assert.ok(res.headers.get("PAYMENT-REQUIRED"));
  });
});

test("USDG open: verify unknown reason → 402 charged false without detail", async () => {
  await withRwaUsdgLaneOpenAsync(async () => {
    await cachedFactsWith(ADDR, async () => ({ address: ADDR.toLowerCase(), chain_id: 4663 }) as never);
    const fx = usdgFacilitator(() => json({ isValid: false, invalidReason: "some_new_reason" }), () => json({}));
    try {
      const res = await callUsdg({ "PAYMENT-SIGNATURE": b64json(await signUsdgPayment()) });
      assert.equal(res.status, 402);
      const body = await res.json();
      assert.equal(body.error, "some_new_reason");
      assert.equal(body.charged, false);
      assert.equal(body.detail, undefined);
    } finally {
      fx.restore();
    }
  });
});

test("Base open: verify unknown reason → 402 charged false without detail", async () => {
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
  await cachedFactsWith(ADDR, async () => ({ address: ADDR.toLowerCase(), chain_id: 4663 }) as never);
  const fx = baseFacilitator(() => json({ isValid: false, invalidReason: "some_new_reason" }), () => json({}));
  try {
    const res = await BASE_GET(
      new NextRequest(`${ORIGIN}/api/v1/rwa/paid/base/facts/${ADDR}`, {
        headers: { "PAYMENT-SIGNATURE": b64Base(await signBasePayment({ amount: "10000" })) },
      }),
      ctx,
    );
    assert.equal(res.status, 402);
    const body = await res.json();
    assert.equal(body.charged, false);
    assert.equal(body.detail, undefined);
  } finally {
    fx.restore();
  }
});

test("either lane open: first 402 without header has no charged field on the body", async () => {
  await withRwaUsdgLaneOpenAsync(async () => {
    const usdg = await callUsdg();
    const ub = await usdg.json();
    assert.equal("charged" in ub, false);
  });
  const base = await BASE_GET(new NextRequest(`${ORIGIN}/api/v1/rwa/paid/base/facts/${ADDR}`), ctx);
  const bb = await base.json();
  assert.equal("charged" in bb, false);
});

test("well-known omits USDG paid facts URL while lane is closed", () => {
  delete process.env.RWA_USDG_LANE;
  const body = x402WellKnownDocument("https://vet402.com");
  assert.ok(body.resources.some((u) => u.includes("/api/v1/rwa/paid/base/facts/")));
  assert.ok(!body.resources.some((u) => u.includes("/api/v1/rwa/paid/facts/") && !u.includes("/base/")));
});

test("well-known lists USDG paid facts when RWA_USDG_LANE=open", () => {
  process.env.RWA_USDG_LANE = "open";
  const body = x402WellKnownDocument("https://vet402.com");
  assert.ok(body.resources.some((u) => /\/api\/v1\/rwa\/paid\/facts\//.test(u)));
});

test("openapi documents USDG lane closed (503) without client payment snippets", () => {
  const yaml = readFileSync("docs/openapi.yaml", "utf8");
  const section = yaml.slice(yaml.indexOf("  /api/v1/rwa/paid/facts/{address}:"), yaml.indexOf("  /api/v1/rwa/paid/base/facts/{address}:"));
  assert.match(section, /payment_lane_closed/);
  assert.match(section, /closed since 2026-12-26/);
  assert.doesNotMatch(section, /wrapFetchWithPaymentFromConfig/);
});

test("base-core: settle-phase payment402 answers are not passed through refuseBeforeSettle", () => {
  const src = readFileSync("src/lib/paid-check/base-core.ts", "utf8");
  const postSettle = src.slice(src.indexOf("async function chainDecision"), src.indexOf("async function claimAndSettle"));
  assert.ok(postSettle.length > 0);
  assert.doesNotMatch(postSettle, /refuseBeforeSettle/);
  const tail = src.slice(src.indexOf("async function claimAndSettle"));
  assert.ok(tail.startsWith("async function claimAndSettle"));
  assert.doesNotMatch(tail, /refuseBeforeSettle/);
});