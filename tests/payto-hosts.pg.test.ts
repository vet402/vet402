// pay_to_hosts 集計（T1・T2）
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("payto-hosts pg (skipped)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  const EVM = "0x52e29e0d2aa49bfbfc548c0a9f2196f4aa51f3ea";
  const SOL_A = "EwWqGE4ZFKLofuestmU4LDdK7XM1N4ALgdZccwYugwGd";
  const SOL_B = "ewwqge4zfklofuestmu4lddk7xm1n4algdzccwyugwgd";

  async function ensureTemporaryHostColumn(db: Awaited<ReturnType<typeof import("@/lib/db/client").getDb>>) {
    const ddl = readFileSync(join(process.cwd(), "scripts/sql/2026-12-18-endpoint-on-temporary-host.sql"), "utf8");
    const { sql } = await import("drizzle-orm");
    await db!.execute(sql.raw(ddl));
  }

  test("T1 pg: EVM 受取先を host 3・同 host の複数 URL は 1・delisted と一時 host は数えない", async (t) => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { computePayToHostsTable, payToHostsFor, resetPayToHostsCacheForTest, seedPayToHostsCacheForTest } = await import(
      "@/lib/observatory/payto-hosts",
    );
    const db = getDb()!;
    await ensureTemporaryHostColumn(db);
    await db.execute(sql`TRUNCATE x402_endpoints RESTART IDENTITY CASCADE`);
    t.after(() => resetPayToHostsCacheForTest());
    const ins = (row: {
      key: string;
      url: string;
      payTo: string;
      network: string;
      status?: string;
      temporary?: boolean;
    }) =>
      db.insert(schema.x402Endpoints).values({
        resourceKey: row.key,
        resourceUrl: row.url,
        method: "GET",
        network: row.network,
        payTo: row.payTo,
        status: row.status ?? "active",
        source: "cdp_bazaar",
      });
    await ins({ key: "h1.example/a", url: "https://h1.example/a", payTo: EVM.toUpperCase(), network: "eip155:8453" });
    await ins({ key: "h1.example/b", url: "https://h1.example/b", payTo: EVM, network: "eip155:8453" });
    await ins({ key: "h2.example/x", url: "https://h2.example/x", payTo: EVM, network: "eip155:42220" });
    await ins({ key: "h3.example/y", url: "https://h3.example:9443/y", payTo: EVM, network: "eip155:137" });
    await ins({ key: "gone.example/z", url: "https://gone.example/z", payTo: EVM, network: "eip155:8453", status: "delisted" });
    await ins({ key: "tunnel.trycloudflare.com/x", url: "https://tunnel.trycloudflare.com/x", payTo: EVM, network: "eip155:8453" });
    await db.execute(sql`UPDATE x402_endpoints SET on_temporary_host = TRUE WHERE resource_key = 'tunnel.trycloudflare.com/x'`);
    // 大文字と小文字で1 host ずつ / 同じ host の port 違い
    const MIX = `0x${"ab".repeat(20)}`;
    const PORT = `0x${"cd".repeat(20)}`;
    await ins({ key: "m1.example/a", url: "https://m1.example/a", payTo: MIX.toUpperCase(), network: "eip155:8453" });
    await ins({ key: "m2.example/a", url: "https://m2.example/a", payTo: MIX, network: "eip155:42220" });
    await ins({ key: "p.example/a", url: "https://p.example/a", payTo: PORT, network: "eip155:8453" });
    await ins({ key: "p.example:8443/a", url: "https://p.example:8443/a", payTo: PORT, network: "eip155:8453" });
    const table = (await computePayToHostsTable(db))!;
    seedPayToHostsCacheForTest(table, 0);
    assert.equal(payToHostsFor(MIX)?.hosts, 2);
    assert.deepEqual([...table.hostsByPayTo.keys()].sort(), [EVM, MIX].sort());
    assert.deepEqual(payToHostsFor(EVM), { hosts: 3, as_of: table.as_of });
    assert.equal(payToHostsFor(EVM.toUpperCase())?.hosts, 3);
    assert.equal(payToHostsFor("0x" + "ff".repeat(20)), null);
  });

  test("T2 pg: 大文字小文字だけ違う Solana の住所 2 つは別物", async (t) => {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { computePayToHostsTable, payToHostsFor, resetPayToHostsCacheForTest, seedPayToHostsCacheForTest } = await import(
      "@/lib/observatory/payto-hosts",
    );
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints RESTART IDENTITY CASCADE`);
    t.after(() => resetPayToHostsCacheForTest());
    const mk = (host: string, payTo: string) =>
      db.insert(schema.x402Endpoints).values({
        resourceKey: `${host}/p`,
        resourceUrl: `https://${host}/p`,
        method: "GET",
        network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
        payTo,
        status: "active",
        source: "cdp_bazaar",
      });
    await mk("sa.example", SOL_A);
    await mk("sb.example", SOL_B);
    await mk("sc.example", SOL_A);
    const table = (await computePayToHostsTable(db))!;
    seedPayToHostsCacheForTest(table, 0);
    assert.deepEqual(payToHostsFor(SOL_A), { hosts: 2, as_of: table.as_of });
    assert.equal(payToHostsFor(SOL_B), null);
  });
}