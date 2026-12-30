// erc8004-find — 設計表の各行と findFeedbackBlock の模擬鎖。
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { type Address, type Hex } from "viem";
import { IDENTITY_REGISTRY_FROM_BLOCK } from "@/lib/chain/config";
import { NEW_FEEDBACK_EVENT } from "@/lib/chain/erc8004";
import {
  FIND_FEEDBACK_LOG_DEADLINE_MS,
  FIND_FEEDBACK_MAX_RPC_CALLS,
  findFeedbackBlock,
  findFeedbackLog,
  isFeedbackIndexOutOfBounds,
  resolveClientForIndex,
  resolveFeedbackIndex,
  type FeedbackLogSlice,
  type RegistryRpc,
  type RegistryReaders,
} from "@/lib/erc8004-check/registry-read";
import { runErc8004Check } from "@/lib/erc8004-check/run-check";

delete process.env.DATABASE_URL;

const AGENT = 100n;
const CLIENT = "0x1111111111111111111111111111111111111111" as Address;
const CLIENT_B = "0x2222222222222222222222222222222222222222" as Address;
const ZERO_HASH = `0x${"00".repeat(32)}` as Hex;
const CHAIN_ID = 8453;
/** 身元と受取先の読みの偽物。外の RPC を呼ばない。 */
const resolvePayTargets = async () => ({ owner: null, agentWallet: null, vet402PayTo: null, matchKind: null, vet402IndexedPayTo: false });

function feedbackIndexOobRevert(): Error {
  const err = new Error('readFeedback reverted: index out of bounds');
  err.name = "ContractFunctionRevertedError";
  (err as unknown as { walk: (fn: (node: unknown) => boolean) => boolean }).walk = (fn) => fn(err);
  return err;
}

function rpcFail(message = "rpc_down"): Error {
  return new Error(message);
}

function emptyHistoricalRead(): Error {
  return new Error('Execution reverted with reason: returned no data.');
}

type MockChainOptions = {
  latestBlock: bigint;
  lastIndexAt: (block: bigint) => bigint;
  logsAt?: (block: bigint) => FeedbackLogSlice[];
  failGetLastIndexAt?: (block: bigint) => boolean;
  emptyGetLastIndexAt?: (block: bigint) => boolean;
  failReadFeedback?: boolean;
  failGetLogs?: boolean;
  getLogsCalls?: { from: bigint; to: bigint }[];
};

function mockReaders(opts: MockChainOptions): RegistryReaders {
  const readCounts = { getLastIndex: 0 };
  const rpc: RegistryRpc = {
    getBlockNumber: async () => opts.latestBlock,
    readContract: async ({ functionName, blockNumber, args }) => {
      if (functionName === "getLastIndex") {
        const block = blockNumber ?? opts.latestBlock;
        readCounts.getLastIndex += 1;
        if (opts.failGetLastIndexAt?.(block)) throw rpcFail();
        if (opts.emptyGetLastIndexAt?.(block)) throw emptyHistoricalRead();
        return opts.lastIndexAt(block);
      }
      if (functionName === "readFeedback") {
        if (opts.failReadFeedback) throw rpcFail();
        const idx = BigInt(String(args?.[2] ?? 0));
        const last = opts.lastIndexAt(opts.latestBlock);
        if (idx > last) throw feedbackIndexOobRevert();
        return [10n, 0, "tag", "tag2", false] as const;
      }
      if (functionName === "getClients") return [CLIENT, CLIENT_B];
      throw new Error(`unexpected ${functionName}`);
    },
    getLogs: async ({ fromBlock, toBlock }) => {
      if (opts.failGetLogs) throw rpcFail("archive missing trie node");
      opts.getLogsCalls?.push({ from: fromBlock, to: toBlock });
      const slices = opts.logsAt?.(fromBlock) ?? [];
      return slices.map((s) => ({
        args: {
          agentId: AGENT,
          clientAddress: s.clientAddress,
          feedbackIndex: s.feedbackIndex,
          value: s.value,
          valueDecimals: s.valueDecimals,
          tag1: s.tag1,
          tag2: s.tag2,
          endpoint: s.endpoint,
          feedbackURI: s.feedbackURI,
          feedbackHash: s.feedbackHash,
        },
        blockNumber: s.blockNumber,
        transactionHash: s.txHash,
      }));
    },
  };
  return { publicClient: rpc, logClient: rpc, getBlockNumber: rpc.getBlockNumber };
}

function sliceAt(block: bigint, index: bigint, tx = ZERO_HASH): FeedbackLogSlice {
  return {
    clientAddress: CLIENT,
    feedbackIndex: index,
    value: 1n,
    valueDecimals: 0,
    tag1: "t",
    tag2: "",
    endpoint: "",
    feedbackURI: "data:application/json,{}",
    feedbackHash: ZERO_HASH,
    blockNumber: block,
    txHash: tx,
  };
}

function naiveFirstBlock(lastIndexAt: (b: bigint) => bigint, target: bigint, lo: bigint, hi: bigint): bigint | null {
  for (let b = lo; b <= hi; b += 1n) {
    if (lastIndexAt(b) >= target) return b;
  }
  return null;
}

test("isFeedbackIndexOutOfBounds — ContractFunctionRevertedError walk", () => {
  assert.equal(isFeedbackIndexOutOfBounds(feedbackIndexOobRevert()), true);
  assert.equal(isFeedbackIndexOutOfBounds(new Error("rpc")), false);
});

test("表1 — DB 経路が動く（30日以内・findFeedbackLog 注入）", async () => {
  const expected = sliceAt(900n, 1n);
  expected.feedbackURI = "data:application/json,{}";
  let blockFind = 0;
  const result = await runErc8004Check(
    { agentId: String(AGENT), client: CLIENT, feedbackIndex: "1" },
    {
      readers: mockReaders({ latestBlock: 900n, lastIndexAt: () => 1n }),
      findFeedbackLog: async () => {
        blockFind += 1;
        return { kind: "found", log: expected };
      },
      fetchFeedbackUri: async () => ({ body: "{}", contentType: "application/json" }),
      resolvePayTargets,
    },
  );
  assert.ok(!("error" in result));
  assert.equal(blockFind, 1);
  assert.equal(result.feedback.feedbackURI, "data:application/json,{}");
});

test("表2・12 — findFeedbackBlock が素朴探索と同じブロックを選ぶ", async () => {
  const jumpBlock = IDENTITY_REGISTRY_FROM_BLOCK + 5000n;
  const lastIndexAt = (block: bigint): bigint => {
    if (block < jumpBlock) return 0n;
    if (block < jumpBlock + 10n) return 1n;
    if (block < jumpBlock + 20n) return 2n;
    return 3n;
  };
  const latest = jumpBlock + 40n;
  const targets = [1n, 2n, 3n] as const;
  for (const feedbackIndex of targets) {
    const expected = naiveFirstBlock(lastIndexAt, feedbackIndex, IDENTITY_REGISTRY_FROM_BLOCK, latest);
    assert.ok(expected !== null);
    const logCalls: { from: bigint; to: bigint }[] = [];
    const logsAt = (block: bigint) => {
      const out: FeedbackLogSlice[] = [];
      if (block === jumpBlock + 10n && feedbackIndex === 2n) {
        out.push(sliceAt(block, 1n));
        out.push(sliceAt(block, 2n));
      } else if (lastIndexAt(block) >= feedbackIndex) {
        out.push(sliceAt(block, feedbackIndex));
      }
      return out;
    };
    const readers = mockReaders({ latestBlock: latest, lastIndexAt, logsAt, getLogsCalls: logCalls });
    const result = await findFeedbackBlock(AGENT, CLIENT, feedbackIndex, CHAIN_ID, readers);
    assert.equal(result.kind, "found");
    if (result.kind === "found") {
      assert.equal(result.log.blockNumber, expected);
      assert.equal(result.log.feedbackIndex, feedbackIndex);
    }
    assert.equal(logCalls.length, 1);
    assert.equal(logCalls[0]!.from, logCalls[0]!.to);
    assert.equal(logCalls[0]!.from, expected);
  }
});

test("表3 — 番号が大きすぎる（client あり）→ feedback_not_found", async () => {
  const readers = mockReaders({
    latestBlock: 1000n,
    lastIndexAt: () => 2n,
  });
  const result = await runErc8004Check(
    { agentId: String(AGENT), client: CLIENT, feedbackIndex: "9" },
    {
      readers,
      findFeedbackLog: async () => ({ kind: "not_found" }),
    },
  );
  assert.deepEqual(result, { error: "feedback_not_found" });
});

test("表4 — client に一件も無い → feedback_not_found", async () => {
  const readers = mockReaders({
    latestBlock: 1000n,
    lastIndexAt: () => 0n,
  });
  const result = await runErc8004Check(
    { agentId: String(AGENT), client: CLIENT, feedbackIndex: "1" },
    { readers, findFeedbackLog: async () => ({ kind: "not_found" }) },
  );
  assert.deepEqual(result, { error: "feedback_not_found" });
});

test("表5 — readFeedback の RPC 失敗 → 503（例外）", async () => {
  await assert.rejects(
    () =>
      runErc8004Check(
        { agentId: String(AGENT), client: CLIENT, feedbackIndex: "1" },
        {
          readers: mockReaders({
            latestBlock: 1000n,
            lastIndexAt: () => 1n,
            failReadFeedback: true,
          }),
          findFeedbackLog: async () => sliceAt(1n, 1n),
        },
      ),
    /rpc_down/,
  );
});

test("表6 — getLastIndex の RPC 失敗 → 503（例外）", async () => {
  await assert.rejects(
    () =>
      runErc8004Check(
        { agentId: String(AGENT), client: CLIENT },
        {
          readers: mockReaders({
            latestBlock: 1000n,
            lastIndexAt: () => 1n,
            failGetLastIndexAt: () => true,
          }),
        },
      ),
    /rpc_down/,
  );
});

test("表7 — client なし・候補 readFeedback の RPC 失敗 → 503", async () => {
  await assert.rejects(
    () =>
      runErc8004Check(
        { agentId: String(AGENT), feedbackIndex: "1" },
        {
          readers: {
            getClients: async () => [CLIENT],
            publicClient: {
              readContract: async ({ functionName }) => {
                if (functionName === "readFeedback") throw rpcFail();
                throw new Error("unexpected");
              },
            },
          },
        },
      ),
    /rpc_down/,
  );
});

test("表8 — client なし・1人一致と2人以上 ambiguous（従来どおり）", async () => {
  const ok = await runErc8004Check(
    { agentId: String(AGENT), feedbackIndex: "1" },
    {
      readers: {
        getClients: async () => [CLIENT],
        publicClient: {
          readContract: async ({ functionName }) => {
            if (functionName === "readFeedback") return [1n, 0, "", "", false];
            throw new Error("unexpected");
          },
        },
      },
      findFeedbackLog: async () => sliceAt(1n, 1n),
      fetchFeedbackUri: async () => ({ body: "{}", contentType: "application/json" }),
      resolvePayTargets,
    },
  );
  assert.ok(!("error" in ok));
  const amb = await runErc8004Check(
    { agentId: String(AGENT), feedbackIndex: "1" },
    {
      readers: {
        getClients: async () => [CLIENT, CLIENT_B],
        publicClient: {
          readContract: async () => [1n, 0, "", "", false],
        },
      },
    },
  );
  assert.deepEqual(amb, { error: "ambiguous_feedback_index" });
});

test("表9 — 過去状態を読めない RPC → 503（無いと言わない）", async () => {
  const latest = IDENTITY_REGISTRY_FROM_BLOCK + 5000n;
  await assert.rejects(
    () =>
      findFeedbackBlock(
        AGENT,
        CLIENT,
        1n,
        CHAIN_ID,
        mockReaders({
          latestBlock: latest,
          lastIndexAt: (b) => (b >= latest - 100n ? 1n : 0n),
          failGetLastIndexAt: (b) => b < latest,
        }),
      ),
    /rpc_down/,
  );
});

test("表10 — RPC 上限で deadline", async () => {
  let calls = 0;
  const latest = IDENTITY_REGISTRY_FROM_BLOCK + 8n ** 14n;
  const result = await findFeedbackBlock(AGENT, CLIENT, 1n, CHAIN_ID, {
    getBlockNumber: async () => latest,
    publicClient: {
      getBlockNumber: async () => latest,
      readContract: async ({ functionName, blockNumber }) => {
        calls += 1;
        if (functionName !== "getLastIndex") throw new Error("unexpected");
        const block = blockNumber ?? latest;
        return block >= latest ? 1n : 0n;
      },
    },
    logClient: {
      readContract: async () => 0n,
      getLogs: async () => [],
    },
  });
  assert.equal(result.kind, "deadline");
  assert.ok(calls > 0);
});

test("表10 — findFeedbackLog deadline → unreadable", async () => {
  const result = await runErc8004Check(
    { agentId: String(AGENT), client: CLIENT, feedbackIndex: "1" },
    {
      readers: mockReaders({ latestBlock: 10n, lastIndexAt: () => 1n }),
      findFeedbackLog: async () => ({ kind: "deadline" }),
    },
  );
  assert.ok(!("error" in result));
  assert.equal(result.verdict, "unreadable");
  assert.equal(result.unreadable_reason, "feedback_log_not_found_in_time");
});

test("表11 — revoked は readFeedback の isRevoked をそのまま返す", async () => {
  const readers = mockReaders({ latestBlock: 10n, lastIndexAt: () => 1n });
  readers.publicClient!.readContract = async ({ functionName }) => {
    if (functionName === "readFeedback") return [5n, 0, "a", "b", true];
    if (functionName === "getLastIndex") return 1n;
    throw new Error("unexpected");
  };
  const result = await runErc8004Check(
    { agentId: String(AGENT), client: CLIENT, feedbackIndex: "1" },
    {
      readers,
      findFeedbackLog: async () => sliceAt(1n, 1n),
      fetchFeedbackUri: async () => ({ body: "{}", contentType: "application/json" }),
      resolvePayTargets,
    },
  );
  assert.ok(!("error" in result));
  assert.equal(result.feedback.isRevoked, true);
});

test("表13 — feedbackIndex=0 は invalid_feedback_index", async () => {
  const result = await runErc8004Check(
    { agentId: String(AGENT), client: CLIENT, feedbackIndex: "0" },
    { readers: mockReaders({ latestBlock: 1n, lastIndexAt: () => 0n }) },
  );
  assert.deepEqual(result, { error: "invalid_feedback_index" });
});

test("表14 — DB に hash があるが receipt が読めない → findFeedbackBlock", async () => {
  const target = IDENTITY_REGISTRY_FROM_BLOCK + 100n;
  const readers = mockReaders({
    latestBlock: target + 50n,
    lastIndexAt: (b) => (b >= target ? 1n : 0n),
    logsAt: (b) => (b === target ? [sliceAt(b, 1n)] : []),
  });
  const result = await findFeedbackLog(AGENT, CLIENT, 1n, CHAIN_ID, {
    ...readers,
    loadTxHashes: async () => [ZERO_HASH],
    publicClient: {
      ...readers.publicClient!,
      getTransactionReceipt: async () => {
        throw rpcFail();
      },
    },
  });
  assert.equal(result.kind, "found");
  if (result.kind === "found") assert.equal(result.log.blockNumber, target);
});

test("resolveFeedbackIndex — last=0 のときだけ null", async () => {
  const readers = mockReaders({ latestBlock: 1n, lastIndexAt: () => 0n });
  const nullLast = await resolveFeedbackIndex(AGENT, CLIENT, CHAIN_ID, readers.publicClient);
  assert.equal(nullLast, null);
  await assert.rejects(
  () => resolveFeedbackIndex(AGENT, CLIENT, CHAIN_ID, mockReaders({
      latestBlock: 1n,
      lastIndexAt: () => 1n,
      failGetLastIndexAt: () => true,
    }).publicClient),
    /rpc_down/,
  );
});

test("resolveClientForIndex — OOB だけ not this client", async () => {
  const noMatch = await resolveClientForIndex(AGENT, 1n, CHAIN_ID, mockReaders({
    latestBlock: 1n,
    lastIndexAt: () => 0n,
  }).publicClient, { getClients: async () => [CLIENT] });
  assert.equal(noMatch.status, "not_found");
  await assert.rejects(
    () =>
      resolveClientForIndex(
        AGENT,
        1n,
        CHAIN_ID,
        mockReaders({ latestBlock: 1n, lastIndexAt: () => 1n, failReadFeedback: true }).publicClient,
        { getClients: async () => [CLIENT] },
      ),
    /rpc_down/,
  );
});

test("FIND_FEEDBACK — 定数は設計どおり", () => {
  assert.equal(FIND_FEEDBACK_LOG_DEADLINE_MS, 12_000);
  assert.equal(FIND_FEEDBACK_MAX_RPC_CALLS, 100);
  void NEW_FEEDBACK_EVENT;
});
test("表2 — 範囲のどの位置でも素朴探索と同じブロック（端と、登録簿の配備前の空返りを含む）", async () => {
  const from = IDENTITY_REGISTRY_FROM_BLOCK;
  for (const size of [0n, 1n, 2n, 7n, 8n, 9n, 64n, 70n]) {
    for (let at = from; at <= from + size; at += 1n) {
      const deployed = from + (at - from) / 2n;
      const readers = mockReaders({
        latestBlock: from + size,
        lastIndexAt: (b) => (b >= at ? 4n : 0n),
        emptyGetLastIndexAt: (b) => b < deployed,
        logsAt: (b) => (b === at ? [1n, 2n, 3n, 4n].map((i) => sliceAt(b, i)) : []),
      });
      const result = await findFeedbackBlock(AGENT, CLIENT, 3n, CHAIN_ID, readers);
      assert.equal(result.kind, "found", `size ${size} at ${at}`);
      if (result.kind === "found") {
        assert.equal(result.log.blockNumber, at);
        assert.equal(result.log.feedbackIndex, 3n);
      }
    }
  }
});

test("条件2 — 登録簿は有ると言うのにそのブロックのログが空 → 例外（無いと言わない）", async () => {
  const at = IDENTITY_REGISTRY_FROM_BLOCK + 30n;
  const readers = mockReaders({ latestBlock: at + 30n, lastIndexAt: (b) => (b >= at ? 1n : 0n), logsAt: () => [] });
  await assert.rejects(() => findFeedbackBlock(AGENT, CLIENT, 1n, CHAIN_ID, readers), /has no log for an index/);
});

test("条件2 — ログの読みの失敗 → 例外", async () => {
  const at = IDENTITY_REGISTRY_FROM_BLOCK + 30n;
  const readers = mockReaders({ latestBlock: at + 30n, lastIndexAt: (b) => (b >= at ? 1n : 0n), failGetLogs: true });
  await assert.rejects(() => findFeedbackBlock(AGENT, CLIENT, 1n, CHAIN_ID, readers), /missing trie node/);
});

test("条件1 — 本物の幅（7,500万ブロック）でも上限の回数で見つかる", async () => {
  const from = IDENTITY_REGISTRY_FROM_BLOCK;
  const at = from + 10_233_273n;
  let reads = 0;
  const readers = mockReaders({
    latestBlock: from + 75_000_000n,
    lastIndexAt: (b) => ((reads += 1), b >= at ? 1n : 0n),
    logsAt: (b) => (b === at ? [sliceAt(b, 1n)] : []),
  });
  const result = await findFeedbackBlock(AGENT, CLIENT, 1n, CHAIN_ID, readers);
  assert.equal(result.kind, "found");
  assert.ok(reads <= 75, `reads ${reads}`);
});

test("条件4 — 返らない RPC は 12 秒で deadline", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const pending = findFeedbackBlock(AGENT, CLIENT, 1n, CHAIN_ID, {
      ...mockReaders({ latestBlock: 1n, lastIndexAt: () => 1n }),
      getBlockNumber: () => new Promise<bigint>(() => {}),
    });
    mock.timers.tick(FIND_FEEDBACK_LOG_DEADLINE_MS);
    assert.deepEqual(await pending, { kind: "deadline" });
  } finally {
    mock.timers.reset();
  }
});

test("条件2 — 最新のブロックの空返りは「読めない」（無いと言わない）", async () => {
  const at = IDENTITY_REGISTRY_FROM_BLOCK + 30n;
  const latest = at + 30n;
  const readers = mockReaders({
    latestBlock: latest,
    lastIndexAt: (b) => (b >= at ? 1n : 0n),
    emptyGetLastIndexAt: (b) => b === latest,
  });
  await assert.rejects(() => findFeedbackBlock(AGENT, CLIENT, 1n, CHAIN_ID, readers), /returned no data/);
});

test("同じブロックに別の client の同じ番号があっても、頼まれた client のログを返す", async () => {
  const at = IDENTITY_REGISTRY_FROM_BLOCK + 30n;
  const other = { ...sliceAt(at, 1n), clientAddress: CLIENT_B, value: 1n };
  const mine = { ...sliceAt(at, 1n), value: 9n };
  const lastIndexAt = (b: bigint) => (b >= at ? 1n : 0n);
  const base = { latestBlock: at + 30n, lastIndexAt };
  const found = await findFeedbackBlock(AGENT, CLIENT, 1n, CHAIN_ID, mockReaders({ ...base, logsAt: () => [other, mine] }));
  assert.equal(found.kind === "found" && found.log.value, 9n);
  await assert.rejects(
    () => findFeedbackBlock(AGENT, CLIENT, 1n, CHAIN_ID, mockReaders({ ...base, logsAt: () => [other] })),
    /has no log for an index/,
  );
});

test("条件2 — readFeedback が有ると答えた後に探索が「無い」と言っても 404 にしない", async () => {
  await assert.rejects(
    () =>
      runErc8004Check(
        { agentId: String(AGENT), client: CLIENT, feedbackIndex: "1" },
        {
          readers: mockReaders({ latestBlock: 1000n, lastIndexAt: () => 1n }),
          findFeedbackLog: async () => ({ kind: "not_found" }),
        },
      ),
    /the registry has this feedback/,
  );
});
