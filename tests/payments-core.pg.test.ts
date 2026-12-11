// 2026-12-10 D1 B2: 支払いの芯の表 payment_authorizations のトリガーを実 Postgres で確かめる。
//   - SQL（2026-11-30 → ledger-payment-key → payment-core）を 2 回流しても通る
//   - DELETE・TRUNCATE・machine.ts に無い遷移（後戻り）・台帳なしの settled・有効なリースの横取り・
//     呼び出し回数を減らす／リースなしで増やす → どれも例外
//   - machine.ts の表にある遷移は通る。20 本同時の claim でリースは 1 つ
//   - 台帳の挿入だけが落ちると、settled にならない（I11）
// TEST_DATABASE_URL required — run via npm run test:db.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("payment core DB (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  // Pro grants SQL alters accounts. This file tests the payment core only, so a
  // database without accounts can still run it. Pro SQL is applied by the Pro pg tests.
  const SQL_FILES = [
    "2026-11-30-paid-check.sql",
    "2026-12-11-ledger-payment-key.sql",
    "2026-12-11-payment-core.sql",
    "2026-12-12-payment-core-released-resend.sql",
    "2026-12-12-paid-find-product.sql",
  ];

  /** 本番と同じ入口（psql -v ON_ERROR_STOP=1 -f）で流す。BEGIN/COMMIT を含むので postgres-js のプールでは流せない。 */
  const applySql = () => {
    for (const f of SQL_FILES) execFileSync("psql", [TEST_DB!, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", f)], { stdio: "pipe" });
  };
  let applied = false;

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

  const PAYTO = "0x1111111111111111111111111111111111111111";
  const LEDGER = { rail: "x402" as const, payer: null, route: "paid-check", isOwnWallet: false };
  const fresh = () => {
    const payer = `0x${randomBytes(20).toString("hex")}`;
    const nonce = `0x${randomBytes(32).toString("hex")}`;
    return {
      key: { network: "eip155:8453", payer, nonce },
      row: {
        network: "eip155:8453",
        payer,
        nonce,
        authHash: `0x${randomBytes(32).toString("hex")}`,
        payTo: PAYTO,
        asset: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        valueAtomic: "2000",
        validAfter: 1_000,
        validBefore: 2_000,
        product: "paid_check" as const,
        bindingKind: "target" as const,
        bindingValue: "GET https://vet402.com/api/v1/paid/check?url=x",
      },
    };
  };
  const rowsOf = (raw: unknown) => (Array.isArray(raw) ? raw : (raw as { rows: unknown[] }).rows) as Record<string, unknown>[];

  /** 例外で拒まれたら、その文を返す（拒まれなければ null）。 */
  async function refused(run: () => Promise<unknown>): Promise<string | null> {
    try {
      await run();
      return null;
    } catch (err) {
      const e = err as { message?: string; cause?: { message?: string } };
      return `${e.message ?? ""} ${e.cause?.message ?? ""}`;
    }
  }

  test("the payment-core SQL files run twice in a row without error", async () => {
    const { db, sql } = await setup();
    applySql(); // 2 回目
    const t = rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = 'payment_authorizations'::regclass AND NOT tgisinternal`));
    assert.equal(t[0].n, 3);
  });

  /** 行を指定の状態にする（machine.ts の道を store で辿る）。 */
  async function rowIn(state: string) {
    const { db, sql, store } = await setup();
    const f = fresh();
    assert.equal(await store.insertReceived(f.row), true);
    if (state === "received") return { db, sql, store, ...f };
    if (state === "failed") {
      assert.equal(await store.resolveFailed(f.key, "expired_unused"), true);
      return { db, sql, store, ...f };
    }
    const token = randomUUID();
    assert.ok(await store.claim(f.key, f.row.authHash, token));
    if (state === "settling") return { db, sql, store, token, ...f };
    if (state === "released") {
      assert.equal(await store.finishReleased(f.key, token, "insufficient_funds"), true);
      return { db, sql, store, ...f };
    }
    assert.equal(await store.markSending(f.key, token), true);
    if (state === "pending") {
      assert.equal(await store.finishPending(f.key, token, "settle_unknown:status 500"), true);
      return { db, sql, store, ...f };
    }
    if (state === "settled") {
      assert.equal(await store.finishSettled(f.key, token, { tx: `0x${randomBytes(32).toString("hex")}`, paymentResponse: "e30", ledger: LEDGER }), true);
      return { db, sql, store, ...f };
    }
    throw new Error(state);
  }

  /** 状態だけを変える生の UPDATE（CHECK を満たす列も一緒に入れ、拒むのがトリガーであることを確かめる）。 */
  function moveSql(sql: typeof import("drizzle-orm").sql, k: { payer: string; nonce: string }, to: string) {
    const cols: Record<string, string> = {
      received: "state = 'received', lease_token = NULL, lease_until = NULL",
      settling: "state = 'settling', lease_token = gen_random_uuid(), lease_until = now() + interval '62 seconds'",
      pending: "state = 'pending', lease_token = NULL, lease_until = NULL",
      released: "state = 'released', release_reason = 'x', released_at = now(), lease_token = NULL, lease_until = NULL",
      settled: "state = 'settled', tx = '0x" + "ee".repeat(32) + "', evidence = 'chain_pair', settled_at = now(), lease_token = NULL, lease_until = NULL",
      failed: "state = 'failed', failure_reason = 'canceled', failed_at = now(), lease_token = NULL, lease_until = NULL",
    };
    return sql`UPDATE payment_authorizations SET ${sql.raw(cols[to])} WHERE network = 'eip155:8453' AND payer = ${k.payer} AND nonce = ${k.nonce}`;
  }

  test("every transition outside machine.ts is refused by the trigger (back moves, out of settled/failed)", async () => {
    const { PAYMENT_STATES, TRANSITIONS } = await import("@/lib/payments/core/machine");
    let refusedCount = 0;
    for (const from of PAYMENT_STATES) {
      for (const to of PAYMENT_STATES) {
        if (from === to || TRANSITIONS[from].includes(to)) continue;
        const r = await rowIn(from);
        const msg = await refused(() => r.db.execute(moveSql(r.sql, r.key, to)));
        assert.ok(msg && /rule [34]/.test(msg), `${from} -> ${to} must be refused, got ${msg}`);
        refusedCount++;
      }
    }
    // received→pending, settling→received, pending→received/released, released→received/pending, settled→5, failed→5
    // released→settling は表にある。2026-12-12 の関数が pro_usdc かつ valid_before が先のときだけ許す（paid_check と期限後は下の試験）。
    assert.equal(refusedCount, 1 + 1 + 2 + 2 + 5 + 5);
  });

  test("released -> settling is refused for paid_check and for a window that has already ended", async () => {
    const r = await rowIn("released");
    const msg = await refused(() => r.db.execute(moveSql(r.sql, r.key, "settling")));
    assert.match(msg ?? "", /released -> settling refused/);
  });

  test("DELETE and TRUNCATE are refused", async () => {
    const r = await rowIn("pending");
    assert.match(
      (await refused(() => r.db.execute(r.sql`DELETE FROM payment_authorizations WHERE payer = ${r.key.payer} AND nonce = ${r.key.nonce}`))) ?? "",
      /DELETE refused/,
    );
    assert.match((await refused(() => r.db.execute(r.sql`TRUNCATE payment_authorizations`))) ?? "", /TRUNCATE refused/);
    const still = rowsOf(await r.db.execute(r.sql`SELECT state FROM payment_authorizations WHERE payer = ${r.key.payer} AND nonce = ${r.key.nonce}`));
    assert.equal(still.length, 1);
  });

  test("a settled row with no ledger row is refused at the end of the statement (rule 9)", async () => {
    const r = await rowIn("received");
    const msg = await refused(() => r.db.execute(moveSql(r.sql, r.key, "settled")));
    assert.match(msg ?? "", /settled without a ledger row/);
    const row = await r.store.get(r.key);
    assert.equal(row?.state, "received");
  });

  test("a live lease cannot be taken over; an expired one can, only before anything was sent", async () => {
    const r = await rowIn("settling");
    assert.equal(await r.store.claim(r.key, r.row.authHash, randomUUID()), null, "store: the second claim loses");
    const msg = await refused(() =>
      r.db.execute(r.sql`UPDATE payment_authorizations SET lease_token = gen_random_uuid() WHERE payer = ${r.key.payer} AND nonce = ${r.key.nonce}`),
    );
    assert.match(msg ?? "", /live lease taken over/);
    // 切れたリース（まだ一度も送っていない）は引き継げる
    await r.db.execute(r.sql`ALTER TABLE payment_authorizations DISABLE TRIGGER payment_authorizations_guard`);
    try {
      await r.db.execute(r.sql`UPDATE payment_authorizations SET lease_until = now() - interval '1 second' WHERE payer = ${r.key.payer} AND nonce = ${r.key.nonce}`);
    } finally {
      await r.db.execute(r.sql`ALTER TABLE payment_authorizations ENABLE TRIGGER payment_authorizations_guard`);
    }
    assert.ok(await r.store.claim(r.key, r.row.authHash, randomUUID()), "an expired lease with no send is taken over");
  });

  test("call counters never go down, and settle_calls rises only under a live lease", async () => {
    const r = await rowIn("pending");
    assert.match(
      (await refused(() => r.db.execute(r.sql`UPDATE payment_authorizations SET settle_calls = 0 WHERE payer = ${r.key.payer} AND nonce = ${r.key.nonce}`))) ?? "",
      /counters went down/,
    );
    assert.match(
      (await refused(() => r.db.execute(r.sql`UPDATE payment_authorizations SET settle_calls = settle_calls + 1 WHERE payer = ${r.key.payer} AND nonce = ${r.key.nonce}`))) ?? "",
      /without a live lease/,
    );
    assert.match(
      (await refused(() => r.db.execute(r.sql`UPDATE payment_authorizations SET first_sent_at = now() + interval '1 day' WHERE payer = ${r.key.payer} AND nonce = ${r.key.nonce}`))) ?? "",
      /write-once/,
    );
  });

  test("a settled row only takes fulfilled_at / chain_confirmed_at once", async () => {
    const r = await rowIn("settled");
    await r.db.execute(r.sql`UPDATE payment_authorizations SET chain_confirmed_at = now() WHERE payer = ${r.key.payer} AND nonce = ${r.key.nonce}`);
    assert.match(
      (await refused(() => r.db.execute(r.sql`UPDATE payment_authorizations SET chain_confirmed_at = now() + interval '1 day' WHERE payer = ${r.key.payer} AND nonce = ${r.key.nonce}`))) ?? "",
      /settled is final/,
    );
    assert.match(
      (await refused(() => r.db.execute(r.sql`UPDATE payment_authorizations SET tx = ${"0x" + "dd".repeat(32)} WHERE payer = ${r.key.payer} AND nonce = ${r.key.nonce}`))) ?? "",
      /settled is final/,
    );
  });

  test("the transitions machine.ts allows go through the store (settled has its ledger row; released -> settled by the chain)", async () => {
    const r = await rowIn("settled");
    const led = rowsOf(await r.db.execute(r.sql`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${`eip155:8453:${r.key.payer}:${r.key.nonce}`}`));
    assert.equal(led[0].n, 1);
    const rel = await rowIn("released");
    assert.equal(await rel.store.resolveSettled(rel.key, { tx: `0x${randomBytes(32).toString("hex")}`, ledger: LEDGER }), true);
    assert.equal((await rel.store.get(rel.key))?.state, "settled");
    const pend = await rowIn("pending");
    assert.equal(await pend.store.resolveFailed(pend.key, "expired_unused"), true);
    assert.equal((await pend.store.get(pend.key))?.failureReason, "expired_unused");
  });

  test("20 concurrent claims of one row: exactly one lease", async () => {
    const r = await rowIn("received");
    const got = await Promise.all(Array.from({ length: 20 }, () => r.store.claim(r.key, r.row.authHash, randomUUID())));
    assert.equal(got.filter(Boolean).length, 1);
  });

  test("I11: the ledger insert failing rolls the whole statement back; the row is not settled", async () => {
    const r = await rowIn("settling");
    const token = (r as { token?: string }).token!;
    assert.equal(await r.store.markSending(r.key, token), true);
    await r.db.execute(r.sql.raw(`
      CREATE OR REPLACE FUNCTION test_fail_ledger() RETURNS trigger AS $$
      BEGIN IF NEW.route = 'fail-ledger-test' THEN RAISE EXCEPTION 'ledger insert failed (test)'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql;
      DROP TRIGGER IF EXISTS test_fail_ledger ON x402_overage_payments;
      CREATE TRIGGER test_fail_ledger BEFORE INSERT ON x402_overage_payments FOR EACH ROW EXECUTE FUNCTION test_fail_ledger();`));
    try {
      const msg = await refused(() =>
        r.store.finishSettled(r.key, token, { tx: `0x${randomBytes(32).toString("hex")}`, paymentResponse: "e30", ledger: { ...LEDGER, route: "fail-ledger-test" } }),
      );
      assert.match(msg ?? "", /ledger insert failed/);
    } finally {
      await r.db.execute(r.sql.raw(`DROP TRIGGER IF EXISTS test_fail_ledger ON x402_overage_payments; DROP FUNCTION IF EXISTS test_fail_ledger();`));
    }
    const row = await r.store.get(r.key);
    assert.equal(row?.state, "settling");
    assert.equal(row?.tx, null);
  });
}
