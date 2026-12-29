// WO-2 end to end on a real database: the decision route itself, not only the gate.
// The CDP facilitator is mocked (no network). Guards the money path and the cap:
// 1,000 free then 402, check shares the same count (2026-12-14), nothing that a caller can set skips the cap,
// one settle per payment, HEAD never pays, MCP has no pay-to-skip.
// TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/vt_wo2
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("keyless daily e2e (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.DECISION_KEYLESS_READ = "1";
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "keyless-daily-e2e-pepper";
  const BASE_PAYTO = "0x1111111111111111111111111111111111111111";
  const CDP_TEST_SECRET = "gwrAzv+S9djcR8qZOUYBHU2R899xB4LyjHEnyHjtWxhGheBgssJP6A3GwOglg5js82tCuMVU9L6sKxgJ1I0RQw==";

  async function setup() {
    process.env.KEYLESS_DAILY_X402 = "1";
    process.env.PAID_CHECK_BASE_PAYTO = BASE_PAYTO;
    process.env.CDP_API_KEY_ID = "test-key-id";
    process.env.CDP_API_KEY_SECRET = CDP_TEST_SECRET;
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    for (const f of [
      "2026-11-16-keyless-callers-and-badge-fetches.sql",
      "2026-11-30-paid-check.sql",
      "2026-12-01-keyless-daily-usage.sql",
    ]) {
      await db.execute(sql.raw(readFileSync(join(process.cwd(), "scripts/sql", f), "utf8")));
    }
    await db.execute(sql`TRUNCATE keyless_daily_usage, x402_overage_payments, ip_rate_limits`);
    return { db, sql };
  }

  const verdict = async () =>
    new Response(JSON.stringify({ recommendation: "ALLOW", canonical_url: "https://example.com/x" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  function decisionReq(ip: string, headers: Record<string, string> = {}, method = "GET") {
    return new NextRequest("https://vet402.com/api/v1/decision?url=https://example.com/x", {
      method,
      headers: { "x-real-ip": ip, ...headers },
    });
  }

  async function burnFree(ip: string, n = 1000, pool: "check" | "mcp" = "check") {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { keylessDailyIpHash } = await import("@/lib/api/keyless-callers");
    const { utcDay } = await import("@/lib/api/keyless-week");
    const { keylessDailyRowId } = await import("@/lib/keyless-daily/usage");
    const hash = keylessDailyRowId((await keylessDailyIpHash(ip))!, pool);
    await getDb()!.execute(
      sql`INSERT INTO keyless_daily_usage (ip_hash, day, count) VALUES (${hash}, ${utcDay()}::date, ${n})
          ON CONFLICT (ip_hash, day) DO UPDATE SET count = ${n}`,
    );
  }

  test("decision: 1,000 answers, then 402 with Base accepts; check is capped by the same count", async () => {
    await setup();
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    const ip = "198.51.100.10";
    // 1,000 through the route would also hit the 60/min bucket, so the first 999 are counted directly.
    await burnFree(ip, 999);
    const last = await handleKeylessCheckRoute(decisionReq(ip), "rest:decision", verdict);
    assert.equal(last.status, 200, "the 1,000th call is free");
    const over = await handleKeylessCheckRoute(decisionReq(ip), "rest:decision", verdict);
    assert.equal(over.status, 402);
    const body = await over.json();
    assert.equal(body.accepts[0].amount, "2000");
    assert.equal(body.accepts[0].payTo.toLowerCase(), BASE_PAYTO);
    assert.equal(body.recommendation, undefined, "no answer in the 402");
    const check = await handleKeylessCheckRoute(decisionReq(ip), "rest:check", verdict);
    // 2026-12-14: /api/v1/check も同じ IP の同じ 1 日の枠（使い切った IP は check でも 402）。
    assert.equal(check.status, 402, "/api/v1/check shares the daily cap");
  });

  // 2026-12-08 監査 P1-1: 無効な鍵は黙って鍵なし扱いにせず 401（docs どおり）。答えも 402 も出さない。
  test("an unknown Bearer key on decision gets 401 invalid_api_key, never an answer or a 402", async () => {
    await setup();
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    for (const [ip, burned] of [["198.51.100.30", false], ["198.51.100.31", true]] as const) {
      if (burned) await burnFree(ip);
      const res = await handleKeylessCheckRoute(decisionReq(ip, { authorization: "Bearer not-a-real-key" }), "rest:decision", verdict);
      assert.equal(res.status, 401, `burned=${burned}`);
      const body = await res.json();
      assert.equal(body.error, "invalid_api_key");
      assert.equal(body.recommendation, undefined, "no answer in the 401");
      assert.equal(body.accepts, undefined, "no payment offer in the 401");
      assert.equal(res.headers.get("cache-control"), "private, no-store");
    }
    // No Authorization and MPP stay on the keyless path; /check stays keyless even with a bad key.
    const fresh = "198.51.100.32";
    assert.equal((await handleKeylessCheckRoute(decisionReq(fresh), "rest:decision", verdict)).status, 200);
    const mpp = await handleKeylessCheckRoute(decisionReq("198.51.100.33", { authorization: "Payment not-a-credential" }), "rest:decision", verdict);
    assert.notEqual(mpp.status, 401, "an MPP Authorization is not an API key");
    const check = await handleKeylessCheckRoute(decisionReq(fresh, { authorization: "Bearer not-a-real-key" }), "rest:check", verdict);
    assert.equal(check.status, 200, "/api/v1/check needs no key, so a bad one does not block it");
  });

  test("nothing a caller can set skips the cap: crawler UA, own-site Referer", async () => {
    await setup();
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    const cases: Record<string, string>[] = [
      { "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)" },
      { referer: "https://vet402.com/", "sec-fetch-site": "same-origin", "user-agent": "Mozilla/5.0" },
    ];
    let i = 0;
    for (const h of cases) {
      const ip = `198.51.100.${20 + i++}`;
      await burnFree(ip);
      const res = await handleKeylessCheckRoute(decisionReq(ip, h), "rest:decision", verdict);
      assert.equal(res.status, 402, `still capped with ${JSON.stringify(h)}`);
    }
  });

  test("a real API key is not capped", async () => {
    await setup();
    const { createApiKey } = await import("@/lib/db/api-keys");
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    const key = await createApiKey({ plan: "free", name: "wo2-e2e" });
    const ip = "198.51.100.40";
    await burnFree(ip);
    const res = await handleKeylessCheckRoute(decisionReq(ip, { authorization: `Bearer ${key.key}` }), "rest:decision", verdict);
    assert.equal(res.status, 200);
  });

  test("x402: a paid call gets the same body as a free one, settles once, one ledger row; the replay gets the answer it paid for", async () => {
    const { db, sql } = await setup();
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    const { b64json, paymentRequirements, USDC } = await import("@/lib/x402/base-usdc");
    const { privateKeyToAccount } = await import("viem/accounts");
    const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
    const now = BigInt(Math.floor(Date.now() / 1000));
    const req = paymentRequirements({ amount: "2000", payTo: BASE_PAYTO });
    const authz = {
      from: payer.address,
      to: BASE_PAYTO as `0x${string}`,
      value: "2000",
      validAfter: (now - 60n).toString(),
      validBefore: (now + 120n).toString(),
      nonce: `0x${randomBytes(32).toString("hex")}` as `0x${string}`, // 支払いの行は消せないので、毎回新しい nonce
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
    const header = b64json({ x402Version: 2, accepted: req, payload: { signature, authorization: authz } });
    let settles = 0;
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const f = mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
      const u = new URL(typeof url === "string" ? url : url instanceof Request ? url.url : url.toString());
      if (u.pathname.endsWith("/verify")) return new Response(JSON.stringify({ isValid: true, payer: payer.address }), { status: 200 });
      settles++;
      return settles === 1
        ? new Response(JSON.stringify({ success: true, transaction: tx, network: "eip155:8453", payer: payer.address }), { status: 200 })
        : new Response(JSON.stringify({ success: false, errorReason: "nonce_used" }), { status: 200 });
    });
    try {
      const ip = "198.51.100.50";
      await burnFree(ip);
      const free = await handleKeylessCheckRoute(decisionReq("198.51.100.51"), "rest:decision", verdict);
      const paid = await handleKeylessCheckRoute(decisionReq(ip, { "PAYMENT-SIGNATURE": header }), "rest:decision", verdict);
      assert.equal(paid.status, 200);
      assert.deepEqual(await paid.json(), await free.json(), "paying buys the call, not a different answer");
      const replay = await handleKeylessCheckRoute(decisionReq(ip, { "PAYMENT-SIGNATURE": header }), "rest:decision", verdict);
      // 2026-12-23 監査 高2: 払った後の同じ署名は、402 ではなく払った答えを返す。settle は 1 回のまま。
      assert.equal(replay.status, 200);
      assert.equal(replay.headers.get("X-Payment-Status"), "already_settled");
      assert.ok((await replay.json()).recommendation);
      assert.equal(settles, 1);
      const rows = (await db.execute(sql`SELECT route, tx FROM x402_overage_payments`)) as unknown as { rows?: unknown[] } | unknown[];
      const list = Array.isArray(rows) ? rows : (rows.rows ?? []);
      assert.equal(list.length, 1);
      assert.equal((list[0] as { route: string }).route, "overage:decision");

      // The deadline clock starts at the route: an answer that ends 13 s after the
      // route started means no settle (30 s route, 12 s deadline).
      const slowIp = "198.51.100.52";
      await burnFree(slowIp);
      // 払い終えた署名は時計に関わらず答えを返すので、まだ払っていない署名で確かめる。
      const { signBasePayment } = await import("./helpers/receive-payment-signers");
      const unpaid = b64json(await signBasePayment({ amount: "2000", payTo: BASE_PAYTO }));
      const realNow = Date.now;
      const settlesBefore = settles;
      const slow = await handleKeylessCheckRoute(
        decisionReq(slowIp, { "PAYMENT-SIGNATURE": unpaid }),
        "rest:decision",
        async () => {
          const t = realNow();
          Date.now = () => t + 13_000;
          return verdict();
        },
      ).finally(() => {
        Date.now = realNow;
      });
      const slowBody = await slow.clone().json();
      assert.equal(slow.status, 503, String(slowBody.error));
      assert.equal((await slow.json()).charged, false);
      assert.equal(settles, settlesBefore, "no settle past the deadline");

      // HEAD with the same header never reaches the facilitator.
      const before = f.mock.callCount();
      await handleKeylessCheckRoute(decisionReq(ip, { "PAYMENT-SIGNATURE": header }, "HEAD"), "rest:decision", verdict);
      assert.equal(f.mock.callCount(), before, "HEAD does not verify or settle");
    } finally {
      f.mock.restore();
    }
  });

  test("x402 overage: not_in_catalog through decision route — no settle, charged false", async () => {
    await setup();
    const { handleKeylessCheckRoute } = await import("@/lib/api/keyless-check-route");
    const { b64json, paymentRequirements, USDC } = await import("@/lib/x402/base-usdc");
    const { privateKeyToAccount } = await import("viem/accounts");
    const payer = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
    const now = BigInt(Math.floor(Date.now() / 1000));
    const req = paymentRequirements({ amount: "2000", payTo: BASE_PAYTO });
    const authz = {
      from: payer.address,
      to: BASE_PAYTO as `0x${string}`,
      value: "2000",
      validAfter: (now - 60n).toString(),
      validBefore: (now + 120n).toString(),
      nonce: `0x${"44".repeat(32)}` as `0x${string}`,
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
    const header = b64json({ x402Version: 2, accepted: req, payload: { signature, authorization: authz } });
    const noRecordVerdict = async () =>
      new Response(JSON.stringify({ not_in_catalog: true, recommendation: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    let settles = 0;
    const f = mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
      const u = new URL(typeof url === "string" ? url : url instanceof Request ? url.url : url.toString());
      if (u.pathname.endsWith("/verify")) return new Response(JSON.stringify({ isValid: true, payer: payer.address }), { status: 200 });
      settles++;
      return new Response(JSON.stringify({ success: true, transaction: "0x" + "ab".repeat(32) }), { status: 200 });
    });
    try {
      const ip = "198.51.100.55";
      await burnFree(ip);
      const res = await handleKeylessCheckRoute(
        decisionReq(ip, { "PAYMENT-SIGNATURE": header }),
        "rest:decision",
        noRecordVerdict,
      );
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.not_in_catalog, true);
      assert.equal(body.charged, false);
      assert.equal(settles, 0, "not_in_catalog must not settle");
    } finally {
      f.mock.restore();
    }
  });

  test("MCP: a payment header does not skip the cap", async () => {
    await setup();
    const { keylessDailyMcpGate } = await import("@/lib/keyless-daily/gate");
    const { TOOL_NAMES } = await import("@/lib/mcp/tools");
    const ip = "198.51.100.60";
    await burnFree(ip, 100, "mcp");
    const req = new Request("https://vet402.com/api/mcp", {
      method: "POST",
      headers: { "x-real-ip": ip, "PAYMENT-SIGNATURE": "anything" },
    });
    const blocked = await keylessDailyMcpGate(req, TOOL_NAMES.checkEndpoint);
    assert.ok(blocked?.isError, "still capped");
    const check = await keylessDailyMcpGate(req, TOOL_NAMES.checkSeller);
    assert.equal(check, null, "check_x402_seller is never capped");
  });
}
