// decision_log_entries.tx_hash — POST /api/v1/decision-log/payment
// TEST_DATABASE_URL=postgres://localhost/cur_celotx
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
    readChain: async () => mov,
    blockTime: async () => mov._blockIso,
  };
}

async function postPayment(
  secret: string,
  body: Record<string, unknown>,
  depsExtra?: Parameters<typeof fakeDeps>[1],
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
  });
}