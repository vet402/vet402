import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { PROTECT_TERMS_PG_LOCK, holdPgFileLock } from "./helpers/pg-file-lock";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { PRIORITY_CLASS, PROTECT_TERMS_PRIORITY_CLASS } from "@/lib/observatory/reprobe-priority-const";
import { selectReprobePriority } from "@/lib/observatory/reprobe-priority";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("protect terms queue (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  let unlock = async () => {};
  before(async () => {
    unlock = await holdPgFileLock(TEST_DB, PROTECT_TERMS_PG_LOCK);
  });
  after(() => unlock());

  async function applySql(file: string) {
    const { spawnSync } = await import("node:child_process");
    const r = spawnSync("psql", [TEST_DB!, "-v", "ON_ERROR_STOP=1", "-f", file], { encoding: "utf8", cwd: process.cwd() });
    assert.equal(r.status, 0, `${r.stderr}\n${r.stdout}`);
  }

  test("queue.pg: class 4 only when L0 older than 20h and origin on snapshot", async () => {
    await applySql("scripts/sql/2026-12-31-protect-terms-snapshot.sql");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`
      TRUNCATE x402_l0_probes, x402_endpoints, record_subscriptions, disputes, job_leases CASCADE
    `);
    const rows = <T,>(raw: unknown) => [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[])];
    const inserted = rows<{ id: string }>(
      await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, method, network, pay_to, price_amount, price_asset, status, last_seen_at, first_seen_at)
        VALUES ('q', 'https://queue.example/path', 'GET', 'eip155:8453', '0xpay', '1000', '0xusdc', 'active', now(), now())
        RETURNING id::text AS id
      `),
    )[0].id;
    await db.execute(sql`
      INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status)
      VALUES (${inserted}::uuid, now() - interval '21 hours', 'GET', 'pass', 402)
    `);
    await db.execute(sql`
      UPDATE protect_terms_snapshot SET
        items = ${JSON.stringify([
          {
            origin: "https://queue.example",
            method: "GET",
            path: "/path",
            declarationHash: `0x${"c".repeat(64)}`,
            requiredKeys: ["price"],
            termsSince: 1,
            offers: [],
          },
        ])}::jsonb,
        as_of = 1,
        valid_until = 9999999999,
        accepting_new = true
      WHERE id = 1
    `);

    const withTerms = await selectReprobePriority(db, 10, true, 50, true);
    assert.ok(withTerms.some((c) => c.id === inserted && c.priorityClass === PROTECT_TERMS_PRIORITY_CLASS));

    await db.execute(sql`
      UPDATE x402_l0_probes SET probed_at = now() - interval '2 hours' WHERE endpoint_id = ${inserted}::uuid
    `);
    const fresh = await selectReprobePriority(db, 10, true, 50, true);
    assert.equal(fresh.some((c) => c.id === inserted), false);

    const withoutTermsQueue = await selectReprobePriority(db, 10, true, 50, false);
    assert.equal(withoutTermsQueue.some((c) => c.id === inserted), false);
  });

  test("queue.pg: expired valid_until is not class 4", async () => {
    await applySql("scripts/sql/2026-12-31-protect-terms-snapshot.sql");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`
      TRUNCATE x402_l0_probes, x402_endpoints, record_subscriptions, disputes, job_leases CASCADE
    `);
    const rows = <T,>(raw: unknown) => [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[])];
    const inserted = rows<{ id: string }>(
      await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, method, network, pay_to, price_amount, price_asset, status, last_seen_at, first_seen_at)
        VALUES ('qe', 'https://queue.example/path', 'GET', 'eip155:8453', '0xpay', '1000', '0xusdc', 'active', now(), now())
        RETURNING id::text AS id
      `),
    )[0].id;
    await db.execute(sql`
      INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status)
      VALUES (${inserted}::uuid, now() - interval '21 hours', 'GET', 'pass', 402)
    `);
    await db.execute(sql`
      UPDATE protect_terms_snapshot SET
        items = ${JSON.stringify([
          {
            origin: "https://queue.example",
            method: "GET",
            path: "/path",
            declarationHash: `0x${"c".repeat(64)}`,
            requiredKeys: ["price"],
            termsSince: 1,
            offers: [],
          },
        ])}::jsonb,
        as_of = 1,
        valid_until = 1,
        accepting_new = true
      WHERE id = 1
    `);
    const picked = await selectReprobePriority(db, 10, true, 50, true);
    assert.equal(picked.some((c) => c.priorityClass === PROTECT_TERMS_PRIORITY_CLASS), false);
  });

  test("queue.pg: non-array items does not break priority select", async () => {
    await applySql("scripts/sql/2026-12-31-protect-terms-snapshot.sql");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`UPDATE protect_terms_snapshot SET items = '{}'::jsonb, accepting_new = true, valid_until = 9999999999 WHERE id = 1`);
    const picked = await selectReprobePriority(db, 10, true, 50, true);
    assert.ok(Array.isArray(picked));
  });

  test("queue.pg: class 0-3 unchanged when protect terms row exists", async () => {
    await applySql("scripts/sql/2026-12-31-protect-terms-snapshot.sql");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_l0_probes, x402_endpoints, record_subscriptions, disputes, job_leases CASCADE`);
    const rows = <T,>(raw: unknown) => [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[])];
    const drift = rows<{ id: string }>(
      await db.execute(sql`
        INSERT INTO x402_endpoints (resource_key, resource_url, method, network, pay_to, price_amount, price_asset, status, last_seen_at, first_seen_at)
        VALUES ('d', 'https://drift-q.example/a', 'GET', 'eip155:8453', '0xpay', '20000', '0xusdc', 'active', now() - interval '40 days', now() - interval '40 days')
        RETURNING id::text
      `),
    )[0].id;
    const meta = {
      declared: { amount: "10000", asset: "0xusdc", payTo: "0xpay", network: "eip155:8453" },
      offered: [{ amount: "10000", asset: "0xusdc", network: "eip155:8453", payTo: "0xpay" }],
    };
    await db.execute(sql`
      INSERT INTO x402_l0_probes (endpoint_id, probed_at, method, verdict, http_status, fail_reason, raw_response_meta)
      SELECT ${drift}::uuid, now() - make_interval(hours => ${400}), 'GET', 'fail', 402, 'price_mismatch', ${JSON.stringify(meta)}::jsonb
      UNION ALL
      SELECT ${drift}::uuid, now() - make_interval(hours => ${300}), 'GET', 'fail', 402, 'price_mismatch', ${JSON.stringify(meta)}::jsonb
    `);
    await db.execute(sql`
      UPDATE protect_terms_snapshot SET items = '[{"origin":"https://other.example"}]'::jsonb WHERE id = 1
    `);
    const picked = await selectReprobePriority(db, 5, true, 50, true);
    assert.equal(picked[0]?.priorityClass, PRIORITY_CLASS.declarationDrift);
    assert.equal(picked[0]?.id, drift);
  });
}