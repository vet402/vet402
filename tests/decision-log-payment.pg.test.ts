// decision_log_entries.tx_hash — POST /api/v1/decision-log/payment
// TEST_DATABASE_URL=postgres://localhost/cur_celotx
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (TEST_DB) assertTestDatabaseIsNotProduction(TEST_DB);

const TX = `0x${"cd".repeat(32)}`;
const TX2 = `0x${"de".repeat(32)}`;
const CELO_RESOURCE = "https://celo-pay.example/api";
const PAY_TO = `0x${"11".repeat(20)}`;
const CELO_ACCEPT = {
  amount: "1000000",
  asset: `0x${"ce".repeat(20)}`,
  network: "eip155:42220",
  payTo: PAY_TO,
};

function rowsOf<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  const rows = (raw as { rows?: unknown[] })?.rows;
  return Array.isArray(rows) ? (rows as T[]) : [];
}

function movementAt(iso: string) {
  return {
    state: "confirmed" as const,
    block: "100",
    from: `0x${"99".repeat(20)}`,
    to: PAY_TO,
    asset: CELO_ACCEPT.asset,
    amount: CELO_ACCEPT.amount,
    _blockIso: iso,
  };
}

function fakeDeps(blockIso: string, extra?: { movement?: ReturnType<typeof movementAt> }) {
  const mov = extra?.movement ?? movementAt(blockIso);
  return {
    loadCeloListings: async () => [
      {
        method: "GET",
        canonicalUrl: CELO_RESOURCE,
        accepts: [{ payTo: PAY_TO, asset: CELO_ACCEPT.asset, amount: CELO_ACCEPT.amount }],
      },
    ],
    readChain: async () => mov,
    blockTime: async () => mov._blockIso,
  };
}

async function postPayment(secret: string, body: Record<string, unknown>) {
  const { POST } = await import("@/app/api/v1/decision-log/payment/route");
  const { handleDecisionLogPayment } = await import("@/lib/decision-log/payment");
  const req = new NextRequest("http://localhost/api/v1/decision-log/payment", {
    method: "POST",
    headers: {
      authorization: `Bearer ${secret}`,
      "content-type": "application/json",
      "x-forwarded-for": `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
    },
    body: JSON.stringify(body),
  });
  const orig = await import("@/lib/decision-log/payment-deps");
  const blockIso = (body as { _blockIso?: string })._blockIso ?? "2027-01-01T12:05:00.000Z";
  return handleDecisionLogPayment(req, fakeDeps(blockIso));
}

if (!TEST_DB) {
  test("decision-log-payment (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.API_KEY_PEPPER = process.env.API_KEY_PEPPER ?? "decision-log-payment-pepper";
  process.env.PROXY_HEADER_SOURCE = "generic";

  describe("decision log payment", { concurrency: 1 }, () => {
    test("403 without consent", async () => {
      const { getDb } = await import("@/lib/db/client");
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { DECISION_LOG_CHAIN } = await import("@/lib/api/decision-log");
      const db = getDb()!;
      await db.execute(
        sql`TRUNCATE decision_log_entries, decision_log_consents, decision_usage_daily, hook_usage_daily CASCADE`,
      );
      const { id: keyId, key: secret } = await createApiKey({ plan: "pro", name: "pay-no-consent" });
      await db.execute(sql`
        INSERT INTO decision_log_entries (decided_at, api_key_id, key_hash, chain, seller_url, verdict, entry)
        SELECT now(), ${keyId}::uuid, 'h', ${DECISION_LOG_CHAIN}, ${CELO_RESOURCE}, 'ALLOW', 'check'
        WHERE false
      `);
      void keyId;
      const res = await postPayment(secret, {
        network: DECISION_LOG_CHAIN,
        transaction: TX,
        url: CELO_RESOURCE,
      });
      assert.equal(res.status, 403);
      const j = await res.json();
      assert.equal(j.error, "no_agreement");
    });

    test("200 records tx and idempotent replay", async (t) => {
      const { getDb } = await import("@/lib/db/client");
      const { createApiKey } = await import("@/lib/db/api-keys");
      const { decisionLogKeyHash, DECISION_LOG_CHAIN } = await import("@/lib/api/decision-log");
      const db = getDb()!;
      await db.execute(sql`TRUNCATE decision_log_entries, decision_log_consents CASCADE`);
      const { id: keyId, key: secret } = await createApiKey({ plan: "pro", name: "pay-ok" });
      await db.execute(sql`
        INSERT INTO decision_log_consents (api_key_id, chain, consented_at, evidence_url)
        VALUES (${keyId}::uuid, ${DECISION_LOG_CHAIN}, now(), 'https://example.com/c')
      `);
      const decided = "2027-01-01T12:00:00.000Z";
      await db.execute(sql`
        INSERT INTO decision_log_entries (decided_at, api_key_id, key_hash, chain, seller_url, verdict, entry)
        VALUES (${decided}::timestamptz, ${keyId}::uuid, ${decisionLogKeyHash(keyId)}, ${DECISION_LOG_CHAIN}, ${CELO_RESOURCE}, 'ALLOW', 'check')
      `);
      const blockIso = "2027-01-01T12:05:00.000Z";
      const res = await postPayment(secret, {
        network: DECISION_LOG_CHAIN,
        transaction: TX,
        url: CELO_RESOURCE,
        _blockIso: blockIso,
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.recorded, true);
      assert.equal(body.transaction, TX);
      const row = rowsOf<{ tx_hash: string }>(
        await db.execute(sql`SELECT tx_hash FROM decision_log_entries WHERE api_key_id = ${keyId}::uuid`),
      )[0];
      assert.equal(row?.tx_hash, TX);
      const again = await postPayment(secret, {
        network: DECISION_LOG_CHAIN,
        transaction: TX,
        url: CELO_RESOURCE,
        _blockIso: blockIso,
      });
      assert.equal(again.status, 200);
      t.after(async () => {
        await db.execute(sql`TRUNCATE decision_log_entries, decision_log_consents CASCADE`);
      });
    });
  });
}