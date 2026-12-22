// ============================================================
// 2026-12-22 費用の第2段 P1: ホストの絞り込みを pattern 索引の効く形（sellerHostEqIndexed）に替えても、
// 選ばれる行と関数の答えが前と同じことを本物の Postgres で確かめる。
//
//   1. 述語の比較: 前の SQL（census の式 = host）を文字列で持ち、後の述語と同じ id の集合を返すことを、
//      resource_key の 8 種（大文字・:4449 付き・host/・host:・hostX.com・sub.host・host.evil・パス無し）と
//      LIKE の記号（_）を含む host で比べる。
//   2. 関数の比較: 置き換えた関数を、そのまま（後）と、前置の条件を true に書き換えた文（前と同じ意味）で流し、
//      答えを deepEqual で比べる。書き換えが実際に効いた回数も数える（比較が空振りしていないこと）。
//   3. 計画: 行を足して ANALYZE した後、置き換えた文の EXPLAIN が pattern 索引を使う。
//
// Run（専用の手元 DB。終わったら dropdb）:
//   createdb -h localhost vt_cost2_1222 && npx drizzle-kit push --dialect=postgresql --schema=./src/lib/db/schema.ts --url=postgres://localhost/vt_cost2_1222 --force
//   env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/vt_cost2_1222 npx tsx --test --test-concurrency=1 --test-force-exit tests/seller-host-index-parity.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

/** 置き換えの前の述語（2026-12-22 以前の reader.ts 等の `${HOST_SQL} = ${host}`）。 */
const OLD_HOST_PREDICATE = (col: string) => `lower(regexp_replace(split_part(${col}, '/', 1), ':[0-9]+$', '')) = $1::text`;

/** 後の文から前置の条件を外す（前と同じ意味の文にする）。$n は残して型を決めさせる。 */
const PREFIX_RE = /\(lower\(([^()]+)\) = (\$\d+) OR lower\(\1\) LIKE (\$\d+) OR lower\(\1\) LIKE (\$\d+)\)/g;

function stripVolatile(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripVolatile);
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (k === "fetchedAt" || k === "readAt") continue;
      out[k] = stripVolatile(x);
    }
    return out;
  }
  return v;
}

if (!TEST_DB) {
  test("seller host index parity (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("P1: sellerHostEqIndexed は前の census 一致と同じ行・同じ答え", async () => {
    const { getDb, __setDbForTests } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { PgDialect } = await import("drizzle-orm/pg-core");
    const postgres = (await import("postgres")).default;
    const { sellerHostEqIndexed } = await import("@/lib/sellers/host");
    const { recordingDb, postgresRunner } = await import("./helpers/recording-db");
    const reader = await import("@/lib/sellers/reader");
    const { readHostCalledVsDelivered } = await import("@/lib/sellers/called-vs-delivered");
    const { readHostExtras } = await import("@/lib/mcp/reads");
    const { listObservatoryChanges } = await import("@/lib/observatory/changes-feed");
    const { readSellerErc8004Binding } = await import("@/lib/sellers/erc8004-binding");
    const db = getDb()!;
    const client = postgres(TEST_DB, { max: 2, onnotice: () => {} });
    // 本番と同じ型の扱い（日付・json を素通し）にする: drizzle の postgres-js が client の parsers・serializers を書き換える。
    (await import("drizzle-orm/postgres-js")).drizzle(client);
    const dialect = new PgDialect();

    try {
      await db.execute(sql`ALTER TABLE x402_endpoints ADD COLUMN IF NOT EXISTS quality_observed_at timestamptz`);
      await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, x402_delisting_events, owner_agents, agents`);

      const KEYS: Array<{ key: string; network?: string; status?: string }> = [
        { key: "SHOP.Example/v1" }, // 大文字
        { key: "shop.example:4449/v2" }, // ポート付き
        { key: "shop.example/" }, // host/
        { key: "shop.example:" }, // host:（ポートの数字なし・census は別ホスト）
        { key: "shop.examplex.com/a" }, // 前置が同じ別ホスト
        { key: "sub.shop.example/a" }, // サブドメイン
        { key: "shop.example.evil/a" }, // 後ろに続く別ホスト
        { key: "shop.example" }, // パス無し
        { key: "shop.example:4450" }, // ポートだけ
        { key: "shop.example/old", status: "delisted" },
        { key: "shop.example/sol", network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" },
        { key: "a_b.example/x" },
        { key: "axb.example/x" }, // LIKE の _ が効くと拾われる
      ];
      const HOSTS = [
        "shop.example",
        "SHOP.Example",
        "shop.example:",
        "shop.examplex.com",
        "sub.shop.example",
        "shop.example.evil",
        "a_b.example",
        "axb.example",
        "nobody.example",
      ];

      const owner = "0xabcdef0000000000000000000000000000000001";
      await db.execute(sql`INSERT INTO owner_agents (owner, agent_id) VALUES (${owner}, 42)`);
      await db.execute(sql`INSERT INTO agents (agent_id, wallet, chain_id) VALUES (7, ${owner}, 8453)`);
      let i = 0;
      for (const k of KEYS) {
        i += 1;
        const [ep] = await db
          .insert(schema.x402Endpoints)
          .values({
            resourceKey: k.key,
            resourceUrl: `https://${k.key}`,
            network: k.network ?? "eip155:8453",
            method: "GET",
            status: k.status ?? "active",
            priceAmount: "1000",
            qualityCalls30d: i * 3,
          })
          .returning();
        await db.execute(sql`UPDATE x402_endpoints SET quality_observed_at = now() WHERE id = ${ep!.id}::uuid`);
        const day = (d: number) => new Date(Date.now() - d * 86_400_000);
        await db.insert(schema.x402L1Purchases).values([
          { endpointId: ep!.id, status: "settled", network: "eip155:8453", payTo: owner, httpStatusPaid: 200, attemptedAt: day(1), txHash: `0x${i.toString(16).padStart(64, "0")}` },
          { endpointId: ep!.id, status: "settle_failed", network: "eip155:8453", payTo: owner, httpStatusPaid: 500, attemptedAt: day(2) },
          { endpointId: ep!.id, status: "no_402", network: "eip155:42220", attemptedAt: day(40) },
        ]);
        await db.insert(schema.x402DelistingEvents).values({ endpointId: ep!.id, eventType: "delisted", detectedOn: "2026-12-20" });
      }

      // 1. 述語の比較（前の SQL は文字列）。
      for (const host of HOSTS) {
        const oldRows = await client.unsafe(
          `SELECT e.id::text AS id FROM x402_endpoints e WHERE ${OLD_HOST_PREDICATE("e.resource_key")} ORDER BY e.id`,
          [host],
        );
        const q = dialect.sqlToQuery(sql`SELECT e.id::text AS id FROM x402_endpoints e WHERE ${sellerHostEqIndexed(sql`e.resource_key`, host)} ORDER BY e.id`);
        const newRows = await client.unsafe(q.sql, q.params as never[]);
        assert.deepEqual([...newRows], [...oldRows], `述語: ${host}`);
        // mcp/reads の IN (SELECT …) と、購入行との JOIN の形でも同じ。
        const oldJoin = await client.unsafe(
          `SELECT pu.id::text AS id FROM x402_l1_purchases pu JOIN x402_endpoints e ON e.id = pu.endpoint_id WHERE ${OLD_HOST_PREDICATE("e.resource_key")} ORDER BY pu.id`,
          [host],
        );
        const qj = dialect.sqlToQuery(
          sql`SELECT pu.id::text AS id FROM x402_l1_purchases pu WHERE pu.endpoint_id IN (SELECT e.id FROM x402_endpoints e WHERE ${sellerHostEqIndexed(sql`e.resource_key`, host)}) ORDER BY pu.id`,
        );
        assert.deepEqual([...(await client.unsafe(qj.sql, qj.params as never[]))], [...oldJoin], `JOIN: ${host}`);
      }
      const shopIds = await client.unsafe(`SELECT count(*)::int AS n FROM x402_endpoints e WHERE ${OLD_HOST_PREDICATE("e.resource_key")}`, ["shop.example"]);
      assert.equal(shopIds[0]!.n, 7, "shop.example は大文字・ポート・host/・パス無し・ポートだけ・delisted・solana の 7 件（比較が空振りしていない）");

      // 2. 関数の比較（後 = そのまま、前 = 前置の条件を true にした文）。
      let rewrites = 0;
      const asOld = (s: string) =>
        s.replace(PREFIX_RE, (_m, _col, a, b, c) => {
          rewrites += 1;
          return `(true OR ${a}::text IS NULL OR ${b}::text IS NULL OR ${c}::text IS NULL)`;
        });
      const after = recordingDb(postgresRunner(client));
      const before = recordingDb(postgresRunner(client, asOld));
      type Run = (d: never) => Promise<unknown>;
      const fns: Array<[string, (host: string) => Run]> = [
        ["readSellerExportForHost", (h) => (d) => reader.readSellerExportForHost(d, h)],
        ["readSellerDetail", (h) => (d) => reader.readSellerDetail(d, h)],
        ["readSellerDetailListingsSlice", (h) => (d) => reader.readSellerDetailListingsSlice(d, h, 0, 50, "2026-12-22T00:00:00Z")],
        ["readSellerOtherChains", (h) => (d) => reader.readSellerOtherChains(d, h)],
        ["readHostBadgeStats", (h) => (d) => reader.readHostBadgeStats(d, h)],
        ["readHostCalledVsDelivered", (h) => (d) => readHostCalledVsDelivered(d, h)],
        ["readHostExtras", (h) => (d) => readHostExtras(d, h)],
        ["listObservatoryChanges", (h) => () => listObservatoryChanges({ host: h })],
        ["readSellerErc8004Binding", (h) => () => readSellerErc8004Binding(h)],
      ];
      let nonEmpty = 0;
      for (const host of HOSTS) {
        for (const [name, mk] of fns) {
          const run = mk(host);
          __setDbForTests(after.db);
          const a = await run(after.db as never);
          __setDbForTests(before.db);
          const b = await run(before.db as never);
          __setDbForTests(null);
          assert.deepEqual(stripVolatile(a), stripVolatile(b), `${name}(${host})`);
          if (host === "shop.example" && a !== null && JSON.stringify(stripVolatile(a)).length > 20) nonEmpty += 1;
        }
      }
      assert.equal(nonEmpty, fns.length, "shop.example では全関数が中身のある答えを返す（比較が空振りしていない）");
      // 9 ホスト × ホスト一致 13 か所 以上（readSellerDetail は出品が無いと 2 本目へ進まない）。
      assert.ok(rewrites >= HOSTS.length * 11, `前の形への書き換えが効いた回数: ${rewrites}`);

      // 3. 計画: 行を足して ANALYZE すると、置き換えた文は pattern 索引を使う。
      await client.unsafe(`
        INSERT INTO x402_endpoints (resource_key, resource_url, network, method, status)
        SELECT 'filler' || g || '.example/p', 'https://filler' || g || '.example/p', 'eip155:8453', 'GET', 'active'
        FROM generate_series(1, 20000) g`);
      await client.unsafe(`ANALYZE x402_endpoints`);
      const probe = recordingDb(postgresRunner(client));
      await readHostExtras(probe.db as never, "shop.example");
      await reader.readSellerOtherChains(probe.db as never, "shop.example");
      await readHostCalledVsDelivered(probe.db as never, "shop.example");
      // 購入行が少ない手元では購入行の側から入る計画もある。確かめるのは x402_endpoints を全件読まないこと。
      let usesIndex = 0;
      for (const q of probe.log) {
        const plan = (await client.unsafe(`EXPLAIN ${q.sql}`, q.params as never[])).map((r) => String(r["QUERY PLAN"])).join("\n");
        assert.doesNotMatch(plan, /Seq Scan on x402_endpoints/, `計画:\n${q.sql}\n${plan}`);
        if (/x402_endpoints_lower_resource_key_pattern_idx/.test(plan)) usesIndex += 1;
      }
      assert.ok(usesIndex >= 2, `pattern 索引を使う文の数: ${usesIndex}`);
    } finally {
      __setDbForTests(null);
      // 後の試験に行（とくに 2 万行の詰め物）を残さない。
      await client.unsafe(`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, x402_delisting_events, owner_agents, agents`);
      await client.end();
    }
  });
}
