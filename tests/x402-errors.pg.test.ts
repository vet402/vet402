// 失敗の辞典の件数の SQL を本物の Postgres で（専用スキーマ・列を絞った表）。
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { readX402ErrorCounts } from "@/lib/x402-errors/counts";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const URL = process.env.TEST_DATABASE_URL;
const SCHEMA = "vet402_x402_errors";
const OWN = "0x1111111111111111111111111111111111111111";
const NOW = new Date("2026-12-28T00:00:00Z");
let sql: ReturnType<typeof postgres> | null = null;
const savedPayTo = process.env.VET402_OPERATOR_PAYTO;

before(async () => {
  if (!URL) return;
  assertTestDatabaseIsNotProduction(URL);
  process.env.VET402_OPERATOR_PAYTO = OWN;
  sql = postgres(URL, { max: 1, connect_timeout: 3, onnotice: () => {} });
  await sql.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA}; SET search_path TO ${SCHEMA};
    CREATE TABLE x402_l1_purchases (id serial PRIMARY KEY, endpoint_id text, attempted_at timestamptz, status text, pay_to text,
      http_status_paid int, settlement_verified boolean, raw_response_meta jsonb, blind_until timestamptz)`);
});
after(async () => {
  if (savedPayTo === undefined) delete process.env.VET402_OPERATOR_PAYTO;
  else process.env.VET402_OPERATOR_PAYTO = savedPayTo;
  if (!sql) return;
  await sql.unsafe(`DROP SCHEMA ${SCHEMA} CASCADE`);
  await sql.end();
});

test("件数: 期間・伏せた購入・自社の宛先・掲載と受取先の数・着金の数・語の切れ目・2 つの文が同じ答えにある時", { skip: !URL }, async () => {
  const add = (r: { e: string; at?: string; status?: string; payTo?: string; http?: number | null; onChain?: boolean | null; body?: string | null; blind?: string | null }) =>
    sql!`INSERT INTO x402_l1_purchases (endpoint_id, attempted_at, status, pay_to, http_status_paid, settlement_verified, raw_response_meta, blind_until)
      VALUES (${r.e}, ${r.at ?? "2026-12-20T00:00:00Z"}, ${r.status ?? "settle_failed"}, ${r.payTo ?? "0xabc"}, ${r.http ?? null},
        ${r.onChain ?? null}, ${sql!.json(r.body === null ? {} : { bodyHead: r.body ?? "" })}, ${r.blind ?? null})`;
  const hit = '{"error":"settlement_failed","reason":"unexpected_settle_error"}';
  await add({ e: "a", http: 402, body: hit });
  await add({ e: "a", http: 402, body: hit });
  await add({ e: "b", http: 402, body: hit, onChain: true, status: "settled" });
  await add({ e: "c", http: 402, body: hit, at: "2026-10-01T00:00:00Z" });
  await add({ e: "d", http: 402, body: hit, blind: "2099-01-01T00:00:00Z" });
  await add({ e: "e", http: 402, body: hit, payTo: OWN });
  await add({ e: "f", http: 402, body: "insufficient_funds invalid_exact_evm_insufficient_balance" });
  await add({ e: "g", http: 200, body: "ok", onChain: true, status: "settled" });
  await add({ e: "h", http: 202, body: "queued", onChain: true, status: "settled" });
  await add({ e: "i", http: 422, body: null, onChain: true, status: "settled" });
  await add({ e: "k", http: 422, body: "Field required", onChain: true, status: "settled", payTo: "0xDEF" });
  await add({ e: "l", http: 400, body: "", onChain: false, status: "settled" });
  await add({ e: "m", http: 402, body: "invalid_exact_evm_signature_format" });
  await add({ e: "n", http: 402, body: hit, payTo: "0xABC" });
  await add({ e: "j", http: null, body: "", onChain: true, status: "settled" });
  const counts = await readX402ErrorCounts(drizzle(sql!) as never, NOW);
  assert.equal(counts.from, "2026-10-29T00:00:00Z");
  assert.deepEqual(counts.bySlug["unexpected-settle-error"], { payments: 4, listings: 3, payees: 1, settled: 1 });
  assert.deepEqual(counts.bySlug["insufficient-funds"], { payments: 1, listings: 1, payees: 1, settled: 0 });
  assert.deepEqual(counts.bySlug["settle-unconfirmed"], { payments: 4, listings: 4, payees: 2, settled: 4 });
  assert.deepEqual(counts.bySlug["settlement-pending"], { payments: 0, listings: 0, payees: 0, settled: 0 });
  assert.deepEqual(counts.bySlug["field-required"], { payments: 2, listings: 2, payees: 2, settled: 2 });
  assert.deepEqual(counts.bySlug["invalid-exact-evm-payload-signature"], { payments: 0, listings: 0, payees: 0, settled: 0 });
  assert.equal(counts.bySlug["payment-already-attempted"], undefined);
});
