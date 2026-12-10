// POST /api/v1/billing/pro/usdc on payment core (no DATABASE_URL).
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { RWA_PAY_TO } from "../packages/rwa/addresses";
import { b64json } from "@/lib/x402/base-usdc";
import { handleProUsdc, type ProUsdcDeps } from "@/lib/billing/pro-usdc-handler";
import { PRO_USDC_PATH, PRO_USDC_PRICE_ATOMIC } from "@/lib/billing/pro-usdc-plan";
import {
  FakeBaseChain,
  MemoryProStore,
  facilitatorFor,
  headerFor,
  payer,
  signAuthorization,
} from "./helpers/pro-usdc-fakes";

const T0 = Date.parse("2026-12-10T00:00:00.000Z");
const ACCOUNT = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const OTHER = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const KEY = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

function req(headers: Record<string, string> = {}) {
  return new NextRequest(`https://vet402.com${PRO_USDC_PATH}`, { method: "POST", headers });
}

function auth(account: string): ProUsdcDeps["authenticate"] {
  return async () => ({ ok: true, ctx: { apiKeyId: KEY, ownerId: account, plan: "free" } }) as never;
}

function world() {
  const clock = { ms: T0 };
  const chain = new FakeBaseChain(() => Math.floor(clock.ms / 1000));
  const store = new MemoryProStore(async () => {}, () => clock.ms);
  store.addAccount(ACCOUNT);
  store.addAccount(OTHER);
  const settles: { key: string; request: number }[] = [];
  let n = 0;
  const deps = (account = ACCOUNT): ProUsdcDeps => ({
    authenticate: auth(account),
    nowMs: () => clock.ms,
    ...store.deps(chain),
    ...facilitatorFor(chain, { mode: "settled", calls: settles, request: n++ }),
    cdpConfigured: () => true,
  });
  return { clock, chain, store, deps, settles };
}

test("unsigned 402 offers Base USDC 49 at RWA payTo", async () => {
  const { deps } = world();
  const res = await handleProUsdc(req({ authorization: "Bearer k" }), deps());
  assert.equal(res.status, 402);
  const body = await res.json();
  const accept = body.accepts[0];
  assert.equal(accept.network, "eip155:8453");
  assert.equal(accept.amount, PRO_USDC_PRICE_ATOMIC);
  assert.equal(accept.payTo.toLowerCase(), RWA_PAY_TO.toLowerCase());
});

test("settled payment grants 30 days Pro", async () => {
  const { deps, store } = world();
  const signed = await signAuthorization({ nonce: `0x${"11".repeat(32)}`, validAfter: T0 / 1000 - 600, validBefore: T0 / 1000 + 600 });
  const res = await handleProUsdc(
    req({ authorization: "Bearer k", "PAYMENT-SIGNATURE": headerFor(signed) }),
    deps(),
  );
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  assert.equal(body.plan, "pro");
  assert.equal(body.extended, true);
  assert.ok(body.period_end);
  const acc = store.payment.accounts.get(ACCOUNT);
  assert.ok(acc?.proUntil && acc.proUntil > T0);
});

test("second account with same header gets 409 payment_already_used", async () => {
  const { deps } = world();
  const signed = await signAuthorization({ nonce: `0x${"22".repeat(32)}`, validAfter: T0 / 1000 - 600, validBefore: T0 / 1000 + 600 });
  const h = headerFor(signed);
  const first = await handleProUsdc(req({ authorization: "Bearer k", "PAYMENT-SIGNATURE": h }), deps(ACCOUNT));
  assert.equal(first.status, 200);
  const second = await handleProUsdc(req({ authorization: "Bearer k", "PAYMENT-SIGNATURE": h }), deps(OTHER));
  assert.equal(second.status, 409);
  const body = await second.json();
  assert.equal(body.error, "payment_already_used");
  assert.equal(body.charged, false);
});

test("schema missing returns 503 pro_usdc_not_ready", async () => {
  const { deps } = world();
  const bad: ProUsdcDeps = { ...deps(), schemaReady: async () => false };
  const res = await handleProUsdc(req({ authorization: "Bearer k" }), bad);
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, "pro_usdc_not_ready");
});