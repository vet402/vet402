// pay-browser: CORS on keyless paid routes and contract-wallet refusal wording.
// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/pay-browser.test.ts
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { b64json, type BasePaymentPayload } from "@/lib/x402/base-usdc";
import { signAuthorization } from "./helpers/pro-usdc-fakes";
import { PRO_USDC_PAY_TO } from "@/lib/billing/pro-usdc-plan";
import { mergePaidExposeHeaders, PAID_CORS_ALLOW_HEADERS } from "@/lib/api/paid-cors";
import { setPayerCodeReaderForTest } from "@/lib/x402/next-step";
import { PRIORITY_RETEST_PAUSED } from "@/lib/observatory/priority-retest";

const BASE_PAYTO = PRO_USDC_PAY_TO;
const SELLER = "https://api.example.org/x";

function corsSnapshot(res: Response) {
  return {
    origin: res.headers.get("access-control-allow-origin"),
    expose: res.headers.get("access-control-expose-headers") ?? "",
    allowHeaders: res.headers.get("access-control-allow-headers"),
    methods: res.headers.get("access-control-allow-methods"),
    credentials: res.headers.get("access-control-allow-credentials"),
    maxAge: res.headers.get("access-control-max-age"),
  };
}

function expectPaidCors(res: Response, opts: { mustExpose?: string[] } = {}) {
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(res.headers.get("access-control-allow-credentials"), null);
  const expose = res.headers.get("access-control-expose-headers") ?? "";
  for (const name of ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE", "X-Payment-Status", "retry-after", "vet402-signature"]) {
    assert.match(expose, new RegExp(name.replace(/-/g, "\\-"), "i"), expose);
  }
  for (const extra of opts.mustExpose ?? []) {
    assert.match(expose, new RegExp(extra.replace(/-/g, "\\-"), "i"), expose);
  }
}

let envSnapshot: Record<string, string | undefined> = {};

beforeEach(() => {
  envSnapshot = {
    PAID_CHECK_BASE_PAYTO: process.env.PAID_CHECK_BASE_PAYTO,
    PAID_CHECK_SOLANA_RECIPIENT: process.env.PAID_CHECK_SOLANA_RECIPIENT,
    MPP_SECRET_KEY: process.env.MPP_SECRET_KEY,
    CDP_API_KEY_ID: process.env.CDP_API_KEY_ID,
    CDP_API_KEY_SECRET: process.env.CDP_API_KEY_SECRET,
  };
  delete process.env.PAID_CHECK_SOLANA_RECIPIENT;
  delete process.env.MPP_SECRET_KEY;
  delete process.env.CDP_API_KEY_ID;
  delete process.env.CDP_API_KEY_SECRET;
  process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
  setPayerCodeReaderForTest(async () => undefined);
});

afterEach(() => {
  for (const [k, v] of Object.entries(envSnapshot)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  setPayerCodeReaderForTest(null);
});

test("applyPaidCors sets Access-Control-Allow-Origin on 429", async () => {
  const { applyPaidCors } = await import("@/lib/api/paid-cors");
  const out = applyPaidCors(new Response("{}", { status: 429, headers: { "Retry-After": "1" } }));
  assert.equal(out.headers.get("access-control-allow-origin"), "*");
});

test("mergePaidExposeHeaders keeps route-specific names and adds payment headers", () => {
  const merged = mergePaidExposeHeaders("WWW-Authenticate, X-Bazaar-Status");
  assert.match(merged, /WWW-Authenticate/);
  assert.match(merged, /X-Bazaar-Status/);
  assert.match(merged, /PAYMENT-REQUIRED/);
  assert.match(merged, /x-vet402-key/i);
});

test("OPTIONS paid/check is 204 and allows payment-signature", async () => {
  const { OPTIONS } = await import("@/app/api/v1/paid/check/route");
  const res = OPTIONS();
  assert.equal(res.status, 204);
  assert.equal(corsSnapshot(res).origin, "*");
  assert.match(corsSnapshot(res).allowHeaders ?? "", /payment-signature/i);
  assert.equal(corsSnapshot(res).methods, "GET, HEAD, OPTIONS");
  assert.equal(corsSnapshot(res).maxAge, "86400");
});

test("GET paid/check without payment carries paid CORS and exposes PAYMENT-REQUIRED", async () => {
  const { GET } = await import("@/app/api/v1/paid/check/route");
  const res = await GET(new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`));
  assert.equal(res.status, 402);
  expectPaidCors(res, { mustExpose: ["WWW-Authenticate", "X-Bazaar-Status"] });
  assert.ok(res.headers.get("PAYMENT-REQUIRED"));
});

test("POST paid/check 405 still carries Access-Control-Allow-Origin", async () => {
  const { POST } = await import("@/app/api/v1/paid/check/route");
  const res = POST();
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
});

test("contract wallet on paid/check core path returns contract_wallet_not_supported", async () => {
  setPayerCodeReaderForTest(async () => "0x6080604052");
  const { handlePaidCheck } = await import("@/lib/paid-check/handler");
  const other = privateKeyToAccount(generatePrivateKey());
  const until = Math.floor(Date.now() / 1000) + 120;
  const signed = await signAuthorization({
    nonce: `0x${"11".repeat(32)}`,
    validAfter: 0,
    validBefore: until,
    value: "2000",
  });
  const twin = await signAuthorization({
    nonce: `0x${"22".repeat(32)}`,
    validAfter: 0,
    validBefore: until,
    value: "2000",
    account: other,
  });
  const { paymentRequirements } = await import("@/lib/x402/base-usdc");
  const payment = structuredClone(signed.payload) as BasePaymentPayload;
  payment.accepted = paymentRequirements({ amount: "2000", payTo: PRO_USDC_PAY_TO });
  (payment.payload as { signature: string }).signature = (twin.payload.payload as { signature: string }).signature;
  const resourceUrl = `https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`;
  const res = await handlePaidCheck(
    new NextRequest(resourceUrl, { headers: { "payment-signature": b64json(payment) } }),
    { paymentStore: null },
  );
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.error, "contract_wallet_not_supported");
  assert.equal(body.charged, false);
});

test("contract wallet on paid/find payment core uses base-core default mismatchReason", async () => {
  setPayerCodeReaderForTest(async () => "0x6080604052");
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";
  const other = privateKeyToAccount(generatePrivateKey());
  const until = Math.floor(Date.now() / 1000) + 120;
  const signed = await signAuthorization({ nonce: `0x${"aa".repeat(32)}`, validAfter: 0, validBefore: until, value: "2000" });
  const twin = await signAuthorization({ nonce: `0x${"bb".repeat(32)}`, validAfter: 0, validBefore: until, value: "2000", account: other });
  const { paymentRequirements } = await import("@/lib/x402/base-usdc");
  const payment = structuredClone(signed.payload) as BasePaymentPayload;
  payment.accepted = paymentRequirements({ amount: "2000", payTo: PRO_USDC_PAY_TO });
  (payment.payload as { signature: string }).signature = (twin.payload.payload as { signature: string }).signature;
  const { handlePaidFind } = await import("@/lib/paid-find/handler");
  const { createMemoryPaymentStore } = await import("@/lib/payments/core/store-memory");
  const res = await handlePaidFind(
    new NextRequest("https://vet402.com/api/v1/paid/find?q=weather", {
      headers: { "payment-signature": b64json(payment) },
    }),
    {
      paymentStore: createMemoryPaymentStore(),
      handleFind: async () =>
        new Response(JSON.stringify({ alternatives: [] }), { status: 200, headers: { "content-type": "application/json" } }),
    },
  );
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.error, "contract_wallet_not_supported");
});

test("OPTIONS paid/find and GET 402 expose payment headers", async () => {
  const { OPTIONS, GET } = await import("@/app/api/v1/paid/find/route");
  const opt = OPTIONS();
  assert.equal(opt.status, 204);
  assert.equal(corsSnapshot(opt).origin, "*");
  const res = await GET(new NextRequest("https://vet402.com/api/v1/paid/find?q=weather"));
  assert.equal(res.status, 402);
  expectPaidCors(res, { mustExpose: ["X-Bazaar-Status"] });
});

test("OPTIONS /api/v1/check allows payment-signature without changing public-read methods", async () => {
  const { OPTIONS } = await import("@/app/api/v1/check/route");
  const res = await OPTIONS();
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(res.headers.get("access-control-allow-methods"), "GET, HEAD, OPTIONS");
  assert.match(res.headers.get("access-control-allow-headers") ?? "", new RegExp(PAID_CORS_ALLOW_HEADERS.split(",")[0].trim(), "i"));
});

test("事前確認は、公式の部品（古い版を含む）が支払いの再送に付ける見出しを全部許す", async () => {
  // @x402/fetch 2.33.0・@x402/axios 2.32.0 まで: PAYMENT-SIGNATURE と Access-Control-Expose-Headers を要求に付ける。
  const sent = ["payment-signature", "access-control-expose-headers", "content-type", "accept", "authorization"];
  const check = await import("@/app/api/v1/check/route");
  const paid = await import("@/app/api/v1/paid/check/route");
  for (const [name, res] of [["check", await check.OPTIONS()], ["paid/check", await paid.OPTIONS()]] as const) {
    const allowed = (res.headers.get("access-control-allow-headers") ?? "").toLowerCase().split(",").map((h) => h.trim());
    assert.deepEqual(sent.filter((h) => !allowed.includes(h)), [], name);
    // check の route は値を直接書く（無料の口は有料の部品を読まない）。ずれたらここで落ちる。
    assert.equal(res.headers.get("access-control-allow-headers"), PAID_CORS_ALLOW_HEADERS, name);
  }
});

test("billing/pro/usdc does not send Access-Control-Allow-Origin", async () => {
  const route = await import("@/app/api/v1/billing/pro/usdc/route");
  const opt = route.OPTIONS!();
  assert.equal(opt.status, 405);
  assert.equal(opt.headers.get("access-control-allow-origin"), null);
  const post = await route.POST(new NextRequest("https://vet402.com/api/v1/billing/pro/usdc", { method: "POST" }));
  assert.equal(post.headers.get("access-control-allow-origin"), null);
});

test("OPTIONS billing/pro/keyless is 204 POST", async () => {
  const { OPTIONS } = await import("@/app/api/v1/billing/pro/keyless/route");
  const res = OPTIONS();
  assert.equal(res.status, 204);
  assert.equal(corsSnapshot(res).methods, "POST, OPTIONS");
  assert.match(corsSnapshot(res).allowHeaders ?? "", /payment-signature/i);
});

test("priority-retest OPTIONS has no ACAO while paused", async () => {
  assert.equal(PRIORITY_RETEST_PAUSED, true);
  const { OPTIONS } = await import("@/app/api/v1/sellers/priority-retest/route");
  const res = OPTIONS();
  assert.equal(res.headers.get("access-control-allow-origin"), null);
});

test("openapi paid/check and paid/find mention contract_wallet_not_supported", async () => {
  const { readFileSync } = await import("node:fs");
  const yaml = readFileSync("docs/openapi.yaml", "utf8");
  const checkBlock = yaml.slice(yaml.indexOf("  /api/v1/paid/check:"), yaml.indexOf("  /api/v1/check:"));
  const findBlock = yaml.slice(yaml.indexOf("  /api/v1/paid/find:"), yaml.indexOf("  /api/v1/lookalike:"));
  assert.match(checkBlock, /contract_wallet_not_supported/);
  assert.match(findBlock, /contract_wallet_not_supported/);
});

test("docs x402-integration lists cross-origin paid routes", async () => {
  const { readFileSync } = await import("node:fs");
  const md = readFileSync("docs/x402-integration.md", "utf8");
  assert.match(md, /cross-origin browser requests/);
  assert.match(md, /\/api\/v1\/paid\/check/);
  assert.match(md, /\/api\/v1\/paid\/find/);
});

test("priority-retest GET and HEAD use paid CORS only while open", () => {
  const src = readFileSync("src/app/api/v1/sellers/priority-retest/route.ts", "utf8");
  const getFn = src.slice(src.indexOf("export async function GET"), src.indexOf("export const HEAD"));
  assert.match(getFn, /if \(PRIORITY_RETEST_PAUSED\) return handlePriorityRetestStatus\(request\);/);
  assert.match(getFn, /return withPaidCors\(request, \(\) => handlePriorityRetestStatus\(request\)\);/);
  assert.match(src, /export const HEAD = headFromGet\(GET\);/); // HEAD answers with GET's headers
  const postFn = src.slice(src.indexOf("export async function POST"), src.indexOf("export async function GET"));
  assert.match(postFn.slice(0, postFn.indexOf("withPaidCors")), /status: 503/);
});

test("OPTIONS does not touch rate limit, usage, db, or settlement", () => {
  const slice = (file: string, start: string, end: string) => {
    const src = readFileSync(file, "utf8");
    const i = src.indexOf(start);
    const j = src.indexOf(end, i + start.length);
    assert.ok(i >= 0 && j > i, `${file} ${start}`);
    return src.slice(i, j);
  };
  for (const fn of [
    slice("src/lib/api/paid-cors.ts", "export function paidCorsOptionsResponse", "export async function withPaidCors"),
    slice("src/app/api/v1/check/route.ts", "export async function OPTIONS", "const __disallowed"),
    slice("src/app/api/v1/sellers/priority-retest/route.ts", "export function OPTIONS", "const methodNotAllowed"),
  ]) {
    assert.doesNotMatch(fn, /publicRateLimit|recordPaidClientUsage|getDb|settlePayment|verifyPayment/);
  }
});
