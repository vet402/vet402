// 2026-12-23 高3: HEAD は本文を返せないので、支払いのヘッダが付いていても読まず、課金しない。402 の条件だけ返す。
// facilitator は fetch の偽物。1 回でも呼ばれたら落とす。
// Run: env -u DATABASE_URL npx tsx --test tests/head-never-pays-1223.test.ts
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { headFromGet } from "@/lib/api/method-not-allowed";
import { b64json } from "@/lib/x402/base-usdc";
import { GET as BASE_GET, HEAD as BASE_HEAD } from "../src/app/api/v1/rwa/paid/base/facts/[address]/route";
import { GET as RH_GET, HEAD as RH_HEAD } from "../src/app/api/v1/rwa/paid/facts/[address]/route";
import { GET as TOKYO_GET, HEAD as TOKYO_HEAD } from "../src/app/api/tokyo/seller/route";
import { cachedFactsWith } from "../packages/rwa/cache";
import { CDP_TEST_SECRET, signBasePayment, signUsdgPayment } from "./helpers/receive-payment-signers";

const ADDR = "0xE9B08727131E34010b34006c660D4c1B436EC25f";
const TX = "0x" + "ab".repeat(32);
const ctx = { params: Promise.resolve({ address: ADDR }) };

process.env.CDP_API_KEY_ID = "test-key";
process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;

function payingFacilitator() {
  const calls: string[] = [];
  const f = mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    const path = new URL(typeof url === "string" ? url : url instanceof Request ? url.url : url.toString()).pathname;
    calls.push(path);
    return new Response(JSON.stringify({ isValid: true, success: true, transaction: TX }), { status: 200 });
  });
  return { calls, restore: () => f.mock.restore() };
}

const TOKYO_PAYMENT = {
  x402Version: 2,
  accepted: {
    scheme: "exact",
    network: "eip155:84532",
    amount: "10000",
    asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
    payTo: "0xC0f58Df8753A4C53fD98c17e46e9f4CE6B8E9fa6",
  },
  payload: { signature: "0x00", authorization: {} },
};

test("HEAD with a payment header on each paid GET route answers the unpaid 402 and never calls the facilitator", async () => {
  await cachedFactsWith(ADDR, async () => ({ address: ADDR.toLowerCase(), chain_id: 4663, r1_status: "partial" }) as never);
  const cases: { name: string; url: string; header: string; head: (r: NextRequest) => Promise<Response>; get: (r: NextRequest) => Promise<Response> }[] = [
    {
      name: "rwa base",
      url: `http://localhost/api/v1/rwa/paid/base/facts/${ADDR}`,
      header: b64json(await signBasePayment({ amount: "10000" })),
      head: (r) => BASE_HEAD(r, ctx),
      get: (r) => BASE_GET(r, ctx) as Promise<Response>,
    },
    {
      name: "rwa robinhood",
      url: `http://localhost/api/v1/rwa/paid/facts/${ADDR}`,
      header: b64json(await signUsdgPayment()),
      head: (r) => RH_HEAD(r, ctx),
      get: (r) => RH_GET(r, ctx) as Promise<Response>,
    },
    {
      name: "tokyo",
      url: "https://vet402.com/api/tokyo/seller",
      header: b64json(TOKYO_PAYMENT),
      head: (r) => TOKYO_HEAD(r),
      get: (r) => TOKYO_GET(r),
    },
  ];
  for (const c of cases) {
  const laneSaved = process.env.RWA_USDG_LANE;
  if (c.name === "rwa robinhood") process.env.RWA_USDG_LANE = "open";
    const fx = payingFacilitator();
    try {
      const paidHead = await c.head(new NextRequest(c.url, { method: "HEAD", headers: { "PAYMENT-SIGNATURE": c.header } }));
      assert.deepEqual(fx.calls, [], `${c.name}: HEAD must not reach the facilitator`);
      assert.equal(paidHead.status, 402, c.name);
      assert.ok(paidHead.headers.get("PAYMENT-REQUIRED"), `${c.name}: terms stay readable on HEAD`);
      assert.equal(paidHead.headers.get("X-Payment-Status"), null, c.name);
      const unpaid = await c.get(new NextRequest(c.url));
      assert.equal(paidHead.headers.get("PAYMENT-REQUIRED"), unpaid.headers.get("PAYMENT-REQUIRED"), `${c.name}: same terms as an unpaid GET`);
    } finally {
      fx.restore();
      if (c.name === "rwa robinhood") {
        if (laneSaved === undefined) delete process.env.RWA_USDG_LANE;
        else process.env.RWA_USDG_LANE = laneSaved;
      }
    }
  }
});

test("headFromGet hides every payment header from the GET handler and keeps the rest", async () => {
  const seen: Record<string, string | null>[] = [];
  const HEAD = headFromGet(async (request: NextRequest) => {
    seen.push({
      v2: request.headers.get("payment-signature"),
      v1: request.headers.get("x-payment"),
      auth: request.headers.get("authorization"),
      other: request.headers.get("x-kept"),
      url: request.nextUrl.pathname + request.nextUrl.search,
      method: request.method,
    });
    return NextResponse.json({ ok: true });
  });
  const url = "https://vet402.com/api/v1/x?q=1";
  await HEAD(new NextRequest(url, { method: "HEAD", headers: { "PAYMENT-SIGNATURE": "a", "X-PAYMENT": "b", Authorization: "Payment c", "x-kept": "k" } }));
  await HEAD(new NextRequest(url, { method: "HEAD", headers: { Authorization: "Bearer key", "x-kept": "k" } }));
  assert.deepEqual(seen, [
    { v2: null, v1: null, auth: null, other: "k", url: "/api/v1/x?q=1", method: "HEAD" },
    { v2: null, v1: null, auth: "Bearer key", other: "k", url: "/api/v1/x?q=1", method: "HEAD" },
  ]);
});

// Next は HEAD の無い route に GET をそのまま使う。/api で GET を出す route は headFromGet を通すか、支払いを読まない物だけにする。
function routes(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? routes(path) : name === "route.ts" ? [path] : [];
  });
}

test("no route that can read a payment is left on the HEAD that Next derives from GET", () => {
  const PAYS = /payment-signature|x-payment|handlePaid|handleKeylessCheckRoute|keylessDailyHttpGate|handleKeylessDailyOveragePayment|handleBasePaidCore/i;
  const paying: string[] = [];
  for (const file of routes(join(process.cwd(), "src/app"))) {
    const src = readFileSync(file, "utf8");
    if (!/export\s+(async\s+)?function\s+GET\b|export\s+const\s+GET\b/.test(src) || !PAYS.test(src)) continue;
    paying.push(file);
    assert.match(src, /export const HEAD = headFromGet\(/, `${file} takes payments on GET and must export HEAD through headFromGet`);
  }
  assert.ok(paying.length >= 8, `found only ${paying.length} paying GET routes`);
});
