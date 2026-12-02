import test from "node:test";
import assert from "node:assert/strict";
import {
  STATE_REVERT_STREAK_END,
  advanceStateFold,
  foldStateMulticallBatch,
  indexErc8004StateChain,
  ERC8004_STATE_TARGETS,
  walletLapStartScope,
  type StateFoldState,
} from "@/lib/indexer/erc8004-state-indexer";
import { erc8004StateCheckpointScope } from "@/lib/db/erc8004-chain-index";
import type { Address, Hex } from "viem";

const OWNER = `0x${"aa".repeat(20)}` as Address;
const WALLET = `0x${"bb".repeat(20)}` as Address;

function padAddress(addr: Address): Hex {
  return `0x000000000000000000000000${addr.slice(2)}` as Hex;
}

test("foldStateMulticallBatch skips owner revert and keeps wallet on success", () => {
  const ids = [1n, 2n, 3n] as const;
  const ownerResults = [
    { success: true, returnData: padAddress(OWNER) },
    { success: false, returnData: "0x" as Hex },
    { success: true, returnData: padAddress(OWNER) },
  ];
  const walletResults = [
    { success: true, returnData: padAddress(WALLET) },
    { success: true, returnData: padAddress(WALLET) },
    { success: true, returnData: "0x" as Hex },
  ];
  const rows = foldStateMulticallBatch(ids, ownerResults, walletResults, "full");
  assert.equal(rows.length, 3);
  assert.equal(rows[0]!.ownerMissing, false);
  assert.equal(rows[0]!.wallet?.toLowerCase(), WALLET.toLowerCase());
  assert.equal(rows[1]!.ownerMissing, true);
  assert.equal(rows[2]!.wallet, null);
});

test(`advanceStateFold ends lap after ${STATE_REVERT_STREAK_END} consecutive owner misses`, () => {
  const fold: StateFoldState = { consecutiveOwnerReverts: STATE_REVERT_STREAK_END - 1, lastSuccessfulId: 40n };
  const rows = [{ agentId: 41n, ownerMissing: true, wallet: null }];
  const { lapEnded, fold: next } = advanceStateFold(fold, rows, "full");
  assert.equal(lapEnded, true);
  assert.equal(next.consecutiveOwnerReverts, STATE_REVERT_STREAK_END);
  assert.equal(next.lastSuccessfulId, 40n);
});

test("indexErc8004StateChain saves cursor and resumes", async () => {
  const eth = ERC8004_STATE_TARGETS.find((t) => t.caip2 === "eip155:1")!;
  const scope = erc8004StateCheckpointScope(eth.caip2);
  let checkpoint = 0n;
  let lapCursor: string | null = null;
  let supply: bigint | undefined;
  const calls: bigint[][] = [];

  const aggregate3 = async (_client: unknown, ids: bigint[]) => {
    calls.push(ids);
    const ownerResults = ids.map(() => ({ success: true, returnData: padAddress(OWNER) }));
    const walletResults = ids.map(() => ({ success: true, returnData: padAddress(WALLET) }));
    return {
      rows: foldStateMulticallBatch(ids, ownerResults, walletResults, "full"),
      ownerResults,
      walletResults,
    };
  };

  const applyChain = async () => {};

  const deps = {
    now: () => Date.now(),
    env: {},
      makeClient: () => ({}) as never,
    getCheckpoint: async () => checkpoint,
    getCheckpointMeta: async () =>
      checkpoint || lapCursor
        ? { lastBlock: checkpoint, lastCursor: lapCursor, supplyEstimate: supply ?? null }
        : null,
    setCheckpoint: async (_s: string, lastBlock: bigint, est?: bigint, lastCursor?: string | null) => {
      checkpoint = lastBlock;
      if (est !== undefined) supply = est;
      if (lastCursor !== undefined) lapCursor = lastCursor;
    },
    aggregate3,
    applyChain,
    applyWallets: async () => {},
  };

  const r1 = await indexErc8004StateChain(eth, { maxIds: 150, timeBudgetMs: 60_000, deps });
  assert.equal(r1.status, "ok");
  if (r1.status !== "ok") return;
  assert.equal(r1.idsRead, 150);
  assert.equal(checkpoint, 150n);

  const r2 = await indexErc8004StateChain(eth, { maxIds: 100, timeBudgetMs: 60_000, deps });
  assert.equal(r2.status, "ok");
  if (r2.status !== "ok") return;
  assert.equal(calls[1]![0], 151n);
  assert.equal(checkpoint, 250n);
});

test("indexErc8004StateChain stops on time budget without calling RPC after deadline", async () => {
  const eth = ERC8004_STATE_TARGETS.find((t) => t.caip2 === "eip155:1")!;
  let t = 0;
  let rpc = 0;
  const deps = {
    now: () => t,
    env: {},
      makeClient: () => ({}) as never,
    getCheckpoint: async () => 0n,
    getCheckpointMeta: async () => null,
    setCheckpoint: async () => {},
    aggregate3: async () => {
      rpc += 1;
      t += 5_000;
      const ids = [BigInt(rpc)];
      const ownerResults = [{ success: true, returnData: padAddress(OWNER) }];
      const walletResults = [{ success: true, returnData: padAddress(WALLET) }];
      return {
        rows: foldStateMulticallBatch(ids, ownerResults, walletResults, "full"),
        ownerResults,
        walletResults,
      };
    },
    applyChain: async () => {},
    applyWallets: async () => {},
  };

  const r = await indexErc8004StateChain(eth, { maxIds: 10_000, timeBudgetMs: 12_000, startedAt: 0, deps });
  assert.equal(r.status, "ok");
  if (r.status !== "ok") return;
  assert.ok(r.partial);
  assert.equal(r.stoppedBy, "time_budget");
  assert.ok(rpc < 10_000);
});
// 2026-11-30: the Base wallet lap never ended (getAgentWallet answers zero for an unminted id) and
// the lap reset went through GREATEST, so it never went back to 0. The resolver's wallet-side
// checkpoint was left at 2026-11-17 and every bare-wallet score failed with agent_resolve_unavailable.
function memoryCheckpoints() {
  const rows = new Map<string, { lastBlock: bigint; lastCursor: string | null; supplyEstimate: bigint | null }>();
  const writes: { scope: string; lastBlock: bigint; exact: boolean }[] = [];
  const greatest = async (scope: string, lastBlock: bigint, est?: bigint, lastCursor?: string | null) => {
    const old = rows.get(scope);
    rows.set(scope, {
      lastBlock: old && old.lastBlock > lastBlock ? old.lastBlock : lastBlock,
      lastCursor: lastCursor ?? old?.lastCursor ?? null,
      supplyEstimate: est ?? null,
    });
    writes.push({ scope, lastBlock, exact: false });
  };
  const exact = async (scope: string, lastBlock: bigint, est?: bigint, lastCursor?: string | null) => {
    const old = rows.get(scope);
    rows.set(scope, { lastBlock, lastCursor: lastCursor ?? old?.lastCursor ?? null, supplyEstimate: est ?? null });
    writes.push({ scope, lastBlock, exact: true });
  };
  return {
    rows,
    writes,
    deps: {
      getCheckpoint: async (s: string) => rows.get(s)?.lastBlock ?? null,
      getCheckpointMeta: async (s: string) => rows.get(s) ?? null,
      setCheckpoint: greatest,
      resetCheckpoint: exact,
    },
  };
}

function walletOnlyAggregate(calls: bigint[][]) {
  return async (_client: unknown, ids: bigint[]) => {
    calls.push(ids);
    // An unminted id still answers success with a zero word: the real contract's behaviour.
    const walletResults = ids.map((id) =>
      id % 2n === 0n ? { success: true, returnData: padAddress(WALLET) } : { success: true, returnData: `0x${"00".repeat(32)}` as Hex },
    );
    return { rows: foldStateMulticallBatch(ids, [], walletResults, "wallet"), ownerResults: [], walletResults };
  };
}

test("Base wallet lap ends after the owner index's highest id, resets to 0, and moves the resolver checkpoint to the lap start", async () => {
  const baseTarget = ERC8004_STATE_TARGETS.find((t) => t.caip2 === "eip155:8453")!;
  const mem = memoryCheckpoints();
  const calls: bigint[][] = [];
  const deps = {
    now: () => 0,
    env: {},
    makeClient: () => ({}) as never,
    ...mem.deps,
    aggregate3: walletOnlyAggregate(calls),
    applyChain: async () => {},
    applyWallets: async () => {},
    walletUpperBound: async () => 1_000n,
    getBlockNumber: async () => 64_000_000n,
  };
  const r = await indexErc8004StateChain(baseTarget, { maxIds: 10_000, timeBudgetMs: 60_000, startedAt: 0, deps });
  assert.equal(r.status, "ok");
  if (r.status !== "ok") return;
  assert.equal(r.lapComplete, true);
  // The RPC is not asked about ids past the supply.
  assert.ok(calls.every((ids) => ids[0]! <= 1_000n), "no multicall starts above the highest minted id");
  const scope = erc8004StateCheckpointScope("eip155:8453");
  assert.equal(mem.rows.get(scope)?.lastBlock, 0n, "the id cursor goes back to 0 for the next lap");
  assert.equal(mem.rows.get(`${scope}:lap_start_block`)?.lastBlock, 64_000_000n);
  assert.equal(mem.rows.get("identity_registry_wallets")?.lastBlock, 64_000_000n, "resolver coverage = the lap's start block");
});

test("A finished wallet lap does not jump the resolver checkpoint past the WalletSet log cursor", async () => {
  const baseTarget = ERC8004_STATE_TARGETS.find((t) => t.caip2 === "eip155:8453")!;
  const mem = memoryCheckpoints();
  mem.rows.set("identity_registry_wallets", { lastBlock: 58_572_147n, lastCursor: null, supplyEstimate: null });
  const lapStartScope = walletLapStartScope("eip155:8453");
  mem.rows.set(lapStartScope, { lastBlock: 64_000_000n, lastCursor: null, supplyEstimate: null });
  const scope = erc8004StateCheckpointScope("eip155:8453");
  mem.rows.set(scope, { lastBlock: 1_230_000n, lastCursor: "0", supplyEstimate: 1_231_827n });
  const r = await indexErc8004StateChain(baseTarget, {
    maxIds: 10_000,
    timeBudgetMs: 60_000,
    startedAt: 0,
    deps: {
      now: () => 0,
      env: {},
      makeClient: () => ({}) as never,
      ...mem.deps,
      aggregate3: walletOnlyAggregate([]),
      applyChain: async () => {},
      applyWallets: async () => {},
      walletUpperBound: async () => 1_231_827n,
      getBlockNumber: async () => 64_500_000n,
    },
  });
  assert.equal(r.status, "ok");
  if (r.status !== "ok") return;
  assert.equal(r.lapComplete, true);
  assert.equal(
    mem.rows.get("identity_registry_wallets")?.lastBlock,
    58_572_147n,
    "GREATEST must not advance the resolver checkpoint until the log index has scanned that block",
  );
});

test("A lap with no recorded start does not move the resolver checkpoint", async () => {
  const baseTarget = ERC8004_STATE_TARGETS.find((t) => t.caip2 === "eip155:8453")!;
  const mem = memoryCheckpoints();
  const scope = erc8004StateCheckpointScope("eip155:8453");
  // The 2026-11-29 production state: the cursor is far past the supply and no lap start exists.
  mem.rows.set(scope, { lastBlock: 15_150_000n, lastCursor: "0", supplyEstimate: 15_150_000n });
  mem.rows.set("identity_registry_wallets", { lastBlock: 58_572_147n, lastCursor: null, supplyEstimate: null });
  const calls: bigint[][] = [];
  const r = await indexErc8004StateChain(baseTarget, {
    maxIds: 10_000,
    timeBudgetMs: 60_000,
    startedAt: 0,
    deps: {
      now: () => 0,
      env: {},
      makeClient: () => ({}) as never,
      ...mem.deps,
      aggregate3: walletOnlyAggregate(calls),
      applyChain: async () => {},
      applyWallets: async () => {},
      walletUpperBound: async () => 1_231_827n,
      getBlockNumber: async () => 64_000_000n,
    },
  });
  assert.equal(r.status, "ok");
  if (r.status !== "ok") return;
  assert.equal(r.lapComplete, true, "ends at once: every id is above the supply");
  assert.equal(calls.length, 0, "and without any RPC");
  assert.equal(mem.rows.get(scope)?.lastBlock, 0n);
  assert.equal(mem.rows.get("identity_registry_wallets")?.lastBlock, 58_572_147n, "unchanged: this lap's start is unknown");
});

test("Full-mode lap end really resets the cursor (not through GREATEST)", async () => {
  const eth = ERC8004_STATE_TARGETS.find((t) => t.caip2 === "eip155:1")!;
  const mem = memoryCheckpoints();
  const scope = erc8004StateCheckpointScope("eip155:1");
  mem.rows.set(scope, { lastBlock: 57_000n, lastCursor: "101", supplyEstimate: 56_811n });
  const r = await indexErc8004StateChain(eth, {
    maxIds: 1_000,
    timeBudgetMs: 60_000,
    startedAt: 0,
    deps: {
      now: () => 0,
      env: {},
      makeClient: () => ({}) as never,
      ...mem.deps,
      aggregate3: async (_c: unknown, ids: bigint[]) => {
        const ownerResults = ids.map(() => ({ success: false, returnData: "0x" as Hex }));
        const walletResults = ids.map(() => ({ success: false, returnData: "0x" as Hex }));
        return { rows: foldStateMulticallBatch(ids, ownerResults, walletResults, "full"), ownerResults, walletResults };
      },
      applyChain: async () => {},
      applyWallets: async () => {},
      walletUpperBound: async () => null,
      getBlockNumber: async () => 1n,
    },
  });
  assert.equal(r.status, "ok");
  assert.equal(mem.rows.get(scope)?.lastBlock, 0n);
  assert.equal(mem.rows.get(scope)?.lastCursor, "102");
  assert.equal(mem.rows.has("identity_registry_wallets"), false, "only the Base wallet lap moves the resolver checkpoint");
});

test("Wallet mode without an owner index keeps reading until the RPC itself reverts", async () => {
  const baseTarget = ERC8004_STATE_TARGETS.find((t) => t.caip2 === "eip155:8453")!;
  const mem = memoryCheckpoints();
  const calls: bigint[][] = [];
  const r = await indexErc8004StateChain(baseTarget, {
    maxIds: 1_000,
    timeBudgetMs: 60_000,
    startedAt: 0,
    deps: {
      now: () => 0,
      env: {},
      makeClient: () => ({}) as never,
      ...mem.deps,
      aggregate3: walletOnlyAggregate(calls),
      applyChain: async () => {},
      applyWallets: async () => {},
      walletUpperBound: async () => null,
      getBlockNumber: async () => 1n,
    },
  });
  assert.equal(r.status, "ok");
  if (r.status !== "ok") return;
  assert.equal(r.idsRead, 1_000);
  assert.equal(r.lapComplete, false, "zero answers are not treated as missing without a bound");
});
