import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import { checkIpRateLimitedNextStep } from "@/lib/api/next-step";
import { RESOLVE_KEYLESS_LIMIT, keylessResolvePerMinute } from "@/lib/api/keyless-limits";
import { handleKeylessCheckRoute } from "@/lib/api/keyless-check-route";
import { PAID_CHECK_DEFAULT_PRICE_ATOMIC, paidCheckApiBaseUrl, paidCheckPriceAtomic } from "@/lib/paid-check/config";
import { handlePaidCheck } from "@/lib/paid-check/handler";
import { SITE_URL } from "@/lib/site-url";

function withGenericClientIp<T>(fn: () => Promise<T>): Promise<T> {
  const prev = process.env.PROXY_HEADER_SOURCE;
  process.env.PROXY_HEADER_SOURCE = "generic";
  return fn().finally(() => {
    if (prev === undefined) delete process.env.PROXY_HEADER_SOURCE;
    else process.env.PROXY_HEADER_SOURCE = prev;
  });
}

const SELLER = "https://api.example.com/x402";
const checkUrl = (ip: string, key?: string) => {
  const headers: Record<string, string> = { "x-forwarded-for": ip };
  if (key) headers.authorization = `Bearer ${key}`;
  return new NextRequest(`https://vet402.com/api/v1/check?url=${encodeURIComponent(SELLER)}`, { headers });
};

test("checkIpRateLimitedNextStep pulls paid/check URL and price from config constants", () => {
  const step = checkIpRateLimitedNextStep(keylessResolvePerMinute());
  assert.equal(step.paid_check_url, paidCheckApiBaseUrl());
  assert.equal(step.paid_check_price_usdc, "0.0020");
  assert.equal(step.paid_check_network, "Base");
  assert.equal(paidCheckPriceAtomic(), PAID_CHECK_DEFAULT_PRICE_ATOMIC);
  assert.ok(step.message.includes(`${keylessResolvePerMinute()} a minute per IP`));
  assert.doesNotMatch(step.message, /[—–;]/);
});

test("keyless GET /check over the resolve IP cap returns rate_limited with paid/check next step", async () => {
  await withGenericClientIp(async () => {
    const ip = "198.51.100.88";
    const verdict = async () => new Response(JSON.stringify({ recommendation: "ALLOW" }), { status: 200 });
    for (let i = 0; i < RESOLVE_KEYLESS_LIMIT; i++) {
      const res = await handleKeylessCheckRoute(checkUrl(ip), "rest:check", verdict);
      assert.equal(res.status, 200, `call ${i + 1}`);
    }
    const over = await handleKeylessCheckRoute(checkUrl(ip), "rest:check", verdict);
    assert.equal(over.status, 429);
    assert.ok(over.headers.get("Retry-After"), "Retry-After preserved");
    const body = await over.json();
    assert.equal(body.error, "rate_limited");
    assert.equal(body.paid_check_url, `${SITE_URL}/api/v1/paid/check`);
    assert.equal(body.paid_check_price_usdc, "0.0020");
    assert.deepEqual(Object.keys(body).sort(), [
      "error",
      "message",
      "paid_check_network",
      "paid_check_price_usdc",
      "paid_check_url",
      "summary",
    ]);
  });
});

test("keyed GET /check still gets the same IP cap next step", async () => {
  await withGenericClientIp(async () => {
    const ip = "198.51.100.89";
    const verdict = async () => new Response(JSON.stringify({ recommendation: "ALLOW" }), { status: 200 });
    const key = "vk_test_key_does_not_change_ip_cap";
    for (let i = 0; i < RESOLVE_KEYLESS_LIMIT; i++) {
      await handleKeylessCheckRoute(checkUrl(ip, key), "rest:check", verdict);
    }
    const over = await handleKeylessCheckRoute(checkUrl(ip, key), "rest:check", verdict);
    assert.equal(over.status, 429);
    const body = await over.json();
    assert.equal(body.error, "rate_limited");
    assert.equal(body.paid_check_url, paidCheckApiBaseUrl());
  });
});

test("paid/check 429 stays bare rate_limited (no paid/check self-reference)", async () => {
  const prev = process.env.PAID_CHECK_BASE_PAYTO;
  process.env.PAID_CHECK_BASE_PAYTO = "0x1111111111111111111111111111111111111111";
  try {
    const ip = "198.51.100.90";
    const mk = () =>
      new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(SELLER)}`, {
        headers: { "x-forwarded-for": ip },
      });
    for (let i = 0; i < 60; i++) {
      const res = await handlePaidCheck(mk());
      assert.equal(res.status, 402, `call ${i + 1}`);
    }
    const over = await handlePaidCheck(mk());
    assert.equal(over.status, 429);
    assert.deepEqual(await over.json(), { error: "rate_limited" });
  } finally {
    if (prev === undefined) delete process.env.PAID_CHECK_BASE_PAYTO;
    else process.env.PAID_CHECK_BASE_PAYTO = prev;
  }
});