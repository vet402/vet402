// 鍵なし Pro を実 Postgres で払う。facilitator は偽物で、チェーンには出さない。
// TEST_DATABASE_URL が要る。npm run test:db。
import { test } from "node:test";
import { NO_CARD_SIDE } from "./helpers/no-card-side";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { NextRequest } from "next/server";
import type { Hex } from "viem";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const DAY = 86_400_000;
const SQL_FILES = [
  "2026-11-30-paid-check.sql",
  "2026-12-11-ledger-payment-key.sql",
  "2026-12-11-payment-core.sql",
  "2026-12-11-pro-usdc-grants.sql",
  "2026-12-12-payment-core-released-resend.sql",
  "2026-12-12-pro-keyless.sql",
];

if (!TEST_DB) {
  test("pro keyless pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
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

  test("pay, replay, extend, recover, count keyless purchases, and watch a fourth seller", async () => {
    applySql();
    const { hashApiKey, verifyApiKey } = await import("@/lib/db/api-keys");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    const { createPgKeylessDirectory, keylessAccountEmail } = await import("@/lib/billing/pro-keyless-directory");
    const { handleProKeylessHttp, handleProKeylessRecoveryHttp } = await import("@/lib/billing/pro-keyless-handler");
    const { PRO_KEYLESS_PATH, PRO_KEYLESS_RECOVER_PATH, proKeylessRecoveryMessage } = await import("@/lib/billing/pro-keyless-plan");
    const { payer, signAuthorization, headerFor, facilitatorFor, FakeBaseChain } = await import("./helpers/pro-usdc-fakes");
    const { loadWeeklyClientUsage } = await import("@/lib/api/client-usage-weekly");

    const db = getDb();
    assert.ok(db);
    const payerAddress = payer.address.toLowerCase();
    const email = keylessAccountEmail(payerAddress);
    await db.execute(sql`DELETE FROM pro_keyless_recovery_uses WHERE payer = ${payerAddress}`);
    await db.execute(sql`
      DELETE FROM api_keys WHERE user_id IN (
        SELECT account_id FROM pro_keyless_wallets WHERE payer = ${payerAddress}
      )
    `);
    await db.execute(sql`
      UPDATE accounts SET plan = 'free', pro_until = NULL, stripe_subscription_id = NULL
      WHERE email = ${email}
         OR id IN (SELECT account_id FROM pro_keyless_wallets WHERE payer = ${payerAddress})
    `);
    await db.execute(sql`DELETE FROM pro_keyless_wallets WHERE payer = ${payerAddress}`);

    const chain = new FakeBaseChain(() => Math.floor(Date.now() / 1000));
    const settles: { key: string; request: number }[] = [];
    const pay = facilitatorFor(chain, { mode: "settled", calls: settles, request: 0 });
    const deps = {
      store: createPgPaymentStore(db),
      ...NO_CARD_SIDE,
      directory: createPgKeylessDirectory(db),
      verifyPayment: pay.verifyPayment,
      settlePayment: pay.settlePayment,
      cdpConfigured: () => true as const,
      isOwnWallet: async () => false,
      resolver: null,
      nowMs: () => Date.now(),
    };

    async function buy(nonce: string) {
      const signed = await signAuthorization({
        nonce: nonce as Hex,
        validAfter: Math.floor(Date.now() / 1000) - 600,
        validBefore: Math.floor(Date.now() / 1000) + 600,
      });
      const before = settles.length;
      const res = await handleProKeylessHttp(
        new NextRequest(`https://vet402.com${PRO_KEYLESS_PATH}`, {
          method: "POST",
          headers: { "PAYMENT-SIGNATURE": headerFor(signed) },
        }),
        deps,
      );
      return { res, signed, settled: settles.length - before };
    }

    const nonce1 = `0x${randomBytes(32).toString("hex")}`;
    const first = await buy(nonce1);
    const bought = await first.res.json();
    assert.equal(first.res.status, 200, JSON.stringify(bought));
    assert.equal(first.settled, 1);
    assert.equal(bought.plan, "pro");
    assert.equal(bought.renews, false);
    assert.match(bought.api_key, /^vouch_live_/);
    const until = Date.parse(bought.period_end);
    assert.ok(until - Date.now() > 29 * DAY && until - Date.now() < 31 * DAY);

    const hashRow = rowsOf<{ key_hash: string }>(
      await db.execute(sql`SELECT key_hash FROM api_keys WHERE id = ${bought.key_id}::uuid`),
    )[0];
    assert.ok(hashRow);
    assert.equal(hashRow.key_hash, hashApiKey(bought.api_key));
    assert.equal(hashRow.key_hash.includes("vouch_live_"), false);
    const paymentKey = `eip155:8453:${payerAddress}:${first.signed.nonce.toLowerCase()}`;
    const ledger = rowsOf<{ n: number }>(
      await db.execute(sql`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${paymentKey} AND route = 'pro:keyless-30d'`),
    )[0];
    assert.equal(ledger?.n, 1);

    const replay = await handleProKeylessHttp(
      new NextRequest(`https://vet402.com${PRO_KEYLESS_PATH}`, {
        method: "POST",
        headers: { "PAYMENT-SIGNATURE": headerFor(first.signed) },
      }),
      deps,
    );
    const replayed = await replay.json();
    assert.equal(replay.status, 200, JSON.stringify(replayed));
    assert.equal(replay.headers.get("X-Payment-Status"), "already_settled");
    assert.equal(replayed.api_key, null);
    assert.equal("key_id" in replayed || "account_id" in replayed, false);
    assert.equal(replayed.period_end, bought.period_end);
    const ledgerAfter = rowsOf<{ n: number }>(
      await db.execute(sql`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${paymentKey}`),
    )[0];
    assert.equal(ledgerAfter?.n, 1);
    assert.equal(settles.length, 1);

    const nonce2 = `0x${randomBytes(32).toString("hex")}`;
    const second = await buy(nonce2);
    const extended = await second.res.json();
    assert.equal(second.res.status, 200, JSON.stringify(extended));
    assert.equal(second.settled, 1);
    assert.equal(extended.api_key, null);
    assert.equal("key_id" in extended || "account_id" in extended, false);
    const grew = Date.parse(extended.period_end) - Date.parse(bought.period_end);
    assert.ok(Math.abs(grew - 30 * DAY) < 2000, `grew ${grew}`);
    const keyCount = rowsOf<{ n: number }>(
      await db.execute(sql`SELECT count(*)::int AS n FROM api_keys WHERE user_id = ${bought.account_id}::uuid`),
    )[0];
    assert.equal(keyCount?.n, 1);

    const authed = await verifyApiKey(bought.api_key);
    assert.equal(authed?.plan, "pro");
    const previousNotify = process.env.PAID_CHANGE_NOTIFY;
    process.env.PAID_CHANGE_NOTIFY = "1";
    try {
      const hosts = [0, 1, 2, 3].map((i) => `pk1212${randomBytes(3).toString("hex")}${i}.example`);
      for (const host of hosts) {
        await db.execute(sql`
          INSERT INTO x402_endpoints (resource_key, resource_url, method, network, pay_to, price_amount, price_asset, status, source)
          VALUES (${`${host}/paid`}, ${`https://${host}/paid`}, 'GET', 'eip155:8453',
                  '0x0000000000000000000000000000000000000001', '10000',
                  '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 'active', 'cdp_bazaar')
        `);
      }
      const { POST } = await import("@/app/api/v1/watchlist/route");
      const statuses: number[] = [];
      for (const host of hosts) {
        const res = await POST(
          new NextRequest("https://vet402.com/api/v1/watchlist", {
            method: "POST",
            headers: { authorization: `Bearer ${bought.api_key}`, "content-type": "application/json" },
            body: JSON.stringify({ targetType: "seller", target: host }),
          }),
        );
        statuses.push(res.status);
        if (res.status !== 201) assert.fail(`${host} -> ${res.status} ${await res.text()}`);
      }
      assert.deepEqual(statuses, [201, 201, 201, 201]);
    } finally {
      if (previousNotify === undefined) delete process.env.PAID_CHANGE_NOTIFY;
      else process.env.PAID_CHANGE_NOTIFY = previousNotify;
    }

    const issuedAt = new Date().toISOString();
    const recoveryNonce = `0x${randomBytes(32).toString("hex")}`;
    const message = proKeylessRecoveryMessage({ payer: payerAddress, issuedAt, nonce: recoveryNonce });
    const signature = await payer.signMessage({ message });
    const recover = () =>
      handleProKeylessRecoveryHttp(
        new NextRequest(`https://vet402.com${PRO_KEYLESS_RECOVER_PATH}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ payer: payerAddress, issued_at: issuedAt, nonce: recoveryNonce, signature }),
        }),
        deps,
      );
    const recoveredRes = await recover();
    const recovered = await recoveredRes.json();
    assert.equal(recoveredRes.status, 200, JSON.stringify(recovered));
    assert.notEqual(recovered.api_key, bought.api_key);
    assert.equal(recovered.key_id, bought.key_id);
    assert.equal(await verifyApiKey(bought.api_key), null);
    const rotated = await verifyApiKey(recovered.api_key);
    assert.equal(rotated?.plan, "pro");
    const rotatedHash = rowsOf<{ key_hash: string }>(
      await db.execute(sql`SELECT key_hash FROM api_keys WHERE id = ${recovered.key_id}::uuid`),
    )[0];
    assert.equal(rotatedHash?.key_hash, hashApiKey(recovered.api_key));
    assert.equal(rotatedHash?.key_hash.includes("vouch_live_"), false);
    const reused = await recover();
    assert.equal(reused.status, 409);
    assert.equal(settles.length, 2);

    // 鍵が全部失効していても、払った財布は新しい鍵を持てる（直す前は 503 のまま進まなかった）。
    await db.execute(sql`UPDATE api_keys SET revoked_at = now() WHERE user_id = ${bought.account_id}::uuid`);
    const lostAt = new Date().toISOString();
    const lostNonce = `0x${randomBytes(32).toString("hex")}`;
    const lostSig = await payer.signMessage({ message: proKeylessRecoveryMessage({ payer: payerAddress, issuedAt: lostAt, nonce: lostNonce }) });
    const reissued = await handleProKeylessRecoveryHttp(
      new NextRequest(`https://vet402.com${PRO_KEYLESS_RECOVER_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ payer: payerAddress, issued_at: lostAt, nonce: lostNonce, signature: lostSig }),
      }),
      deps,
    );
    const fresh = await reissued.json();
    assert.equal(reissued.status, 200, JSON.stringify(fresh));
    assert.notEqual(fresh.key_id, bought.key_id);
    assert.equal((await verifyApiKey(fresh.api_key))?.plan, "pro");
    assert.equal(await verifyApiKey(recovered.api_key), null);

    const { privateKeyToAccount } = await import("viem/accounts");
    const stranger = privateKeyToAccount("0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a");
    const strangerNonce = `0x${randomBytes(32).toString("hex")}`;
    const strangerMessage = proKeylessRecoveryMessage({ payer: payerAddress, issuedAt, nonce: strangerNonce });
    const strangerSig = await stranger.signMessage({ message: strangerMessage });
    const refused = await handleProKeylessRecoveryHttp(
      new NextRequest(`https://vet402.com${PRO_KEYLESS_RECOVER_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          payer: payerAddress,
          issued_at: issuedAt,
          nonce: strangerNonce,
          signature: strangerSig,
        }),
      }),
      deps,
    );
    assert.equal(refused.status, 401);

    const weekStart = "2026-12-07";
    const weekEnd = "2026-12-14";
    await db.execute(sql`DELETE FROM x402_overage_payments WHERE route = 'pro:keyless-30d' AND settled_at >= ${weekStart}::timestamptz AND settled_at < ${weekEnd}::timestamptz`);
    const before = await loadWeeklyClientUsage({ ok: true, weekStart, weekEnd }, new Date("2026-12-12T03:00:00.000Z"));
    const payers = [
      "0x1010101010101010101010101010101010101010",
      "0x2020202020202020202020202020202020202020",
      "0x3030303030303030303030303030303030303030",
    ];
    for (let i = 0; i < payers.length; i++) {
      const tx = `0x${randomBytes(32).toString("hex")}`;
      await db.execute(sql`
        INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet, settled_at)
        VALUES ('eip155:8453', 'x402', ${payers[i]}, '49000000', ${tx}, 'pro:keyless-30d', false, '2026-12-12T01:00:00Z'::timestamptz)
      `);
    }
    await db.execute(sql`
      INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet, settled_at)
      VALUES ('eip155:8453', 'x402', '0x4040404040404040404040404040404040404040', '49000000', ${`0x${randomBytes(32).toString("hex")}`}, 'pro:keyless-30d', true, '2026-12-12T01:00:00Z'::timestamptz)
    `);
    const week = await loadWeeklyClientUsage({ ok: true, weekStart, weekEnd }, new Date("2026-12-12T03:00:00.000Z"));
    assert.equal(week.pro_usdc_30d?.from_keyless.withheld, false);
    assert.equal(week.pro_usdc_30d?.from_keyless.purchases, 3);
    assert.equal(week.pro_usdc_30d?.from_keyless.amount_atomic, "147000000");
    assert.deepEqual(week.paid_ledger, before.paid_ledger);
    assert.equal(week.pro_usdc_30d?.purchases, before.pro_usdc_30d?.purchases);
  });
}
