// Route entry passes startedAtMs into overage payment. Advancing Date.now() during
// publicRateLimit (after the route captured startedAtMs) must block settle (503, charged:false).
// Run: env -u DATABASE_URL -u POSTGRES_URL npx tsx --test tests/keyless-daily-route-clock.test.ts
import { test, mock, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET as getResourceDecision } from "@/app/api/v1/resources/[resourceId]/decision/route";
import { __setDbForTests } from "@/lib/db/client";
import { ipRateLimits } from "@/lib/db/schema";
import { decisionCache } from "@/lib/decision/cache";
import { setMcpDepsForTest } from "@/lib/mcp/deps";
import type { McpDeps } from "@/lib/mcp/tools";
import { b64json, paymentRequirements, USDC } from "@/lib/x402/base-usdc";
import { privateKeyToAccount } from "viem/accounts";

const BASE_PAYTO = "0x1111111111111111111111111111111111111111";
const CDP_TEST_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";
const CHECK_URL = "https://api.example.org/x402-paid";
const RID = "a".repeat(64);
const OBS_ID = "11111111-2222-4333-8444-555555555555";
const DEV_KEY = "dev_local_test_key";
const SEEDED_RESULT = {
  recommendation: "ALLOW",
  reason_codes: [],
  facts: { l0: { status: "up" } },
  evidence: [{ source: "vet402", kind: "l0_probe" }],
  rules_version: "test",
};

const savedEnv: Record<string, string | undefined> = {};
let realNow = Date.now;

function chain(rows: unknown[]): unknown {
  const proxy: unknown = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === "then") return (resolve: (v: unknown[]) => void) => resolve(rows);
      return () => proxy;
    },
    apply() {
      return proxy;
    },
  });
  return proxy;
}

type Bucket = { count: number; resetAt: Date };

function fakeDb() {
  const buckets = new Map<string, Bucket>();
  return {
    execute: async (q: { queryChunks?: unknown[] }) => {
      const text = JSON.stringify(q.queryChunks ?? q);
      if (text.includes("to_regclass('public.payment_authorizations')")) return { rows: [{ ready: true }] };
      if (text.includes("ip_rate_limits") && text.includes("GREATEST")) {
        const key = /"(decision:[^"]+|resolve:[^"]+)"/.exec(text)?.[1];
        const cur = key ? buckets.get(key) : undefined;
        if (cur && cur.resetAt.getTime() > Date.now() && cur.count > 0) cur.count -= 1;
        return { rows: [] };
      }
      if (text.includes("x402_endpoints") && text.includes(RID)) {
        return {
          rows: [
            {
              observatory_id: OBS_ID,
              endpoint_hash: "c".repeat(64),
              resource_id: RID,
              canonical_url: "https://example.com/x402/thing",
              method: "GET",
              payee_id: null,
              status: "active",
              first_seen: null,
              last_seen: null,
            },
          ],
        };
      }
      return { rows: [] };
    },
    select: () => chain([]),
    update: () => chain([]),
    insert: (table: unknown) => ({
      values: (v: { bucketKey: string; count: number; resetAt: Date }) => ({
        onConflictDoUpdate: () => ({
          returning: async () => {
            assert.equal(table, ipRateLimits);
            const now = Date.now();
            const cur = buckets.get(v.bucketKey);
            const next: Bucket =
              !cur || cur.resetAt.getTime() <= now ? { count: 1, resetAt: v.resetAt } : { count: cur.count + 1, resetAt: cur.resetAt };
            buckets.set(v.bucketKey, next);
            // Simulate 13 s elapsed between route start and the overage step (inside publicRateLimit).
            const t = realNow();
            Date.now = () => t + 13_000;
            return [{ bucketKey: v.bucketKey, count: next.count, resetAt: next.resetAt }];
          },
        }),
      }),
    }),
  };
}

function fakeDeps(): McpDeps {
  return {
    now: () => new Date("2026-11-16T00:00:00.000Z"),
    resolve: (async () => ({
      resource: {
        observatory_id: OBS_ID,
        canonical_url: CHECK_URL,
        method: "GET",
      },
      endpoints: [],
    })) as unknown as McpDeps["resolve"],
    decide: (async () => ({
      recommendation: "ALLOW",
      reason_codes: [],
      reasons: [],
      facts: { l1: { n_attempts: 1, n_delivered: 1 } },
      scoredAt: "2026-11-16T00:00:00.000Z",
      freshness: { l0: null, l1: null, l2: null },
      spending_halted: false,
      evidence_age: null,
    })) as unknown as McpDeps["decide"],
    l1Purchases: async () => [],
    sellerPage: {} as McpDeps["sellerPage"],
    hostExtras: async () => ({}) as never,
  } as unknown as McpDeps;
}

async function x402Header(payTo = BASE_PAYTO) {
  const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
  const now = BigInt(Math.floor(Date.now() / 1000));
  const req = paymentRequirements({ amount: "2000", payTo });
  const authz = {
    from: payer.address,
    to: payTo as `0x${string}`,
    value: "2000",
    validAfter: (now - 60n).toString(),
    validBefore: (now + 120n).toString(),
    nonce: `0x${"55".repeat(32)}` as `0x${string}`,
  };
  const signature = await payer.signTypedData({
    domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: USDC as `0x${string}` },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: { ...authz, value: 2000n, validAfter: BigInt(authz.validAfter), validBefore: BigInt(authz.validBefore) },
  });
  return {
    header: b64json({ x402Version: 2, accepted: req, payload: { signature, authorization: authz } }),
    payer: payer.address,
  };
}

function installFetch(settles: { count: number }, payer: string) {
  return mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    const href =
      typeof input === "string" ? input : input instanceof URL ? input.href : input instanceof Request ? input.url : String(input);
    const u = new URL(href, "https://vet402.com");
    if (u.pathname.endsWith("/verify")) return new Response(JSON.stringify({ isValid: true, payer }), { status: 200 });
    settles.count++;
    return new Response(JSON.stringify({ success: true, transaction: "0x" + "ee".repeat(32) }), { status: 200 });
  });
}

beforeEach(() => {
  realNow = Date.now;
  for (const k of ["PROXY_HEADER_SOURCE", "DEV_API_KEY", "DECISION_KEYLESS_READ", "KEYLESS_DAILY_X402", "PAID_CHECK_BASE_PAYTO", "CDP_API_KEY_ID", "CDP_API_KEY_SECRET"]) {
    savedEnv[k] = process.env[k];
  }
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.DEV_API_KEY = DEV_KEY;
  process.env.DECISION_KEYLESS_READ = "1";
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
  process.env.CDP_API_KEY_ID = "test-key-id";
  process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
  __setDbForTests(fakeDb() as never);
  setMcpDepsForTest(fakeDeps());
  decisionCache.clear();
  decisionCache.set(`${OBS_ID}|payer|-|0|0|noscore|0`, { result: SEEDED_RESULT, expiresAt: Date.now() + 60_000 });
});

afterEach(() => {
  Date.now = realNow;
  setMcpDepsForTest(null);
  __setDbForTests(null);
  decisionCache.clear();
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

test("GET /api/v1/decision wiring (handleKeylessCheckRoute): startedAtMs blocks settle when rate limit finishes late", async () => {
  const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
  const { header, payer } = await x402Header();
  const settles = { count: 0 };
  const f = installFetch(settles, payer);
  const verdict = async () =>
    new Response(JSON.stringify({ recommendation: "ALLOW", canonical_url: CHECK_URL }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  try {
    const res = await handleKeylessCheckRoute(
      new NextRequest(`https://vet402.com/api/v1/decision?url=${encodeURIComponent(CHECK_URL)}`, {
        headers: { "x-forwarded-for": "198.51.100.81", "PAYMENT-SIGNATURE": header },
      }),
      "rest:decision",
      verdict,
    );
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error, "too_slow_retry");
    assert.equal(body.charged, false);
    assert.equal(settles.count, 0, "settle must not run when the route clock expired before overage");
  } finally {
    f.mock.restore();
  }
});

test("GET /api/v1/resources/{id}/decision: startedAtMs from route entry blocks settle when rate limit finishes late", async () => {
  const { header, payer } = await x402Header();
  const settles = { count: 0 };
  const f = installFetch(settles, payer);
  try {
    const res = await getResourceDecision(
      new NextRequest(`http://localhost/api/v1/resources/${RID}/decision?role=payer`, {
        headers: { "x-forwarded-for": "198.51.100.82", "PAYMENT-SIGNATURE": header },
      }),
      { params: Promise.resolve({ resourceId: RID }) },
    );
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error, "too_slow_retry");
    assert.equal(body.charged, false);
    assert.equal(settles.count, 0);
  } finally {
    f.mock.restore();
  }
});