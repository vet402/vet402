// S7-1 invoice store against Postgres. Design tests 1–24 (DB/state).
// TEST_DATABASE_URL required.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "@/lib/db/schema";
import { createInvoiceSchema } from "./helpers/invoice-db";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const SHARED_DB = process.env.TEST_DATABASE_URL;

if (!SHARED_DB) {
  test("invoices DB (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(SHARED_DB);
  const own = createInvoiceSchema(SHARED_DB, "invoice_store_test");
  const TEST_DB = own.url;
  after(own.drop);
  // getDb は 2 つが同じ時だけつなぐ。どちらも同じ試験の DB の、自分のスキーマ。
  process.env.DATABASE_URL = TEST_DB;
  process.env.TEST_DATABASE_URL = TEST_DB;

  const NETWORK = "eip155:84532";
  const ASSET = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
  const PAY_TO = "0x2222222222222222222222222222222222222222";

  async function setup() {
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    return { db, sql, store: createPgPaymentStore(db) };
  }

  function freshPayerNonce() {
    return {
      payer: `0x${randomBytes(20).toString("hex")}`,
      nonce: `0x${randomBytes(32).toString("hex")}`,
    };
  }

  async function openInvoice(db: Awaited<ReturnType<typeof setup>>["db"], expiresInMs = 3600_000) {
    const { insertOpenInvoice } = await import("@/lib/invoices/store");
    const id = randomUUID();
    const sellerId = randomUUID();
    const expiresAt = new Date(Date.now() + expiresInMs);
    assert.equal(
      await insertOpenInvoice(db, {
        id,
        sellerId,
        network: NETWORK,
        asset: ASSET,
        payTo: PAY_TO,
        amountAtomic: "500000",
        expiresAt,
      }),
      true,
    );
    return { id, sellerId, expiresAt };
  }

  async function receivedAuth(
    db: Awaited<ReturnType<typeof setup>>["db"],
    invoiceId: string,
    key = freshPayerNonce(),
    value = "500000",
  ) {
    const { insertReceivedInvoiceAuth } = await import("@/lib/invoices/store");
    const authHash = `0x${randomBytes(32).toString("hex")}`;
    const nowSec = Math.floor(Date.now() / 1000);
    assert.equal(
      await insertReceivedInvoiceAuth(db, {
        ...key,
        network: NETWORK,
        authHash,
        payTo: PAY_TO,
        asset: ASSET,
        valueAtomic: value,
        validAfter: nowSec - 10,
        validBefore: nowSec + 3600,
        invoiceId,
      }),
      true,
    );
    return { ...key, network: NETWORK, authHash };
  }

  const rowsOf = (raw: unknown) => (Array.isArray(raw) ? raw : (raw as { rows: unknown[] }).rows) as Record<string, unknown>[];

  function dbFromPg(pg: postgres.Sql | postgres.TransactionSql) {
    return drizzle(pg as postgres.Sql, { schema });
  }

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const chainHead = (timestamp: number, confirmations = 12) => ({
    hash: `0x${"aa".repeat(32)}`,
    timestamp,
    confirmations,
  });

  const chainUnknown = (
    timestamp = Math.floor(Date.now() / 1000),
    nonceUsed = false,
    confirmations = 12,
  ) => ({
    block: chainHead(timestamp, confirmations),
    nonceUsed,
    nonceTx: null,
    transfer: { kind: "unknown" as const },
  });

  const chainMatched = (
    tx: string,
    from: string,
    timestamp = Math.floor(Date.now() / 1000),
    amountAtomic = "500000",
    asset = ASSET,
    confirmations = 12,
  ) => ({
    block: chainHead(timestamp, confirmations),
    nonceUsed: true,
    nonceTx: tx,
    transfer: { kind: "matched" as const, tx, from, to: PAY_TO, amountAtomic, asset },
  });

  const chainForNonce = (nonce: string, view: ReturnType<typeof chainMatched> | ReturnType<typeof chainUnknown> | Awaited<ReturnType<import("@/lib/invoices/types").InvoiceChainReader>>) => {
    return async (q: { nonce: string }) => (q.nonce === nonce ? view : chainUnknown());
  };

  /** 同時 100 試行を最大 40 接続のチャンクで回す（接続上限）。 */
  async function runConcurrentChunks<T>(count: number, fn: (i: number, pg: postgres.Sql) => Promise<T>): Promise<T[]> {
    const chunk = 40;
    const out: T[] = [];
    for (let start = 0; start < count; start += chunk) {
      const size = Math.min(chunk, count - start);
      const clients = Array.from({ length: size }, () => postgres(TEST_DB, { max: 1 }));
      const part = await Promise.all(clients.map((c, j) => fn(start + j, c)));
      await Promise.all(clients.map((c) => c.end()));
      out.push(...part);
    }
    return out;
  }

  test("invoice SQL runs twice", async () => {
    await setup();
    execFileSync(
      "psql",
      [TEST_DB, "-q", "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql/2027-01-01-invoices.sql")],
      { stdio: "pipe" },
    );
  });

  test("S7-T1: two payment keys contend for one open invoice — one take wins", async () => {
    const { db } = await setup();
    const inv = await openInvoice(db);
    const a = await receivedAuth(db, inv.id);
    const b = await receivedAuth(db, inv.id);
    const results = await runConcurrentChunks(100, async (_i, pg) => {
      const key = _i % 2 === 0 ? a : b;
      const { takeInvoice } = await import("@/lib/invoices/store");
      return takeInvoice(dbFromPg(pg), inv.id, key);
    });
    const wins = results.filter(Boolean);
    assert.ok(wins.length >= 1);
    const keys = new Set(wins.map((w) => w!.paymentKey));
    assert.equal(keys.size, 1);
  });

  test("S7-T2: same signature re-entry after take does not double-settle without claim", async () => {
    const { db, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice } = await import("@/lib/invoices/store");
    const proof = await takeInvoice(db, inv.id, auth);
    assert.ok(proof);
    const again = await takeInvoice(db, inv.id, auth);
    assert.ok(again);
    const row = await store.get(auth);
    assert.equal(row?.state, "received");
    assert.equal(row?.settleCalls, 0);
  });

  test("S7-T3: after release from settling, another payment key cannot take paid slot", async () => {
    const { db } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, releaseInvoiceWithAuthFailed, markInvoicePaid } = await import("@/lib/invoices/store");
    assert.ok(await takeInvoice(db, inv.id, auth));
    assert.ok(
      await releaseInvoiceWithAuthFailed(db, {
        invoiceId: inv.id,
        key: auth,
        leaseToken: null,
        blocked: false,
      }),
    );
    const other = await receivedAuth(db, inv.id);
    assert.ok(await takeInvoice(db, inv.id, other));
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const paid = await markInvoicePaid(db, { invoiceId: inv.id, key: other, tx, payer: other.payer });
    assert.equal(paid.invoicePaid, true);
    const third = await receivedAuth(db, inv.id);
    assert.equal(await takeInvoice(db, inv.id, third), null);
  });

  test("S7-T4: ledger ON CONFLICT keeps one row on paid retry", async () => {
    const { db, sql } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, markInvoicePaid } = await import("@/lib/invoices/store");
    assert.ok(await takeInvoice(db, inv.id, auth));
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const pk = `${auth.network}:${auth.payer}:${auth.nonce}`;
    await markInvoicePaid(db, { invoiceId: inv.id, key: auth, tx, payer: auth.payer });
    await markInvoicePaid(db, { invoiceId: inv.id, key: auth, tx, payer: auth.payer });
    const led = rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${pk}`));
    assert.equal(led[0].n, 1);
  });

  test("S7-T7: open invoice cancelled when wallet blocked on release", async () => {
    const { db } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, releaseInvoiceWithAuthFailed, getInvoice } = await import("@/lib/invoices/store");
    assert.ok(await takeInvoice(db, inv.id, auth));
    assert.ok(
      await releaseInvoiceWithAuthFailed(db, {
        invoiceId: inv.id,
        key: auth,
        leaseToken: null,
        blocked: true,
      }),
    );
    const row = await getInvoice(db, inv.id);
    assert.equal(row?.status, "cancelled");
    assert.equal(row?.cancelReason, "wallet_blocked");
  });

  test("S7-T8: paid invoice rejects another take", async () => {
    const { db } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, markInvoicePaid } = await import("@/lib/invoices/store");
    assert.ok(await takeInvoice(db, inv.id, auth));
    const tx = `0x${randomBytes(32).toString("hex")}`;
    await markInvoicePaid(db, { invoiceId: inv.id, key: auth, tx, payer: auth.payer });
    const other = await receivedAuth(db, inv.id);
    assert.equal(await takeInvoice(db, inv.id, other), null);
  });

  test("S7-T10: sweep marks paid from chain transfer without facilitator", async () => {
    const { db } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    assert.ok(await takeInvoice(db, inv.id, auth));
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const r = await sweepInvoices({
      db,
      readChain: async () => chainMatched(tx, auth.payer),
    });
    assert.equal(r.paid, 1);
    assert.equal((await getInvoice(db, inv.id))?.status, "paid");
    assert.equal((await getInvoice(db, inv.id))?.paidTx, tx);
  });

  test("S7-T12: take then claim allows one lease; second claim loses", async () => {
    const { db, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice } = await import("@/lib/invoices/store");
    const { claimInvoiceAuthorization } = await import("@/lib/invoices/claim");
    const proof = await takeInvoice(db, inv.id, auth);
    assert.ok(proof);
    const t1 = randomUUID();
    const t2 = randomUUID();
    assert.ok(await claimInvoiceAuthorization(store, proof, auth, auth.authHash, t1));
    assert.equal(await claimInvoiceAuthorization(store, proof, auth, auth.authHash, t2), null);
  });

  test("S7-T13: sweep releases unused authorization to open invoice", async () => {
    const { db } = await setup();
    const inv = await openInvoice(db);
    const nowSec = Math.floor(Date.now() / 1000);
    const key = freshPayerNonce();
    const { insertReceivedInvoiceAuth } = await import("@/lib/invoices/store");
    const authHash = `0x${randomBytes(32).toString("hex")}`;
    const validBefore = nowSec - 30;
    assert.equal(
      await insertReceivedInvoiceAuth(db, {
        ...key,
        network: NETWORK,
        authHash,
        payTo: PAY_TO,
        asset: ASSET,
        valueAtomic: "500000",
        validAfter: validBefore - 3600,
        validBefore,
        invoiceId: inv.id,
      }),
      true,
    );
    const auth = { ...key, network: NETWORK, authHash };
    const { takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    assert.ok(await takeInvoice(db, inv.id, auth));
    const r = await sweepInvoices({
      db,
      readChain: async () => chainUnknown(validBefore, false),
    });
    assert.equal(r.released, 1);
    assert.equal((await getInvoice(db, inv.id))?.status, "open");
  });

  test("S7-T14: concurrent mark paid and sweep leave one ledger row", async () => {
    const { db, sql } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, markInvoicePaid } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    assert.ok(await takeInvoice(db, inv.id, auth));
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const pk = `${auth.network}:${auth.payer}:${auth.nonce}`;
    const view = chainMatched(tx, auth.payer);
    const results = await runConcurrentChunks(100, async (_i, pg) => {
      const dri = dbFromPg(pg);
      const a = markInvoicePaid(dri, { invoiceId: inv.id, key: auth, tx, payer: auth.payer });
      const b = sweepInvoices({ db: dri, readChain: async () => view, limit: 5 });
      const [p, s] = await Promise.all([a, b]);
      return { p, s };
    });
    assert.ok(results.some((r) => r.p.invoicePaid));
    const led = rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${pk}`));
    assert.equal(led[0].n, 1);
  });

  test("S7-T15: after release to open, same auth cannot take; fresh auth can", async () => {
    const { db } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, releaseInvoiceWithAuthFailed } = await import("@/lib/invoices/store");
    assert.ok(await takeInvoice(db, inv.id, auth));
    assert.ok(
      await releaseInvoiceWithAuthFailed(db, { invoiceId: inv.id, key: auth, leaseToken: null, blocked: false }),
    );
    assert.equal(await takeInvoice(db, inv.id, auth), null);
    const fresh = await receivedAuth(db, inv.id);
    assert.ok(await takeInvoice(db, inv.id, fresh));
  });

  test("S7-T16: transfer inside validBefore window keeps paid on sweep", async () => {
    const { db } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    assert.ok(await takeInvoice(db, inv.id, auth));
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const before = Math.floor(inv.expiresAt.getTime() / 1000) - 10;
    await sweepInvoices({
      db,
      readChain: async () => chainMatched(tx, auth.payer, before - 1),
    });
    assert.equal((await getInvoice(db, inv.id))?.status, "paid");
  });

  test("S7-T17: matched wrong amount on chain releases invoice and fails auth", async () => {
    const { db, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const other = await receivedAuth(db, inv.id);
    const { takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    assert.ok(await takeInvoice(db, inv.id, auth));
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const misuseView = {
      ...chainMatched(tx, auth.payer),
      nonceTx: tx,
      transfer: { kind: "matched" as const, tx, from: auth.payer, to: PAY_TO, amountAtomic: "1", asset: ASSET },
    };
    const r = await sweepInvoices({
      db,
      readChain: chainForNonce(auth.nonce, misuseView),
    });
    assert.ok(r.nonceMisuse >= 1);
    const row = await getInvoice(db, inv.id);
    assert.equal(row?.status, "open");
    assert.equal(row?.cancelReason, null);
    assert.equal((await store.get(auth))?.state, "failed");
    assert.ok(await takeInvoice(db, inv.id, other));
  });

  test("S7-T18: facilitator response then chain sweep marks paid once", async () => {
    const { db, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, getInvoice, recordInvoiceSettleResponse } = await import("@/lib/invoices/store");
    const { claimInvoiceAuthorization } = await import("@/lib/invoices/claim");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    const proof = await takeInvoice(db, inv.id, auth);
    assert.ok(proof);
    const token = randomUUID();
    assert.ok(await claimInvoiceAuthorization(store, proof, auth, auth.authHash, token));
    await store.markSending(auth, token);
    const tx = `0x${randomBytes(32).toString("hex")}`;
    assert.ok(
      await recordInvoiceSettleResponse(db, proof, {
        key: auth,
        leaseToken: token,
        tx,
        paymentResponse: "e30",
      }),
    );
    assert.equal((await getInvoice(db, inv.id))?.status, "settling");
    assert.equal((await store.get(auth))?.state, "pending");
    const emptyChain = chainUnknown();
    await sweepInvoices({ db, readChain: async () => emptyChain });
    assert.equal((await getInvoice(db, inv.id))?.status, "settling");
    const paidView = chainMatched(tx, auth.payer);
    const swept = await sweepInvoices({ db, readChain: async () => paidView });
    assert.equal(swept.paid, 1);
    assert.equal((await getInvoice(db, inv.id))?.status, "paid");
    assert.equal((await getInvoice(db, inv.id))?.paidTx, tx);
  });

  test("S7-T20: concurrent take and release does not leave orphan settling", async () => {
    const { db } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    await runConcurrentChunks(100, async (i, pg) => {
      const dri = dbFromPg(pg);
      const { takeInvoice, releaseInvoiceWithAuthFailed } = await import("@/lib/invoices/store");
      await takeInvoice(dri, inv.id, auth);
      if (i % 2 === 1) {
        await releaseInvoiceWithAuthFailed(dri, { invoiceId: inv.id, key: auth, leaseToken: null, blocked: false });
      }
    });
    const { getInvoice } = await import("@/lib/invoices/store");
    // 最後に書いたのが take なら settling が正しい。終わった認可が請求を押さえたまま残らないことだけを見る
    const { createPgPaymentStore } = await import("@/lib/payments/core/store-pg");
    if ((await getInvoice(db, inv.id))!.status === "settling")
      assert.match((await createPgPaymentStore(db).get(auth))!.state, /^(received|settling|pending)$/);
  });

  test("S7-T22: matched same amount from wrong payer releases invoice", async () => {
    const { db, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    assert.ok(await takeInvoice(db, inv.id, auth));
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const wrongFrom = `0x${randomBytes(20).toString("hex")}`;
    const r = await sweepInvoices({
      db,
      readChain: chainForNonce(auth.nonce, chainMatched(tx, wrongFrom)),
    });
    assert.ok(r.nonceMisuse >= 1);
    assert.equal((await getInvoice(db, inv.id))?.status, "open");
    assert.equal((await store.get(auth))?.state, "failed");
  });

  test("S7-T23: nonce used with unknown transfer leaves invoice unchanged", async () => {
    const { db, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    assert.ok(await takeInvoice(db, inv.id, auth));
    const r = await sweepInvoices({
      db,
      readChain: chainForNonce(auth.nonce, chainUnknown(Math.floor(Date.now() / 1000), true)),
    });
    assert.equal(r.nonceMisuse, 0);
    assert.equal((await getInvoice(db, inv.id))?.status, "settling");
    assert.equal((await store.get(auth))?.state, "received");
  });

  test("S7-T23b: nonce used with canceled transfer fails auth and opens invoice", async () => {
    const { db, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    assert.ok(await takeInvoice(db, inv.id, auth));
    const r = await sweepInvoices({
      db,
      readChain: chainForNonce(auth.nonce, (() => {
        const tx = `0x${randomBytes(32).toString("hex")}`;
        return {
          block: chainHead(Math.floor(Date.now() / 1000)),
          nonceUsed: true,
          nonceTx: tx,
          transfer: { kind: "canceled" as const, tx },
        };
      })()),
    });
    assert.ok(r.nonceMisuse >= 1);
    assert.equal((await getInvoice(db, inv.id))?.status, "open");
    assert.equal((await store.get(auth))?.state, "failed");
  });

  test("S7-T24: settled auth without invoice paid leaves invoice unchanged", async () => {
    const { db, sql } = await setup();
    const { insertOpenInvoice, expireOpenInvoice, markInvoicePaid } = await import("@/lib/invoices/store");
    const id = randomUUID();
    const sellerId = randomUUID();
    const expiresAt = new Date(Date.now() - 1000);
    assert.equal(
      await insertOpenInvoice(db, {
        id,
        sellerId,
        network: NETWORK,
        asset: ASSET,
        payTo: PAY_TO,
        amountAtomic: "500000",
        expiresAt,
      }),
      true,
    );
    const inv = { id, expiresAt };
    const auth = await receivedAuth(db, inv.id);
    await expireOpenInvoice(db, inv.id);
    const tx = `0x${randomBytes(32).toString("hex")}`;
    let blocked = false;
    try {
      await markInvoicePaid(db, { invoiceId: inv.id, key: auth, tx, payer: auth.payer });
    } catch {
      blocked = true;
    }
    assert.equal(blocked, true, "rule 9 rolls back settled when invoice does not become paid");
    const st = rowsOf(await db.execute(sql`SELECT status FROM invoices WHERE id = ${inv.id}::uuid`));
    assert.equal(st[0].status, "expired");
    const authRow = rowsOf(
      await db.execute(
        sql`SELECT state FROM payment_authorizations WHERE network = ${auth.network} AND payer = ${auth.payer} AND nonce = ${auth.nonce}`,
      ),
    );
    assert.equal(authRow[0].state, "received");
  });

  test("S7-T25: sweep reads every stuck row before repeating", async () => {
    const { db } = await setup();
    const ourNonces = new Set<string>();
    for (let i = 0; i < 5; i++) {
      const inv = await openInvoice(db);
      const auth = await receivedAuth(db, inv.id);
      ourNonces.add(auth.nonce);
      const { takeInvoice } = await import("@/lib/invoices/store");
      assert.ok(await takeInvoice(db, inv.id, auth));
    }
    const { sql } = await import("drizzle-orm");
    for (const nonce of ourNonces) {
      await db.execute(sql`
        INSERT INTO invoice_sweep_marks (payment_key, last_sweep_at)
        SELECT bound_payment_key, '1970-01-01T00:00:00Z'::timestamptz
        FROM invoices
        WHERE bound_payment_key LIKE ${"%" + nonce}
        ON CONFLICT (payment_key) DO UPDATE SET last_sweep_at = '1970-01-01T00:00:00Z'::timestamptz`);
    }
    const seen = new Set<string>();
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    for (let round = 0; round < 4; round++) {
      await sweepInvoices({
        db,
        limit: 2,
        readChain: async (q) => {
          if (ourNonces.has(q.nonce)) seen.add(q.nonce);
          return chainUnknown();
        },
      });
    }
    assert.equal(seen.size, 5, "each settling row is read once before any row is read twice");
  });

  test("S7-T26: paid on chain while invoice expired counts paidOutsideInvoice", async () => {
    const { db, store } = await setup();
    const { insertOpenInvoice, expireOpenInvoice, getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    const id = randomUUID();
    const expiresAt = new Date(Date.now() - 1000);
    assert.equal(
      await insertOpenInvoice(db, {
        id,
        sellerId: randomUUID(),
        network: NETWORK,
        asset: ASSET,
        payTo: PAY_TO,
        amountAtomic: "500000",
        expiresAt,
      }),
      true,
    );
    const auth = await receivedAuth(db, id);
    await expireOpenInvoice(db, id);
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const r = await sweepInvoices({
      db,
      readChain: async () => chainMatched(tx, auth.payer),
    });
    assert.equal(r.paidOutsideInvoice, 1);
    assert.equal((await getInvoice(db, id))?.status, "expired");
    assert.equal((await store.get(auth))?.state, "failed");
  });

  test("S7-T28: settled auth plus settling invoice paid via sweep without touching auth", async () => {
    const { db, sql, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, getInvoice, recordInvoiceSettleResponse } = await import("@/lib/invoices/store");
    const { claimInvoiceAuthorization } = await import("@/lib/invoices/claim");
    const { sweepInvoices, listInvoiceRowsToSweep } = await import("@/lib/invoices/sweep");
    const proof = await takeInvoice(db, inv.id, auth);
    assert.ok(proof);
    const token = randomUUID();
    assert.ok(await claimInvoiceAuthorization(store, proof, auth, auth.authHash, token));
    await store.markSending(auth, token);
    const tx = `0x${randomBytes(32).toString("hex")}`;
    assert.ok(await recordInvoiceSettleResponse(db, proof, { key: auth, leaseToken: token, tx, paymentResponse: "e30" }));
    assert.equal((await store.get(auth))?.state, "pending");
    const settledRows = rowsOf(
      await db.execute(sql`
        WITH upd AS (
          UPDATE payment_authorizations
          SET state = 'settled',
              tx = ${tx},
              facilitator_tx = ${tx},
              evidence = 'facilitator_tx',
              settled_at = now(),
              lease_token = NULL,
              lease_until = NULL
          WHERE network = ${auth.network}
            AND payer = ${auth.payer}
            AND nonce = ${auth.nonce}
            AND state = 'pending'
          RETURNING network, payer, nonce, value_atomic, tx
        ), led AS (
          INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet, payment_key)
          SELECT network, 'x402', ${auth.payer}, value_atomic::text, tx, 'invoice', false, network || ':' || payer || ':' || nonce
          FROM upd
          ON CONFLICT DO NOTHING
          RETURNING 1
        )
        SELECT (SELECT count(*)::int FROM upd) AS n, (SELECT count(*)::int FROM led) AS led_n`),
    );
    assert.equal(settledRows[0].n, 1);
    assert.equal((await store.get(auth))?.state, "settled");
    assert.equal((await getInvoice(db, inv.id))?.status, "settling");
    const pk = `${auth.network}:${auth.payer}:${auth.nonce}`;
    const ledBefore = rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${pk}`));
    assert.equal(ledBefore[0].n, 1);
    assert.ok((await listInvoiceRowsToSweep(db, 50)).some((row) => row.invoiceId === inv.id));
    const r = await sweepInvoices({
      db,
      readChain: chainForNonce(auth.nonce, chainMatched(tx, auth.payer)),
    });
    assert.ok(r.paid >= 1);
    assert.equal((await getInvoice(db, inv.id))?.status, "paid");
    assert.equal((await store.get(auth))?.state, "settled");
    const r2 = await sweepInvoices({
      db,
      readChain: chainForNonce(auth.nonce, chainMatched(tx, auth.payer)),
    });
    assert.ok(!(await listInvoiceRowsToSweep(db, 50)).some((row) => row.invoiceId === inv.id));
    assert.equal((await getInvoice(db, inv.id))?.status, "paid");
    assert.deepEqual(r2.errorRows.filter((e) => e.invoiceId === inv.id), []);
    const ledAfter = rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${pk}`));
    assert.equal(ledBefore[0].n, 1);
    assert.equal(ledAfter[0].n, 1);
  });

  test("S7-T29: paid invoice still sweeps extra auth payment as paidOutsideInvoice", async () => {
    const { db, sql, store } = await setup();
    const inv = await openInvoice(db);
    const winner = await receivedAuth(db, inv.id);
    const loser = await receivedAuth(db, inv.id);
    const { takeInvoice, markInvoicePaid, getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    assert.ok(await takeInvoice(db, inv.id, winner));
    const txWin = `0x${randomBytes(32).toString("hex")}`;
    await markInvoicePaid(db, { invoiceId: inv.id, key: winner, tx: txWin, payer: winner.payer });
    const txLose = `0x${randomBytes(32).toString("hex")}`;
    const r = await sweepInvoices({
      db,
      readChain: async (q) =>
        q.nonce === loser.nonce ? chainMatched(txLose, loser.payer) : chainUnknown(),
    });
    assert.equal(r.paidOutsideInvoice, 1);
    assert.equal((await getInvoice(db, inv.id))?.status, "paid");
    assert.equal((await store.get(loser))?.state, "failed");
    const led = rowsOf(
      await db.execute(
        sql`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${`${loser.network}:${loser.payer}:${loser.nonce}`}`,
      ),
    );
    assert.equal(led[0].n, 0);
  });

  test("S7-T29b: cancelled invoice sweeps late auth payment as paidOutsideInvoice", async () => {
    const { db, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { cancelOpenInvoiceSeller, getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    await cancelOpenInvoiceSeller(db, inv.id);
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const r = await sweepInvoices({
      db,
      readChain: async () => chainMatched(tx, auth.payer),
    });
    assert.equal(r.paidOutsideInvoice, 1);
    assert.equal((await getInvoice(db, inv.id))?.status, "cancelled");
    assert.equal((await store.get(auth))?.state, "failed");
  });

  test("S7-T30: unbound auth past validBefore becomes expiredUnused without touching invoice", async () => {
    const { db, store } = await setup();
    const inv = await openInvoice(db);
    const nowSec = Math.floor(Date.now() / 1000);
    const key = freshPayerNonce();
    const { insertReceivedInvoiceAuth } = await import("@/lib/invoices/store");
    const validBefore = nowSec - 60;
    assert.equal(
      await insertReceivedInvoiceAuth(db, {
        ...key,
        network: NETWORK,
        authHash: `0x${randomBytes(32).toString("hex")}`,
        payTo: PAY_TO,
        asset: ASSET,
        valueAtomic: "500000",
        validAfter: validBefore - 3600,
        validBefore,
        invoiceId: inv.id,
      }),
      true,
    );
    const auth = { ...key, network: NETWORK };
    const { getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    const r = await sweepInvoices({
      db,
      readChain: async () => chainUnknown(validBefore, false),
    });
    assert.equal(r.expiredUnused, 1);
    assert.equal((await store.get(auth))?.state, "failed");
    assert.equal((await getInvoice(db, inv.id))?.status, "open");
  });

  test("S7-T31: isSellerBlocked cancels seller pay_to only; payer block leaves invoice open", async () => {
    const { db, store } = await setup();
    const nowSec = Math.floor(Date.now() / 1000);
    const validBefore = nowSec - 30;
    const BLOCKED_PAY_TO = "0x3333333333333333333333333333333333333333";
    const { insertOpenInvoice, insertReceivedInvoiceAuth, takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const mkInv = async (payTo: string) => {
      const id = randomUUID();
      assert.equal(
        await insertOpenInvoice(db, {
          id,
          sellerId: randomUUID(),
          network: NETWORK,
          asset: ASSET,
          payTo,
          amountAtomic: "500000",
          expiresAt: new Date(Date.now() + 3600_000),
        }),
        true,
      );
      return id;
    };
    const invBlockedSeller = await mkInv(BLOCKED_PAY_TO);
    const invBlockedPayerOnly = await mkInv(PAY_TO);
    const authHash = () => `0x${randomBytes(32).toString("hex")}`;
    const mkExpiredAuth = async (invoiceId: string, payTo: string) => {
      const key = freshPayerNonce();
      assert.equal(
        await insertReceivedInvoiceAuth(db, {
          ...key,
          network: NETWORK,
          authHash: authHash(),
          payTo,
          asset: ASSET,
          valueAtomic: "500000",
          validAfter: validBefore - 3600,
          validBefore,
          invoiceId,
        }),
        true,
      );
      return { ...key, network: NETWORK, payTo };
    };
    const sellerBlockedAuth = await mkExpiredAuth(invBlockedSeller, BLOCKED_PAY_TO);
    const payerBlockedAuth = await mkExpiredAuth(invBlockedPayerOnly, PAY_TO);
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    assert.ok(await takeInvoice(db, invBlockedSeller, sellerBlockedAuth));
    assert.ok(await takeInvoice(db, invBlockedPayerOnly, payerBlockedAuth));
    const blockedPayer = payerBlockedAuth.payer.toLowerCase();
    const ours = new Set([sellerBlockedAuth.nonce, payerBlockedAuth.nonce]);
    const r = await sweepInvoices({
      db,
      limit: 50,
      isSellerBlocked: async (_net, payTo) => payTo.toLowerCase() === BLOCKED_PAY_TO,
      readChain: async (q) => {
        if (!ours.has(q.nonce)) return chainUnknown();
        if (q.payer.toLowerCase() === blockedPayer) {
          return chainUnknown(validBefore, false);
        }
        return chainUnknown(validBefore, false);
      },
    });
    assert.ok(r.released >= 1);
    assert.equal((await getInvoice(db, invBlockedSeller))?.status, "cancelled");
    assert.equal((await getInvoice(db, invBlockedSeller))?.cancelReason, "wallet_blocked");
    assert.equal((await getInvoice(db, invBlockedPayerOnly))?.status, "open");
    assert.equal((await store.get(sellerBlockedAuth))?.state, "failed");
    assert.equal((await store.get(payerBlockedAuth))?.state, "failed");
  });

  test("S7-T33: confirmations below 12 leaves settling unchanged", async () => {
    const { db } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    assert.ok(await takeInvoice(db, inv.id, auth));
    const now = Math.floor(Date.now() / 1000);
    const validBefore = now - 30;
    const shallow = chainUnknown(validBefore, false, 11);
    const r = await sweepInvoices({ db, readChain: chainForNonce(auth.nonce, shallow) });
    assert.equal(r.released, 0);
    assert.equal((await getInvoice(db, inv.id))?.status, "settling");
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const shallowMatch = chainMatched(tx, auth.payer, now, "500000", ASSET, 11);
    await sweepInvoices({ db, readChain: chainForNonce(auth.nonce, shallowMatch) });
    assert.equal((await getInvoice(db, inv.id))?.status, "settling");
    const deep = chainMatched(tx, auth.payer, now, "500000", ASSET, 12);
    const paid = await sweepInvoices({ db, readChain: chainForNonce(auth.nonce, deep) });
    assert.equal(paid.paid, 1);
    assert.equal((await getInvoice(db, inv.id))?.status, "paid");
  });

  test("S7-T33b: shallow exact payment with seller blocked stays open until depth 12", async () => {
    const { db, sql } = await setup();
    const BLOCKED = "0x4444444444444444444444444444444444444444";
    const { insertOpenInvoice, takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    const id = randomUUID();
    assert.equal(
      await insertOpenInvoice(db, {
        id,
        sellerId: randomUUID(),
        network: NETWORK,
        asset: ASSET,
        payTo: BLOCKED,
        amountAtomic: "500000",
        expiresAt: new Date(Date.now() + 3_600_000),
      }),
      true,
    );
    const key = freshPayerNonce();
    const nowSec = Math.floor(Date.now() / 1000);
    const { insertReceivedInvoiceAuth } = await import("@/lib/invoices/store");
    assert.equal(
      await insertReceivedInvoiceAuth(db, {
        ...key,
        network: NETWORK,
        authHash: `0x${randomBytes(32).toString("hex")}`,
        payTo: BLOCKED,
        asset: ASSET,
        valueAtomic: "500000",
        validAfter: nowSec - 10,
        validBefore: nowSec + 3600,
        invoiceId: id,
      }),
      true,
    );
    const auth = { ...key, network: NETWORK };
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const now = Math.floor(Date.now() / 1000);
    const matchBlocked = (
      depth: number,
    ) => ({
      block: chainHead(now, depth),
      nonceUsed: true,
      nonceTx: tx,
      transfer: { kind: "matched" as const, tx, from: auth.payer, to: BLOCKED, amountAtomic: "500000", asset: ASSET },
    });
    await sweepInvoices({
      db,
      isSellerBlocked: async (_n, payTo) => payTo.toLowerCase() === BLOCKED,
      readChain: chainForNonce(auth.nonce, matchBlocked(11)),
    });
    assert.equal((await getInvoice(db, id))?.status, "open");
    const paid = await sweepInvoices({
      db,
      isSellerBlocked: async (_n, payTo) => payTo.toLowerCase() === BLOCKED,
      readChain: chainForNonce(auth.nonce, matchBlocked(12)),
    });
    assert.equal(paid.paid, 1);
    assert.equal((await getInvoice(db, id))?.status, "paid");
    const pk = `${auth.network}:${auth.payer}:${auth.nonce}`;
    const led = rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${pk}`));
    assert.equal(led[0].n, 1);
  });

  test("S7-T37a: stale row exact payment after other key released still pays invoice", async () => {
    const { db, sql, store } = await setup();
    const inv = await openInvoice(db);
    const a = await receivedAuth(db, inv.id);
    const b = await receivedAuth(db, inv.id);
    const { takeInvoice, releaseInvoiceWithAuthFailed, markInvoicePaid, getInvoice } = await import("@/lib/invoices/store");
    const { listInvoiceRowsToSweep, sweepInvoiceRow } = await import("@/lib/invoices/sweep");
    assert.ok(await takeInvoice(db, inv.id, a));
    const rows = await listInvoiceRowsToSweep(db, 50);
    const stale = rows.find((r) => r.nonce === b.nonce);
    assert.ok(stale);
    assert.ok(
      await releaseInvoiceWithAuthFailed(db, {
        invoiceId: inv.id,
        key: a,
        leaseToken: null,
        blocked: false,
      }),
    );
    assert.ok(await takeInvoice(db, inv.id, b));
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const o = await sweepInvoiceRow(db, stale, async () => chainMatched(tx, b.payer));
    assert.equal(o.kind, "paid");
    assert.equal((await getInvoice(db, inv.id))?.status, "paid");
    const pk = `${b.network}:${b.payer}:${b.nonce}`;
    const led = rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${pk}`));
    assert.equal(led[0].n, 1);
  });

  test("S7-T37b: stale open row pays after take", async () => {
    const { db, sql } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { listInvoiceRowsToSweep, sweepInvoiceRow } = await import("@/lib/invoices/sweep");
    const { takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const row = (await listInvoiceRowsToSweep(db, 50)).find((r) => r.nonce === auth.nonce);
    assert.ok(row);
    assert.ok(await takeInvoice(db, inv.id, auth));
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const o = await sweepInvoiceRow(db, row, async () => chainMatched(tx, auth.payer));
    assert.equal(o.kind, "paid");
    assert.equal((await getInvoice(db, inv.id))?.status, "paid");
    const pk = `${auth.network}:${auth.payer}:${auth.nonce}`;
    const led = rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${pk}`));
    assert.equal(led[0].n, 1);
  });

  test("S7-T37c: stale settling row pays when invoice already settling with same key", async () => {
    const { db, sql } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, markInvoicePaid, getInvoice } = await import("@/lib/invoices/store");
    const { listInvoiceRowsToSweep, sweepInvoiceRow } = await import("@/lib/invoices/sweep");
    const stale = (await listInvoiceRowsToSweep(db, 50)).find((r) => r.nonce === auth.nonce);
    assert.ok(stale);
    assert.ok(await takeInvoice(db, inv.id, auth));
    const tx = `0x${randomBytes(32).toString("hex")}`;
    await markInvoicePaid(db, { invoiceId: inv.id, key: auth, tx, payer: auth.payer });
    const o = await sweepInvoiceRow(db, stale, async () => chainMatched(tx, auth.payer));
    assert.equal(o.kind, "unchanged");
    assert.equal((await getInvoice(db, inv.id))?.status, "paid");
    const pk = `${auth.network}:${auth.payer}:${auth.nonce}`;
    const led = rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${pk}`));
    assert.equal(led[0].n, 1);
  });

  test("S7-T34: settling 1h past expiry surfaces error while unchanged", async () => {
    const { db, sql } = await setup();
    const { takeInvoice } = await import("@/lib/invoices/store");
    const id = randomUUID();
    const sellerId = randomUUID();
    const expiredAt = new Date(Date.now() - 2 * 3_600_000);
    const auth = await (async () => {
      const key = freshPayerNonce();
      const pk = `${NETWORK}:${key.payer}:${key.nonce}`;
      await db.execute(sql`
        INSERT INTO invoices (id, seller_id, network, asset, pay_to, amount_atomic, expires_at, status, bound_payment_key,
          merchant_text, opened_at)
        VALUES (${id}::uuid, ${sellerId}::uuid, ${NETWORK}, ${ASSET}, ${PAY_TO}, 500000,
          ${expiredAt.toISOString()}::timestamptz, 'settling', ${pk}, '', now())`);
      const { insertReceivedInvoiceAuth } = await import("@/lib/invoices/store");
      const nowSec = Math.floor(Date.now() / 1000);
      assert.equal(
        await insertReceivedInvoiceAuth(db, {
          ...key,
          network: NETWORK,
          authHash: `0x${randomBytes(32).toString("hex")}`,
          payTo: PAY_TO,
          asset: ASSET,
          valueAtomic: "500000",
          validAfter: nowSec - 4000,
          validBefore: nowSec + 3600,
          invoiceId: id,
        }),
        true,
      );
      await db.execute(sql`
        INSERT INTO invoice_sweep_marks (payment_key, last_sweep_at)
        VALUES (${pk}, '1970-01-01T00:00:00Z'::timestamptz)
        ON CONFLICT (payment_key) DO UPDATE SET last_sweep_at = '1970-01-01T00:00:00Z'::timestamptz`);
      return { ...key, network: NETWORK };
    })();
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    const r = await sweepInvoices({
      db,
      limit: 5,
      readChain: async (q) => (q.nonce === auth.nonce ? chainUnknown() : null),
    });
    const err = r.errorRows.find((e) => e.invoiceId === id && e.message === "settling_after_expiry_1h");
    assert.ok(err, "settling past expiry by 1h is reported");
    const invFresh = await openInvoice(db);
    const authFresh = await receivedAuth(db, invFresh.id);
    assert.ok(await takeInvoice(db, invFresh.id, authFresh));
    const pkFresh = `${authFresh.network}:${authFresh.payer}:${authFresh.nonce}`;
    await db.execute(sql`
      INSERT INTO invoice_sweep_marks (payment_key, last_sweep_at)
      VALUES (${pkFresh}, '1970-01-01T00:00:00Z'::timestamptz)
      ON CONFLICT (payment_key) DO UPDATE SET last_sweep_at = '1970-01-01T00:00:00Z'::timestamptz`);
    const r2 = await sweepInvoices({
      db,
      limit: 5,
      readChain: async (q) => (q.nonce === authFresh.nonce ? chainUnknown() : null),
    });
    assert.ok(
      !r2.errorRows.some((e) => e.invoiceId === invFresh.id && e.message === "settling_after_expiry_1h"),
    );
  });

  test("S7-T35b: null nonceTx matched does not release settling invoice", async () => {
    const { db, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    assert.ok(await takeInvoice(db, inv.id, auth));
    const view = { ...chainMatched(`0x${randomBytes(32).toString("hex")}`, auth.payer), nonceTx: null };
    const r = await sweepInvoices({ db, readChain: chainForNonce(auth.nonce, view) });
    assert.equal(r.nonceMisuse, 0);
    assert.equal(r.reachedPayTo, 1);
    assert.equal((await getInvoice(db, inv.id))?.status, "settling");
    assert.equal((await store.get(auth))?.state, "received");
  });

  test("S7-T35: matched transfer with wrong nonceTx opens invoice", async () => {
    const { db, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    assert.ok(await takeInvoice(db, inv.id, auth));
    const nonceTx = `0x${randomBytes(32).toString("hex")}`;
    const otherTx = `0x${randomBytes(32).toString("hex")}`;
    const view = {
      ...chainMatched(otherTx, auth.payer),
      nonceTx,
      nonceUsed: true,
    };
    const r = await sweepInvoices({ db, readChain: chainForNonce(auth.nonce, view) });
    assert.ok(r.nonceMisuse >= 1);
    assert.equal((await getInvoice(db, inv.id))?.status, "open");
    assert.equal((await store.get(auth))?.state, "failed");
  });

  test("S7-T27a: take loses when another connection fails auth first", async () => {
    const { db } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const pgA = postgres(TEST_DB, { max: 1 });
    const pgB = postgres(TEST_DB, { max: 1 });
    const gate = { bHolds: false, aTakeStarted: false };
    try {
      const b = (async () => {
        await pgB`BEGIN`;
        await pgB`
          UPDATE payment_authorizations
          SET state = 'failed', failure_reason = 'expired_unused', failed_at = now()
          WHERE network = ${auth.network} AND payer = ${auth.payer} AND nonce = ${auth.nonce}`;
        gate.bHolds = true;
        while (!gate.aTakeStarted) await sleep(5);
        await sleep(80);
        await pgB`COMMIT`;
      })();
      const a = (async () => {
        while (!gate.bHolds) await sleep(5);
        gate.aTakeStarted = true;
        const { takeInvoice } = await import("@/lib/invoices/store");
        return takeInvoice(dbFromPg(pgA), inv.id, auth);
      })();
      const [takeResult] = await Promise.all([a, b]);
      assert.equal(takeResult, null);
      const { getInvoice } = await import("@/lib/invoices/store");
      assert.equal((await getInvoice(db, inv.id))?.status, "open");
    } finally {
      await pgA.end();
      await pgB.end();
    }
  });

  test("S7-T27b: uncommitted take then release does not orphan settling", async () => {
    const { db } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const pgA = postgres(TEST_DB, { max: 1 });
    const pgB = postgres(TEST_DB, { max: 1 });
    try {
      let releaseOk = false;
      const { takeInvoice, releaseInvoiceWithAuthFailed } = await import("@/lib/invoices/store");
      await pgA`BEGIN`;
      const proof = await takeInvoice(dbFromPg(pgA), inv.id, auth);
      assert.ok(proof);
      const relPromise = (async () => {
        await pgB`SELECT 1 FROM invoices WHERE id = ${inv.id}::uuid FOR UPDATE`;
        return releaseInvoiceWithAuthFailed(dbFromPg(pgB), {
          invoiceId: inv.id,
          key: auth,
          leaseToken: null,
          blocked: false,
        });
      })();
      await sleep(50);
      await pgA`COMMIT`;
      releaseOk = await relPromise;
      const { getInvoice } = await import("@/lib/invoices/store");
      const status = (await getInvoice(db, inv.id))?.status;
      assert.notEqual(status, "settling");
      assert.ok(releaseOk || status === "open" || status === "expired");
    } finally {
      await pgA.end();
      await pgB.end();
    }
  });

  test("S7-T36: take commits while the sweep waits on the payment row; the second statement reopens the invoice", async () => {
    const { db, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const { listInvoiceRowsToSweep, sweepInvoiceRow } = await import("@/lib/invoices/sweep");
    const row = (await listInvoiceRowsToSweep(db, 100_000)).find((r) => r.nonce === auth.nonce);
    assert.ok(row);
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const pgHold = postgres(TEST_DB, { max: 1 });
    const pgSweep = postgres(TEST_DB, { max: 1 });
    try {
      const sweepPid = Number((await pgSweep`SELECT pg_backend_pid() AS pid`)[0].pid);
      await pgHold`BEGIN`;
      assert.ok(await takeInvoice(dbFromPg(pgHold), inv.id, auth));
      const swept = sweepInvoiceRow(dbFromPg(pgSweep), row, async () => ({
        ...chainMatched(tx, auth.payer),
        transfer: { kind: "other" as const, tx, reachedPayTo: false },
      }));
      const watch = postgres(TEST_DB, { max: 1 });
      try {
        let waiting = false;
        for (let i = 0; i < 400 && !waiting; i++) {
          const w = await watch`SELECT wait_event_type FROM pg_stat_activity WHERE pid = ${sweepPid}`;
          waiting = w[0]?.wait_event_type === "Lock";
          if (!waiting) await sleep(10);
        }
        assert.ok(waiting, "the first statement waits on the payment row");
      } finally {
        await watch.end();
      }
      await pgHold`COMMIT`;
      assert.equal((await swept).kind, "nonceMisuse");
      assert.equal((await store.get(auth))?.state, "failed");
      assert.equal((await getInvoice(db, inv.id))?.status, "open");
    } finally {
      await pgHold.end();
      await pgSweep.end();
    }
  });

  test("S7-T38: a payment that shows up after the row failed is reported once, also on an open invoice", async () => {
    const { db, sql, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { getInvoice } = await import("@/lib/invoices/store");
    const { sweepInvoices, listInvoiceRowsToSweep } = await import("@/lib/invoices/sweep");
    const pk = `${auth.network}:${auth.payer}:${auth.nonce}`;
    const listed = async () => (await listInvoiceRowsToSweep(db, 100_000)).some((r) => r.nonce === auth.nonce);
    const age = async (hours: number) =>
      db.execute(sql`UPDATE invoice_sweep_marks SET last_sweep_at = now() - make_interval(hours => ${hours}) WHERE payment_key = ${pk}`);
    const expired = chainUnknown(Math.floor(Date.now() / 1000) + 4000, false);
    await sweepInvoices({ db, limit: 100_000, readChain: async (q) => (q.nonce === auth.nonce ? expired : null) });
    assert.equal((await store.get(auth))?.state, "failed");
    assert.equal((await getInvoice(db, inv.id))?.status, "open");
    assert.equal(await listed(), false, "not read again within 24 hours");
    await age(23);
    assert.equal(await listed(), false);
    await age(25);
    assert.equal(await listed(), true, "read again a day later");
    const tx = `0x${randomBytes(32).toString("hex")}`;
    const r = await sweepInvoices({
      db,
      limit: 100_000,
      readChain: async (q) => (q.nonce === auth.nonce ? chainMatched(tx, auth.payer) : null),
    });
    assert.equal(r.errorRows.filter((e) => e.nonce === auth.nonce && e.message === "matched_but_auth_terminal").length, 1);
    assert.equal((await getInvoice(db, inv.id))?.status, "open");
    await age(25);
    assert.equal(await listed(), false, "reported once");
  });

  test("S7-T39: a failure that is not the ledger rule is not read as an unpayable invoice", async () => {
    const { db, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const { getInvoice } = await import("@/lib/invoices/store");
    const { listInvoiceRowsToSweep, sweepInvoiceRow } = await import("@/lib/invoices/sweep");
    const row = (await listInvoiceRowsToSweep(db, 100_000)).find((r) => r.nonce === auth.nonce);
    assert.ok(row);
    let calls = 0;
    const broken = {
      execute: async (q: Parameters<typeof db.execute>[0]) => {
        if (calls++ === 0) throw new Error("connection lost");
        return db.execute(q);
      },
    };
    await assert.rejects(sweepInvoiceRow(broken, row, async () => chainMatched(`0x${"ab".repeat(32)}`, auth.payer)), /connection lost/);
    assert.equal((await store.get(auth))?.state, "received");
    assert.equal((await getInvoice(db, inv.id))?.status, "open");
  });

  test("S7-T40: a payment that can still pay its invoice is never marked used elsewhere", async () => {
    const { db, sql, store } = await setup();
    const inv = await openInvoice(db);
    const auth = await receivedAuth(db, inv.id);
    const late = await receivedAuth(db, inv.id);
    const { takeInvoice, failInvoiceAuthUsedElsewhereOnly } = await import("@/lib/invoices/store");
    const fail = (key: typeof auth) => failInvoiceAuthUsedElsewhereOnly(db, { invoiceId: inv.id, key, leaseToken: null });
    assert.equal(await fail(auth), false, "open invoice");
    assert.ok(await takeInvoice(db, inv.id, auth));
    assert.equal(await fail(auth), false, "invoice held by this payment");
    assert.equal((await store.get(auth))?.state, "received");
    assert.equal(await fail(late), false, "invoice held by another payment, which may let it go");
    const cancel = (reason: string) =>
      db.execute(sql`UPDATE invoices SET status = 'cancelled', cancel_reason = ${reason}, cancelled_at = now(),
        bound_payment_key = NULL WHERE id = ${inv.id}::uuid`);
    await cancel("wallet_blocked");
    assert.equal(await fail(late), false, "a payment still turns this cancellation into paid");
    await cancel("seller");
    assert.equal(await fail(late), true, "cancelled by the seller");
  });

  test("S7-T43: a sweep that is out of time starts no row and leaves its place in the order", async () => {
    const { db } = await setup();
    const inv = await openInvoice(db);
    await receivedAuth(db, inv.id);
    const { sweepInvoices } = await import("@/lib/invoices/sweep");
    const readChain = async () => assert.fail("no read");
    const r = await sweepInvoices({ db, readChain, startWithinMs: -1 });
    assert.deepEqual([r.examined, r.errors], [0, 0]);
  });

  test("S7-T41: a payment that arrives while another one holds the invoice pays it once it is free", async () => {
    const { db, sql, store } = await setup();
    const inv = await openInvoice(db);
    const a = await receivedAuth(db, inv.id);
    const b = await receivedAuth(db, inv.id);
    const c = await receivedAuth(db, inv.id);
    const { takeInvoice, getInvoice } = await import("@/lib/invoices/store");
    const { listInvoiceRowsToSweep, sweepInvoiceRow } = await import("@/lib/invoices/sweep");
    const rowOf = async (k: typeof a) => {
      const r = (await listInvoiceRowsToSweep(db, 1_000_000)).find((x) => x.nonce === k.nonce);
      assert.ok(r);
      return r;
    };
    const tx = `0x${randomBytes(32).toString("hex")}`;
    // the amount as a number, however the reader writes it
    const arrived = async () => chainMatched(tx, a.payer, undefined, "0500000");
    assert.ok(await takeInvoice(db, inv.id, b));
    const held = await sweepInvoiceRow(db, await rowOf(a), arrived);
    assert.deepEqual(held, { kind: "unchanged", reachedPayTo: true, errorMessage: "exact_while_other_key_settling" });
    assert.equal((await store.get(a))?.state, "received");
    const rb = await rowOf(b);
    await sweepInvoiceRow(db, rb, async () => chainUnknown(rb.validBefore, false));
    assert.equal((await getInvoice(db, inv.id))?.status, "open");
    assert.equal((await sweepInvoiceRow(db, await rowOf(a), arrived)).kind, "paid");
    assert.equal((await getInvoice(db, inv.id))?.status, "paid");
    assert.equal((await store.get(a))?.state, "settled");
    assert.equal(await takeInvoice(db, inv.id, c), null);
    const led = rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM x402_overage_payments WHERE tx = ${tx}`));
    assert.equal(Number(led[0].n), 1);
  });

  test("S7-T42: a payment that arrived is recorded as paid also when the block came first", async () => {
    const { db, sql } = await setup();
    const inv = await openInvoice(db);
    const idle = await receivedAuth(db, inv.id);
    const paid = await receivedAuth(db, inv.id);
    const { getInvoice } = await import("@/lib/invoices/store");
    const { listInvoiceRowsToSweep, sweepInvoiceRow } = await import("@/lib/invoices/sweep");
    const rows = await listInvoiceRowsToSweep(db, 1_000_000);
    const r1 = rows.find((x) => x.nonce === idle.nonce);
    const r2 = rows.find((x) => x.nonce === paid.nonce);
    assert.ok(r1 && r2);
    const blocked = { sellerBlocked: true };
    await sweepInvoiceRow(db, r1, async () => chainUnknown(r1.validBefore - 1, false), blocked);
    assert.equal((await getInvoice(db, inv.id))?.status, "cancelled");
    const tx = `0x${randomBytes(32).toString("hex")}`;
    assert.equal((await sweepInvoiceRow(db, r2, async () => chainMatched(tx, paid.payer), blocked)).kind, "paid");
    const row = rowsOf(
      await db.execute(sql`SELECT status, cancel_reason, cancelled_at, paid_tx FROM invoices WHERE id = ${inv.id}::uuid`),
    )[0];
    assert.deepEqual({ ...row }, { status: "paid", cancel_reason: null, cancelled_at: null, paid_tx: tx });
  });

  test("S7-T32: every payment state x invoice state x chain answer", { timeout: 300_000 }, async () => {
    const { db, sql, store } = await setup();
    const { listInvoiceRowsToSweep, sweepInvoiceRow } = await import("@/lib/invoices/sweep");
    const { takeInvoice, markInvoicePaid, getInvoice } = await import("@/lib/invoices/store");
    const AUTH = ["received", "settling", "pending", "released", "settled", "failed"] as const;
    const INVOICE = ["open", "settling-self", "settling-other", "paid-self", "paid-other", "expired", "cancelled", "cancelled-blocked"] as const;
    const ANSWER = ["exact", "wrong_amount", "other", "canceled", "unknown", "unused_live", "unused_expired"] as const;
    const CHAIN = ["null", ...ANSWER.flatMap((a) => [`11:${a}`, `12:${a}`])];
    const hex = () => `0x${randomBytes(32).toString("hex")}`;
    let ran = 0;
    let impossible = 0;
    const wrong: string[] = [];

    for (const a of AUTH) {
      for (const i of INVOICE) {
        for (const c of CHAIN) {
          // paid は、その鍵の認可を settled にする文と同じ 1 文でしか書かれない。
          if (i === "paid-self" && a !== "settled") {
            impossible++;
            continue;
          }
          const inv = await openInvoice(db);
          const auth = await receivedAuth(db, inv.id);
          const winner = await receivedAuth(db, inv.id);
          const tx = hex();
          const where = sql`network = ${auth.network} AND payer = ${auth.payer} AND nonce = ${auth.nonce}`;
          if (i === "paid-self") {
            assert.ok((await markInvoicePaid(db, { invoiceId: inv.id, key: auth, tx, payer: auth.payer })).invoicePaid);
          } else {
            if (i === "settling-self") assert.ok(await takeInvoice(db, inv.id, auth));
            if (i === "settling-other") assert.ok(await takeInvoice(db, inv.id, winner));
            if (i === "paid-other")
              assert.ok((await markInvoicePaid(db, { invoiceId: inv.id, key: winner, tx: hex(), payer: winner.payer })).invoicePaid);
            if (i === "expired")
              await db.execute(sql`UPDATE invoices SET status = 'expired', cancelled_at = now() WHERE id = ${inv.id}::uuid`);
            if (i === "cancelled" || i === "cancelled-blocked")
              await db.execute(
                sql`UPDATE invoices SET status = 'cancelled', cancel_reason = ${i === "cancelled" ? "seller" : "wallet_blocked"}, cancelled_at = now() WHERE id = ${inv.id}::uuid`,
              );
            if (a === "settling" || a === "pending")
              await db.execute(sql`UPDATE payment_authorizations SET state = 'settling', lease_token = ${randomUUID()}::uuid,
                lease_until = now() - interval '1 minute' WHERE ${where}`);
            if (a === "pending")
              await db.execute(sql`UPDATE payment_authorizations SET state = 'pending', facilitator_tx = ${tx},
                lease_token = NULL, lease_until = NULL WHERE ${where}`);
            if (a === "released")
              await db.execute(sql`UPDATE payment_authorizations SET state = 'released', release_reason = 'refused',
                released_at = now() WHERE ${where}`);
            if (a === "failed")
              await db.execute(sql`UPDATE payment_authorizations SET state = 'failed', failure_reason = 'expired_unused',
                failed_at = now() WHERE ${where}`);
            if (a === "settled")
              await db.execute(sql`WITH u AS (UPDATE payment_authorizations SET state = 'settled', tx = ${tx},
                evidence = 'facilitator_tx', settled_at = now() WHERE ${where} RETURNING network, payer, nonce)
                INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet, payment_key)
                SELECT network, 'x402', payer, '500000', ${tx}, 'invoice', false, network || ':' || payer || ':' || nonce FROM u`);
          }
          const pk = `${auth.network}:${auth.payer}:${auth.nonce}`;
          const name = `${a} x ${i} x ${c}`;
          const snap = async () => ({
            inv: (await getInvoice(db, inv.id))!.status as string,
            auth: (await store.get(auth))!.state as string,
            led: Number(rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM x402_overage_payments WHERE payment_key = ${pk}`))[0].n),
          });
          const before = await snap();
          assert.equal(before.auth, a, `${name}: built`);
          assert.equal(before.inv, i.split("-")[0], `${name}: built`);
          const row = (await listInvoiceRowsToSweep(db, 1_000_000)).find((r) => r.nonce === auth.nonce);
          assert.equal(row !== undefined, i !== "paid-self", `${name}: listed`);
          ran++;
          if (!row) continue;

          const [depth, answer] = c === "null" ? [0, "null"] : [Number(c.slice(0, 2)), c.slice(3)];
          const at = row.validBefore;
          const used = { block: chainHead(at - 60, depth), nonceUsed: true, nonceTx: tx };
          const view = {
            null: null,
            exact: chainMatched(tx, auth.payer, at - 60, "500000", ASSET, depth),
            wrong_amount: chainMatched(tx, auth.payer, at - 60, "499999", ASSET, depth),
            other: { ...used, transfer: { kind: "other" as const, tx, reachedPayTo: true } },
            canceled: { ...used, transfer: { kind: "canceled" as const, tx } },
            unknown: { ...used, nonceTx: null, transfer: { kind: "unknown" as const } },
            unused_live: chainUnknown(at - 1, false, depth),
            unused_expired: chainUnknown(at, false, depth),
          }[answer as "null" | (typeof ANSWER)[number]];

          const live = ["received", "settling", "pending", "released"].includes(a);
          const mine = i === "open" || i === "settling-self" || i === "cancelled-blocked";
          const moves = depth === 12 && !["unknown", "unused_live"].includes(answer);
          let want = { ...before };
          let kind = "unchanged";
          let error: string | undefined;
          if (moves && answer === "exact") {
            if (live && mine) [want, kind] = [{ inv: "paid", auth: "settled", led: 1 }, "paid"];
            else if (live && i === "settling-other") error = "exact_while_other_key_settling";
            else if (live) [want, kind] = [{ ...before, auth: "failed" }, "paidOutsideInvoice"];
            else if (a === "settled" && i === "settling-self") [want, kind] = [{ ...before, inv: "paid" }, "paid"];
            else error = a === "failed" ? "matched_but_auth_terminal" : "settled_auth_without_paid_invoice";
          } else if (moves && a !== "settled") {
            want = { ...before, auth: "failed", inv: i === "settling-self" ? "open" : before.inv };
            const changed = live || i === "settling-self";
            if (changed) kind = answer !== "unused_expired" ? "nonceMisuse" : i === "settling-self" ? "released" : "expiredUnused";
          }

          const o = await sweepInvoiceRow(db, row, async () => view);
          const mid = await snap();
          const got = JSON.stringify([mid, o.kind, o.errorMessage]);
          if (got !== JSON.stringify([want, kind, error])) wrong.push(`${name}: ${got}, want ${JSON.stringify([want, kind, error])}`);
          await sweepInvoiceRow(db, row, async () => view);
          const after = await snap();
          if (JSON.stringify(after) !== JSON.stringify(mid)) wrong.push(`${name}: the second sweep changed ${JSON.stringify(after)}`);
        }
      }
    }
    assert.deepEqual(wrong, []);
    assert.equal(impossible, 5 * CHAIN.length);
    assert.equal(ran + impossible, AUTH.length * INVOICE.length * CHAIN.length);
  });
}
