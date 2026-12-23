// 2026-12-24: Solana の遅延回収 — 先端 slot の getBlockTime が -32004 でも古い slot で窓判定できること、
// 1 回の実行で genesis と先端時刻を使い回すこと、429 は「着金なし」にしないこと。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SOLANA_LATE_HEAD_TIME_MAX_SLOT_STEPS,
  createSolanaLateReadCache,
  createSolanaLateReadRpcFromConnection,
  makeSolanaTransferReader,
  solanaLateReadHeadTimeSeconds,
  type SolanaLateReadRpc,
} from "@/lib/settlements/recover-late";
import { solanaUsdcTokenAccount } from "@/lib/settlements/index-solana";
import { SOLANA_USDC_MINT } from "@/lib/observatory/sol402-payer";

const SOLANA = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const PAYER = "7Vz5aYk4F3bC9dE2fG6hJ8kL1mN3pQ5rS7tU9vW2xY4z";
const PAY_TO = "4Nq8bYc2DdE3fF5gG7hH9jJ1kK3lL5mM7nN9oO2pP4qQ";
const AT = Date.parse("2026-09-22T00:00:07Z");
const FROM = new Date(AT - 2 * 60_000);
const TO = new Date(AT + 30 * 60_000);
const SIG_IN = "5KtPn1LGuxhFqnXG3cJaqbSMVsHzNjqBW7wZ2x8kE3u9eQ1x4vYdL7mRcT2sA6bH9pF3gJ5kN8qW1rV4tY7uZ3mD";
const HEAD_OK = Math.floor(TO.getTime() / 1000) + 600;

const err32004 = () => Object.assign(new Error("Block not available for slot"), { code: -32004 });

function paidTx() {
  return {
    blockTime: Math.floor(AT / 1000) + 2,
    transaction: { message: { instructions: [] as readonly unknown[] } },
    meta: {
      err: null,
      preTokenBalances: [
        { accountIndex: 1, mint: SOLANA_USDC_MINT, owner: PAYER, uiTokenAmount: { amount: "500000" } },
        { accountIndex: 2, mint: SOLANA_USDC_MINT, owner: PAY_TO, uiTokenAmount: { amount: "0" } },
      ],
      postTokenBalances: [
        { accountIndex: 1, mint: SOLANA_USDC_MINT, owner: PAYER, uiTokenAmount: { amount: "400000" } },
        { accountIndex: 2, mint: SOLANA_USDC_MINT, owner: PAY_TO, uiTokenAmount: { amount: "100000" } },
      ],
    },
    memos: ["memo"],
  };
}

function connWithBlockTime(plan: Record<number, number | "missing" | "32004">, tipSlot = 485_016_243) {
  const slotCalls: string[] = [];
  const blockTimeSlots: number[] = [];
  const conn = {
    getGenesisHash: async () => GENESIS,
    getSlot: async (commitment?: string) => {
      slotCalls.push(commitment ?? "");
      return tipSlot;
    },
    getBlockTime: async (slot: number | bigint) => {
      const s = Number(slot);
      blockTimeSlots.push(s);
      const p = plan[s];
      if (p === "32004") throw err32004();
      if (p === "missing") return null;
      if (typeof p === "number") return p;
      return null;
    },
    getSignaturesForAddress: async () => [{ signature: SIG_IN, blockTime: Math.floor(AT / 1000) + 2, err: null }],
    getParsedTransaction: async (signature: string) => (signature === SIG_IN ? paidTx() : null),
  } as Parameters<typeof createSolanaLateReadRpcFromConnection>[0];
  return { conn, slotCalls, blockTimeSlots };
}

const query = { network: SOLANA, payer: PAYER, payTo: PAY_TO, from: FROM, to: TO, timeoutMs: 10_000 };

test("solanaLateReadHeadTimeSeconds: tip -32004 but one slot older reads → usable head time", async () => {
  const tip = 100n;
  const times = await solanaLateReadHeadTimeSeconds(
    async () => Number(tip),
    async (slot) => {
      if (slot === 100) throw err32004();
      if (slot === 99) return HEAD_OK;
      return null;
    },
  );
  assert.equal(times, HEAD_OK);
});

test("solanaLateReadHeadTimeSeconds: every step missing up to the cap → null", async () => {
  let steps = 0;
  const t = await solanaLateReadHeadTimeSeconds(
    async () => 50,
    async () => {
      steps++;
      throw err32004();
    },
  );
  assert.equal(t, null);
  assert.equal(steps, SOLANA_LATE_HEAD_TIME_MAX_SLOT_STEPS + 1);
});

test("solanaLateReadHeadTimeSeconds: 429 is not turned into null", async () => {
  const rate = Object.assign(new Error("Too Many Requests"), { code: 429, status: 429 });
  await assert.rejects(
    () =>
      solanaLateReadHeadTimeSeconds(
        async () => 1,
        async () => {
          throw rate;
        },
      ),
    (e: unknown) => (e as Error).message.includes("Too Many Requests"),
  );
});

test("createSolanaLateReadRpcFromConnection: tip -32004 still reads transfers via an older head time", async () => {
  const tip = 485_016_243;
  const { conn, slotCalls, blockTimeSlots } = connWithBlockTime({ [tip]: "32004", [tip - 1]: HEAD_OK }, tip);
  const rpc = createSolanaLateReadRpcFromConnection(conn);
  const out = await makeSolanaTransferReader(rpc)(query);
  assert.equal(out?.length, 1);
  assert.equal(slotCalls[0], "finalized");
  assert.deepEqual(blockTimeSlots.slice(0, 2), [tip, tip - 1]);
});

test("createSolanaLateReadRpcFromConnection: all block times missing → null read, not an empty transfer list", async () => {
  const tip = 200;
  const plan: Record<number, "32004"> = {};
  for (let s = tip; s >= tip - SOLANA_LATE_HEAD_TIME_MAX_SLOT_STEPS - 1; s--) plan[s] = "32004";
  const { conn } = connWithBlockTime(plan, tip);
  const rpc = createSolanaLateReadRpcFromConnection(conn);
  assert.equal(await makeSolanaTransferReader(rpc)(query), null);
});

test("createSolanaLateReadRpcFromConnection: 429 on getBlockTime rejects the transfer read", async () => {
  const rate = Object.assign(new Error("HTTP 429"), { status: 429 });
  const conn = {
    getGenesisHash: async () => GENESIS,
    getSlot: async () => 1,
    getBlockTime: async () => {
      throw rate;
    },
    getSignaturesForAddress: async () => [],
    getParsedTransaction: async () => null,
  } as Parameters<typeof createSolanaLateReadRpcFromConnection>[0];
  const rpc = createSolanaLateReadRpcFromConnection(conn);
  await assert.rejects(makeSolanaTransferReader(rpc)(query), /429/);
});

test("Solana reader cache: genesis and head time are fetched once per run for two groups", async () => {
  let genesisCalls = 0;
  let headCalls = 0;
  const secs = Math.floor(AT / 1000);
  const rpc: SolanaLateReadRpc = {
    getGenesisHash: async () => {
      genesisCalls++;
      return GENESIS;
    },
    getHeadTime: async () => {
      headCalls++;
      return secs + 10_000;
    },
    getSignaturesForAddress: async (address) => {
      assert.equal(address, solanaUsdcTokenAccount(PAYER));
      return [{ signature: SIG_IN, blockTime: secs + 2, err: null }];
    },
    getParsedTransaction: async () => paidTx(),
  };
  const cache = createSolanaLateReadCache();
  const read = makeSolanaTransferReader(rpc, cache);
  // 同じ窓の 2 組（cron が 1 cache で回す形）
  assert.equal((await read(query))?.length, 1);
  assert.equal((await read(query))?.length, 1);
  assert.equal(genesisCalls, 1);
  assert.equal(headCalls, 1);
});

test("Solana reader cache: a wider window than the cached head re-fetches head time", async () => {
  let headCalls = 0;
  const secs = Math.floor(AT / 1000);
  const rpc: SolanaLateReadRpc = {
    getGenesisHash: async () => GENESIS,
    getHeadTime: async () => {
      headCalls++;
      return headCalls === 1 ? secs + 500 : secs + 20_000;
    },
    getSignaturesForAddress: async () => [{ signature: SIG_IN, blockTime: secs + 2, err: null }],
    getParsedTransaction: async () => paidTx(),
  };
  const cache = createSolanaLateReadCache();
  const read = makeSolanaTransferReader(rpc, cache);
  const narrowTo = new Date((secs + 400) * 1000);
  const wideTo = TO;
  assert.equal((await read({ ...query, to: narrowTo }))?.length, 1);
  assert.equal(headCalls, 1);
  assert.equal(cache.headSeconds, secs + 500);
  assert.equal((await read({ ...query, to: wideTo }))?.length, 1);
  assert.equal(headCalls, 2);
  assert.equal(cache.headSeconds, secs + 20_000);
});