// ============================================================
// /api/v1/wallets の SQL が export.csv（readLedgerExportRows）と同じ行を数えることを、実 DB で固定する（2026-11-30 A-W4）。
//
// Run: TEST_DATABASE_URL=postgres://takeshi@localhost:5432/vt_wallets \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/public-wallets.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("public wallets (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("wallets: every exported settled tx belongs to exactly one listed wallet, and the counts match", async () => {
    const schema = await import("@/lib/db/schema");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { canonicalUrl, endpointHash, resourceId } = await import("@/lib/ids/canonical");
    const { readLedgerExportRows } = await import("@/lib/observatory/ledger-export");
    const { readPublicWallets } = await import("@/lib/wallets/public-wallets");
    const db = getDb()!;

    await db.execute(sql`TRUNCATE x402_endpoints, x402_l1_purchases`);

    const mkEp = async (url: string, network: string) => {
      const c = canonicalUrl(url)!;
      const u = new URL(c.url);
      const [ep] = await db
        .insert(schema.x402Endpoints)
        .values({
          resourceKey: `${u.host}${u.pathname}`.toLowerCase(),
          resourceUrl: url,
          canonicalUrl: c.url,
          resourceId: resourceId("GET", c.url),
          endpointHash: endpointHash(c.url),
          source: "test",
          method: "GET",
          network,
          payTo: "0x7777777777777777777777777777777777777777",
          priceAmount: "1000",
          status: "active",
          lastSeenAt: new Date(),
        })
        .returning();
      return ep.id;
    };

    const OLD = "0x6777e11fb0a7917b8110b7dab9188aa3f6d23986";
    const NOW = "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670";
    const SOL = "34CMQ3HB3aDWPxwAbLSbQPrBtrFhi354zAsfbb3z5v2z";
    const base = await mkEp("https://wallets-a.example/api", "eip155:8453");
    const sol = await mkEp("https://wallets-b.example/api", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp");
    const day = (d: number) => new Date(Date.now() - d * 86_400_000);
    let seq = 0;
    const tx = () => `0x${(++seq).toString(16).padStart(64, "0")}`;
    const solTx = () => `${"5".repeat(80)}${(++seq).toString().padStart(8, "1")}`.replace(/0/g, "1");
    const rows: (typeof schema.x402L1Purchases.$inferInsert)[] = [
      { endpointId: base, attemptedAt: day(100), status: "settled", network: "eip155:8453", payer: OLD, txHash: tx() },
      { endpointId: base, attemptedAt: day(90), status: "settled", network: "eip155:8453", payer: OLD.toUpperCase().replace("0X", "0x"), txHash: tx() },
      { endpointId: base, attemptedAt: day(80), status: "settle_failed", network: "eip155:8453", payer: OLD },
      { endpointId: base, attemptedAt: day(5), status: "settled", network: "eip155:8453", payer: NOW, txHash: tx() },
      { endpointId: base, attemptedAt: day(4), status: "settled", network: "eip155:8453", payer: NOW, txHash: tx() },
      { endpointId: base, attemptedAt: day(3), status: "settle_claim_refuted", network: "eip155:8453", payer: NOW, txHash: tx() },
      { endpointId: base, attemptedAt: day(3), status: "budget_denied", network: "eip155:8453", payer: NOW },
      { endpointId: base, attemptedAt: day(2), status: "in_flight", network: "eip155:8453", payer: NOW, txHash: tx() },
      { endpointId: base, attemptedAt: day(2), status: "no_402", network: null, payer: NOW },
      { endpointId: sol, attemptedAt: day(6), status: "settled", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", payer: SOL, txHash: solTx() },
      { endpointId: sol, attemptedAt: day(1), status: "settle_failed", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", payer: "solana_key_missing" },
    ];
    for (const r of rows) await db.insert(schema.x402L1Purchases).values(r);

    const exported = (await readLedgerExportRows(db, { kind: "rolling_days", days: 366 })).rows;
    const body = await readPublicWallets(db);

    // 母集団が同じ: 一覧の行の合計 ＝ export の行数
    assert.equal(body.totals.rows, exported.length);
    // settled の tx の数が export と同じ
    const exportSettledTx = new Set(exported.filter((r) => r.status === "settled" && r.tx_hash).map((r) => String(r.tx_hash).toLowerCase()));
    assert.equal(body.totals.settled_transactions, exportSettledTx.size);
    assert.equal(body.totals.settled_transactions_without_wallet, 0);

    // 財布ごとの tx の集合 ＝ DB でその payer が署名した export の settled の行の tx
    const dbRows = await db.execute(sql`SELECT lower(tx_hash) AS tx, network, payer FROM x402_l1_purchases WHERE tx_hash IS NOT NULL`);
    const list = (Array.isArray(dbRows) ? dbRows : ((dbRows as { rows?: unknown[] }).rows ?? [])) as { tx: string; network: string; payer: string }[];
    const owner = new Map(list.map((r) => [r.tx, r]));
    for (const w of body.wallets) {
      const mine = [...exportSettledTx].filter((t) => {
        const o = owner.get(t)!;
        return o.network === w.network && (w.network.startsWith("eip155:") ? o.payer.toLowerCase() === w.address : o.payer === w.address);
      });
      assert.equal(w.settled_transactions, mine.length, `${w.network} ${w.address}`);
    }

    const byKey = Object.fromEntries(body.wallets.map((w) => [`${w.network}|${w.address}`, w]));
    assert.equal(body.wallets.length, 3);
    assert.equal(byKey[`eip155:8453|${OLD}`].settled_transactions, 2, "mixed case is one wallet");
    assert.equal(byKey[`eip155:8453|${OLD}`].rows, 3);
    assert.equal(byKey[`eip155:8453|${NOW}`].settled_transactions, 2, "refuted, budget_denied and in_flight rows add no settled tx");
    assert.equal(byKey[`eip155:8453|${NOW}`].rows, 3, "budget_denied and in_flight are not exported");
    assert.equal(byKey[`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp|${SOL}`].settled_transactions, 1);
    assert.equal(body.totals.rows_without_wallet, 2, "the no_402 row and the key-missing marker");
    assert.ok(byKey[`eip155:8453|${OLD}`].first_used_at < byKey[`eip155:8453|${NOW}`].first_used_at);
  });
}
