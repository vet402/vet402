// pay-notes 設計表（pg）。TEST_DATABASE_URL=postgresql://localhost/vouch_paynotes createdb -T vouch_test vouch_paynotes
// npx tsx --test --test-force-exit --test-concurrency=1 tests/pay-notes.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const SQL = ["2026-12-14-mpp-unused-prepaid.sql"];

if (!TEST_DB) {
  test("pay-notes pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER ??= "test_api_key_pepper_paynotes";
  process.env.PAID_CHECK_SOLANA_RECIPIENT = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
  process.env.MPP_SECRET_KEY = "test-mpp-secret-key-32bytes!!!!!";
  process.env.SOLANA_RPC_URL = "http://127.0.0.1:1/rpc-not-called";
  process.env.PROXY_HEADER_SOURCE = "generic";

  for (const file of SQL) {
    execFileSync("psql", [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", file)], { stdio: "pipe" });
  }

  test("row3 same Authorization returns the verdict once before refund clears the row", async () => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { handlePaidCheck } = await import("@/lib/paid-check/handler");
    const { PAID_CHECK_CHALLENGE_TTL_MS } = await import("@/lib/paid-check/config");
    const { SOLANA_USDC_MINT } = await import("@/lib/observatory/sol402-payer");
    const db = getDb();
    assert.ok(db);
    const signature = `sig-paynotes-pg3-${randomBytes(4).toString("hex")}`;
    const t0 = Date.now();
    const credentialFor = (sig: string) => {
      const requestB64 = Buffer.from(
        JSON.stringify({ amount: "2000", currency: SOLANA_USDC_MINT, recipient: process.env.PAID_CHECK_SOLANA_RECIPIENT, methodDetails: { supportedModes: ["push"] } }),
      ).toString("base64url");
      const expires = new Date(t0 + PAID_CHECK_CHALLENGE_TTL_MS).toISOString();
      const id = createHmac("sha256", process.env.MPP_SECRET_KEY!).update(["vet402.com", "solana", "charge", requestB64, expires].join("|")).digest("base64url");
      const header = `Payment ${Buffer.from(JSON.stringify({ challenge: { id, realm: "vet402.com", method: "solana", intent: "charge", request: requestB64, expires }, payload: { type: "signature", signature: sig } })).toString("base64url")}`;
      return { signature: sig, header };
    };
    const { header } = credentialFor(signature);
    const rpc = {
      getGenesisHash: async () => "x",
      getSignatureStatus: async () => ({ contextSlot: 1, value: { err: null, confirmationStatus: "finalized", slot: 1 } }),
      getTransaction: async () => ({
        slot: 1,
        blockTime: Math.floor((t0 + 500) / 1000),
        meta: {
          err: null,
          preTokenBalances: [{ accountIndex: 0, mint: SOLANA_USDC_MINT, owner: "Payer1111111111111111111111111111111111", uiTokenAmount: { amount: "5000" } }],
          postTokenBalances: [
            { accountIndex: 0, mint: SOLANA_USDC_MINT, owner: "Payer1111111111111111111111111111111111", uiTokenAmount: { amount: "3000" } },
            { accountIndex: 1, mint: SOLANA_USDC_MINT, owner: process.env.PAID_CHECK_SOLANA_RECIPIENT, uiTokenAmount: { amount: "2000" } },
          ],
        },
        tokenTransfers: [{ destinationIndex: 1, mint: SOLANA_USDC_MINT, amount: "2000" }],
      }),
    };
    const urlA = "https://example.com/a";
    const urlB = "https://example.com/b";
    const answer = (target: string) =>
      (async () => {
        return new Response(JSON.stringify({ recommendation: "ALLOW", target }), { status: 200 });
      }) as never;
    const deps = {
      handleCheck: answer(urlA),
      mppVerifyDeps: () => ({
        secretKey: process.env.MPP_SECRET_KEY!,
        expectedAmount: "2000",
        expectedRecipient: process.env.PAID_CHECK_SOLANA_RECIPIENT!,
        nowMs: () => t0 + 1_000,
        rpc: rpc as never,
      }),
    };
    const ip = "203.0.113.50";
    const reqA = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(urlA)}`, {
      headers: { authorization: header, "x-real-ip": ip },
    });
    await db.execute(sql`DELETE FROM mpp_unused_prepaid WHERE signature = ${signature}`);
    await db.execute(sql`DELETE FROM mpp_used_signatures WHERE signature = ${signature}`);
    const noVerdict = (async () => new Response(JSON.stringify({ not_in_catalog: true, recommendation: null }), { status: 200 })) as never;
    const first = await handlePaidCheck(reqA, { ...deps, handleCheck: noVerdict });
    assert.equal(first.headers.get("X-Payment-Status"), "unused_prepaid");
    const reqB = new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(urlB)}`, {
      headers: { authorization: header, "x-real-ip": ip },
    });
    const second = await handlePaidCheck(reqB, { ...deps, handleCheck: answer(urlB) });
    assert.equal(second.status, 200);
    const openRows = async (sig: string) => rowsOf(await db.execute(sql`SELECT 1 FROM mpp_unused_prepaid WHERE signature = ${sig} AND refunded_at IS NULL`)).length;
    const secondBody = await second.json();
    assert.equal(secondBody.recommendation, "ALLOW");
    assert.equal(secondBody.prepaid, undefined);
    assert.equal(await openRows(signature), 0);

    // Refunded: the same payment gives no verdict any more.
    const refunded = credentialFor(`sig-paynotes-pg3r-${randomBytes(4).toString("hex")}`);
    const ask = (url: string, authorization: string, from: string) =>
      new NextRequest(`https://vet402.com/api/v1/paid/check?url=${encodeURIComponent(url)}`, { headers: { authorization, "x-real-ip": from } });
    await handlePaidCheck(ask(urlA, refunded.header, ip), { ...deps, handleCheck: noVerdict });
    assert.equal(await openRows(refunded.signature), 1);
    await db.execute(sql`UPDATE mpp_unused_prepaid SET refunded_at = now() WHERE signature = ${refunded.signature}`);
    const afterRes = await handlePaidCheck(ask(urlB, refunded.header, ip), { ...deps, handleCheck: answer(urlB) });
    assert.equal(afterRes.status, 409);
    const after = await afterRes.json();
    assert.equal(after.error, "signature_reused");
    assert.equal(after.recommendation, undefined);
    assert.equal(after.prepaid?.refund, undefined);

    // Landed late: asking again gives no verdict, and the open refund row stays one.
    const late = credentialFor(`sig-paynotes-pg3l-${randomBytes(4).toString("hex")}`);
    const lateRpc = { ...rpc, getTransaction: async () => ({ ...(await rpc.getTransaction()), blockTime: Math.floor((t0 + PAID_CHECK_CHALLENGE_TTL_MS + 400_000) / 1000) }) };
    for (let i = 0; i < 2; i += 1) {
      const res = await handlePaidCheck(ask(urlA, late.header, ip), { ...deps, mppVerifyDeps: () => ({ ...deps.mppVerifyDeps(), rpc: lateRpc as never }) });
      const body = await res.json();
      assert.equal(res.status, 409);
      assert.equal(body.error, "payment_landed_late");
      assert.equal(body.recommendation, undefined);
      assert.equal(await openRows(late.signature), 1);
    }

    // At the same time: a verdict and an open refund never both stay.
    for (let round = 0; round < 10; round += 1) {
      const both = credentialFor(`sig-paynotes-pg3c-${round}-${randomBytes(4).toString("hex")}`);
      const bodies = await Promise.all([
        handlePaidCheck(ask(urlA, both.header, "203.0.113.51"), { ...deps, handleCheck: noVerdict }).then((r) => r.json()),
        handlePaidCheck(ask(urlB, both.header, "203.0.113.52"), { ...deps, handleCheck: answer(urlB) }).then((r) => r.json()),
      ]);
      const verdicts = bodies.filter((x) => x.recommendation === "ALLOW").length;
      assert.equal(verdicts + (await openRows(both.signature)), 1, JSON.stringify(bodies));
    }
  });
}
