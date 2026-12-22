// ============================================================
// 2026-12-22 費用の第2段 P4: /erc-8004 の scannedAgents を、owner_agents の全件の数え（約 119 万行）から
// owner_agents_count（トリガーが足し引きする 1 行）の読みに替える。
//
//   1. 書き込みのどの経路の後でも、owner_agents_count.n = count(*)
//      （owner-index-writer の全関数・applyOwnerAgentChanges・手作業の INSERT ON CONFLICT・DELETE・TRUNCATE）
//   2. 照合の答え: 前の SQL（count(*) で数える）と後の SQL の行が deepEqual。readErc8004Match の scannedAgents も同じ
//   3. 計画: 行があれば owner_agents の数えは走らない（EXPLAIN ANALYZE の never executed）。行が無ければ今どおり数える
//   4. 表が無い DB（SQL を当てる前）でも readErc8004Match は同じ答え
//
// Run（専用の手元 DB。終わったら dropdb）:
//   createdb -h localhost vt_cost2_1222 && npx drizzle-kit push --dialect=postgresql --schema=./src/lib/db/schema.ts --url=postgres://localhost/vt_cost2_1222 --force
//   env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/vt_cost2_1222 npx tsx --test --test-concurrency=1 --test-force-exit tests/owner-agents-count-p4.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;
const MIGRATION = "scripts/sql/2026-12-22-owner-agents-count.sql";

if (!TEST_DB) {
  test("owner_agents_count P4 (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("P4: owner_agents_count はどの書き込みの後も count(*) と同じで、照合の答えは前と同じ", async () => {
    const postgres = (await import("postgres")).default;
    const writer = await import("@/lib/db/owner-index-writer");
    const { setIndexerCheckpoint, OWNER_INDEX_CHECKPOINT } = await import("@/lib/db/owner-index");
    const { ERC8004_MATCH_SQL, ERC8004_MATCH_SQL_LEGACY_COUNT, readErc8004Match } = await import("@/lib/observatory/erc8004-match");
    // SQL のファイルは BEGIN … COMMIT を含むので、接続は 1 本（postgres-js は複数本の口で BEGIN を許さない）。
    const client = postgres(TEST_DB, { max: 1, onnotice: () => {} });
    const a = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;

    const stored = async () => {
      const r = await client.unsafe(`SELECT n::text AS n FROM owner_agents_count WHERE id = 1`);
      return r[0] ? Number(r[0].n) : null;
    };
    const live = async () => Number((await client.unsafe(`SELECT count(*)::text AS n FROM owner_agents`))[0]!.n);
    const same = async (label: string) => {
      const [s, l] = [await stored(), await live()];
      assert.equal(s, l, `${label}: stored ${s} / count(*) ${l}`);
      return l;
    };

    try {
      await client.unsafe(`TRUNCATE owner_agents, agents, x402_endpoints, x402_l1_purchases`);
      await client.unsafe(`DROP TRIGGER IF EXISTS owner_agents_count_ins ON owner_agents`);
      await client.unsafe(`DELETE FROM owner_agents_count`);
      // 初めの値: SQL を当てる前に行がある DB でも数え直す。
      await client.unsafe(`INSERT INTO owner_agents (owner, agent_id) VALUES ('${a(900)}', 900), ('${a(901)}', 901)`);
      await client.unsafe(readFileSync(MIGRATION, "utf8"));
      assert.equal(await same("当てた直後"), 2);
      await client.unsafe(readFileSync(MIGRATION, "utf8"));
      assert.equal(await same("2 回当てても"), 2);

      // 1b. 流し直しは読みを止めない（DROP TRIGGER の ACCESS EXCLUSIVE を取らない）。別の口で owner_agents を読む
      //     トランザクションを開いたまま流し直しても、lock_timeout（3 秒）に当たらず通る。
      //     書き込みのトランザクションが開いている間は、3 秒で lock_not_available（55P03）で失敗し、何も変わらない。
      const sqlText = readFileSync(MIGRATION, "utf8");
      const body = sqlText.split("\n").filter((l) => !l.trimStart().startsWith("--")).join("\n");
      assert.match(body, /BEGIN;\s*SET LOCAL lock_timeout = '3s';/);
      assert.doesNotMatch(body, /DROP\s+TRIGGER/i);
      const other = postgres(TEST_DB, { max: 1, onnotice: () => {} });
      try {
        const holdWhile = async (stmt: string, run: () => Promise<void>) => {
          let release!: () => void;
          const gate = new Promise<void>((r) => (release = r));
          let opened!: () => void;
          const isOpen = new Promise<void>((r) => (opened = r));
          const tx = other.begin(async (t) => {
            await t.unsafe(stmt);
            opened();
            await gate;
            throw new Error("rollback");
          }).catch(() => {});
          await isOpen;
          try {
            await run();
          } finally {
            release();
            await tx;
          }
        };
        await holdWhile(`SELECT count(*) FROM owner_agents`, async () => {
          const t0 = Date.now();
          await client.unsafe(sqlText);
          assert.ok(Date.now() - t0 < 2500, `読みの最中の流し直しが ${Date.now() - t0}ms 待った`);
        });
        assert.equal(await same("読みの最中に流し直しても"), 2);
        await holdWhile(`INSERT INTO owner_agents (owner, agent_id) VALUES ('${a(950)}', 950)`, async () => {
          const t0 = Date.now();
          await assert.rejects(client.unsafe(sqlText), (e: { code?: string }) => e.code === "55P03");
          const ms = Date.now() - t0;
          assert.ok(ms >= 2500 && ms < 6000, `lock_timeout が効いていない: ${ms}ms`);
          await client.unsafe(`ROLLBACK`).catch(() => {});
        });
        assert.equal(await same("書き込みの最中で失敗した後"), 2);
      } finally {
        await other.end();
      }

      // 1. 書き込みの経路ごと。
      await writer.upsertOwnerAgent(a(1), 1n);
      await writer.upsertOwnerAgent(a(1), 1n); // 既にある組（ON CONFLICT DO UPDATE）
      assert.equal(await same("upsertOwnerAgent"), 3);
      await writer.upsertOwnerAgents([
        { owner: a(2), agentId: 2n },
        { owner: a(2), agentId: 2n },
        { owner: a(3), agentId: 3n },
        { owner: a(1), agentId: 1n },
        { owner: a(4), agentId: 3n },
      ]);
      assert.equal(await same("upsertOwnerAgents（重複・既存を含む）"), 6);
      await writer.removeOwnerAgent(a(4), 3n);
      await writer.removeOwnerAgent(a(99), 99n); // 無い組
      assert.equal(await same("removeOwnerAgent"), 5);
      await writer.removeAgentFromIndex(900n);
      assert.equal(await same("removeAgentFromIndex"), 4);
      await writer.deleteOwnerAgentPairs([{ owner: a(2), agentId: 2n }, { owner: a(77), agentId: 77n }]);
      assert.equal(await same("deleteOwnerAgentPairs"), 3);
      await writer.upsertOwnerAgents([{ owner: a(5), agentId: 5n }, { owner: a(6), agentId: 5n }]);
      await writer.removeAgentsFromIndexExcept([5n, 3n], [{ owner: a(6), agentId: 5n }]);
      assert.equal(await same("removeAgentsFromIndexExcept"), 3);
      await writer.applyOwnerAgentChanges({
        upserts: Array.from({ length: 2500 }, (_, i) => ({ owner: a(10_000 + i), agentId: BigInt(10_000 + i) })),
        deletePairs: [{ owner: a(1), agentId: 1n }],
        wipe: [901n],
      });
      assert.equal(await same("applyOwnerAgentChanges（2,500 行・並列の束）"), 2501);
      await client.unsafe(`INSERT INTO owner_agents (owner, agent_id) VALUES ('${a(6)}', 5), ('${a(7)}', 7) ON CONFLICT DO NOTHING`);
      await client.unsafe(`DELETE FROM owner_agents WHERE agent_id >= 11000`);
      assert.equal(await same("手作業の INSERT ON CONFLICT・DELETE"), 1002);
      await client.unsafe(`BEGIN; DELETE FROM owner_agents WHERE agent_id = 7; ROLLBACK;`);
      assert.equal(await same("ROLLBACK した DELETE"), 1002);

      // 2. 照合の答え（前 = count(*) で数える SQL）。
      await setIndexerCheckpoint(OWNER_INDEX_CHECKPOINT, 123n, 456n);
      await client.unsafe(`INSERT INTO agents (agent_id, wallet, chain_id) VALUES (7, '${a(7)}', 8453)`);
      const [ep] = await client.unsafe(
        `INSERT INTO x402_endpoints (resource_key, resource_url, network, method, status) VALUES ('p4.example/a', 'https://p4.example/a', 'eip155:8453', 'GET', 'active') RETURNING id`,
      );
      await client.unsafe(
        `INSERT INTO x402_l1_purchases (endpoint_id, status, pay_to) VALUES ($1, 'settled', $2), ($1, 'settle_failed', $3)`,
        [ep!.id, a(7), a(6)],
      );
      const after = [...(await client.unsafe(ERC8004_MATCH_SQL))];
      const before = [...(await client.unsafe(ERC8004_MATCH_SQL_LEGACY_COUNT))];
      assert.deepEqual(after, before);
      assert.equal(after[0]!.scanned_agents, "1002");
      assert.ok(Number(after[0]!.matched_agents) >= 1, "照合が空振りしていない");
      const summary = await readErc8004Match();
      assert.equal(summary.status, "ok");
      assert.equal((summary as { scannedAgents: number }).scannedAgents, 1002);

      // 3. 計画: 行があれば owner_agents を数えない。行が無ければ今どおり数える。
      const plan = async () =>
        (await client.unsafe(`EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF) ${ERC8004_MATCH_SQL}`)).map((r) => String(r["QUERY PLAN"])).join("\n");
      // 全件の数えは別名の無い owner_agents の走査（照合の JOIN は別名 oa）。1 つだけあること。
      const countNode = (p: string) => {
        const nodes = p.split("\n").filter((l) => /Scan (?:using \S+ )?on owner_agents \(/.test(l));
        assert.equal(nodes.length, 1, p);
        return nodes[0]!;
      };
      const withRow = await plan();
      assert.match(countNode(withRow), /never executed/, withRow);
      await client.unsafe(`DELETE FROM owner_agents_count`);
      const withoutRow = await plan();
      assert.doesNotMatch(countNode(withoutRow), /never executed/, withoutRow);
      assert.equal((await client.unsafe(ERC8004_MATCH_SQL))[0]!.scanned_agents, "1002", "行が無ければ count(*)");
      await client.unsafe(readFileSync(MIGRATION, "utf8"));

      // 4. 表が無い DB でも同じ答え（SQL を当てる前に新しいコードが出た場合）。
      await client.unsafe(`ALTER TABLE owner_agents_count RENAME TO owner_agents_count_p4_hidden`);
      try {
        const s = await readErc8004Match();
        assert.equal(s.status, "ok");
        assert.equal((s as { scannedAgents: number }).scannedAgents, 1002);
      } finally {
        await client.unsafe(`ALTER TABLE owner_agents_count_p4_hidden RENAME TO owner_agents_count`);
      }
      await client.unsafe(`TRUNCATE owner_agents`);
      assert.equal(await same("TRUNCATE"), 0);
    } finally {
      // 後の試験の DB に、このファイルのトリガーと行を残さない（drizzle の push だけの DB と同じ形に戻す）。
      await client.unsafe(`DROP TRIGGER IF EXISTS owner_agents_count_ins ON owner_agents`);
      await client.unsafe(`DROP TRIGGER IF EXISTS owner_agents_count_del ON owner_agents`);
      await client.unsafe(`DROP TRIGGER IF EXISTS owner_agents_count_trunc ON owner_agents`);
      await client.unsafe(`DELETE FROM owner_agents_count`);
      await client.unsafe(`TRUNCATE owner_agents, agents, x402_endpoints, x402_l1_purchases`);
      await client.unsafe(`DELETE FROM indexer_checkpoints WHERE scope = '${"identity_registry"}'`);
      await client.end();
    }
  });
}
