// 予約した宛先は登録に使えない。取り戻しは前のログインも終える。
// TEST_DATABASE_URL=postgresql://localhost/vouch_acct npx tsx --test --test-force-exit --test-concurrency=2 tests/acct-guard.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { NextRequest } from "next/server";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const SQL_FILES = ["2026-12-11-pro-usdc-grants.sql", "2026-12-12-pro-keyless.sql"];

if (!TEST_DB) {
  test("acct-guard pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER ??= "test_api_key_pepper_acct_guard";
  process.env.DASHBOARD_SESSION_PEPPER ??= "test_dash_pepper_acct_guard";

  const applySql = () => {
    for (const file of SQL_FILES) {
      execFileSync("psql", [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", file)], {
        stdio: "pipe",
      });
    }
  };

  function payerAccount(seed: string) {
    const hex = seed.replace(/^0x/, "").padStart(64, "0").slice(-64);
    return privateKeyToAccount(`0x${hex}` as Hex);
  }

  test("reserved signup, ensure shapes, concurrent ensure, recovery sessions", async () => {
    applySql();
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { runSignup } = await import("@/lib/dashboard/signup-core");
    const { createAccountWithApiKey } = await import("@/lib/db/accounts");
    const { createPgKeylessDirectory, keylessAccountEmail } = await import("@/lib/billing/pro-keyless-directory");
    const { handleProKeylessHttp, handleProKeylessRecoveryHttp } = await import("@/lib/billing/pro-keyless-handler");
    const { PRO_KEYLESS_PATH, PRO_KEYLESS_RECOVER_PATH, proKeylessRecoveryMessage } = await import(
      "@/lib/billing/pro-keyless-plan"
    );
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    const { resolveDashboardSession, createDashboardSession } = await import("@/lib/dashboard/session");
    const { hashApiKey } = await import("@/lib/db/api-keys");
    const { payer, signAuthorization, headerFor, facilitatorFor, FakeBaseChain } = await import("./helpers/pro-usdc-fakes");
    const { NO_CARD_SIDE } = await import("./helpers/no-card-side");

    const db = getDb();
    assert.ok(db);
    const directory = createPgKeylessDirectory(db);

    const reservedAttempt = "  Keyless+0xabc@Wallet.vet402.INVALID  ";
    const blocked = await runSignup({ email: reservedAttempt }, `203.0.113.${randomBytes(1)[0]}`);
    assert.equal(blocked.ok, false);
    if (blocked.ok) assert.fail("expected failure");
    assert.equal(blocked.error, "invalid_request");
    assert.equal(blocked.status, 400);
    const blockedRow = rowsOf<{ n: number }>(
      await db.execute(sql`SELECT count(*)::int AS n FROM accounts WHERE email = ${reservedAttempt.toLowerCase().trim()}`),
    )[0];
    assert.equal(blockedRow?.n, 0);

    const okIp = `203.0.113.${randomBytes(1)[0]}`;
    const email = `acct-guard-${randomBytes(4).toString("hex")}@example.com`;
    for (const reserved of [
      `keyless+0x${randomBytes(20).toString("hex")}@wallet.vet402.invalid`,
      `Keyless+0x${randomBytes(20).toString("hex")}@Wallet.VET402.Invalid`,
      "x@y.wallet.vet402.invalid",
    ]) {
      const r = await runSignup({ email: reserved }, `198.51.100.${randomBytes(1)[0]}`);
      assert.deepEqual([reserved, r.ok, r.ok ? "" : r.error], [reserved, false, "invalid_request"]);
      await assert.rejects(() => createAccountWithApiKey({ email: reserved, keyName: "t" }), /invalid_request/);
    }
    const signedUp = await runSignup({ email, name: "t" }, okIp);
    assert.equal(signedUp.ok, true);
    if (!signedUp.ok) assert.fail(JSON.stringify(signedUp));
    assert.match(signedUp.apiKey, /^vouch_live_/);

    const fresh = payerAccount(`0x${randomBytes(32).toString("hex")}`);
    const freshAddr = fresh.address.toLowerCase();
    const created = await directory.ensure(freshAddr);
    assert.ok(created.accountId);
    const again = await directory.ensure(freshAddr);
    assert.equal(again.accountId, created.accountId);

    const orphanAddr = payerAccount(`0x${randomBytes(32).toString("hex")}`).address.toLowerCase();
    const orphanEmail = keylessAccountEmail(orphanAddr);
    const orphanId = rowsOf<{ id: string }>(
      await db.execute(sql`
        INSERT INTO accounts (email, plan) VALUES (${orphanEmail}, 'free') RETURNING id::text AS id
      `),
    )[0]?.id;
    assert.ok(orphanId);
    const linked = await directory.ensure(orphanAddr);
    assert.equal(linked.accountId, orphanId);

    const conflictAddr = payerAccount(`0x${randomBytes(32).toString("hex")}`).address.toLowerCase();
    const conflictEmail = keylessAccountEmail(conflictAddr);
    const conflictAcc = rowsOf<{ id: string }>(
      await db.execute(sql`
        WITH acc AS (
          INSERT INTO accounts (email, plan) VALUES (${conflictEmail}, 'free') RETURNING id
        )
        INSERT INTO api_keys (user_id, name, key_hash, plan)
        SELECT id, 'orphan', ${hashApiKey("vouch_live_" + "ff".repeat(24))}, 'free' FROM acc
        RETURNING user_id::text AS id
      `),
    )[0];
    assert.ok(conflictAcc?.id);
    await assert.rejects(() => directory.ensure(conflictAddr), (e: unknown) => {
      assert.equal((e as Error).name, "KeylessEnsureRefusedError");
      return true;
    });
    // Another request binds the wallet after the first read and before the keys are counted.
    let reads = 0;
    const racing = createPgKeylessDirectory({
      execute: async (query: Parameters<typeof db.execute>[0]) => {
        reads += 1;
        if (reads === 3) {
          await db.execute(sql`
            INSERT INTO pro_keyless_wallets (payer, account_id) VALUES (${conflictAddr}, ${conflictAcc.id}::uuid)
          `);
        }
        return db.execute(query);
      },
    } as Parameters<typeof createPgKeylessDirectory>[0]);
    const boundAfterRace = await racing.ensure(conflictAddr);
    assert.ok(reads >= 4);
    assert.equal(boundAfterRace.accountId, conflictAcc.id);

    const raceAddr = payerAccount(`0x${randomBytes(32).toString("hex")}`).address.toLowerCase();
    const [a, b] = await Promise.all([directory.ensure(raceAddr), directory.ensure(raceAddr)]);
    assert.equal(a.accountId, b.accountId);

    const payerAddress = payer.address.toLowerCase();
    const payEmail = keylessAccountEmail(payerAddress);
    await db.execute(sql`DELETE FROM pro_keyless_recovery_uses WHERE payer = ${payerAddress}`);
    await db.execute(sql`DELETE FROM api_keys WHERE user_id IN (SELECT account_id FROM pro_keyless_wallets WHERE payer = ${payerAddress})`);
    await db.execute(sql`
      UPDATE accounts SET plan = 'free', pro_until = NULL
      WHERE email = ${payEmail} OR id IN (SELECT account_id FROM pro_keyless_wallets WHERE payer = ${payerAddress})
    `);
    await db.execute(sql`DELETE FROM pro_keyless_wallets WHERE payer = ${payerAddress}`);

    const chain = new FakeBaseChain(() => Math.floor(Date.now() / 1000));
    const settles: { key: string; request: number }[] = [];
    const pay = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
    const deps = {
      store: createPgPaymentStore(db),
      ...NO_CARD_SIDE,
      directory,
      verifyPayment: pay.verifyPayment,
      settlePayment: pay.settlePayment,
      cdpConfigured: () => true as const,
      isOwnWallet: async () => false,
      resolver: null,
      nowMs: () => Date.now(),
    };

    const conflictSigner = payerAccount(`0x${randomBytes(32).toString("hex")}`);
    const conflictPayAddr = conflictSigner.address.toLowerCase();
    const conflictPayEmail = keylessAccountEmail(conflictPayAddr);
    await db.execute(sql`
      WITH acc AS (
        INSERT INTO accounts (email, plan, pro_until) VALUES (${conflictPayEmail}, 'free', NULL) RETURNING id
      )
      INSERT INTO api_keys (user_id, name, key_hash, plan)
      SELECT id, 'blocked', ${hashApiKey("vouch_live_" + "ee".repeat(24))}, 'free' FROM acc
    `);
    const beforeSettle = settles.length;
    const conflictNonce = `0x${randomBytes(32).toString("hex")}` as Hex;
    const nowSec = Math.floor(Date.now() / 1000);
    chain.use({
      from: conflictPayAddr,
      to: "0x6777E11fB0A7917b8110B7dab9188AA3F6D23986",
      value: "49000000",
      validAfter: nowSec - 600,
      validBefore: nowSec + 600,
      nonce: conflictNonce,
    });
    const conflictSigned = await signAuthorization({
      nonce: conflictNonce,
      validAfter: Math.floor(Date.now() / 1000) - 600,
      validBefore: Math.floor(Date.now() / 1000) + 600,
      account: conflictSigner,
    });
    const refusedPay = await handleProKeylessHttp(
      new NextRequest(`https://vet402.com${PRO_KEYLESS_PATH}`, {
        method: "POST",
        headers: { "PAYMENT-SIGNATURE": headerFor(conflictSigned) },
      }),
      deps,
    );
    const refusedBody = await refusedPay.json();
    assert.equal(refusedPay.status, 503);
    assert.equal(refusedBody.charged, "unknown");
    assert.equal(settles.length, beforeSettle);

    const refusedFresh = await handleProKeylessHttp(
      new NextRequest(`https://vet402.com${PRO_KEYLESS_PATH}`, {
        method: "POST",
        headers: {
          "PAYMENT-SIGNATURE": headerFor(
            await signAuthorization({
              account: conflictSigner,
              nonce: `0x${randomBytes(32).toString("hex")}` as Hex,
              validAfter: nowSec - 600,
              validBefore: nowSec + 600,
            }),
          ),
        },
      }),
      deps,
    );
    assert.equal(refusedFresh.status, 400);
    assert.equal((await refusedFresh.json()).error, "invalid_request");
    assert.equal(settles.length, beforeSettle);

    const nonce1 = `0x${randomBytes(32).toString("hex")}`;
    const boughtSigned = await signAuthorization({
      nonce: nonce1 as Hex,
      validAfter: Math.floor(Date.now() / 1000) - 600,
      validBefore: Math.floor(Date.now() / 1000) + 600,
    });
    const boughtRes = await handleProKeylessHttp(
      new NextRequest(`https://vet402.com${PRO_KEYLESS_PATH}`, {
        method: "POST",
        headers: { "PAYMENT-SIGNATURE": headerFor(boughtSigned) },
      }),
      deps,
    );
    const bought = await boughtRes.json();
    assert.equal(boughtRes.status, 200, JSON.stringify(bought));

    const sessionToken = await createDashboardSession(bought.key_id);
    assert.ok(await resolveDashboardSession(sessionToken));

    const issuedAt = new Date().toISOString();
    const recoveryNonce = `0x${randomBytes(32).toString("hex")}`;
    const message = proKeylessRecoveryMessage({ payer: payerAddress, issuedAt, nonce: recoveryNonce });
    const signature = await payer.signMessage({ message });
    const badSig = await payerAccount(`0x${"ab".repeat(32)}`).signMessage({ message });

    const failed = await handleProKeylessRecoveryHttp(
      new NextRequest(`https://vet402.com${PRO_KEYLESS_RECOVER_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ payer: payerAddress, issued_at: issuedAt, nonce: recoveryNonce, signature: badSig }),
      }),
      deps,
    );
    assert.equal(failed.status, 401);
    assert.ok(await resolveDashboardSession(sessionToken));

    const recoveredRes = await handleProKeylessRecoveryHttp(
      new NextRequest(`https://vet402.com${PRO_KEYLESS_RECOVER_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ payer: payerAddress, issued_at: issuedAt, nonce: recoveryNonce, signature }),
      }),
      deps,
    );
    const recovered = await recoveredRes.json();
    assert.equal(recoveredRes.status, 200, JSON.stringify(recovered));
    assert.equal(await resolveDashboardSession(sessionToken), null);
    assert.notEqual(recovered.api_key, bought.api_key);
    assert.equal(recovered.key_id, bought.key_id);

    const sessionCount = rowsOf<{ n: number }>(
      await db.execute(sql`
        SELECT count(*)::int AS n FROM dashboard_sessions
        WHERE api_key_id = ${bought.key_id}::uuid
      `),
    )[0];
    assert.equal(sessionCount?.n, 0);
  });
}
