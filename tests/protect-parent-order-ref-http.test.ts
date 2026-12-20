// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-parent-order-ref-http.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";
import { computeParentCommitment } from "@/lib/parent-order-ref/commitment";
import { signSubcontractBind } from "@/lib/parent-order-ref/sign";
import { __setDbForTests } from "@/lib/db/client";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
  __setDbForTests(null);
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

/** Any property read on the injected DB counts as a touch, and any call fails as an unreachable DB would. */
function makeDbSpy() {
  const spy = { touches: 0 };
  const fail = () => {
    throw new Error("db spy: unreachable");
  };
  const handler: ProxyHandler<object> = {
    get() {
      spy.touches += 1;
      return new Proxy(fail, handler);
    },
    apply() {
      spy.touches += 1;
      throw new Error("db spy: unreachable");
    },
  };
  return { spy, db: new Proxy(fail, handler) };
}

async function withUnreachableDatabaseUrl<T>(fn: () => Promise<T>): Promise<T> {
  const prev = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgres://probe:probe@127.0.0.1:1/unreachable";
  try {
    return await fn();
  } finally {
    if (prev === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prev;
  }
}

test("POST verify with the flag off answers 403 before the IP limit and never touches the DB", async () => {
  setEnv("PARENT_ORDER_REF_ENABLED", undefined);
  await withUnreachableDatabaseUrl(async () => {
    const { spy, db } = makeDbSpy();
    __setDbForTests(db);
    const { POST } = await import("@/app/api/v1/parent-order-ref/verify/route");
    const { NextRequest } = await import("next/server");
    const req = new NextRequest("http://localhost:3000/api/v1/parent-order-ref/verify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.11" },
      body: "{}",
    });
    const res = await POST(req);
    assert.equal(res.status, 403);
    const body = (await res.json()) as { error?: string };
    assert.equal(body.error, "parent_order_ref_disabled");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-ratelimit-limit"), null);
    assert.equal(spy.touches, 0);
  });
});

test("the DB spy above does see the IP limit when the flag is on (control for the flag-off case)", async () => {
  setEnv("PARENT_ORDER_REF_ENABLED", "true");
  await withUnreachableDatabaseUrl(async () => {
    const { spy, db } = makeDbSpy();
    __setDbForTests(db);
    const { POST } = await import("@/app/api/v1/parent-order-ref/verify/route");
    const { NextRequest } = await import("next/server");
    const req = new NextRequest("http://localhost:3000/api/v1/parent-order-ref/verify", {
      method: "POST",
      headers: { "content-type": "application/json", "x-real-ip": "203.0.113.12" },
      body: "{}",
    });
    const res = await POST(req);
    assert.notEqual(res.status, 403);
    assert.ok(spy.touches > 0);
  });
});

test("POST verify returns 200 when flag on and bind is valid", async () => {
  setEnv("PARENT_ORDER_REF_ENABLED", "true");
  const childHash = ("0x" + "aa".repeat(32)) as Hex;
  const parentPayHash = ("0x" + "bb".repeat(32)) as Hex;
  const parentChainHash = ("0x" + "cc".repeat(32)) as Hex;
  const salt = ("0x" + "dd".repeat(32)) as Hex;
  const account = privateKeyToAccount(generatePrivateKey());
  const parentCommitment = computeParentCommitment({
    parentPaymentInfoHash: parentPayHash,
    parentChainHash,
    salt,
  });
  const issuedAt = Math.floor(Date.now() / 1000);
  const signature = await signSubcontractBind(account, {
    chainId: 8453,
    childPaymentInfoHash: childHash,
    parentCommitment,
    issuedAt,
  });
  const { POST } = await import("@/app/api/v1/parent-order-ref/verify/route");
  const { NextRequest } = await import("next/server");
  const req = new NextRequest("http://localhost:3000/api/v1/parent-order-ref/verify", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": "198.51.100.12" },
    body: JSON.stringify({
      child_payment_info_hash: childHash,
      parent_order_ref: {
        type: "parent_order_ref.v1",
        parent_commitment: parentCommitment,
        subcontract_bind: {
          child_payment_info_hash: childHash,
          parent_commitment: parentCommitment,
          role: "subcontract",
          issued_at: issuedAt,
          signature,
        },
        subcontractor_agent: account.address,
      },
      chain_id: 8453,
      parent_reveal: {
        parent_payment_info_hash: parentPayHash,
        parent_chain_hash: parentChainHash,
        salt,
      },
      max_bind_age_seconds: 604_800,
    }),
  });
  const res = await POST(req);
  const body = (await res.json()) as { valid: boolean; reason_code: string };
  assert.equal(res.status, 200);
  assert.equal(body.valid, true);
  assert.equal(body.reason_code, "parent_order_ref_valid");
});