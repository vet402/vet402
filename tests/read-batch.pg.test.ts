// 同時に出た読み取りを 1 回の HTTP にまとめる（src/lib/db/read-batch.ts）。本物の neon() と drizzle-orm/neon-http で回す。
import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { BATCH_SLOW_MS, isPlainRead, withReadBatching } from "@/lib/db/read-batch";
import { executeWithLocalStatementTimeout } from "@/lib/db/execute-with-statement-timeout";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";
import { neonHttpLocal } from "./helpers/neon-http-local";

const TEST_DB = process.env.TEST_DATABASE_URL;

test("what counts as a plain read", () => {
  for (const q of ["SELECT 1", "\n -- note\n /* more */ select last_update from t", "WITH a AS (SELECT 1) SELECT * FROM a"]) assert.equal(isPlainRead(q), true, q);
  for (const q of [
    "INSERT INTO t VALUES (1)", "WITH a AS (INSERT INTO t VALUES (1) RETURNING id) SELECT * FROM a", "WITH a AS (UPDATE t SET b = 1 RETURNING id) SELECT * FROM a",
    "WITH a AS (DELETE\nFROM t RETURNING id) SELECT * FROM a", "SELECT * FROM t FOR UPDATE", "SELECT * FROM t FOR NO KEY UPDATE", "SELECT * FROM t FOR SHARE", "SELECT nextval('s')",
    "SELECT set_config('a', 'b', true)", "SELECT pg_try_advisory_xact_lock(1)", "SELECT pg_advisory_lock(1)", "SELECT pg_sleep(1)", "VACUUM", "",
    "SELECT * INTO t2 FROM t", "SELECT lo_import('/tmp/x')", "SELECT pg_write_file('/tmp/x', 'a')", "WITH a AS (MERGE INTO t USING s ON true WHEN MATCHED THEN DO NOTHING RETURNING 1) SELECT 1",
  ]) assert.equal(isPlainRead(q), false, q);
});

const o = { skip: TEST_DB ? false : "TEST_DATABASE_URL not set" };
if (TEST_DB) assertTestDatabaseIsNotProduction(TEST_DB);
const local = TEST_DB ? neonHttpLocal(TEST_DB) : null!;
const late: unknown[] = [];
process.on("unhandledRejection", (e) => late.push(e));
after(async () => {
  if (!TEST_DB) return;
  await local.pg`DROP TABLE IF EXISTS read_batch_t`;
  await local.close();
});
beforeEach(() => {
  if (!TEST_DB) return;
  local.calls.length = 0;
  local.sent.length = 0;
  Object.assign(local.control, { delayBatchMs: 0, failBatch: false, refuse: null });
});
const value = async (q: Promise<unknown>) => ((await q) as { rows: { v: unknown }[] }).rows[0]!.v;
const n = (i: number) => value(local.db.execute(sql`SELECT ${i}::int AS v`));

const TYPES = sql`SELECT '2026-01-02T03:04:05.678Z'::timestamptz AS ts, 12.340::numeric AS n, 9007199254740993::bigint AS b, '{"a":[1,null]}'::jsonb AS j, ARRAY['x','y,z'] AS arr, true AS yes, NULL::text AS nothing`;
const both = () =>
  Promise.all([
    local.db.execute(TYPES),
    local.db.select({ ts: sql`'2026-01-02T03:04:05Z'::timestamptz`, j: sql`'[1]'::jsonb`, n: sql<string>`${"7.10"}::numeric`, no: sql`false` }).from(sql`(SELECT 1) AS t`),
    local.db.execute(sql`SELECT 1 AS v WHERE false`),
  ]);

test("reads that start together share one request and give the same rows", o, async () => {
  const before = await both();
  assert.deepEqual(local.calls.splice(0), [1, 1, 1]);
  const shared = await withReadBatching(both);
  assert.deepEqual(local.calls, [3]);
  assert.deepEqual(local.sent.map((s) => s.readOnly), [false, false, false, true]);
  assert.deepEqual(shared[0].rows, before[0].rows);
  assert.deepEqual(shared[0].rowCount, before[0].rowCount);
  assert.deepEqual(shared[0].fields, before[0].fields);
  assert.deepEqual(shared.slice(1).map((r) => (Array.isArray(r) ? r : (r as { rows: unknown }).rows)), before.slice(1).map((r) => (Array.isArray(r) ? r : (r as { rows: unknown }).rows)));
  assert.equal((shared[0].rows[0] as { b: string }).b, "9007199254740993");
});

test("an error in one read stays with that read", o, async () => {
  const wrong = () => local.db.execute(sql`SELECT no_such_column_xyz`).then(() => null, (e: unknown) => e as { cause?: { code?: string }; code?: string });
  const codeOf = (e: { cause?: { code?: string }; code?: string } | null) => e?.code ?? e?.cause?.code;
  const expected = codeOf(await wrong());
  assert.equal(expected, "42703");
  local.calls.length = 0;
  const [a, e, b] = await withReadBatching(() => Promise.all([n(1), wrong(), n(2)]));
  assert.deepEqual([a, codeOf(e), b], [1, expected, 2]);
  assert.deepEqual(local.calls, [3, 1, 1, 1]);
});

test("when the shared request never gets through, each read is sent alone", o, async () => {
  local.control.failBatch = true;
  assert.deepEqual(await withReadBatching(() => Promise.all([n(1), n(2)])), [1, 2]);
  assert.deepEqual(local.calls, [2, 1, 1]);
});

test("a slow shared request is not waited for, and its late failure is nobody's problem", o, async () => {
  Object.assign(local.control, { delayBatchMs: BATCH_SLOW_MS + 700, failBatch: true });
  const started = performance.now();
  assert.deepEqual(await withReadBatching(() => Promise.all([n(1), n(2)])), [1, 2]);
  const took = performance.now() - started;
  assert.ok(took >= BATCH_SLOW_MS - 50 && took < BATCH_SLOW_MS + 650, `${took}`);
  await new Promise((r) => setTimeout(r, 900));
  assert.deepEqual(local.calls, [2, 1, 1]);
  assert.deepEqual(late, []);
});

test("after a slow shared request was given up, an error in one read still stays with that read", o, async () => {
  let failed = 0;
  Object.assign(local.control, { delayBatchMs: BATCH_SLOW_MS + 300, refuse: (q: string) => q.includes("7::int") && local.calls.length > 1 && ++failed > 0 });
  const [a, b] = await withReadBatching(() => Promise.allSettled([value(local.db.execute(sql`SELECT 7::int AS v`)), n(2)]));
  await new Promise((r) => setTimeout(r, 500));
  assert.deepEqual([a.status, b.status, failed, local.calls], ["rejected", "fulfilled", 2, [2, 1, 1]]);
});

test("a promise that is read twice is sent once, and two clients do not share a request", o, async () => {
  await local.pg`CREATE TABLE IF NOT EXISTS read_batch_t (id int)`;
  await local.pg`TRUNCATE read_batch_t`;
  const write = local.client().query("INSERT INTO read_batch_t VALUES (7)");
  await Promise.all([write.then(() => 1), write.then(() => 2)]);
  assert.deepEqual(local.calls.splice(0), [1]);
  assert.equal((await local.pg`SELECT id FROM read_batch_t`).length, 1);
  const [a, b] = [local.client(), local.client()];
  await withReadBatching(() => Promise.all([a.query("SELECT 1"), b.query("SELECT 2"), a.query("SELECT 3")]));
  assert.deepEqual(local.calls.sort((x, y) => x - y), [1, 2]);
  await local.pg`TRUNCATE read_batch_t`;
});

test("writes, locks and settings are sent alone and once", o, async () => {
  await local.pg`CREATE TABLE IF NOT EXISTS read_batch_t (id int)`;
  await withReadBatching(() =>
    Promise.all([
      n(1), n(2),
      local.db.execute(sql`INSERT INTO read_batch_t VALUES (1)`),
      local.db.execute(sql`WITH x AS (INSERT INTO read_batch_t VALUES (2) RETURNING id) SELECT count(*) FROM x`),
      local.db.execute(sql`SELECT set_config('application_name', 'x', true)`),
      local.db.execute(sql`SELECT * FROM read_batch_t FOR UPDATE`),
    ]),
  );
  assert.deepEqual([...local.calls].sort((a, b) => a - b), [1, 1, 1, 1, 2]);
  assert.deepEqual(local.sent.filter((s) => s.readOnly).map((s) => s.queries.length), [2]);
  assert.deepEqual((await local.pg`SELECT id FROM read_batch_t ORDER BY id`).map((r) => r.id), [1, 2]);
});

test("outside the scope nothing is shared, and two scopes do not mix", o, async () => {
  await Promise.all([n(1), n(2)]);
  assert.deepEqual(local.calls.splice(0), [1, 1]);
  const two = (i: number) => withReadBatching(() => Promise.all([n(i), n(i + 1)]));
  assert.deepEqual(await Promise.all([two(10), two(20)]), [[10, 11], [20, 21]]);
  assert.deepEqual(local.calls.splice(0), [2, 2]);
  assert.deepEqual(await withReadBatching(() => Promise.all([n(1), withReadBatching(() => n(2))])), [1, 2]);
  assert.deepEqual(local.calls, [2]);
});

test("thirteen reads are two requests, and a read after an answer starts a new one", o, async () => {
  const all = Array.from({ length: 13 }, (_, i) => i);
  assert.deepEqual(await withReadBatching(() => Promise.all(all.map(n))), all);
  assert.deepEqual(local.calls.splice(0).sort((a, b) => a - b), [1, 12]);
  assert.equal(await withReadBatching(async () => n(((await n(3)) as number) + 1)), 4);
  assert.deepEqual(local.calls, [1, 1]);
});

test("db.batch and a statement with its own time limit work as before", o, async () => {
  await withReadBatching(async () => {
    const [a, b] = await local.db.batch([local.db.execute(sql`SELECT 1 AS v`), local.db.execute(sql`SELECT 2 AS v`)]);
    assert.deepEqual([a.rows, b.rows], [[{ v: 1 }], [{ v: 2 }]]);
    assert.deepEqual(local.calls.splice(0), [2]);
    const slow = await executeWithLocalStatementTimeout(local.db, 20, sql`SELECT pg_sleep(1)`).then(() => null, (e: unknown) => e as { code?: string; cause?: { code?: string } });
    assert.equal(slow?.code ?? slow?.cause?.code, "57014");
    assert.deepEqual(local.calls, [2]);
  });
});
