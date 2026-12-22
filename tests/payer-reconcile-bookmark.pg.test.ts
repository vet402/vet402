// ============================================================
// 払い手照合の読み始めと印を、本物の Postgres で確かめる（2026-12-23・独立点検 1 回目の中2・中3）。
// 印の無い払い手は payer_reconcile_runs から続きを引く。印は前にしか動かない。
// Run: TEST_DATABASE_URL=postgres://localhost/<自分用のテスト DB> \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/payer-reconcile-bookmark.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("payer-reconcile bookmark (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;
  process.env.BNB_RPC_URL = "http://127.0.0.1:9";
  process.env.SOLANA_RPC_URL = "http://127.0.0.1:9";

  const HOUR = 60 * 60_000;
  const BNB = "eip155:56";
  const SOL = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
  const BNB_PAYER = "0xC9C7b38c0942914fc8ea12063bc92dcd3b581670";
  const SOL_PAYER = "4a8o45skRPcyjAdyR8yES215Swvh8uTpZD6KLarhxCJ7";

  test("DB: 失敗が続いた払い手は続きから読み、読めたら印ができて後ろへ戻らない", async (t) => {
    const { runPayerReconcile, payerReconcileWindowScope } = await import("@/lib/settlements/payer-reconcile");
    const { payerOutgoingFail, payerOutgoingOk } = await import("@/lib/settlements/payer-outgoing-readers");
    const { getIndexerCheckpointWithCursor } = await import("@/lib/db/owner-index");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const reset = async () => {
      await db.execute(sql`TRUNCATE payer_reconcile_runs`);
      await db.execute(sql`DELETE FROM indexer_checkpoints WHERE scope LIKE 'payer-reconcile:%'`);
    };
    const day = (n: number) => new Date(Date.parse("2027-01-10T14:30:50.000Z") + n * 24 * HOUR);
    const run = async (network: string, payer: string, now: Date, ok: boolean) => {
      const froms: string[] = [];
      const result = await runPayerReconcile({
        now,
        deadlineAt: Date.now() + 60_000,
        loadRecoverLateLastSuccess: async () => null,
        loadNetworks: async () => [{ network, payer }],
        loadTxHashes: async () => new Set(),
        loadExternalLedger: async () => null,
        ownWallets: { byNetwork: new Map() },
        onUnavailable: () => {},
        onUnrecorded: () => {},
        readOutgoing: async ({ from }) => {
          froms.push(from.toISOString());
          return ok ? payerOutgoingOk([]) : payerOutgoingFail("refused");
        },
      });
      return { result, from: froms[0]! };
    };
    const mark = async (network: string, payer: string) =>
      (await getIndexerCheckpointWithCursor(payerReconcileWindowScope(network, payer)))?.lastCursor ?? null;

    for (const [network, payer] of [[BNB, BNB_PAYER], [SOL, SOL_PAYER]] as const) {
      await t.test(`${network}: 一度も読めていない払い手は、最初の失敗の窓の始まりから`, async () => {
        await reset();
        const first = await run(network, payer, day(0), false);
        assert.equal(first.from, day(-3).toISOString());
        for (let i = 1; i < 4; i++) assert.equal((await run(network, payer, day(i), false)).from, first.from);
        assert.equal(await mark(network, payer), null);
        const good = await run(network, payer, day(4), true);
        assert.equal(good.from, first.from);
        assert.equal(good.result.chains[0]!.status, "ok");
        assert.equal(await mark(network, payer), day(3).toISOString());
      });

      await t.test(`${network}: 印が無くても、最後に ok だった窓の終わりから`, async () => {
        await reset();
        await run(network, payer, day(0), true);
        await db.execute(sql`DELETE FROM indexer_checkpoints WHERE scope LIKE 'payer-reconcile:%'`);
        for (let i = 4; i < 7; i++) await run(network, payer, day(i), false);
        assert.equal((await run(network, payer, day(7), true)).from, day(-1).toISOString());
      });

      await t.test(`${network}: 前の時刻の回が後から保存しても、印は戻らない`, async () => {
        await reset();
        await run(network, payer, day(5), true);
        assert.equal(await mark(network, payer), day(4).toISOString());
        await run(network, payer, day(2), true);
        assert.equal(await mark(network, payer), day(4).toISOString());
      });
    }
  });
}
