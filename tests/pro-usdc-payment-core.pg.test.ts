// Pro USDC on payment_authorizations (S5): pg 格子試験を旧 pro-usdc.pg の芯に合わせて移植。
//   - paid_check の pending は claim できない（Pro だけ pending 再 claim）
//   - pro_usdc の pending は claim できる
//   - 同じ行への同時 claim（同じ auth_hash）は 1 本だけ
//   - 2 本の settled 行への同時 fulfillProGrant は GREATEST で +60 日
//   - 週次 pro_usdc_30d は自社財布を数えない
// Prerequisites: createdb <name> && DATABASE_URL=postgres:///<name> npm run db:push -- --force
// TEST_DATABASE_URL required — run via npm run test:db.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const DAY_MS = 86_400_000;
const T1 = Math.floor(Date.now() / DAY_MS) * DAY_MS;
const NETWORK = "eip155:8453";
const ASSET = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const PAYTO = "0x1111111111111111111111111111111111111111";
const PRO_LEDGER = { rail: "x402" as const, route: "pro:usdc-30d" as const, payer: null as string | null, isOwnWallet: false };

// payment_authorizations のトリガーは psql で流す。accounts / 週次表は db:push（report-test-gates.mjs 手順）。
const SQL_FILES = [
  "2026-11-30-paid-check.sql",
  "2026-12-11-ledger-payment-key.sql",
  "2026-12-11-payment-core.sql",
  "2026-12-11-pro-usdc-grants.sql",
  "2026-12-12-payment-core-released-resend.sql",
  "2026-12-12-paid-find-product.sql",
];

if (!TEST_DB) {
  test("pro usdc payment core pg (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const applyFiles = (files: string[]) => {
    for (const f of files) {
      execFileSync("psql", [TEST_DB!, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", f)], { stdio: "pipe" });
    }
  };
  const applySql = () => applyFiles(SQL_FILES);
  let applied = false;

  const rowsOf = (raw: unknown) => (Array.isArray(raw) ? raw : (raw as { rows: unknown[] }).rows) as Record<string, unknown>[];

  async function setup() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    if (!applied) {
      applySql();
      applied = true;
    }
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    return { db, sql, store: createPgPaymentStore(db) };
  }

  function freshPaidCheck() {
    const payer = `0x${randomBytes(20).toString("hex")}`;
    const nonce = `0x${randomBytes(32).toString("hex")}`;
    return {
      key: { network: NETWORK, payer, nonce },
      row: {
        network: NETWORK,
        payer,
        nonce,
        authHash: `0x${randomBytes(32).toString("hex")}`,
        payTo: PAYTO,
        asset: ASSET,
        valueAtomic: "2000",
        validAfter: 1_000,
        validBefore: 2_000,
        product: "paid_check" as const,
        bindingKind: "target" as const,
        bindingValue: "GET https://vet402.com/api/v1/paid/check?url=x",
      },
    };
  }

  function freshPro(accountId: string) {
    const payer = `0x${randomBytes(20).toString("hex")}`;
    const nonce = `0x${randomBytes(32).toString("hex")}`;
    return {
      key: { network: NETWORK, payer, nonce },
      row: {
        network: NETWORK,
        payer,
        nonce,
        authHash: `0x${randomBytes(32).toString("hex")}`,
        payTo: PAYTO,
        asset: ASSET,
        valueAtomic: "49000000",
        validAfter: 1_000,
        validBefore: 2_000,
        product: "pro_usdc" as const,
        bindingKind: "account" as const,
        bindingValue: accountId,
      },
    };
  }

  async function rowPendingPaidCheck() {
    const { store, ...rest } = await setup();
    const f = freshPaidCheck();
    assert.equal(await store.insertReceived(f.row), true);
    const token = randomUUID();
    assert.ok(await store.claim(f.key, f.row.authHash, token));
    assert.equal(await store.markSending(f.key, token), true);
    assert.equal(await store.finishPending(f.key, token, "settle_unknown:status 500"), true);
    assert.equal((await store.get(f.key))?.state, "pending");
    return { store, ...f, ...rest };
  }

  async function rowPendingPro(accountId: string) {
    const { store, ...rest } = await setup();
    const f = freshPro(accountId);
    assert.equal(await store.insertReceived(f.row), true);
    const token = randomUUID();
    assert.ok(await store.claim(f.key, f.row.authHash, token));
    assert.equal(await store.markSending(f.key, token), true);
    assert.equal(await store.finishPending(f.key, token, "settle_unknown:status 500"), true);
    assert.equal((await store.get(f.key))?.state, "pending");
    return { store, ...f, ...rest };
  }

  async function ensureAccount(db: Awaited<ReturnType<typeof setup>>["db"], sql: Awaited<ReturnType<typeof setup>>["sql"]) {
    const id = randomUUID();
    await db.execute(sql`INSERT INTO accounts (id, email, plan) VALUES (${id}::uuid, ${`${id}@pro-pg.example`}, 'free')`);
    return id;
  }

  test("paid_check pending is not reclaimed by claim", async () => {
    const r = await rowPendingPaidCheck();
    assert.equal(await r.store.claim(r.key, r.row.authHash, randomUUID()), null, "paid_check pending must not re-enter settling");
    const row = await r.store.get(r.key);
    assert.equal(row?.state, "pending");
    assert.equal(row?.product, "paid_check");
  });

  test("pro_usdc pending is not reclaimed by claim: a signature that may have been sent is never sent again", async () => {
    const { db, sql, store } = await setup();
    const accountId = await ensureAccount(db, sql);
    const r = await rowPendingPro(accountId);
    const tok = randomUUID();
    assert.equal(await r.store.claim(r.key, r.row.authHash, tok), null);
    assert.equal((await r.store.get(r.key))?.state, "pending");
  });

  test("two concurrent claims with the same auth_hash: exactly one lease", async () => {
    const { db, sql, store } = await setup();
    const accountId = await ensureAccount(db, sql);
    const f = freshPro(accountId);
    assert.equal(await store.insertReceived(f.row), true);
    const tokens = Array.from({ length: 2 }, () => randomUUID());
    const got = await Promise.all(tokens.map((t) => store.claim(f.key, f.row.authHash, t)));
    assert.equal(got.filter(Boolean).length, 1);
  });

  test("20 concurrent claims of one pro_usdc received row: exactly one lease", async () => {
    const { db, sql, store } = await setup();
    const accountId = await ensureAccount(db, sql);
    const f = freshPro(accountId);
    assert.equal(await store.insertReceived(f.row), true);
    const got = await Promise.all(Array.from({ length: 20 }, () => store.claim(f.key, f.row.authHash, randomUUID())));
    assert.equal(got.filter(Boolean).length, 1);
  });

  test("two overlapping fulfillProGrant on separate connections extend pro_until by 60 days (GREATEST)", async () => {
    const { db, sql, store } = await setup();
    const accountId = await ensureAccount(db, sql);
    const nowIso = new Date(T1).toISOString();
    const txs = ["0x" + "11".repeat(32), "0x" + "22".repeat(32)];
    const keys = [freshPro(accountId), freshPro(accountId)];
    for (let i = 0; i < 2; i++) {
      assert.equal(await store.insertReceived(keys[i]!.row), true);
      const token = randomUUID();
      assert.ok(await store.claim(keys[i]!.key, keys[i]!.row.authHash, token));
      assert.equal(await store.markSending(keys[i]!.key, token), true);
      assert.equal(
        await store.finishSettled(keys[i]!.key, token, {
          tx: txs[i]!,
          paymentResponse: "e30",
          ledger: { ...PRO_LEDGER, payer: keys[i]!.row.payer, isOwnWallet: false },
        }),
        true,
      );
    }
    const postgres = (await import("postgres")).default;
    const { drizzle } = await import("drizzle-orm/postgres-js");
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    const left = postgres(TEST_DB!, { max: 1 });
    const right = postgres(TEST_DB!, { max: 1 });
    try {
      const s1 = createPgPaymentStore(drizzle(left));
      const s2 = createPgPaymentStore(drizzle(right));
      await Promise.all([
        s1.fulfillProGrant(keys[0]!.key, nowIso, 30),
        s2.fulfillProGrant(keys[1]!.key, nowIso, 30),
      ]);
    } finally {
      await left.end();
      await right.end();
    }
    const acc = rowsOf(await db.execute(sql`SELECT pro_until FROM accounts WHERE id = ${accountId}::uuid`))[0]!;
    const untilMs = new Date(String(acc.pro_until)).getTime();
    assert.equal(untilMs - T1, 60 * DAY_MS);
  });

  test("L1 own-wallet Pro ledger rows are left out of pro_usdc_30d weekly count", async () => {
    const { db, sql } = await setup();
    await db.execute(sql`DELETE FROM x402_overage_payments`);
    await db.execute(sql`DELETE FROM client_usage_paid_daily`);
    const payers = [
      "0x1111111111111111111111111111111111111111",
      "0x2222222222222222222222222222222222222222",
      "0x3333333333333333333333333333333333333333",
      "0x4444444444444444444444444444444444444444",
    ];
    const paidPayers = [
      "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "0xcccccccccccccccccccccccccccccccccccccccc",
    ];
    for (let i = 0; i < paidPayers.length; i++) {
      const tx = `0x${(i + 10).toString(16).padStart(64, "0")}`;
      await db.execute(sql`
        INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet, settled_at)
        VALUES (${NETWORK}, 'x402', ${paidPayers[i]}, '2000', ${tx}, 'paid:check', false,
                '2026-12-10T00:00:00Z'::timestamptz)
      `);
    }
    await db.execute(sql`
      INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet, settled_at)
      VALUES (${NETWORK}, 'x402', '0xdddddddddddddddddddddddddddddddddddddddd', '2000', ${"0x" + "ee".repeat(32)}, 'paid:check', true,
              '2026-12-10T00:00:00Z'::timestamptz)
    `);
    const { loadWeeklyClientUsage } = await import("@/lib/api/client-usage-weekly");
    const at = new Date("2026-12-10T12:00:00.000Z");
    const before = await loadWeeklyClientUsage({ ok: true, weekStart: "2026-12-07", weekEnd: "2026-12-14" }, at);
    const paidLedgerBefore = before.paid_ledger;
    for (let i = 0; i < payers.length; i++) {
      const tx = `0x${(i + 1).toString(16).padStart(64, "0")}`;
      await db.execute(sql`
        INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet, settled_at)
        VALUES (${NETWORK}, 'x402', ${payers[i]}, '49000000', ${tx}, 'pro:usdc-30d', ${i === 3},
                '2026-12-10T00:00:00Z'::timestamptz)
      `);
    }
    const week = await loadWeeklyClientUsage({ ok: true, weekStart: "2026-12-07", weekEnd: "2026-12-14" }, at);
    assert.deepEqual(week.paid_ledger, paidLedgerBefore);
    assert.deepEqual(week.paid_ledger, { calls: 4, own_wallet_calls: 1, amount_atomic: "8000", withheld: false });
    assert.equal(week.pro_usdc_30d?.withheld, false);
    assert.equal(week.pro_usdc_30d?.purchases, 3);
    assert.equal(week.pro_usdc_30d?.amount_atomic, "147000000");
  });

  test("auth read treats pro_until equal to now as free and keeps stripe, scale, and comped", async () => {
    const { db, sql } = await setup();
    const id = await ensureAccount(db, sql);
    const now = new Date("2026-06-01T00:00:00.000Z");
    const { planEnforcedForKey } = await import("@/lib/billing/enforced-plan");
    await db.execute(sql`
      UPDATE accounts
      SET plan = 'pro', stripe_subscription_id = NULL, pro_until = ${now.toISOString()}::timestamptz
      WHERE id = ${id}::uuid
    `);
    assert.equal(await planEnforcedForKey("pro", id, now), "free");
    await db.execute(sql`
      UPDATE accounts SET pro_until = ${new Date(now.getTime() + 1).toISOString()}::timestamptz WHERE id = ${id}::uuid
    `);
    assert.equal(await planEnforcedForKey("pro", id, now), "pro");
    await db.execute(sql`
      UPDATE accounts
      SET stripe_subscription_id = 'sub_123', pro_until = ${now.toISOString()}::timestamptz
      WHERE id = ${id}::uuid
    `);
    assert.equal(await planEnforcedForKey("pro", id, now), "pro");
    assert.equal(await planEnforcedForKey("scale", id, now), "scale");
    await db.execute(sql`
      UPDATE accounts SET stripe_subscription_id = NULL, pro_until = NULL WHERE id = ${id}::uuid
    `);
    assert.equal(await planEnforcedForKey("pro", id, now), "pro");
  });

  test("released pro keeps valid_before: it blocks and can be claimed only while that time is ahead", async () => {
    const { db, sql, store } = await setup();
    const future = Math.floor(Date.now() / 1000) + 3_600;
    const accountId = randomUUID();
    const live = freshPro(accountId);
    live.row.validBefore = future;
    live.row.validAfter = future - 100;
    assert.equal(await store.insertReceived(live.row), true);
    const token = randomUUID();
    assert.ok(await store.claim(live.key, live.row.authHash, token));
    assert.equal(await store.markSending(live.key, token), true);
    assert.equal(await store.finishReleased(live.key, token, "insufficient_funds"), true);
    const kept = await store.get(live.key);
    assert.equal(kept?.state, "released");
    assert.equal(kept?.validBefore, future);
    const open = await store.listOpenProRows(accountId, 10);
    assert.equal(open.length, 1);
    assert.equal(open[0]?.validBefore, future);
    const reclaimed = await store.claim(live.key, live.row.authHash, randomUUID());
    assert.equal(reclaimed?.state, "settling");
    assert.equal(reclaimed?.leaseActive, true);

    const pastAccount = randomUUID();
    const past = freshPro(pastAccount);
    assert.equal(await store.insertReceived(past.row), true);
    const pastToken = randomUUID();
    assert.ok(await store.claim(past.key, past.row.authHash, pastToken));
    assert.equal(await store.markSending(past.key, pastToken), true);
    assert.equal(await store.finishReleased(past.key, pastToken, "insufficient_funds"), true);
    assert.equal((await store.get(past.key))?.validBefore, 2_000);
    assert.equal((await store.listOpenProRows(pastAccount, 10)).length, 0);
    assert.equal(await store.claim(past.key, past.row.authHash, randomUUID()), null);
    assert.equal((await store.get(past.key))?.state, "released");

    const paid = freshPaidCheck();
    assert.equal(await store.insertReceived(paid.row), true);
    const paidToken = randomUUID();
    assert.ok(await store.claim(paid.key, paid.row.authHash, paidToken));
    assert.equal(await store.finishReleased(paid.key, paidToken, "insufficient_funds"), true);
    assert.equal(await store.claim(paid.key, paid.row.authHash, randomUUID()), null);

    const n = Number(rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM payment_authorizations`))[0]?.n ?? 0);
    const read = await store.listProRowsToResolve(n + 1);
    assert.equal(read.some((r) => r.nonce === past.key.nonce && r.state === "released"), true);
    assert.equal(read.some((r) => r.nonce === live.key.nonce), false, "the reclaimed row holds a live lease");
  });

  test("a live settling lease is listed as an open Pro row and is not chain-read", async () => {
    const { db, sql, store } = await setup();
    const accountId = randomUUID();
    const f = freshPro(accountId);
    const ahead = Math.floor(Date.now() / 1000) + 600;
    f.row.validBefore = ahead;
    f.row.validAfter = ahead - 100;
    assert.equal(await store.insertReceived(f.row), true);
    const claimed = await store.claim(f.key, f.row.authHash, randomUUID());
    assert.equal(claimed?.leaseActive, true);
    const open = await store.listOpenProRows(accountId, 10);
    assert.equal(open.some((r) => r.nonce === f.key.nonce && r.leaseActive), true);
    const n = Number(rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM payment_authorizations`))[0]?.n ?? 0);
    const read = await store.listProRowsToResolve(n + 1);
    assert.equal(read.some((r) => r.nonce === f.key.nonce), false);
  });

  test("unconfirmed list keeps a released row after valid_before, and the confirm window is only 60 seconds", async () => {
    const { store } = await setup();
    const { PRO_USDC_CONFIRM_SEC } = await import("@/lib/billing/pro-usdc-plan");
    const accountId = randomUUID();
    const nowSec = Math.floor(Date.now() / 1000);
    const past = freshPro(accountId);
    past.row.validBefore = nowSec - 10;
    past.row.validAfter = past.row.validBefore - 100;
    assert.equal(await store.insertReceived(past.row), true);
    const token = randomUUID();
    assert.ok(await store.claim(past.key, past.row.authHash, token));
    assert.equal(await store.markSending(past.key, token), true);
    assert.equal(await store.finishReleased(past.key, token, "insufficient_funds"), true);
    assert.equal((await store.listOpenProRows(accountId, 10)).length, 0);
    assert.equal((await store.listUnconfirmedProRows(accountId, 10)).some((r) => r.nonce === past.key.nonce), true);

    const settled = freshPro(accountId);
    const validBefore = nowSec - 10;
    settled.row.validBefore = validBefore;
    settled.row.validAfter = validBefore - 100;
    assert.equal(await store.insertReceived(settled.row), true);
    const token2 = randomUUID();
    assert.ok(await store.claim(settled.key, settled.row.authHash, token2));
    assert.equal(await store.markSending(settled.key, token2), true);
    assert.equal(
      await store.finishSettled(settled.key, token2, {
        tx: `0x${"ab".repeat(32)}`,
        paymentResponse: null,
        ledger: PRO_LEDGER,
      }),
      true,
    );
    const inside = await store.listSettledProInConfirmWindow(accountId, nowSec, PRO_USDC_CONFIRM_SEC, 10);
    assert.equal(inside.some((r) => r.nonce === settled.key.nonce), true);
    const after = await store.listSettledProInConfirmWindow(accountId, validBefore + PRO_USDC_CONFIRM_SEC, PRO_USDC_CONFIRM_SEC, 10);
    assert.equal(after.some((r) => r.nonce === settled.key.nonce), false);
  });

  test("old trigger answers 202 on a released resend with settle 0; the new SQL then settles that signature", async () => {
    applyFiles([
      "2026-11-30-paid-check.sql",
      "2026-12-11-ledger-payment-key.sql",
      "2026-12-11-payment-core.sql",
      "2026-12-11-pro-usdc-grants.sql",
    ]);
    try {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    const store = createPgPaymentStore(db);
    const accountId = await ensureAccount(db, sql);
    const nowSec = Math.floor(Date.now() / 1000);
    const validBefore = nowSec + 600;
    const { FakeBaseChain, facilitatorFor, headerFor, signAuthorization } = await import("./helpers/pro-usdc-fakes");
    const { handleProUsdc } = await import("@/lib/billing/pro-usdc-handler");
    const { NextRequest } = await import("next/server");
    const { PRO_USDC_PATH } = await import("@/lib/billing/pro-usdc-plan");
    const chain = new FakeBaseChain(() => Math.floor(Date.now() / 1000));
    const calls: { key: string; request: number }[] = [];
    let mode: "failed" | "settled" = "failed";
    const fac = facilitatorFor(chain, { mode: () => mode, calls, request: 0 });
    const signed = await signAuthorization({
      nonce: `0x${randomBytes(32).toString("hex")}` as `0x${string}`,
      validAfter: nowSec - 60,
      validBefore,
    });
    const header = headerFor(signed);
    const post = (sig: string) =>
      handleProUsdc(
        new NextRequest(`https://vet402.com${PRO_USDC_PATH}`, {
          method: "POST",
          headers: { authorization: "Bearer k", "PAYMENT-SIGNATURE": sig },
        }),
        {
          authenticate: (async () => ({ ok: true, ctx: { apiKeyId: randomUUID(), ownerId: accountId, plan: "free" } })) as never,
          loadAccount: async () => ({
            id: accountId,
            email: `${accountId}@pro-pg.example`,
            plan: "free",
            stripeCustomerId: null,
            stripeSubscriptionId: null,
            proUntil: null,
          }),
          schemaReady: async () => true,
          paymentStore: async () => store,
          resolver: null,
          ...fac,
          nowMs: () => Date.now(),
        },
      );
    const first = await post(header);
    assert.equal(first.status, 402, JSON.stringify(await first.clone().json()));
    const key = { network: NETWORK, payer: signed.from.toLowerCase(), nonce: signed.nonce.toLowerCase() };
    assert.equal((await store.get(key))?.state, "released");
    const settlesBefore = calls.length;
    const again = await post(header);
    assert.equal(again.status, 202);
    const body = await again.json();
    const until = new Date(validBefore * 1000).toISOString();
    assert.equal(body.error, "previous_authorization_live");
    assert.equal(body.charged, false);
    assert.equal(body.previous_authorization_valid_until, until);
    assert.match(String(body.detail), new RegExp(`valid until ${until.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    // 新しい署名を受けるのは、期限に確認の 60 秒を足した後。案内の時刻はそれと同じ。
    const newPaymentFrom = new Date((validBefore + 60) * 1000).toISOString();
    assert.ok(String(body.detail).includes(`You can start a new payment after ${newPaymentFrom}. Pay again then.`), String(body.detail));
    assert.equal(calls.length, settlesBefore);
    const held = await store.get(key);
    assert.equal(held?.state, "released");
    assert.equal(held?.settleCalls, 1);

    applyFiles(["2026-12-12-payment-core-released-resend.sql"]);
    applyFiles(["2026-12-12-payment-core-released-resend.sql"]);
    mode = "settled";
    const paid = await post(header);
    assert.equal(paid.status, 200, JSON.stringify(await paid.clone().json()));
    assert.equal(calls.length, settlesBefore + 1);
    assert.equal((await store.get(key))?.state, "settled");
    } finally {
      applyFiles(["2026-12-12-payment-core-released-resend.sql"]);
    }
  });
}