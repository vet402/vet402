// coverage の回（tier "coverage"・/api/cron/l0-coverage）を実 DB で回す（2026-11-11）。
// 3.6 の初回は DB の試験が手元で skip され、c1 の並びに coverage7d の 3 段を前置して CI で落ちた。
// ここでは coverage の回だけが持つ振る舞いを DB で固定し、従来の経路が頭打ちしないことも同じ DB で見る:
//   - 窓の内の更新（1 回 L0_COVERAGE7D_IN_WINDOW_PER_RUN 件まで）と窓の外を選び、1 登録ドメイン ceil(limit / レーン) 件で頭打ち。
//   - 頭打ちで落ちた枠は他のドメインで埋め、溢れたドメインの残りは次の回へ回す。
//   - 同じ出品の行は 1 回の実行で 1 行だけ。
//   - c1・c2・all の経路（1 回の LIMIT）は同じデータでも頭打ちせず、SQL の並び（未測定 → 古い順）のまま流す。
//
// Run: TEST_DATABASE_URL=postgres:///vet402_test_l0cov \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/l0-coverage-tier.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("l0 coverage tier (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("候補 SELECT と同型: トランザクション内 set_config のあと pg_sleep が statement_timeout で打ち切られる", async () => {
    const { getDb } = await import("@/lib/db/client");
    const { isQueryCanceledError } = await import("@/lib/db/pg-errors");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    assert.equal(typeof (db as { transaction?: unknown }).transaction, "function");
    const timeoutMs = 200;
    await assert.rejects(
      () =>
        (db as import("drizzle-orm/postgres-js").PostgresJsDatabase<typeof import("@/lib/db/schema")>).transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('statement_timeout', ${String(timeoutMs)}, true)`);
          await tx.execute(sql`SELECT pg_sleep(2)`);
        }),
      (error: unknown) => isQueryCanceledError(error),
    );
  });

  test("coverage の回: 窓の内の更新と窓の外を選び、太いドメインは頭打ちして他のドメインで埋める。all は頭打ちしない", async () => {
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events`);
    const day = 86_400_000;
    const mk = async (url: string, firstSeenDaysAgo: number) => {
      const id = randomUUID();
      await db.insert(schema.x402Endpoints).values({
        id,
        resourceKey: `GET ${url}`,
        resourceUrl: url,
        method: "GET",
        priceAmount: "1000",
        payTo: "0x52e29e0d2aa49bfbfc548c0a9f2196f4aa51f3ea",
        network: "eip155:8453",
        status: "active",
        lastSeenAt: new Date(),
        firstSeenAt: new Date(Date.now() - firstSeenDaysAgo * day),
      });
      return id;
    };
    const probe = (endpointId: string, agoDays: number) =>
      db.insert(schema.x402L0Probes).values({ endpointId, method: "GET", verdict: "pass", probedAt: new Date(Date.now() - agoDays * day) });

    // 窓の内（3 日前に測った）2 件・窓の外の細いドメイン 4 件（10 日前）・窓の外の太いドメイン 8 件（未測定）。
    for (const name of ["w1", "w2"]) await probe(await mk(`https://${name}.example/api`, 40), 3);
    for (let i = 0; i < 4; i++) await probe(await mk(`https://thin-${i}.example/api`, 40), 10);
    for (let i = 0; i < 8; i++) await mk(`https://fat.example/n/${i}`, 30 - i);

    const seen: string[] = [];
    const fetchImpl = async (url: string) => {
      seen.push(url);
      return new Response("{}", { status: 500 });
    };
    // limit 10・レーン 5 → 1 登録ドメイン ceil(10 / 5) = 2 件まで。
    const s = await runL0ProbeBatch({ tier: "coverage", limit: 10, concurrency: 5, fetchImpl, skipPriority: true });
    const host = (u: string) => new URL(u).hostname;
    const fat = seen.filter((u) => host(u) === "fat.example");
    assert.equal(fat.length, 2, `太いドメインは頭打ち（${seen.join(", ")}）`);
    assert.deepEqual(fat.sort(), ["https://fat.example/n/0", "https://fat.example/n/1"], "ドメインの中は古い順");
    for (const name of ["w1", "w2", "thin-0", "thin-1", "thin-2", "thin-3"]) {
      assert.ok(seen.some((u) => host(u) === `${name}.example`), `${name} が選ばれていない（${seen.join(", ")}）`);
    }
    assert.equal(seen.length, 8, "頭打ちで落ちた枠は他のドメインで埋め、残りの太いドメインは次の回へ");
    assert.equal(new Set(seen).size, seen.length, "同じ出品を 1 回で 2 度測らない");
    assert.equal(s.probed, 8);
    assert.equal(s.normalAbandoned, 0);
    assert.deepEqual(s.capped, []);
    const rows = await db.execute(sql`SELECT count(*)::int AS n FROM x402_l0_probes WHERE probed_at > now() - interval '1 hour'`);
    const n = (Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] }).rows ?? [])) as { n: number }[];
    assert.equal(Number(n[0]?.n), 8, "測った件数だけ行がある");

    // all（c1・c2 と同じ経路）は同じ DB でも頭打ちしない（従来の 1 回の LIMIT）。直近 1 時間の行は消して同じ状態から。
    await db.execute(sql`DELETE FROM x402_l0_probes WHERE probed_at > now() - interval '1 hour'`);
    seen.length = 0;
    await runL0ProbeBatch({ tier: "all", limit: 10, concurrency: 1, fetchImpl });
    const all = seen.map(host);
    assert.equal(all.filter((h) => h === "fat.example").length, 8, "all は頭打ちせず、未測定（NULLS FIRST）の太いドメインが先");
    assert.deepEqual(all.slice(0, 8), Array(8).fill("fat.example"), "all は SQL の並び（古い順）のまま流す");
  });

  test("coverage: hostSpread 先・受取 CTE で 2 位ホストの未測定が選ばれ、生行のみと日次のみの受取が同額", async () => {
    const { runL0ProbeBatch } = await import("@/lib/observatory/probe-runner");
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { l0CoverageHostReceiptCteSql } = await import("@/lib/observatory/coverage");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    await db.execute(
      sql`TRUNCATE x402_endpoints, x402_catalog_snapshots, x402_l0_probes, x402_delisting_events, settlements, settlement_daily`,
    );
    const payTo = "0x52e29e0d2aa49bfbfc548c0a9f2196f4aa51f3ea";
    const chain = "eip155:8453";
    const payer = "eip155:8453:0x7dd81398fac7de0bf843bfd874cbea68face17d2";
    const mk = async (host: string, n: number) => {
      const id = randomUUID();
      const path = `${host}/api/${n}`;
      const url = `https://${path}`;
      await db.insert(schema.x402Endpoints).values({
        id,
        resourceKey: path,
        resourceUrl: url,
        method: "GET",
        priceAmount: "1000",
        payTo,
        network: chain,
        status: "active",
        lastSeenAt: new Date(),
        firstSeenAt: new Date(Date.now() - n * 60_000),
      });
      return id;
    };
    const fatId = await mk("big.example", 0);
    for (let i = 1; i < 250; i++) await mk("big.example", i);
    const thinId = await mk("thin.example", 0);
    const payeeId = `${chain}:${payTo}`;
    await db.execute(sql`
      INSERT INTO settlements (chain, tx_hash, purchase_id, payer_id, payee_id, endpoint_id, amount, observed_at, block_time, attribution, wash_flag, source)
      VALUES (${chain}, '0xbigreceipt', 'l0cov:big', ${payer}, ${payeeId}, ${fatId}::uuid, '100', now(), now(), 'confirmed', 'none', 'chain_index')
    `);
    const day = sql`(now() AT TIME ZONE 'UTC')::date - 10`;
    await db.execute(sql`
      INSERT INTO settlement_daily (day, chain, payee_id, payer_id, wash_flag, source, attribution, endpoint_id, n, amount_sum)
      VALUES (${day}, ${chain}, ${payeeId}, ${payer}, 'none', 'chain_index', 'confirmed', ${thinId}::uuid, 1, 100)
    `);
    const cte = l0CoverageHostReceiptCteSql(true);
    const receiptQ = sql`WITH ${cte}
      SELECT host, receipt::int AS receipt FROM host_receipt_30d WHERE host IN ('big.example', 'thin.example') ORDER BY host`;
    const rawReceipt = await db.execute(receiptQ);
    const receiptList = Array.isArray(rawReceipt) ? rawReceipt : ((rawReceipt as { rows?: unknown[] }).rows ?? []);
    const receiptRows = receiptList as { host: string; receipt: number }[];
    const byHost = new Map(receiptRows.map((r) => [r.host, Number(r.receipt)]));
    assert.equal(byHost.get("big.example"), 100);
    assert.equal(byHost.get("thin.example"), 100);

    const seen: string[] = [];
    const fetchImpl = async (url: string) => {
      seen.push(url);
      return new Response("{}", { status: 500 });
    };
    const s = await runL0ProbeBatch({ tier: "coverage", limit: 12, concurrency: 4, fetchImpl, skipPriority: true });
    const thinSeen = seen.filter((u) => new URL(u).hostname === "thin.example");
    assert.ok(thinSeen.length >= 1, `thin が選ばれていない（${seen.join(", ")}）`);
    assert.ok(s.capped.length === 0 || !s.capped.includes("candidate_select"), JSON.stringify(s.capped));
  });

  test("受取 CTE: 同一 endpoint・日の生行と日次が重なっても receipt は一度だけ数える", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { l0CoverageHostReceiptCteSql } = await import("@/lib/observatory/coverage");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, settlements, settlement_daily`);
    const payTo = "0x52e29e0d2aa49bfbfc548c0a9f2196f4aa51f3ea";
    const chain = "eip155:8453";
    const payer = "eip155:8453:0x7dd81398fac7de0bf843bfd874cbea68face17d2";
    const payeeId = `${chain}:${payTo}`;
    const id = randomUUID();
    await db.insert(schema.x402Endpoints).values({
      id,
      resourceKey: "overlap.example/api",
      resourceUrl: "https://overlap.example/api",
      method: "GET",
      priceAmount: "1000",
      payTo,
      network: chain,
      status: "active",
      lastSeenAt: new Date(),
      firstSeenAt: new Date(),
    });
    const day = sql`(now() AT TIME ZONE 'UTC')::date - 10`;
    await db.execute(sql`
      INSERT INTO settlements (chain, tx_hash, purchase_id, payer_id, payee_id, endpoint_id, amount, observed_at, block_time, attribution, wash_flag, source)
      VALUES (${chain}, '0xoverlapraw', 'l0cov:ov', ${payer}, ${payeeId}, ${id}::uuid, '100', (${day})::timestamp AT TIME ZONE 'UTC', (${day})::timestamp AT TIME ZONE 'UTC', 'confirmed', 'none', 'chain_index')
    `);
    await db.execute(sql`
      INSERT INTO settlement_daily (day, chain, payee_id, payer_id, wash_flag, source, attribution, endpoint_id, n, amount_sum)
      VALUES (${day}, ${chain}, ${payeeId}, ${payer}, 'none', 'chain_index', 'confirmed', ${id}::uuid, 1, 100)
    `);
    const cte = l0CoverageHostReceiptCteSql(true);
    const receiptQ = sql`WITH ${cte} SELECT receipt::int AS receipt FROM host_receipt_30d WHERE host = 'overlap.example'`;
    const rawReceipt = await db.execute(receiptQ);
    const receiptList = Array.isArray(rawReceipt) ? rawReceipt : ((rawReceipt as { rows?: unknown[] }).rows ?? []);
    const receipt = Number((receiptList[0] as { receipt: number })?.receipt);
    assert.equal(receipt, 100, "生行 100 と日次 100 が重なっても 200 にしない");
  });

  test("受取 CTE: 生行 amount が整数文字列でないときは rollup と同様 0（低: 仕様として閉じる）", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { l0CoverageHostReceiptCteSql } = await import("@/lib/observatory/coverage");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, settlements, settlement_daily`);
    const payTo = "0x52e29e0d2aa49bfbfc548c0a9f2196f4aa51f3ea";
    const chain = "eip155:8453";
    const payer = "eip155:8453:0x7dd81398fac7de0bf843bfd874cbea68face17d2";
    const payeeId = `${chain}:${payTo}`;
    const id = randomUUID();
    await db.insert(schema.x402Endpoints).values({
      id,
      resourceKey: "decimal.example/api",
      resourceUrl: "https://decimal.example/api",
      method: "GET",
      priceAmount: "1000",
      payTo,
      network: chain,
      status: "active",
      lastSeenAt: new Date(),
      firstSeenAt: new Date(),
    });
    await db.execute(sql`
      INSERT INTO settlements (chain, tx_hash, purchase_id, payer_id, payee_id, endpoint_id, amount, observed_at, block_time, attribution, wash_flag, source)
      VALUES (${chain}, '0xdec', 'l0cov:dec', ${payer}, ${payeeId}, ${id}::uuid, '1.50', now(), now(), 'confirmed', 'none', 'chain_index')
    `);
    const cte = l0CoverageHostReceiptCteSql(false);
    const receiptQ = sql`WITH ${cte} SELECT receipt::numeric AS receipt FROM host_receipt_30d WHERE host = 'decimal.example'`;
    const rawReceipt = await db.execute(receiptQ);
    const receiptList = Array.isArray(rawReceipt) ? rawReceipt : ((rawReceipt as { rows?: unknown[] }).rows ?? []);
    const receipt = Number((receiptList[0] as { receipt: string })?.receipt);
    assert.equal(receipt, 0);
  });

  test("受取 CTE: resource_url の www と resource_key の census ホストがずれても JOIN で受取が付く", async () => {
    const { getDb } = await import("@/lib/db/client");
    const schema = await import("@/lib/db/schema");
    const { sql } = await import("drizzle-orm");
    const { l0CoverageHostReceiptCteSql, l0CoverageHostReceiptJoinSql } = await import("@/lib/observatory/coverage");
    const { randomUUID } = await import("node:crypto");
    const db = getDb()!;
    await db.execute(sql`TRUNCATE x402_endpoints, settlements, settlement_daily`);
    const payTo = "0x52e29e0d2aa49bfbfc548c0a9f2196f4aa51f3ea";
    const chain = "eip155:8453";
    const payer = "eip155:8453:0x7dd81398fac7de0bf843bfd874cbea68face17d2";
    const payeeId = `${chain}:${payTo}`;
    const id = randomUUID();
    await db.insert(schema.x402Endpoints).values({
      id,
      resourceKey: "big.example/api/1",
      resourceUrl: "https://www.big.example/api/1",
      method: "GET",
      priceAmount: "1000",
      payTo,
      network: chain,
      status: "active",
      lastSeenAt: new Date(),
      firstSeenAt: new Date(),
    });
    await db.execute(sql`
      INSERT INTO settlements (chain, tx_hash, purchase_id, payer_id, payee_id, endpoint_id, amount, observed_at, block_time, attribution, wash_flag, source)
      VALUES (${chain}, '0xmismatch', 'l0cov:mm', ${payer}, ${payeeId}, ${id}::uuid, '150', now(), now(), 'confirmed', 'none', 'chain_index')
    `);
    const cte = l0CoverageHostReceiptCteSql(false);
    const join = l0CoverageHostReceiptJoinSql();
    const q = sql`WITH ${cte} SELECT COALESCE(hr.receipt, 0)::int AS receipt FROM x402_endpoints e ${join} WHERE e.id = ${id}::uuid`;
    const rawReceipt = await db.execute(q);
    const receiptList = Array.isArray(rawReceipt) ? rawReceipt : ((rawReceipt as { rows?: unknown[] }).rows ?? []);
    const receipt = Number((receiptList[0] as { receipt: number })?.receipt);
    assert.equal(receipt, 150);
  });
}
