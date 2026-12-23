// 2026-12-23: MPP の再送の守りを、本物の Postgres の表（ip_rate_limits・mpp_used_signatures・mpp_unused_prepaid・
// x402_overage_payments）で通す。同時に来ても、対象は 1 つ・売上は 1 行・回数は上限まで。TEST_DATABASE_URL が要る。
import { before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
const SECRET = "test-mpp-secret-key-32bytes!!!!!";
const A = "https://api.example.com/a";
const B = "https://api.example.com/b";
/** 答えの出ない問い。 */
const NONE = "https://api.example.com/none";

if (!TEST_DB) {
  test("mpp replay pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  before(() => {
    process.env.PAID_CHECK_SOLANA_RECIPIENT = RECIPIENT;
    process.env.MPP_SECRET_KEY = SECRET;
    process.env.SOLANA_RPC_URL = "http://127.0.0.1:1/rpc-not-called";
    process.env.KEYLESS_DAILY_X402 = "1";
    process.env.PROXY_HEADER_SOURCE = "generic";
  });

  async function world() {
    const { handlePaidCheck } = await import("@/lib/paid-check/handler");
    const { handleKeylessDailyOveragePayment } = await import("@/lib/keyless-daily/overage-payment");
    const { buildMppSolanaChallenge } = await import("@/lib/paid-check/mpp-challenge");
    const { SOLANA_USDC_MINT } = await import("@/lib/observatory/sol402-payer");
    const { getDb } = await import("@/lib/db/client");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const db = getDb()!;
    const signature = `sig-mpp-replay-${randomBytes(12).toString("hex")}`;
    const state = { status: 200 };
    const landed = Math.floor(Date.now() / 1000);
    const c = await buildMppSolanaChallenge({ recipient: RECIPIENT, secretKey: SECRET } as never, "2000", Date.now());
    const header = `Payment ${Buffer.from(
      JSON.stringify({
        challenge: { id: c.id, realm: "vet402.com", method: "solana", intent: "charge", request: c.requestB64, expires: c.expires },
        payload: { type: "signature", signature },
      }),
    ).toString("base64url")}`;
    const mppVerifyDeps = () => ({
      secretKey: SECRET,
      expectedAmount: "2000",
      expectedRecipient: RECIPIENT,
      rpc: {
        getGenesisHash: async () => "x",
        getSignatureStatus: async () => ({ contextSlot: 1, value: { err: null, confirmationStatus: "finalized", slot: 1 } }),
        getTransaction: async () => ({
          slot: 1,
          blockTime: landed,
          meta: { err: null, preTokenBalances: [], postTokenBalances: [{ accountIndex: 1, mint: SOLANA_USDC_MINT, owner: RECIPIENT, uiTokenAmount: { amount: "2000" } }] },
          tokenTransfers: [{ destinationIndex: 1, mint: SOLANA_USDC_MINT, amount: "2000" }],
        }),
      } as never,
    });
    const send = async (route: "paid" | "overage", target: string, ip: string) => {
      const path = route === "paid" ? "/api/v1/paid/check" : "/api/v1/decision";
      const request = new NextRequest(`https://vet402.com${path}?url=${encodeURIComponent(target)}`, { headers: { authorization: header, "x-real-ip": ip } });
      const answer = async () => {
        const status = target === NONE ? 503 : state.status;
        return new Response(JSON.stringify(status === 200 ? { recommendation: "ALLOW", asked: target } : { error: "x" }), {
          status,
          headers: { "content-type": "application/json" },
        });
      };
      const res =
        route === "paid"
          ? await handlePaidCheck(request, { handleCheck: answer as never, mppVerifyDeps })
          : await handleKeylessDailyOveragePayment(request, {}, "overage:decision", answer, { mppVerifyDeps });
      return { status: res.status, payment: res.headers.get("X-Payment-Status"), body: (await res.json()) as { asked?: string; error?: string } };
    };
    const ledger = async () => rowsOf(await db.execute(sql`SELECT 1 FROM x402_overage_payments WHERE tx = ${signature}`)).length;
    const refundRows = async () => rowsOf(await db.execute(sql`SELECT 1 FROM mpp_unused_prepaid WHERE signature = ${signature}`)).length;
    /** docs/INCIDENT_RUNBOOK.md §12 の 1 番目の文。1 行返った時だけ送金してよい。 */
    const startRefund = async () =>
      rowsOf(await db.execute(sql`UPDATE mpp_unused_prepaid SET refunded_at = now() WHERE signature = ${signature} AND refunded_at IS NULL RETURNING signature`)).length;
    return { send, ledger, refundRows, startRefund, state };
  }

  for (const route of ["paid", "overage"] as const) {
    test(`${route}: a thief and the payer at the same moment both get their answer, and the ledger has one row`, async () => {
      const w = await world();
      const all = await Promise.all([w.send(route, B, "198.51.100.66"), w.send(route, A, "203.0.113.10"), w.send(route, A, "203.0.113.10")]);
      assert.deepEqual(all.map((r) => r.body.asked), [B, A, A], JSON.stringify(all));
      assert.deepEqual(all.map((r) => r.payment).sort(), ["already_settled", "already_settled", "settled"]);
      assert.equal(await w.ledger(), 1);
    });

    test(`${route}: many requests at once from one caller get one question, 10 times at most`, async () => {
      const w = await world();
      const first = await Promise.all([A, B, B, B, B].map((t) => w.send(route, t, "203.0.113.10")));
      const asked = new Set(first.map((r) => r.body.asked).filter(Boolean));
      assert.equal(asked.size, 1, JSON.stringify(first));
      const target = [...asked][0]!;
      const served = first.filter((r) => r.status === 200).length;
      const rest = await Promise.all(Array.from({ length: 12 }, () => w.send(route, target, "203.0.113.10")));
      assert.equal(served + rest.filter((r) => r.status === 200).length, 10);
      assert.ok(rest.filter((r) => r.status !== 200).every((r) => r.status === 429 && r.body.error === "resend_limit_reached"));
      assert.equal(await w.ledger(), 1);
    });
  }

  test("paid: an answer that failed uses nothing, so the same payment can ask another question", async () => {
    const w = await world();
    w.state.status = 503;
    assert.equal((await w.send("paid", A, "203.0.113.10")).status, 503);
    w.state.status = 200;
    assert.equal((await w.send("paid", B, "203.0.113.10")).body.asked, B);
    w.state.status = 503;
    assert.equal((await w.send("paid", B, "203.0.113.10")).status, 503);
    w.state.status = 200;
    assert.equal((await w.send("paid", A, "203.0.113.10")).status, 409, "an answer was given, so the question stays bound");
  });

  for (const route of ["overage", "paid"] as const) {
    test(`a payment kept for a refund still buys the payer's answer on ${route}, once in the ledger, and the refund row is gone`, async () => {
      const w = await world();
      assert.equal((await w.send("overage", NONE, "198.51.100.66")).payment, "unused_prepaid");
      assert.equal(await w.refundRows(), 1);
      const all = await Promise.all(["203.0.113.10", "203.0.113.11", "203.0.113.12"].map((ip) => w.send(route, A, ip)));
      assert.deepEqual(all.map((r) => r.body.asked), [A, A, A], JSON.stringify(all));
      assert.deepEqual(all.map((r) => r.payment).sort(), ["already_settled", "already_settled", "settled"]);
      assert.equal(await w.ledger(), 1);
      assert.equal(await w.refundRows(), 0);
      // 答えに使った支払いは、もう返金の対象にならない。
      assert.notEqual((await w.send("overage", NONE, "198.51.100.67")).payment, "unused_prepaid");
      assert.equal(await w.refundRows(), 0);
    });
  }

  test("a refund and an answer at the same moment: exactly one of them happens", async () => {
    const seen = { refund: 0, answer: 0 };
    // How long the refund waits before it starts. A fixed spread missed one order on a slow runner, so the wait
    // follows the result: longer after a refund won, shorter after an answer won. It settles around the moment
    // where the two meet.
    let wait = 0;
    for (let i = 0; i < 40; i++) {
      const w = await world();
      await w.send("overage", NONE, "198.51.100.66");
      const startRefund = async () => {
        await new Promise((r) => setTimeout(r, wait));
        return w.startRefund();
      };
      const [refunds, ...answers] = await Promise.all([startRefund(), w.send("overage", A, "203.0.113.10"), w.send("paid", A, "203.0.113.11")]);
      const answered = answers.filter((r) => r.status === 200).length;
      assert.equal(refunds === 1, answered === 0, `round ${i}: refunds=${refunds} answers=${JSON.stringify(answers)}`);
      assert.equal(await w.ledger(), refunds === 1 ? 0 : 1);
      if (refunds === 1) assert.ok(answers.every((r) => r.status === 409 && r.body.error === "signature_reused"));
      seen[refunds === 1 ? "refund" : "answer"]++;
      wait = refunds === 1 ? Math.min(1_000, wait * 2 + 1) : Math.floor(wait / 2);
    }
    assert.ok(seen.refund > 0 && seen.answer > 0, `both orders were tried: ${JSON.stringify(seen)}`);
  });

  test("a question with no answer and the payer's question at the same moment never leave both an answer and a refund", async () => {
    for (let i = 0; i < 40; i++) {
      const w = await world();
      const [, payer] = await Promise.all([w.send("overage", NONE, "198.51.100.66"), w.send("overage", A, "203.0.113.10")]);
      assert.equal(payer.body.asked, A, JSON.stringify(payer));
      assert.deepEqual([await w.ledger(), await w.refundRows()], [1, 0], `round ${i}`);
    }
  });

  test("two successful answers for the same transaction leave one ledger row", async () => {
    const w = await world();
    assert.equal((await w.send("paid", A, "203.0.113.10")).payment, "settled");
    assert.equal((await w.send("paid", A, "203.0.113.10")).payment, "already_settled");
    assert.equal(await w.ledger(), 1);
    const w2 = await world();
    assert.equal((await w2.send("overage", A, "203.0.113.10")).payment, "settled");
    assert.equal((await w2.send("overage", A, "203.0.113.10")).payment, "already_settled");
    assert.equal(await w2.ledger(), 1);
  });

  test("a payment whose refund has started gives no answer on either route", async () => {
    const w = await world();
    assert.equal((await w.send("overage", NONE, "203.0.113.10")).payment, "unused_prepaid");
    assert.equal(await w.startRefund(), 1);
    for (const [route, ip] of [["overage", "203.0.113.10"], ["paid", "198.51.100.66"]] as const) {
      const r = await w.send(route, A, ip);
      assert.deepEqual([r.status, r.body.error], [409, "signature_reused"]);
    }
    assert.equal(await w.ledger(), 0);
  });
}
