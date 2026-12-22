// ============================================================
// §7.1 EVM 決済索引 — BNB（eip155:56）の区切りごとのチェックポイント（2026-12-22・BN1）。
//
// 事故: 2026-12-21 08:24〜08:45 UTC の BNB の回は fromBlock 140273010 から toBlock 140608480 を
// 区切り無しで読む途中で 20 分の予算が切れ、チェックポイントが 140273009 のまま進まなかった。
// RPC は 1 回 1,000 ブロック・並列 1・2 秒間隔。毎回同じ区間を頭から読み直し、永遠に進まない。
//
// 守ること:
//  1. BNB の行は Arc と同じく区切り（subWindowBlocks）を持つ
//  2. 途中で予算が切れた回でも、最後に読み切った区切りの終わりまでチェックポイントが進む
//  3. 次の回はその続きから読み、同じ log を二重に入れず、間に穴が無い
//
// 区切りを外す（subWindowBlocks を消す）と、1 回目の走査は 1 つの区切りとして読み切れずに切れ、
// チェックポイントが fromBlock − 1 のまま残るので 2 が落ちる。
//
// Run: TEST_DATABASE_URL=postgres://localhost/vet402_observatory_test \
//   npx tsx --test --test-force-exit --test-concurrency=1 tests/settlements-evm-subwindow-bnb.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

// DB 無しでも回る見張り（root の試験は TEST_DATABASE_URL 無しで流れる）。
test("BNB's index row reads in 20,000-block sub-windows (each one saved), like Arc", async () => {
  const { EVM_INDEX_CHAINS } = await import("@/lib/settlements/index-evm");
  const { BNB_CHAIN_ID } = await import("@/lib/chain/bnb");
  const bnb = EVM_INDEX_CHAINS.find((c) => c.chainId === BNB_CHAIN_ID)!;
  assert.equal(bnb.subWindowBlocks, 20_000n);
  assert.ok(bnb.maxBlocksPerRun > bnb.subWindowBlocks!, "one run spans several windows");
});

if (!TEST_DB) {
  test("settlements evm sub-windows on BNB (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("BNB index saves progress per sub-window when the budget runs out mid-run, and the next run resumes without duplicates or gaps", async () => {
    const { EVM_INDEX_CHAINS, indexEvmChain } = await import("@/lib/settlements/index-evm");
    const { DeadlineExceededError } = await import("@/lib/util/deadline");
    const { BNB_CAIP2, BNB_CHAIN_ID } = await import("@/lib/chain/bnb");
    const { getDb } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const db = getDb()!;
    const rows = <T,>(raw: unknown) => [...((Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[])];

    const bnb = EVM_INDEX_CHAINS.find((c) => c.chainId === BNB_CHAIN_ID)!;
    assert.equal(bnb.caip2, BNB_CAIP2);
    // 区切りの幅（区切り無しなら maxBlocksPerRun と同じで、走査全体が 1 つの区切りになる）
    const W = bnb.subWindowBlocks ?? bnb.maxBlocksPerRun;

    const PAYEE = "0x00000000000000000000000000000000000000b5";
    const PAYER = "0x00000000000000000000000000000000000000c5";
    const VALUE = 10_000n * 10n ** 12n; // USD1 は 18 桁。索引の額は 6 桁の 10,000
    process.env.BNB_RPC_URL = "https://bnb.example.invalid";
    await db.execute(sql`TRUNCATE x402_endpoints, x402_l0_probes, x402_l1_purchases, settlements, indexer_checkpoints`);
    await db.execute(sql`
      INSERT INTO x402_endpoints (resource_key, resource_url, source, method, network, pay_to, price_amount, price_asset, status, resource_id)
      VALUES ('bnb-seller.example/api', 'https://bnb-seller.example/api', 'cdp_bazaar', 'GET', ${BNB_CAIP2}, ${PAYEE}, ${String(VALUE)}, ${bnb.usdc.toLowerCase()}, 'active', 'res-bnb-sw')
    `);
    const scope = `settlements:${BNB_CAIP2}`;
    // 事故の回と同じ始点（checkpoint 140273009 → fromBlock 140273010）。tip は 1 回の上限より十分先。
    const STUCK = 140_273_009n;
    await db.execute(sql`INSERT INTO indexer_checkpoints (scope, last_block) VALUES (${scope}, ${String(STUCK)})`);
    const TIP = 141_000_000n;
    const client = {
      getBlockNumber: async () => TIP,
      getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: 1_789_000_000n + blockNumber / 2n }),
    };
    const classifier = { classify: async () => "none" as const, testWallets: new Set<string>(), measurementPayers: new Set<string>(), sameCluster: () => false };
    const checkpoint = async () =>
      BigInt(rows<{ last_block: string }>(await db.execute(sql`SELECT last_block::text AS last_block FROM indexer_checkpoints WHERE scope = ${scope}`))[0]!.last_block);

    // 転送は 7,919 ブロックおきに 1 件（区切りの境目をまたいでも散らばるように素数）
    const STEP = 7_919n;
    const txAt = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}`;
    const logsIn = (from: bigint, to: bigint) => {
      const out = [];
      const first = from + ((STEP - ((from - (STUCK + 1n)) % STEP)) % STEP);
      for (let b = first; b <= to; b += STEP) out.push({ transactionHash: txAt(b), blockNumber: b, args: { from: PAYER, to: PAYEE, value: VALUE } });
      return out;
    };

    // 偽の時計と getLogs: 1,000 ブロックごとに 4 秒（2 秒間隔＋往復）で時間を進める。事故の回は 335,470 ブロックを
    // 20 分で読み切れなかった（≈ 280 ブロック／秒未満）ので、上限 384,000 ブロックは 1 回の予算に収まらない速さにする。
    // 残りの deadline に読み切れない区間は getLogsChunked と同じく DeadlineExceededError で止める。
    const BUDGET_MS = 20 * 60_000;
    const MS_PER_1000_BLOCKS = 4_000;
    const makeRun = (ranges: [bigint, bigint][]) => {
      let clock = 1_000_000;
      const now = () => clock;
      const getLogs = (async (_c: unknown, p: { fromBlock: bigint; toBlock: bigint }, _a: unknown, _b: unknown, opts: { deadlineMs: number }) => {
        const blocks = p.toBlock - p.fromBlock + 1n;
        const costMs = Number((blocks + 999n) / 1_000n) * MS_PER_1000_BLOCKS;
        if (costMs > opts.deadlineMs) {
          clock += opts.deadlineMs;
          throw new DeadlineExceededError("getLogsChunked", opts.deadlineMs);
        }
        clock += costMs;
        ranges.push([p.fromBlock, p.toBlock]);
        return logsIn(p.fromBlock, p.toBlock);
      }) as never;
      return { now, getLogs };
    };

    // 1) 1 回目: 事故の回と同じ始点から、20 分の予算で。384,000 ブロックは 1,536 秒かかるので途中で切れる。
    const ranges1: [bigint, bigint][] = [];
    const r1 = makeRun(ranges1);
    const s1 = await indexEvmChain(bnb, { client: client as never, getLogs: r1.getLogs, now: r1.now, classifier, budgetMs: BUDGET_MS });
    assert.equal(s1.skipped, undefined, JSON.stringify(s1));
    assert.equal(s1.fromBlock, String(STUCK + 1n));
    assert.equal(s1.partial, true, "the run was cut by the budget");
    const cp1 = await checkpoint();
    assert.ok(cp1 > STUCK, `checkpoint must move past ${STUCK} when the budget runs out mid-run (got ${cp1})`);
    // 最後に読み切った区切りの終わりちょうど
    assert.ok(ranges1.length > 0);
    assert.equal(cp1, ranges1[ranges1.length - 1]![1], "checkpoint is the end of the last fully read window");
    assert.equal((cp1 - STUCK) % W, 0n, "checkpoint sits on a window boundary");
    assert.equal(s1.checkpoint, String(cp1));
    assert.equal(s1.inserted, logsIn(STUCK + 1n, cp1).length, "rows from the finished windows are kept");

    // 2) 2 回目: 続きから読む。穴も重なりも無い。
    const ranges2: [bigint, bigint][] = [];
    const r2 = makeRun(ranges2);
    const s2 = await indexEvmChain(bnb, { client: client as never, getLogs: r2.getLogs, now: r2.now, classifier, budgetMs: BUDGET_MS });
    assert.equal(s2.fromBlock, String(cp1 + 1n), "resumes right after the saved checkpoint");
    assert.equal(ranges2[0]![0], cp1 + 1n, "the first read starts right after the saved checkpoint (no gap, no re-read)");
    const cp2 = await checkpoint();
    assert.ok(cp2 > cp1, "the second run moves the checkpoint further");

    // 読んだ区間は途切れず重ならない
    const all = [...ranges1, ...ranges2];
    assert.equal(all[0]![0], STUCK + 1n);
    for (let i = 1; i < all.length; i++) assert.equal(all[i]![0], all[i - 1]![1] + 1n, `range ${i} must start right after range ${i - 1}`);
    assert.equal(all[all.length - 1]![1], cp2);

    // 同じ log を二重に入れない・間の log は全部入る
    const [{ n, d }] = rows<{ n: string; d: string }>(
      await db.execute(sql`SELECT count(*)::text AS n, count(DISTINCT purchase_id)::text AS d FROM settlements WHERE chain = ${BNB_CAIP2}`),
    );
    assert.equal(n, d, "no duplicated rows");
    assert.equal(Number(n), logsIn(STUCK + 1n, cp2).length, "every transfer up to the checkpoint is booked once");
    assert.equal(s1.inserted + s2.inserted, Number(n));
  });
}
