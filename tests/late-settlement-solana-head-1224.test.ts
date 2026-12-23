// 2026-12-24: Solana の遅延回収 — 先端 slot の getBlockTime が -32004 でも古い slot で窓判定できること、
// 1 回の実行で先端時刻だけ使い回すこと（genesis は呼び出しごと）、429 は「着金なし」にしないこと。
// web3.js v3 の SolanaError は context.__code に JSON-RPC の番号が入り、本番 NODE_ENV では message が縮む。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { Connection } from "@solana/web3.js";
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
const TSX = join(process.cwd(), "node_modules/.bin/tsx");

/** web3.js v3 の SolanaError に近い形（試験用の直接呼び出し）。 */
function errSolanaRpc(code: number, serverMessage: string): Error {
  const e = new Error(serverMessage) as Error & {
    context: { __code: number; __serverMessage: string };
  };
  e.name = "SolanaError";
  e.context = { __code: code, __serverMessage: serverMessage };
  return e;
}

const err32004 = () => errSolanaRpc(-32004, "Block not available for slot");

function paidTx() {
  return {
    blockTime: Math.floor(AT / 1000) + 2,
    transaction: { message: { instructions: [] as readonly unknown[] } },
    meta: {
      err: null,
      fee: 5000,
      innerInstructions: [],
      logMessages: [],
      preBalances: [],
      postBalances: [],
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

type BlockPlan = Record<number, number | "rpc32004">;

function jsonRpcReply(req: { id: unknown; method: string; params?: unknown[] }, plan: BlockPlan, tipSlot: number) {
  if (req.method === "getGenesisHash") return { result: GENESIS };
  if (req.method === "getSlot") return { result: tipSlot };
  if (req.method === "getBlockTime") {
    const slot = Number(req.params?.[0]);
    const p = plan[slot];
    if (p === "rpc32004") {
      return { error: { code: -32004, message: "Block not available for slot" } };
    }
    if (typeof p === "number") return { result: p };
    return { result: null };
  }
  if (req.method === "getSignaturesForAddress") {
    return {
      result: [{ signature: SIG_IN, slot: tipSlot - 1, err: null, memo: null, blockTime: Math.floor(AT / 1000) + 2, confirmationStatus: "finalized" }],
    };
  }
  if (req.method === "getTransaction") {
    const sig = String(req.params?.[0] ?? "");
    if (sig !== SIG_IN) return { result: null };
    const tx = paidTx();
    return {
      result: {
        slot: tipSlot - 1,
        blockTime: tx.blockTime,
        version: 0,
        meta: tx.meta,
        transaction: {
          signatures: [SIG_IN],
          message: { accountKeys: [], instructions: [], recentBlockhash: PAY_TO },
        },
      },
    };
  }
  return { error: { code: -32601, message: `unexpected ${req.method}` } };
}

/** 127.0.0.1 の偽 JSON-RPC。Connection は本物。 */
async function withSolanaFakeRpc<T>(
  plan: BlockPlan,
  tipSlot: number,
  fn: (rpcUrl: string) => Promise<T>,
  onRequest?: (method: string, params: unknown[]) => void,
): Promise<T> {
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = JSON.parse(body) as { id: unknown; method: string; params?: unknown[] };
      onRequest?.(parsed.method, parsed.params ?? []);
      const part = jsonRpcReply(parsed, plan, tipSlot);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, ...part }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const rpcUrl = `http://127.0.0.1:${port}`;
  try {
    return await fn(rpcUrl);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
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
  const rate = errSolanaRpc(8100002, "HTTP error (429): Too Many Requests");
  await assert.rejects(
    () =>
      solanaLateReadHeadTimeSeconds(
        async () => 1,
        async () => {
          throw rate;
        },
      ),
    (e: unknown) => (e as Error).message.includes("429"),
  );
});

test("solanaLateReadHeadTimeSeconds: real Connection tip -32004 → older slot time", async () => {
  const tip = 485_016_243;
  await withSolanaFakeRpc({ [tip]: "rpc32004", [tip - 1]: HEAD_OK }, tip, async (rpcUrl) => {
    const conn = new Connection(rpcUrl, { disableRetryOnRateLimit: true });
    const t = await solanaLateReadHeadTimeSeconds(
      () => conn.getSlot("finalized"),
      (slot) => conn.getBlockTime(slot),
    );
    assert.equal(t, HEAD_OK);
  });
});

test("solanaLateReadHeadTimeSeconds: real Connection 429 is not turned into null", async () => {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = JSON.parse(body) as { id: unknown };
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: parsed.id, error: { code: 429, message: "Too Many Requests" } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  try {
    const conn = new Connection(`http://127.0.0.1:${port}`, { disableRetryOnRateLimit: true });
    await assert.rejects(
      () =>
        solanaLateReadHeadTimeSeconds(
          () => conn.getSlot("finalized"),
          (slot) => conn.getBlockTime(slot),
        ),
      (e: unknown) => {
        const ctx = (e as { context?: { __code?: number } }).context;
        return ctx?.__code === 8100002 || (e as Error).message.includes("429");
      },
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});

function envWithoutDatabase(): NodeJS.ProcessEnv {
  const { DATABASE_URL: _omit, ...rest } = process.env;
  return { ...rest, NODE_ENV: "production" };
}

function runProductionHeadChild(port: string): Promise<number | null> {
  const childScript = join(process.cwd(), "tests/helpers/solana-late-head-production-child.mts");
  return new Promise((resolve, reject) => {
    const p = spawn(TSX, [childScript], {
      env: {
        ...envWithoutDatabase(),
        SOLANA_LATE_HEAD_TEST_PORT: port,
        SOLANA_LATE_HEAD_TEST_OK: String(HEAD_OK),
      },
      stdio: "ignore",
    });
    const killTimer = setTimeout(() => p.kill("SIGTERM"), 60_000);
    p.on("error", (e) => {
      clearTimeout(killTimer);
      reject(e);
    });
    p.on("exit", (status) => {
      clearTimeout(killTimer);
      resolve(status);
    });
  });
}

test("solanaLateReadHeadTimeSeconds: NODE_ENV=production + real Connection walks past -32004", async () => {
  const tip = 300_001;
  await withSolanaFakeRpc({ [tip]: "rpc32004", [tip - 1]: HEAD_OK }, tip, async (rpcUrl) => {
    const port = rpcUrl.split(":").pop()!;
    const status = await runProductionHeadChild(port);
    assert.equal(status, 0, `child exit ${status}`);
  });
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
  await withSolanaFakeRpc({ 1: HEAD_OK }, 1, async (rpcUrl) => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      const req = JSON.parse(String(init?.body)) as { method: string; id: unknown };
      if (req.method === "getBlockTime") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: 429, message: "Too Many Requests" } }), {
          status: 429,
          headers: { "content-type": "application/json" },
        });
      }
      return realFetch(url as string, init);
    }) as typeof fetch;
    try {
      const conn = new Connection(rpcUrl, { disableRetryOnRateLimit: true });
      const rpc = createSolanaLateReadRpcFromConnection(conn as Parameters<typeof createSolanaLateReadRpcFromConnection>[0]);
      await assert.rejects(makeSolanaTransferReader(rpc)(query), (e: unknown) => {
        const ctx = (e as { context?: { __code?: number } }).context;
        return ctx?.__code === 8100002 || /429/.test((e as Error).message);
      });
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

test("Solana reader cache: head time is fetched once per run for two groups; genesis on every call", async () => {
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
  assert.equal(genesisCalls, 2);
  assert.equal(headCalls, 1);
});

test("Solana reader: a second call on another cluster skips signatures after null", async () => {
  let genesisCalls = 0;
  let sigCalls = 0;
  const WRONG_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1Yc1Bf5T4DLo6iF5VfLB8Zj";
  const secs = Math.floor(AT / 1000);
  const rpc: SolanaLateReadRpc = {
    getGenesisHash: async () => {
      genesisCalls++;
      return genesisCalls === 1 ? GENESIS : WRONG_GENESIS;
    },
    getHeadTime: async () => secs + 10_000,
    getSignaturesForAddress: async () => {
      sigCalls++;
      return [{ signature: SIG_IN, blockTime: secs + 2, err: null }];
    },
    getParsedTransaction: async () => paidTx(),
  };
  const cache = createSolanaLateReadCache();
  const read = makeSolanaTransferReader(rpc, cache);
  assert.equal((await read(query))?.length, 1);
  assert.equal(await read(query), null);
  assert.equal(genesisCalls, 2);
  assert.equal(sigCalls, 1);
});

test("Solana reader: a slow head slot read past the deadline throws and does not cache head or signatures", async () => {
  const tip = 200;
  const delayMs = 200;
  const { conn, blockTimeSlots } = connWithBlockTime({ [tip]: "32004", [tip - 1]: HEAD_OK }, tip);
  const baseGetBlockTime = conn.getBlockTime.bind(conn);
  conn.getBlockTime = async (slot: number | bigint) => {
    const s = Number(slot);
    if (s === tip - 1) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
    return baseGetBlockTime(slot);
  };
  const rpc = createSolanaLateReadRpcFromConnection(conn);
  const cache = createSolanaLateReadCache();
  const read = makeSolanaTransferReader(rpc, cache);
  await assert.rejects(read({ ...query, timeoutMs: 50 }), /ran past its time limit/);
  assert.equal(cache.headSeconds, undefined);
  assert.equal(cache.signatures.size, 0);
  assert.deepEqual(blockTimeSlots, [tip, tip - 1], "does not walk further slots after the deadline");
});

test("Solana reader: head one second before the window end, or within the last millisecond, is null", async () => {
  const toSecs = Math.ceil(TO.getTime() / 1000);
  assert.equal(await makeSolanaTransferReader(fakeRpcHead(toSecs - 1))(query), null);
  const toWithMs = new Date(TO.getTime() + 500);
  const headAtWholeSecond = Math.floor(TO.getTime() / 1000);
  assert.equal(await makeSolanaTransferReader(fakeRpcHead(headAtWholeSecond))({ ...query, to: toWithMs }), null);
});

function fakeRpcHead(headSeconds: number): SolanaLateReadRpc {
  return {
    getGenesisHash: async () => GENESIS,
    getHeadTime: async () => headSeconds,
    getSignaturesForAddress: async () => {
      throw new Error("signatures must not be read when head lags the window");
    },
    getParsedTransaction: async () => null,
  };
}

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