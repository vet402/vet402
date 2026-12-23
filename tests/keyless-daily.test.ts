// WO-2: keyless daily cap + x402 overage (flag KEYLESS_DAILY_X402).
// Run: env -u DATABASE_URL -u POSTGRES_URL npx tsx --test tests/keyless-daily.test.ts
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { handleKeylessCheckRoute } from "@/lib/api/keyless-check-route";
import { TOOL_NAMES } from "@/lib/mcp/tools";
import { keylessDailyHttpGate } from "@/lib/keyless-daily/gate";
import { keylessDailyEnabled } from "@/lib/keyless-daily/config";
import { isKeylessDailyCountableMcpTool } from "@/lib/keyless-daily/gate";

const ENV_SNAP = [
  "KEYLESS_DAILY_X402",
  "X402_OVERAGE_PRICE_ATOMIC",
  "PAID_CHECK_BASE_PAYTO",
  "PAID_CHECK_SOLANA_RECIPIENT",
  "MPP_SECRET_KEY",
  "SOLANA_RPC_URL",
];

let snap: Record<string, string | undefined>;

beforeEach(() => {
  snap = {};
  for (const k of ENV_SNAP) snap[k] = process.env[k];
  delete process.env.DATABASE_URL;
  delete process.env.KEYLESS_DAILY_X402;
  delete process.env.X402_OVERAGE_PRICE_ATOMIC;
  delete process.env.PAID_CHECK_BASE_PAYTO;
  delete process.env.PAID_CHECK_SOLANA_RECIPIENT;
  delete process.env.MPP_SECRET_KEY;
  process.env.PROXY_HEADER_SOURCE = "generic";
  process.env.DECISION_KEYLESS_READ = "1";
});

afterEach(() => {
  for (const [k, v] of Object.entries(snap)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

const verdict = async () =>
  new Response(JSON.stringify({ recommendation: "ALLOW" }), { status: 200, headers: { "content-type": "application/json" } });

test("flag OFF: gate is inactive", () => {
  assert.equal(keylessDailyEnabled(), false);
  assert.equal(process.env.KEYLESS_DAILY_X402, undefined);
});

test("rest:check path does not go through daily gate (flag ON, no DB)", async () => {
  process.env.KEYLESS_DAILY_X402 = "1";
  const ip = "203.0.113.50";
  const req = new NextRequest("https://vet402.com/api/v1/check?url=https://example.com/x", {
    headers: { "x-real-ip": ip },
  });
  const res = await handleKeylessCheckRoute(req, "rest:check", async () => verdict());
  assert.equal(res.status, 200);
});

test("MCP countable tools exclude check_x402_seller", () => {
  assert.equal(isKeylessDailyCountableMcpTool(TOOL_NAMES.checkSeller), false);
  assert.equal(isKeylessDailyCountableMcpTool(TOOL_NAMES.checkEndpoint), true);
});

test("flag ON without rails: HTTP gate returns 429 with limit body", async () => {
  process.env.KEYLESS_DAILY_X402 = "1";
  const { __setDbForTests } = await import("@/lib/db/client");
  const usageRows: { ip_hash: string; day: string; count: number }[] = [];
  __setDbForTests({
    execute: async (q: unknown) => {
      const text = JSON.stringify(q);
      if (text.includes("keyless_week_salts")) {
        return { rows: [{ salt: "a".repeat(64) }] };
      }
      if (text.includes("keyless_daily_usage") && text.includes("INSERT")) {
        usageRows.push({ ip_hash: "x", day: "2026-11-29", count: 100 });
        return { rows: [] };
      }
      return { rows: [] };
    },
  } as never);
  const req = new NextRequest("https://vet402.com/api/v1/decision?url=https://example.com/x", {
    headers: { "x-real-ip": "203.0.113.77" },
  });
  const res = await keylessDailyHttpGate(req, {}, "overage:decision", verdict);
  assert.ok(res);
  assert.equal(res!.status, 429);
  const body = await res!.json();
  assert.equal(body.error, "keyless_daily_limit");
  assert.equal(body.limit, 100);
  assert.ok(body.get_key_url);
  __setDbForTests(null);
});

test("402 body uses X402_OVERAGE_PRICE_ATOMIC", async () => {
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.X402_OVERAGE_PRICE_ATOMIC = "3000";
  process.env.PAID_CHECK_BASE_PAYTO = "0x1111111111111111111111111111111111111111";
  const { __setDbForTests } = await import("@/lib/db/client");
  __setDbForTests({
    execute: async (q: unknown) => {
      const text = JSON.stringify(q);
      if (text.includes("keyless_week_salts")) return { rows: [{ salt: "b".repeat(64) }] };
      if (text.includes("keyless_daily_usage")) return { rows: [] };
      return { rows: [] };
    },
  } as never);
  const req = new NextRequest("https://vet402.com/api/v1/decision?url=https://example.com/x", {
    headers: { "x-real-ip": "203.0.113.88" },
  });
  const res = await keylessDailyHttpGate(req, {}, "overage:decision", verdict);
  assert.ok(res);
  assert.equal(res!.status, 402);
  const body = await res!.json();
  assert.equal(body.accepts[0].amount, "3000");
  __setDbForTests(null);
});

test("MCP 101st countable tool: HTTP 200, isError, limit fields", async () => {
  process.env.KEYLESS_DAILY_X402 = "1";
  const { __setDbForTests } = await import("@/lib/db/client");
  __setDbForTests({
    execute: async (q: unknown) => {
      const text = JSON.stringify(q);
      if (text.includes("keyless_week_salts")) return { rows: [{ salt: "c".repeat(64) }] };
      if (text.includes("keyless_daily_usage") && text.includes("INSERT")) return { rows: [] };
      return { rows: [] };
    },
    select: () => ({
      from: () => ({
        where: () => ({ then: (r: (v: unknown[]) => void) => r([]) }),
      }),
    }),
    insert: () => ({ values: () => ({ onConflictDoUpdate: () => ({ returning: async () => [] }) }) }),
  } as never);
  const { POST } = await import("@/app/api/mcp/route");
  const call = {
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: TOOL_NAMES.checkEndpoint, arguments: { host: "example.com" } },
  };
  const req = new NextRequest("http://localhost/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      "x-real-ip": "203.0.113.199",
    },
    body: JSON.stringify(call),
  });
  const res = await POST(req);
  assert.equal(res.status, 200);
  const json = (await res.json()) as { result?: { isError?: boolean; content?: { text: string }[] } };
  assert.equal(json.result?.isError, true);
  const payload = JSON.parse(json.result!.content![0]!.text);
  assert.equal(payload.error, "keyless_daily_limit");
  assert.ok(payload.get_key_url);
  __setDbForTests(null);
});
test("overage MPP: one signature in two requests is one ledger row, and both get the answer; a failed answer leaves it unused", async () => {
  const { createHmac } = await import("node:crypto");
  const { handleKeylessDailyOveragePayment } = await import("@/lib/keyless-daily/overage-payment");
  const { SOLANA_USDC_MINT } = await import("@/lib/observatory/sol402-payer");
  const SOL_RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
  const SECRET = "test-mpp-secret-key-32bytes!!!!!";
  process.env.KEYLESS_DAILY_X402 = "1";
  process.env.PAID_CHECK_SOLANA_RECIPIENT = SOL_RECIPIENT;
  process.env.MPP_SECRET_KEY = SECRET;
  process.env.SOLANA_RPC_URL = "http://127.0.0.1:1/rpc-not-called";
  const requestB64 = Buffer.from(
    JSON.stringify({ amount: "2000", currency: SOLANA_USDC_MINT, recipient: SOL_RECIPIENT, methodDetails: { supportedModes: ["push"] } }),
  ).toString("base64url");
  const expires = new Date(Date.now() + 60_000).toISOString();
  const id = createHmac("sha256", SECRET).update(["vet402.com", "solana", "charge", requestB64, expires].join("|")).digest("base64url");
  const cred = `Payment ${Buffer.from(
    JSON.stringify({ challenge: { id, realm: "vet402.com", method: "solana", intent: "charge", request: requestB64, expires }, payload: { type: "signature", signature: "sig-overage-race" } }),
  ).toString("base64url")}`;
  const used = new Set<string>();
  const rpc = {
    getGenesisHash: async () => "x",
    getSignatureStatus: async () => ({ contextSlot: 1, value: { err: null, confirmationStatus: "confirmed", slot: 1 } }),
    getTransaction: async () => ({
      slot: 1,
      blockTime: Math.floor(Date.now() / 1000),
      meta: { err: null, preTokenBalances: [], postTokenBalances: [{ accountIndex: 1, mint: SOLANA_USDC_MINT, owner: SOL_RECIPIENT, uiTokenAmount: { amount: "2000" } }] },
      tokenTransfers: [{ destinationIndex: 1, mint: SOLANA_USDC_MINT, amount: "2000" }],
    }),
  };
  let ledgerRows = 0;
  const deps = {
    recordOverage: async () => {
      ledgerRows++;
    },
    mppVerifyDeps: () => ({
      secretKey: SECRET,
      expectedAmount: "2000",
      expectedRecipient: SOL_RECIPIENT,
      rpc: rpc as never,
      isSignatureUsed: async (s: string) => used.has(s),
      claimSignature: async (s: string) => (used.has(s) ? false : (used.add(s), true)),
      // 2026-12-14（特命A 案1）: 判定を返せなかった先払いは未使用の行に残す。この試験は DB が無く行を書けないので、
      // 署名は元に戻る（main と同じく使い済みにならない）。戻す先をこの集合にする。
      releaseSignature: async (s: string) => {
        used.delete(s);
      },
    }),
  };
  const req = () => new NextRequest("https://vet402.com/api/v1/decision?url=https://example.com/x", { headers: { authorization: cred } });

  const failed = await handleKeylessDailyOveragePayment(req(), {}, "overage:decision", async () => new Response("{}", { status: 503 }), deps);
  assert.equal(failed.status, 503);
  assert.equal(used.size, 0, "a failed answer does not use up the payment");

  const noRecord = await handleKeylessDailyOveragePayment(
    req(),
    {},
    "overage:decision",
    async () => new Response(JSON.stringify({ not_in_catalog: true, recommendation: null }), { status: 200, headers: { "content-type": "application/json" } }),
    deps,
  );
  assert.equal(noRecord.status, 200);
  assert.equal((await noRecord.json()).charged, false);
  assert.equal(used.size, 0, "a URL with no record is not charged");

  const unmatched = await handleKeylessDailyOveragePayment(
    req(),
    {},
    "overage:decision",
    async () =>
      new Response(JSON.stringify({ recommendation: null, network_unmatched: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    deps,
  );
  assert.equal(unmatched.status, 200);
  const unmatchedBody = (await unmatched.json()) as { charged?: unknown; network_unmatched?: unknown };
  assert.equal(unmatchedBody.charged, false);
  assert.equal(unmatchedBody.network_unmatched, true);
  assert.equal(used.size, 0, "a named network with no listing is not charged");

  const [a, b] = await Promise.all([
    handleKeylessDailyOveragePayment(req(), {}, "overage:decision", verdict, deps),
    handleKeylessDailyOveragePayment(req(), {}, "overage:decision", verdict, deps),
  ]);
  // 2026-12-23: どちらが払った人か分からないので、両方に同じ答えを返す。売上は 1 行。
  assert.deepEqual([a, b].map((r) => `${r.status} ${r.headers.get("X-Payment-Status")}`).sort(), ["200 already_settled", "200 settled"]);
  assert.equal(ledgerRows, 1);
});

test("overage: past 12 s from the route start (30 s routes) nothing is used up", async () => {
  const { createHmac } = await import("node:crypto");
  const { handleKeylessDailyOveragePayment, OVERAGE_SETTLE_START_BY_MS } = await import("@/lib/keyless-daily/overage-payment");
  const { SOLANA_USDC_MINT } = await import("@/lib/observatory/sol402-payer");
  assert.equal(OVERAGE_SETTLE_START_BY_MS, 12_000);
  const SOL_RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
  const SECRET = "test-mpp-secret-key-32bytes!!!!!";
  process.env.PAID_CHECK_SOLANA_RECIPIENT = SOL_RECIPIENT;
  process.env.MPP_SECRET_KEY = SECRET;
  process.env.SOLANA_RPC_URL = "http://127.0.0.1:1/rpc-not-called";
  const requestB64 = Buffer.from(
    JSON.stringify({ amount: "2000", currency: SOLANA_USDC_MINT, recipient: SOL_RECIPIENT, methodDetails: { supportedModes: ["push"] } }),
  ).toString("base64url");
  const expires = new Date(Date.now() + 60_000).toISOString();
  const id = createHmac("sha256", SECRET).update(["vet402.com", "solana", "charge", requestB64, expires].join("|")).digest("base64url");
  const cred = `Payment ${Buffer.from(
    JSON.stringify({ challenge: { id, realm: "vet402.com", method: "solana", intent: "charge", request: requestB64, expires }, payload: { type: "signature", signature: "sig-overage-slow" } }),
  ).toString("base64url")}`;
  let claimed = false;
  const res = await handleKeylessDailyOveragePayment(
    new NextRequest("https://vet402.com/api/v1/decision?url=https://example.com/x", { headers: { authorization: cred } }),
    {},
    "overage:decision",
    verdict,
    {
      startedAtMs: Date.now() - 13_000,
      recordOverage: async () => assert.fail("no ledger row"),
      mppVerifyDeps: () => ({
        secretKey: SECRET,
        expectedAmount: "2000",
        expectedRecipient: SOL_RECIPIENT,
        rpc: {
          getGenesisHash: async () => "x",
          getSignatureStatus: async () => ({ contextSlot: 1, value: { err: null, confirmationStatus: "confirmed", slot: 1 } }),
          getTransaction: async () => ({
            slot: 1,
            blockTime: Math.floor(Date.now() / 1000),
            meta: { err: null, preTokenBalances: [], postTokenBalances: [{ accountIndex: 1, mint: SOLANA_USDC_MINT, owner: SOL_RECIPIENT, uiTokenAmount: { amount: "2000" } }] },
            tokenTransfers: [{ destinationIndex: 1, mint: SOLANA_USDC_MINT, amount: "2000" }],
          }),
        } as never,
        claimSignature: async () => ((claimed = true), true),
        // 2026-12-14（特命A 案1）: 時間切れの先払いは未使用の行に残す。DB が無く書けないので署名を戻す（結果は使い済みでない）。
        releaseSignature: async () => {
          claimed = false;
        },
      }),
    },
  );
  assert.equal(res.status, 503);
  assert.equal((await res.json()).charged, false);
  assert.equal(claimed, false);
});
