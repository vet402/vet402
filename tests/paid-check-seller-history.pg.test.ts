// DB: createdb vet402_paidhist && npx drizzle-kit push ...
// Run: env -u DATABASE_URL TEST_DATABASE_URL=postgres:///vet402_paidhist npx tsx --test tests/paid-check-seller-history.pg.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { sql } from "drizzle-orm";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import {
  PAID_CHECK_SELLER_HISTORY_MAX_CHANGES,
  readPaidCheckSellerVerdictHistory,
} from "@/lib/paid-check/seller-verdict-history";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("paid check seller history (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const HOST = "paidhist-seller.example";
  const RK = `${HOST}/api`;

  test("history lists two verdict transitions and one correction, newest first; payto change omitted", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const db = getDb()!;
    await db.execute(
      sql`TRUNCATE correction_log, x402_delisting_events, x402_endpoints, x402_l0_probes CASCADE`,
    );

    const [ep] = await db
      .insert(schema.x402Endpoints)
      .values({
        source: "circle_discovery",
        resourceKey: RK,
        resourceUrl: `https://${RK}`,
        method: "GET",
        network: "eip155:8453",
        payTo: "0x00000000000000000000000000000000000000a1",
      })
      .returning();

    const atOlder = new Date("2026-12-01T10:00:00.000Z");
    const atNew = new Date("2026-12-09T08:00:00.000Z");
    const atCorr = new Date("2026-12-08T06:00:00.000Z");

    await db.insert(schema.x402DelistingEvents).values([
      {
        endpointId: ep!.id,
        eventType: "verdict_changed",
        detectedOn: "2026-12-01",
        prevValue: { word: "unverified" },
        newValue: { word: "fail" },
        createdAt: atOlder,
      },
      {
        endpointId: ep!.id,
        eventType: "verdict_changed",
        detectedOn: "2026-12-09",
        prevValue: { word: "fail" },
        newValue: { word: "pass" },
        createdAt: atNew,
      },
      {
        endpointId: ep!.id,
        eventType: "payto_changed",
        detectedOn: "2026-12-09",
        prevValue: { payTo: "0xold" },
        newValue: { payTo: "0xnew" },
        createdAt: new Date("2026-12-09T09:00:00.000Z"),
      },
    ]);

    await db.execute(sql`
      INSERT INTO correction_log (subject_type, subject_id, level, before, after, reason, created_at)
      VALUES ('endpoint', ${ep!.id}::text, 'l0',
              ${JSON.stringify({ publishedVerdict: "fail" })}::jsonb,
              ${JSON.stringify({ publishedVerdict: "pass" })}::jsonb,
              'reverify', ${atCorr.toISOString()}::timestamptz)
    `);

    const history = await readPaidCheckSellerVerdictHistory(HOST, new Date("2026-12-10T00:00:00.000Z"));
    assert.equal(history.changes.length, 3);
    assert.ok(history.changes.length <= PAID_CHECK_SELLER_HISTORY_MAX_CHANGES);
    assert.deepEqual(
      history.changes.map((c) => [c.from, c.to, c.reason]),
      [
        ["fail", "pass", "verdict_changed"],
        ["fail", "pass", "reverify"],
        ["unverified", "fail", "verdict_changed"],
      ],
    );
    assert.equal(history.changes[0]!.at.slice(0, 19), atNew.toISOString().slice(0, 19));
    assert.equal(history.changes[1]!.at.slice(0, 19), atCorr.toISOString().slice(0, 19));
    assert.equal(history.changes[2]!.at.slice(0, 19), atOlder.toISOString().slice(0, 19));
    assert.ok(history.changes.every((c) => c.reason !== "payto_changed"));
    assert.equal(history.window.days, 366);
  });
}