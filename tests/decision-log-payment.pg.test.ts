// decision_log_entries.tx_hash — POST /api/v1/decision-log/payment
// TEST_DATABASE_URL=postgres://localhost/cur_celotx
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { sql, type SQLWrapper } from "drizzle-orm";
import postgres from "postgres";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB) assertTestDatabaseIsNotProduction(TEST_DB);

const TX_A = `0x${"cd".repeat(32)}`;
const TX_B = `0x${"de".repeat(32)}`;
const TX_C = `0x${"ef".repeat(32)}`;
const CELO_RESOURCE = "https://celo-pay.example/api";
const CELO_RESOURCE_B = "https://celo-pay.example/other";
const PAY_TO = `0x${"11".repeat(20)}`;
const PAY_TO_ALT = `0x${"22".repeat(20)}`;
const CELO_ACCEPT = {
  amount: "1000000",
  asset: `0x${"ce".repeat(20)}`,
  network: "eip155:42220",
  payTo: PAY_TO,
};
const DECIDED = "2027-01-01T12:00:00.000Z";
const BLOCK_OK = "2027-01-01T12:05:00.000Z";

function rowsOf<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  const rows = (raw as { rows?: unknown[] })?.rows;
  return Array.isArray(rows) ? (rows as T[]) : [];
}

function movementAt(
  iso: string,
  overrides?: Partial<{ to: string; amount: string; state: "confirmed" | "not_found" | "failed" | "unavailable" }>,
) {
  const state = overrides?.state ?? "confirmed";
  return {
    state,
    block: state === "confirmed" ? "100" : null,
    from: state === "confirmed" ? `0x${"99".repeat(20)}` : null,
    to: state === "confirmed" ? (overrides?.to ?? PAY_TO) : null,
    asset: state === "confirmed" ? CELO_ACCEPT.asset : null,
    amount: state === "confirmed" ? (overrides?.amount ?? CELO_ACCEPT.amount) : null,
    _blockIso: iso,
  };
}

function fakeDeps(
  blockIso: string,
  extra?: {
    movement?: ReturnType<typeof movementAt>;
    listings?: { method: string; canonicalUrl: string; accepts: { payTo: string; asset: string; amount: string }[] }[];
    throwChain?: boolean;
    throwBlockTime?: boolean;
  },
) {
  const mov = extra?.movement ?? movementAt(blockIso);
  const listings = extra?.listings ?? [
    {
      method: "GET",
      canonicalUrl: CELO_RESOURCE,
      accepts: [{ payTo: PAY_TO, asset: CELO_ACCEPT.asset, amount: CELO_ACCEPT.amount }],
    },
  ];
  return {
    loadCeloListings: async () => listings,
    readChain: async () => {
      if (extra?.throwChain) throw new Error("unavailable");
      return mov;
    },
    blockTime: async () => {
      if (extra?.throwBlockTime) throw new Error("block_time_unavailable");
      return mov._blockIso;
    },
  };
}

async function postPayment(
  secret: string,
  body: Record<string, unknown>,
  depsExtra?: Parameters<typeof fakeDeps>[1],
  useProductionDeps = false,
) {
  const { handleDecisionLogPayment } = await import("@/lib/decision-log/payment");
  const blockIso = typeof body._blockIso === "string" ? body._blockIso : BLOCK_OK;
  const req = new NextRequest("http://localhost/api/v1/decision-log/payment", {
    method: "POST",
    headers: {
      authorization: `Bearer ${secret}`,
      "content-type": "application/json",
      "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
    },
    body: JSON.stringify(body),
  });
  if (useProductionDeps) {
    const { productionDecisionLogPaymentDeps } = await import("@/lib/decision-log/payment-deps");
    return handleDecisionLogPayment(req, productionDecisionLogPaymentDeps());
  }
  return handleDecisionLogPayment(req, fakeDeps(blockIso, depsExtra));
}

type DbExecute = { execute: (q: string | SQLWrapper) => Promise<unknown> };

async function truncateAll(db: DbExecute) {
  await db.execute(
    sql`TRUNCATE decision_log_entries, decision_log_consents, decision_usage_daily, hook_usage_daily CASCADE`,
  );
}

async function consentKey(db: Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>, name: string) {
  const { createApiKey } = await import("@/lib/db/api-keys");
  const { DECISION_LOG_CHAIN } = await import("@/lib/api/decision-log");
  const { id: keyId, key: secret } = await createApiKey({ plan: "pro", name });
  await db!.execute(sql`
    INSERT INTO decision_log_consents (api_key_id, chain, consented_at, evidence_url)
    VALUES (${keyId}::uuid, ${DECISION_LOG_CHAIN}, now(), 'https://example.com/c')
  `);
  return { keyId, secret };
}

async function insertEntry(
  db: NonNullable<Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>>,
  keyId: string,
  opts: {
    decided?: string;
    sellerUrl?: string;
    payTo?: string | null;
    txHash?: string | null;
    id?: string;
  } = {},
) {
  const { decisionLogKeyHash, DECISION_LOG_CHAIN } = await import("@/lib/api/decision-log");
  const decided = opts.decided ?? DECIDED;
  const sellerUrl = opts.sellerUrl ?? CELO_RESOURCE;
  const payTo = opts.payTo === undefined ? null : opts.payTo;
  const txHash = opts.txHash ?? null;
  const id = opts.id ?? randomUUID();
  await db.execute(sql`
    INSERT INTO decision_log_entries (id, decided_at, api_key_id, key_hash, chain, seller_url, verdict, entry, pay_to, tx_hash)
    VALUES (
      ${id}::uuid, ${decided}::timestamptz, ${keyId}::uuid, ${decisionLogKeyHash(keyId)}, ${DECISION_LOG_CHAIN},
      ${sellerUrl}, 'ALLOW', 'check', ${payTo}, ${txHash}
    )
  `);
  return id;
}

async function parsedBody(tx: string, url = CELO_RESOURCE, method?: string) {
  const { parseDecisionLogPaymentBody } = await import("@/lib/decision-log/payment");
  const raw = JSON.stringify({
    network: "eip155:42220",
    transaction: tx,
    url,
    ...(method ? { method } : {}),
  });
  const p = parseDecisionLogPaymentBody(raw, JSON.parse(raw));
  assert.equal(p.ok, true);
  return p.ok ? p.body : null!;
}

async function writeViaBatch(
  db: NonNullable<Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>>,
  keyId: string,
  tx: string,
  blockIso: string,
) {
  const { postgresJsWithBatch, recordPaymentTx } = await import("@/lib/decision-log/payment");
  const batchDb = postgresJsWithBatch(db as never);
  const body = await parsedBody(tx);
  return recordPaymentTx(batchDb, keyId, body, PAY_TO, blockIso);
}

if (!TEST_DB) {
  test("decision-log-payment (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "decision-log-payment-pepper";
  process.env.PROXY_HEADER_SOURCE = "generic";

  describe("decision log payment pg", { concurrency: 1 }, () => {
    before(() => {
      // この表は schema の push では作られない。ほかの試験の後でなくても回るように、ここで自分で当てる。
      for (const f of ["2026-10-26-decision-usage-chain.sql", "2026-12-24-hook-usage-daily.sql", "2026-12-29-batch-usage-count.sql", "2026-12-30-decision-log.sql"]) {
        execFileSync("psql", [TEST_DB!, "-v", "ON_ERROR_STOP=1", "-f", join(process.cwd(), "scripts/sql", f)], { stdio: "pipe" });
      }
    });
    test("403 without consent", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { key: secret } = await createApiKey({ plan: "pro", name: "pay-no-consent" });
      const res = await postPayment(secret, {
        network: "eip155:42220",
        transaction: TX_A,
        url: CELO_RESOURCE,
      });
      assert.equal(res.status, 403);
      assert.equal((await res.json()).error, "no_agreement");
    });

    test("200 records tx and idempotent replay", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-ok");
      await insertEntry(db, keyId);
      const res = await postPayment(secret, {
        network: "eip155:42220",
        transaction: TX_A,
        url: CELO_RESOURCE,
        _blockIso: BLOCK_OK,
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.recorded, true);
      assert.equal(body.transaction, TX_A);
      assert.ok(!("from" in body) && !("url" in body));
      const row = rowsOf<{ tx_hash: string }>(
        await db.execute(sql`SELECT tx_hash FROM decision_log_entries WHERE api_key_id = ${keyId}::uuid`),
      )[0];
      assert.equal(row?.tx_hash, TX_A);
      const again = await postPayment(secret, {
        network: "eip155:42220",
        transaction: TX_A,
        url: CELO_RESOURCE,
        _blockIso: BLOCK_OK,
      });
      assert.equal(again.status, 200);
    });

    test("409 transaction_already_used for other url", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-conflict-url");
      await insertEntry(db, keyId, { sellerUrl: CELO_RESOURCE_B, txHash: TX_A });
      const res = await postPayment(secret, {
        network: "eip155:42220",
        transaction: TX_A,
        url: CELO_RESOURCE,
        _blockIso: BLOCK_OK,
      });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).error, "transaction_already_used");
    });

    test("409 transaction_already_used for other key", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const a = await consentKey(db, "pay-key-a");
      const b = await consentKey(db, "pay-key-b");
      await insertEntry(db, a.keyId, { txHash: TX_A });
      const res = await postPayment(b.secret, {
        network: "eip155:42220",
        transaction: TX_A,
        url: CELO_RESOURCE,
        _blockIso: BLOCK_OK,
      });
      assert.equal(res.status, 409);
    });

    test("404 no_decision outside 24h window", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-old");
      await insertEntry(db, keyId, { decided: "2025-01-01T12:00:00.000Z" });
      const res = await postPayment(secret, {
        network: "eip155:42220",
        transaction: TX_B,
        url: CELO_RESOURCE,
        _blockIso: BLOCK_OK,
      });
      assert.equal(res.status, 404);
      assert.equal((await res.json()).error, "no_decision");
    });

    test("200 at exactly 24h block edge", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-edge");
      await insertEntry(db, keyId);
      const edge = "2027-01-02T12:00:00.000Z";
      const res = await postPayment(secret, {
        network: "eip155:42220",
        transaction: TX_C,
        url: CELO_RESOURCE,
        _blockIso: edge,
      });
      assert.equal(res.status, 200);
    });

    test("404 one second past 24h window", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-late");
      await insertEntry(db, keyId);
      const late = "2027-01-02T12:00:01.000Z";
      const res = await postPayment(secret, {
        network: "eip155:42220",
        transaction: TX_B,
        url: CELO_RESOURCE,
        _blockIso: late,
      });
      assert.equal(res.status, 404);
    });

    test("422 pay_to when only mismatched pay_to rows in window", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-mismatch");
      await insertEntry(db, keyId, { payTo: PAY_TO_ALT });
      const res = await postPayment(secret, {
        network: "eip155:42220",
        transaction: TX_B,
        url: CELO_RESOURCE,
        _blockIso: BLOCK_OK,
      });
      assert.equal(res.status, 422);
      assert.equal((await res.json()).field, "pay_to");
    });

    test("409 decision_already_recorded when window row already has tx", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-filled");
      await insertEntry(db, keyId, { txHash: TX_A });
      const res = await postPayment(secret, {
        network: "eip155:42220",
        transaction: TX_B,
        url: CELO_RESOURCE,
        _blockIso: BLOCK_OK,
      });
      assert.equal(res.status, 409);
      assert.equal((await res.json()).error, "decision_already_recorded");
    });

    test("400 invalid_method when GET and POST listings and method omitted", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-method");
      await insertEntry(db, keyId);
      const res = await postPayment(
        secret,
        { network: "eip155:42220", transaction: TX_B, url: CELO_RESOURCE, _blockIso: BLOCK_OK },
        {
          listings: [
            {
              method: "GET",
              canonicalUrl: CELO_RESOURCE,
              accepts: [{ payTo: PAY_TO, asset: CELO_ACCEPT.asset, amount: CELO_ACCEPT.amount }],
            },
            {
              method: "POST",
              canonicalUrl: CELO_RESOURCE,
              accepts: [{ payTo: PAY_TO, asset: CELO_ACCEPT.asset, amount: CELO_ACCEPT.amount }],
            },
          ],
        },
      );
      assert.equal(res.status, 400);
      assert.equal((await res.json()).error, "invalid_method");
    });

    test("200 after invalid_method fixed with method GET", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-method-fix");
      await insertEntry(db, keyId);
      const listings = [
        {
          method: "GET",
          canonicalUrl: CELO_RESOURCE,
          accepts: [{ payTo: PAY_TO, asset: CELO_ACCEPT.asset, amount: CELO_ACCEPT.amount }],
        },
        {
          method: "POST",
          canonicalUrl: CELO_RESOURCE,
          accepts: [{ payTo: PAY_TO, asset: CELO_ACCEPT.asset, amount: CELO_ACCEPT.amount }],
        },
      ];
      const bad = await postPayment(
        secret,
        { network: "eip155:42220", transaction: TX_B, url: CELO_RESOURCE, _blockIso: BLOCK_OK },
        { listings },
      );
      assert.equal(bad.status, 400);
      const ok = await postPayment(
        secret,
        {
          network: "eip155:42220",
          transaction: TX_B,
          url: CELO_RESOURCE,
          method: "GET",
          _blockIso: BLOCK_OK,
        },
        { listings },
      );
      assert.equal(ok.status, 200);
    });

    test("422 listing when zero Celo listings", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-no-listing");
      await insertEntry(db, keyId);
      const res = await postPayment(
        secret,
        { network: "eip155:42220", transaction: TX_B, url: CELO_RESOURCE, _blockIso: BLOCK_OK },
        { listings: [] },
      );
      assert.equal(res.status, 422);
      assert.equal((await res.json()).field, "listing");
    });

    test("200 resend same tx after listing amount changed", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-replay-listing");
      await insertEntry(db, keyId, { txHash: TX_A });
      const res = await postPayment(
        secret,
        { network: "eip155:42220", transaction: TX_A, url: CELO_RESOURCE, _blockIso: BLOCK_OK },
        {
          listings: [
            {
              method: "GET",
              canonicalUrl: CELO_RESOURCE,
              accepts: [{ payTo: PAY_TO, asset: CELO_ACCEPT.asset, amount: "9999999" }],
            },
          ],
        },
      );
      assert.equal(res.status, 200);
    });

    test("twenty concurrent same key and tx all 200 with one row updated", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-storm");
      await insertEntry(db, keyId);
      const payload = {
        network: "eip155:42220",
        transaction: TX_B,
        url: CELO_RESOURCE,
        _blockIso: BLOCK_OK,
      };
      const results = await Promise.all(Array.from({ length: 20 }, () => postPayment(secret, payload)));
      for (const r of results) assert.equal(r.status, 200);
      const n = Number(
        rowsOf<{ n: number }>(
          await db.execute(
            sql`SELECT count(*)::int AS n FROM decision_log_entries WHERE api_key_id = ${keyId}::uuid AND tx_hash = ${TX_B}`,
          ),
        )[0]?.n ?? 0,
      );
      assert.equal(n, 1);
    });

    test("two keys same tx concurrent — one 200 and one 409", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const a = await consentKey(db, "race-a");
      const b = await consentKey(db, "race-b");
      await insertEntry(db, a.keyId);
      await insertEntry(db, b.keyId);
      const body = { network: "eip155:42220", transaction: TX_C, _blockIso: BLOCK_OK };
      const [ra, rb] = await Promise.all([
        postPayment(a.secret, { ...body, url: CELO_RESOURCE }),
        postPayment(b.secret, { ...body, url: CELO_RESOURCE }),
      ]);
      const statuses = [ra.status, rb.status].sort();
      assert.deepEqual(statuses, [200, 409]);
    });

    test("two txs concurrent on one empty row — 200 and 409 without overwrite", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "race-row");
      await insertEntry(db, keyId);
      const [r1, r2] = await Promise.all([
        postPayment(secret, {
          network: "eip155:42220",
          transaction: TX_A,
          url: CELO_RESOURCE,
          _blockIso: BLOCK_OK,
        }),
        postPayment(secret, {
          network: "eip155:42220",
          transaction: TX_B,
          url: CELO_RESOURCE,
          _blockIso: BLOCK_OK,
        }),
      ]);
      const statuses = [r1.status, r2.status].sort();
      assert.deepEqual(statuses, [200, 409]);
      const hashes = rowsOf<{ tx_hash: string | null }>(
        await db.execute(sql`SELECT tx_hash FROM decision_log_entries WHERE api_key_id = ${keyId}::uuid`),
      );
      assert.equal(hashes.length, 1);
      assert.ok(hashes[0]?.tx_hash === TX_A || hashes[0]?.tx_hash === TX_B);
    });

    test("batch shim records same as transaction path", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-batch");
      await insertEntry(db, keyId);
      const viaHttp = await postPayment(secret, {
        network: "eip155:42220",
        transaction: TX_A,
        url: CELO_RESOURCE,
        _blockIso: BLOCK_OK,
      });
      assert.equal(viaHttp.status, 200);
      await db.execute(sql`UPDATE decision_log_entries SET tx_hash = NULL WHERE api_key_id = ${keyId}::uuid`);
      const viaBatch = await writeViaBatch(db, keyId, TX_A, BLOCK_OK);
      assert.equal(viaBatch.status, 200);
    });

    test("503 when advisory lock held on another connection", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-lock");
      await insertEntry(db, keyId);
      const direct = postgres(TEST_DB!, { max: 1, onnotice: () => {} });
      const tx = TX_B;
      try {
        await direct`SELECT pg_advisory_lock(hashtextextended(${tx}, 0))`;
        const res = await postPayment(secret, {
          network: "eip155:42220",
          transaction: tx,
          url: CELO_RESOURCE,
          _blockIso: BLOCK_OK,
        });
        assert.equal(res.status, 503);
        assert.equal(res.headers.get("retry-after"), "30");
        const row = rowsOf<{ tx_hash: string | null }>(
          await db.execute(sql`SELECT tx_hash FROM decision_log_entries WHERE api_key_id = ${keyId}::uuid`),
        )[0];
        assert.equal(row?.tx_hash, null);
      } finally {
        await direct`SELECT pg_advisory_unlock(hashtextextended(${tx}, 0))`;
        await direct.end();
      }
    });

    test("403 when consent removed before write transaction", async () => {
      const { getDb } = await import("@/lib/db/client");
      const { recordPaymentTx } = await import("@/lib/decision-log/payment");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId } = await consentKey(db, "pay-revoke");
      await insertEntry(db, keyId);
      const body = await parsedBody(TX_B);
      await db.execute(sql`DELETE FROM decision_log_consents WHERE api_key_id = ${keyId}::uuid`);
      const res = await recordPaymentTx(db, keyId, body, PAY_TO, BLOCK_OK);
      assert.equal(res.status, 403);
    });

    test("404 when block time is before decided_at", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-early-block");
      await insertEntry(db, keyId, { decided: "2027-01-01T12:00:00.000Z" });
      const res = await postPayment(secret, {
        network: "eip155:42220",
        transaction: TX_B,
        url: CELO_RESOURCE,
        _blockIso: "2027-01-01T11:59:59.000Z",
      });
      assert.equal(res.status, 404);
    });

    test("422 amount when chain payment does not match listing", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-amount");
      await insertEntry(db, keyId);
      const res = await postPayment(
        secret,
        { network: "eip155:42220", transaction: TX_B, url: CELO_RESOURCE, _blockIso: BLOCK_OK },
        { movement: movementAt(BLOCK_OK, { amount: "999" }) },
      );
      assert.equal(res.status, 422);
      assert.equal((await res.json()).field, "amount");
    });

    test("503 not_found on chain does not write tx_hash", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-not-found");
      await insertEntry(db, keyId);
      const res = await postPayment(
        secret,
        { network: "eip155:42220", transaction: TX_B, url: CELO_RESOURCE, _blockIso: BLOCK_OK },
        { movement: { ...movementAt(BLOCK_OK, { state: "not_found" }), _blockIso: BLOCK_OK } },
      );
      assert.equal(res.status, 503);
      const row = rowsOf<{ tx_hash: string | null }>(
        await db.execute(sql`SELECT tx_hash FROM decision_log_entries WHERE api_key_id = ${keyId}::uuid`),
      )[0];
      assert.equal(row?.tx_hash, null);
    });

    test("404 after decision rows deleted", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-deleted");
      await insertEntry(db, keyId);
      await db.execute(sql`DELETE FROM decision_log_entries WHERE api_key_id = ${keyId}::uuid`);
      const res = await postPayment(secret, {
        network: "eip155:42220",
        transaction: TX_B,
        url: CELO_RESOURCE,
        _blockIso: BLOCK_OK,
      });
      assert.equal(res.status, 404);
    });

    test("amounts with leading zeros on chain still match listing", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-leading-zero");
      await insertEntry(db, keyId);
      const res = await postPayment(
        secret,
        { network: "eip155:42220", transaction: TX_B, url: CELO_RESOURCE, _blockIso: BLOCK_OK },
        {
          listings: [
            {
              method: "GET",
              canonicalUrl: CELO_RESOURCE,
              accepts: [{ payTo: PAY_TO, asset: CELO_ACCEPT.asset, amount: CELO_ACCEPT.amount }],
            },
          ],
          movement: movementAt(BLOCK_OK, { amount: `0${CELO_ACCEPT.amount}` }),
        },
      );
      assert.equal(res.status, 200);
    });

    test("503 when chain reader throws and does not write", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-chain-throw");
      await insertEntry(db, keyId);
      const res = await postPayment(
        secret,
        { network: "eip155:42220", transaction: TX_B, url: CELO_RESOURCE, _blockIso: BLOCK_OK },
        { throwChain: true },
      );
      assert.equal(res.status, 503);
      assert.equal(res.headers.get("retry-after"), "30");
      const row = rowsOf<{ tx_hash: string | null }>(
        await db.execute(sql`SELECT tx_hash FROM decision_log_entries WHERE api_key_id = ${keyId}::uuid`),
      )[0];
      assert.equal(row?.tx_hash, null);
    });

    test("503 when blockTime throws and does not write", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-block-throw");
      await insertEntry(db, keyId);
      const res = await postPayment(
        secret,
        { network: "eip155:42220", transaction: TX_B, url: CELO_RESOURCE, _blockIso: BLOCK_OK },
        { throwBlockTime: true },
      );
      assert.equal(res.status, 503);
      assert.equal(res.headers.get("retry-after"), "30");
      const row = rowsOf<{ tx_hash: string | null }>(
        await db.execute(sql`SELECT tx_hash FROM decision_log_entries WHERE api_key_id = ${keyId}::uuid`),
      )[0];
      assert.equal(row?.tx_hash, null);
    });

    test("200 decided_at is ISO date-time with Z", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-iso-time");
      await insertEntry(db, keyId);
      const res = await postPayment(secret, {
        network: "eip155:42220",
        transaction: TX_A,
        url: CELO_RESOURCE,
        _blockIso: BLOCK_OK,
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { decided_at: string };
      assert.match(body.decided_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      assert.doesNotMatch(body.decided_at, /\+00/);
    });

    test("two txs concurrent on two empty rows both 200", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "race-two-rows");
      await insertEntry(db, keyId, { id: randomUUID() });
      await insertEntry(db, keyId, { id: randomUUID(), decided: "2027-01-01T11:00:00.000Z" });
      const [r1, r2] = await Promise.all([
        postPayment(secret, {
          network: "eip155:42220",
          transaction: TX_A,
          url: CELO_RESOURCE,
          _blockIso: BLOCK_OK,
        }),
        postPayment(secret, {
          network: "eip155:42220",
          transaction: TX_B,
          url: CELO_RESOURCE,
          _blockIso: BLOCK_OK,
        }),
      ]);
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      const hashes = rowsOf<{ tx_hash: string | null }>(
        await db.execute(sql`SELECT tx_hash FROM decision_log_entries WHERE api_key_id = ${keyId}::uuid ORDER BY decided_at`),
      );
      assert.equal(hashes.length, 2);
      const set = new Set(hashes.map((h) => h.tx_hash));
      assert.equal(set.size, 2);
      assert.ok(set.has(TX_A));
      assert.ok(set.has(TX_B));
    });

    test("two txs concurrent on one empty row while row locked — 200 and 409", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "race-lock-row");
      const rowId = await insertEntry(db, keyId);
      const holder = postgres(TEST_DB!, { max: 1, onnotice: () => {} });
      try {
        await holder`BEGIN`;
        await holder`
          SELECT id FROM decision_log_entries
          WHERE id = ${rowId}::uuid
          FOR UPDATE
        `;
        const raced = Promise.all([
          postPayment(secret, {
            network: "eip155:42220",
            transaction: TX_A,
            url: CELO_RESOURCE,
            _blockIso: BLOCK_OK,
          }),
          postPayment(secret, {
            network: "eip155:42220",
            transaction: TX_B,
            url: CELO_RESOURCE,
            _blockIso: BLOCK_OK,
          }),
        ]);
        await new Promise((r) => setTimeout(r, 150));
        await holder`COMMIT`;
        const [r1, r2] = await raced;
        assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
        const hashes = rowsOf<{ tx_hash: string | null }>(
          await db.execute(sql`SELECT tx_hash FROM decision_log_entries WHERE api_key_id = ${keyId}::uuid`),
        );
        assert.equal(hashes.length, 1);
        assert.ok(hashes[0]?.tx_hash === TX_A || hashes[0]?.tx_hash === TX_B);
      } finally {
        try {
          await holder`ROLLBACK`;
        } catch {
          /* idle */
        }
        await holder.end();
      }
    });

    test("second update in same transaction does not overwrite filled row", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId } = await consentKey(db, "pay-double-update");
      await insertEntry(db, keyId);
      const res = await writeViaBatch(db, keyId, TX_A, BLOCK_OK);
      assert.equal(res.status, 200);
      const row = rowsOf<{ tx_hash: string }>(
        await db.execute(sql`SELECT tx_hash FROM decision_log_entries WHERE api_key_id = ${keyId}::uuid`),
      )[0];
      assert.equal(row?.tx_hash, TX_A);
    });

    test("query url normalizes and lowercase method accepted", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      await truncateAll(db);
      const { keyId, secret } = await consentKey(db, "pay-url");
      const urlWithQuery = "https://celo-pay.example/api?x=1";
      await insertEntry(db, keyId, { sellerUrl: CELO_RESOURCE });
      const res = await postPayment(secret, {
        network: "eip155:42220",
        transaction: TX_B,
        url: urlWithQuery,
        method: "get",
        _blockIso: BLOCK_OK,
      });
      assert.equal(res.status, 200);
    });

    test("loadCeloListings finds PUT-only Celo listing for normalized url", async () => {
      const { getDb } = await import("@/lib/db/client");
      const { loadCeloListingsForSellerUrl } = await import("@/lib/decision-log/payment-deps");
      const C = await import("@/lib/ids/canonical");
      const db = getDb()!;
      await truncateAll(db);
      const url = CELO_RESOURCE;
      await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_url = ${url} OR resource_key LIKE 'celo-pay-%'`);
      await db.execute(sql`
        INSERT INTO x402_endpoints (
          resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset,
          status, canonical_url, resource_id, endpoint_hash, payee_id, raw_accepts
        ) VALUES (
          ${"celo-pay-put"}, ${url}, 'test_decision_payment', 'PUT', ${"eip155:42220"},
          ${PAY_TO}, ${CELO_ACCEPT.amount}, ${CELO_ACCEPT.asset}, 'active', ${url},
          ${C.resourceId("PUT", url)}, ${C.endpointHash(url)}, ${C.payeeId("eip155:42220", PAY_TO)},
          ${JSON.stringify([CELO_ACCEPT])}::jsonb
        )
      `);
      const rows = await loadCeloListingsForSellerUrl(url);
      assert.equal(rows.length, 1);
      assert.equal(rows[0]?.method, "PUT");
      const { keyId, secret } = await consentKey(db, "pay-put-listing");
      await insertEntry(db, keyId);
      const { handleDecisionLogPayment } = await import("@/lib/decision-log/payment");
      const { productionDecisionLogPaymentDeps } = await import("@/lib/decision-log/payment-deps");
      const prod = productionDecisionLogPaymentDeps();
      const fake = fakeDeps(BLOCK_OK);
      const req = new NextRequest("http://localhost/api/v1/decision-log/payment", {
        method: "POST",
        headers: {
          authorization: `Bearer ${secret}`,
          "content-type": "application/json",
          "x-forwarded-for": "203.0.113.88",
        },
        body: JSON.stringify({
          network: "eip155:42220",
          transaction: TX_B,
          url,
        }),
      });
      const res = await handleDecisionLogPayment(req, {
        loadCeloListings: prod.loadCeloListings,
        readChain: fake.readChain,
        blockTime: fake.blockTime,
      });
      assert.equal(res.status, 200);
    });

    test("a body above the cap is refused without reading the rest, with no content-length", async () => {
      const { getDb } = await import("@/lib/db/client");
      const db = getDb()!;
      const { secret } = await consentKey(db, "pay-body-cap");
      const { handleDecisionLogPayment, DECISION_LOG_PAYMENT_BODY_MAX } = await import("@/lib/decision-log/payment");
      let sent = 0;
      let cancelled = false;
      const chunk = new TextEncoder().encode("x".repeat(1024));
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          sent += chunk.byteLength;
          // 読み続ける実装でも試験が終わるように、1 MiB で閉じる
          if (sent > 1024 * 1024) return controller.close();
          controller.enqueue(chunk);
        },
        cancel() {
          cancelled = true;
        },
      });
      const req = new NextRequest("http://localhost/api/v1/decision-log/payment", {
        method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
        body: stream,
        duplex: "half",
      } as ConstructorParameters<typeof NextRequest>[1]);
      assert.equal(req.headers.get("content-length"), null);
      const res = await handleDecisionLogPayment(req, fakeDeps(BLOCK_OK));
      assert.equal(res.status, 400);
      assert.equal(((await res.json()) as { error: string }).error, "invalid_body");
      assert.equal(cancelled, true);
      assert.ok(sent < DECISION_LOG_PAYMENT_BODY_MAX + 16 * 1024, `read ${sent} bytes`);
    });

    test("resource_id listing lookup plan is not Seq Scan on 20k endpoints", async () => {
      const { getDb } = await import("@/lib/db/client");
      const C = await import("@/lib/ids/canonical");
      const db = getDb()!;
      const targetUrl = `https://celo-pay.example/explain-${randomUUID().slice(0, 8)}`;
      const rid = C.resourceId("GET", targetUrl);
      try {
        await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key LIKE 'celo-explain-%'`);
        await db.execute(sql`
          INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, status)
          SELECT 'celo-explain-fill-' || g::text,
                 'https://fill-' || g::text || '.invalid/',
                 'test_decision_payment', 'GET', 'eip155:8453', 'active'
          FROM generate_series(1, 20000) AS g
        `);
        await db.execute(sql`
          INSERT INTO x402_endpoints (
            resource_key, resource_url, source, method, network, status, canonical_url, resource_id, endpoint_hash
          ) VALUES (
            ${"celo-explain-target"}, ${targetUrl}, 'test_decision_payment', 'GET', 'eip155:42220', 'active',
            ${targetUrl}, ${rid}, ${C.endpointHash(targetUrl)}
          )
        `);
        const fillN = Number(
          rowsOf<{ n: number }>(
            await db.execute(
              sql`SELECT count(*)::int AS n FROM x402_endpoints WHERE resource_key LIKE 'celo-explain-fill-%'`,
            ),
          )[0]?.n ?? 0,
        );
        assert.ok(fillN >= 20_000, `expected 20k filler rows, saw ${fillN}`);
        await db.execute(sql`ANALYZE x402_endpoints`);
        const planRows = await db.execute(sql`
          EXPLAIN (FORMAT TEXT)
          SELECT id FROM x402_endpoints
          WHERE resource_id IN (SELECT jsonb_array_elements_text(${JSON.stringify([rid])}::jsonb))
          LIMIT 50
        `);
        const lines = (Array.isArray(planRows) ? planRows : ((planRows as { rows?: unknown[] }).rows ?? [])) as {
          "QUERY PLAN"?: string;
        }[];
        const plan = lines.map((r) => r["QUERY PLAN"] ?? String(Object.values(r)[0] ?? "")).join("\n");
        assert.match(plan, /x402_endpoints_resource_id_idx/);
      } finally {
        await db.execute(sql`DELETE FROM x402_endpoints WHERE resource_key LIKE 'celo-explain-%'`);
      }
    });
  });
}