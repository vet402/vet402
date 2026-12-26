// env -u DATABASE_URL npx tsx --test tests/bridge-limits-1226.test.ts
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { __setDbForTests } from "@/lib/db/client";
import { POST as anchorPost } from "@/app/api/v1/observatory/anchors/tx/route";
import { POST as eligibilityPost } from "@/app/api/v1/safe-pay/protect-eligibility/route";
import { GET as trustGet } from "@/app/api/v1/protect-bridge/trust/route";

const ENV = { ...process.env };
process.env.PROXY_HEADER_SOURCE = "vercel";
afterEach(() => {
  __setDbForTests(null);
  for (const k of ["DATABASE_URL", "ANCHOR_POST_SECRET", "PROTECT_VET402_API_KEY"]) {
    if (ENV[k] === undefined) delete process.env[k];
    else process.env[k] = ENV[k];
  }
});

/** 枠の置き場だけが落ちている DB。 */
function brokenStore(): void {
  process.env.DATABASE_URL = "postgres://unused";
  const boom = () => {
    throw new Error("store down");
  };
  __setDbForTests({ insert: boom, update: boom, select: boom, execute: boom } as never);
}

function req(path: string, ip: string, init: { method?: string; body?: string; auth?: string } = {}): NextRequest {
  return new NextRequest(`https://vet402.com${path}`, {
    method: init.method ?? "POST",
    headers: {
      "x-forwarded-for": ip,
      "x-real-ip": ip,
      "x-vercel-forwarded-for": ip,
      "content-type": "application/json",
      ...(init.auth ? { authorization: `Bearer ${init.auth}` } : {}),
    },
    ...(init.body === undefined ? {} : { body: init.body }),
  });
}

test("anchors/tx: 違う秘密は10回まで 403、11回目は 429。別の IP には響かない", async () => {
  process.env.ANCHOR_POST_SECRET = "right-secret-for-tests";
  const send = (ip: string) => anchorPost(req("/api/v1/observatory/anchors/tx", ip, { body: "{}", auth: "wrong" }));
  for (let i = 0; i < 10; i++) assert.equal((await send("203.0.113.10")).status, 403);
  const over = await send("203.0.113.10");
  assert.equal(over.status, 429);
  assert.deepEqual(await over.json(), { error: "rate_limited" });
  assert.ok(over.headers.get("Retry-After"));
  assert.equal((await send("203.0.113.11")).status, 403);
});

test("anchors/tx: 枠の置き場が読めない時は、秘密を比べずに 503", async () => {
  process.env.ANCHOR_POST_SECRET = "right-secret-for-tests";
  brokenStore();
  const res = await anchorPost(req("/api/v1/observatory/anchors/tx", "203.0.113.12", { body: "{}", auth: "wrong" }));
  assert.equal(res.status, 503);
});

test("protect-eligibility: 30回まで答え、31回目は 429", async () => {
  const send = () => eligibilityPost(req("/api/v1/safe-pay/protect-eligibility", "203.0.113.20", { body: "not json" }));
  for (let i = 0; i < 30; i++) assert.equal((await send()).status, 400);
  const over = await send();
  assert.equal(over.status, 429);
  assert.equal(((await over.json()) as { code: string }).code, "E_RATE_LIMITED");
  assert.ok(over.headers.get("Retry-After"));
});

test("protect-eligibility: 枠の置き場が読めない時は 503", async () => {
  brokenStore();
  const res = await eligibilityPost(req("/api/v1/safe-pay/protect-eligibility", "203.0.113.21", { body: "{}" }));
  assert.equal(res.status, 503);
  assert.equal(((await res.json()) as { code: string }).code, "E_UNAVAILABLE");
});

test("橋の trust: 枠の置き場が読めない時は 429 でなく 503", async () => {
  process.env.PROTECT_VET402_API_KEY = "bridge-key-for-tests-0123456789abcdef";
  brokenStore();
  const res = await trustGet(
    req("/api/v1/protect-bridge/trust?origin=seller.example", "203.0.113.30", { method: "GET", auth: process.env.PROTECT_VET402_API_KEY }),
  );
  assert.equal(res.status, 503);
  assert.equal(((await res.json()) as { code?: string; error?: { code?: string } }).code, "E_BRIDGE_UNAVAILABLE");
});
