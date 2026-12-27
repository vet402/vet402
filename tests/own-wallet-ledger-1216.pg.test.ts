// 2026-12-16: 鍵なしの口と pro-open-rows の既定の経路が、自社の財布の一覧を実際の DB から読んで
// x402_overage_payments.is_own_wallet を書くこと。facilitator・チェーンは偽物。
// TEST_DATABASE_URL が要る。npm run test:db。
import { test } from "node:test";
import { NO_CARD_SIDE } from "./helpers/no-card-side";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { NextRequest } from "next/server";
import type { Hex } from "viem";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const SQL_FILES = [
  "2026-11-30-paid-check.sql",
  "2026-12-11-ledger-payment-key.sql",
  "2026-12-11-payment-core.sql",
  "2026-12-11-pro-usdc-grants.sql",
  "2026-12-12-payment-core-released-resend.sql",
  "2026-12-12-pro-keyless.sql",
];

if (!TEST_DB) {
  test("own-wallet ledger pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const applySql = () => {
    for (const file of SQL_FILES) {
      execFileSync("psql", [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", file)], {
        stdio: "pipe",
      });
    }
  };

  test("keyless and pro-open-rows read the own-wallet list from the database", async () => {
    applySql();
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    const { createPgKeylessDirectory, keylessAccountEmail } = await import("@/lib/billing/pro-keyless-directory");
    const { handleProKeylessHttp } = await import("@/lib/billing/pro-keyless-handler");
    const { PRO_KEYLESS_PATH } = await import("@/lib/billing/pro-keyless-plan");
    const { handleProOpenCron } = await import("@/app/api/cron/pro-open-rows/route");
    const { payer, signAuthorization, headerFor, facilitatorFor, FakeBaseChain } = await import("./helpers/pro-usdc-fakes");
    const db = getDb();
    assert.ok(db);
    const payerAddress = payer.address.toLowerCase();
    const endpointId = randomUUID();

    const isOwnOf = async (paymentKey: string) =>
      rowsOf<{ is_own_wallet: boolean }>(
        await db.execute(sql`SELECT is_own_wallet FROM x402_overage_payments WHERE payment_key = ${paymentKey}`),
      )[0]?.is_own_wallet;

    const reset = async () => {
      await db.execute(sql`DELETE FROM x402_l1_purchases WHERE payer = ${payerAddress} OR payer = ${payer.address}`);
      await db.execute(sql`DELETE FROM api_keys WHERE user_id IN (SELECT account_id FROM pro_keyless_wallets WHERE payer = ${payerAddress})`);
      await db.execute(sql`
        UPDATE accounts SET plan = 'free', pro_until = NULL, stripe_subscription_id = NULL
        WHERE email = ${keylessAccountEmail(payerAddress)}
           OR id IN (SELECT account_id FROM pro_keyless_wallets WHERE payer = ${payerAddress})
      `);
      await db.execute(sql`DELETE FROM pro_keyless_wallets WHERE payer = ${payerAddress}`);
    };

    const chain = new FakeBaseChain(() => Math.floor(Date.now() / 1000));
    const pay = facilitatorFor(chain, { mode: "settled", calls: [], request: 0 });
    // isOwnWallet も ownWalletContext も渡さない = 本番の既定の経路（loadOwnWalletContext で読む）
    const keylessDeps = {
      store: createPgPaymentStore(db),
      ...NO_CARD_SIDE,
      directory: createPgKeylessDirectory(db),
      verifyPayment: pay.verifyPayment,
      settlePayment: pay.settlePayment,
      cdpConfigured: () => true as const,
      resolver: null,
      nowMs: () => Date.now(),
    };
    const buyKeyless = async () => {
      const signed = await signAuthorization({
        nonce: `0x${randomBytes(32).toString("hex")}` as Hex,
        validAfter: Math.floor(Date.now() / 1000) - 600,
        validBefore: Math.floor(Date.now() / 1000) + 600,
      });
      const res = await handleProKeylessHttp(
        new NextRequest(`https://vet402.com${PRO_KEYLESS_PATH}`, { method: "POST", headers: { "PAYMENT-SIGNATURE": headerFor(signed) } }),
        keylessDeps,
      );
      assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
      return `eip155:8453:${payerAddress}:${signed.nonce.toLowerCase()}`;
    };

    // 1) 一覧に無い payer → false
    await reset();
    assert.equal(await isOwnOf(await buyKeyless()), false);

    // 2) 自社の財布（x402_l1_purchases の payer）→ true
    await reset();
    await db.execute(sql`
      INSERT INTO x402_l1_purchases (endpoint_id, status, network, payer)
      VALUES (${endpointId}::uuid, 'settled', 'base', ${payer.address})
    `);
    assert.equal(await isOwnOf(await buyKeyless()), true);

    // 3) pro-open-rows の既定の ledgerFor（ownWalletContext を渡さない）も一覧を読む
    const saved = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "own-wallet-pg-secret";
    try {
      const store = createPgPaymentStore(db);
      const nonce = `0x${randomBytes(32).toString("hex")}`;
      const accountId = rowsOf<{ account_id: string }>(
        await db.execute(sql`SELECT account_id FROM pro_keyless_wallets WHERE payer = ${payerAddress}`),
      )[0]?.account_id;
      assert.ok(accountId);
      await db.execute(sql`
        INSERT INTO payment_authorizations (
          network, payer, nonce, auth_hash, pay_to, asset, value_atomic, valid_after, valid_before,
          rail, product, facilitator, binding_kind, binding_value, api_key_id, origin, state, settle_calls,
          unresolved_calls, first_sent_at, settle_body, last_error
        )
        SELECT network, payer, ${nonce}, auth_hash, pay_to, asset, value_atomic, valid_after, valid_before,
               rail, product, facilitator, binding_kind, binding_value, NULL, origin, 'pending', 1,
               1, now(), settle_body, 'settle_unknown'
        FROM payment_authorizations WHERE payer = ${payerAddress} AND state = 'settled' AND product = 'pro_usdc' AND binding_value = ${accountId} LIMIT 1
      `);
      const res = await handleProOpenCron(
        new NextRequest("https://vet402.com/api/cron/pro-open-rows", { headers: { authorization: "Bearer own-wallet-pg-secret" } }),
        {
          store,
          resolver: { resolve: async (row) => ({ kind: "settled" as const, tx: `0x${row.nonce.slice(2)}` }) },
          acquireLease: async () => ({ acquired: true, release: async () => {} }),
        },
      );
      assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
      assert.equal(await isOwnOf(`eip155:8453:${payerAddress}:${nonce}`), true);
    } finally {
      if (saved === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = saved;
      await reset();
    }
  });
}
