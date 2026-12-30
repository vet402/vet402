// 最初の読み手が「レシートは無い」と答えた時の、2 番目の読み手。外の RPC は呼ばない（読み手は全部偽物、fetch も偽物）。
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { pad } from "viem";
import { probeRollupPaymentTx } from "@/lib/erc8004-check/rollup-probe";
import { runCheckPaymentProof } from "@/lib/payment-proof/handle";
import { secondReceiptReaderFor } from "@/lib/payment-proof/second-reader";
import type { PaymentProofReaders } from "@/lib/payment-proof/chain";
import { CELO_USDC } from "@/lib/observatory/x402-payer";

const TX = `0x${"ab".repeat(32)}`;
const BLOCK_HASH = `0x${"cd".repeat(32)}`;
const OTHER_HASH = `0x${"ef".repeat(32)}`;
const PAYER = "0x1111111111111111111111111111111111111111";
const PAYEE = "0x2222222222222222222222222222222222222222";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const topic = (a: string) => pad(a as `0x${string}`, { size: 32 });

const receipt = {
  status: "success",
  blockNumber: 123n,
  blockHash: BLOCK_HASH,
  transactionHash: TX,
  logs: [{ address: CELO_USDC, topics: [TRANSFER, topic(PAYER), topic(PAYEE)], data: `0x${(10_000n).toString(16).padStart(64, "0")}` }],
};

type Answer = "missing" | "error" | Record<string, unknown>;

function client(answer: Answer, o: { chainId?: number | "error"; blockHash?: string | "error"; transactions?: string[] } = {}) {
  const calls: string[] = [];
  return {
    calls,
    getChainId: async () => {
      calls.push("chainId");
      if (o.chainId === "error") throw new Error("503");
      return o.chainId ?? 42220;
    },
    getBlockNumber: async () => 500n,
    getBlock: async () => {
      calls.push("block");
      if (o.blockHash === "error") throw new Error("no block");
      return { number: 123n, hash: o.blockHash ?? BLOCK_HASH, timestamp: 1_700_000_000n, transactions: o.transactions ?? [TX] };
    },
    getTransactionReceipt: async () => {
      calls.push("receipt");
      if (answer === "missing") throw Object.assign(new Error("missing"), { name: "TransactionReceiptNotFoundError" });
      if (answer === "error") throw new Error("timeout");
      return answer;
    },
  };
}

type Fake = ReturnType<typeof client>;
const readersOf = (first: Fake, second: Fake | null) => ({ evm: () => first, evmAgain: () => second }) as unknown as PaymentProofReaders;
const ask = (first: Fake, second: Fake | null) =>
  runCheckPaymentProof({ network: "eip155:42220", transaction: TX }, { readers: readersOf(first, second) });

test("最初が無い・2 番目に有る・ブロックが一致する → confirmed", async () => {
  const proof = await ask(client("missing"), client(receipt));
  assert.equal(proof.status, "confirmed");
  assert.equal(proof.found, true);
  assert.equal(proof.block, "123");
  assert.equal(proof.to, PAYEE);
  assert.equal(proof.amount, "10000");
});

test("両方が無い → not_found", async () => {
  const proof = await ask(client("missing"), client("missing"));
  assert.equal(proof.status, "not_found");
  assert.equal(proof.found, false);
});

test("2 番目の答えを使えない時は not_found と言わず、読めないと答える", async () => {
  const cases: [string, Fake, Fake][] = [
    ["2 番目がエラー", client("missing"), client("error")],
    ["2 番目の chain id が読めない", client("missing"), client("missing", { chainId: "error" })],
    ["2 番目が別の網（レシート無し）", client("missing"), client("missing", { chainId: 1 })],
    ["2 番目が別の網（レシート有り）", client("missing"), client(receipt, { chainId: 1 })],
    ["2 番目が別の取引を返した", client("missing"), client({ ...receipt, transactionHash: OTHER_HASH })],
    ["ブロックが食い違う", client("missing", { blockHash: OTHER_HASH }), client(receipt)],
    ["ブロックの取引の一覧にこの取引が無い", client("missing", { transactions: [OTHER_HASH] }), client(receipt)],
    ["一覧に無い取引を失敗と返した", client("missing", { transactions: [OTHER_HASH] }), client({ ...receipt, status: "reverted" })],
    ["最初の読み手がそのブロックを持たない", client("missing", { blockHash: "error" }), client(receipt)],
  ];
  for (const [name, first, second] of cases) {
    await assert.rejects(ask(first, second), /payment_proof_unavailable/, name);
  }
});

test("最初が答えた時・最初がエラーの時は 2 番目に聞かない（読みは chain id とレシートの 2 回）", async () => {
  const first = client(receipt);
  const second = client(receipt);
  assert.equal((await ask(first, second)).status, "confirmed");
  assert.deepEqual(first.calls.sort(), ["chainId", "receipt"]);
  assert.deepEqual(second.calls, []);

  await assert.rejects(ask(client("error"), second), /payment_proof_unavailable/);
  assert.deepEqual(second.calls, []);
});

test("失敗した取引は 2 番目のレシートでも failed", async () => {
  assert.equal((await ask(client("missing"), client({ ...receipt, status: "reverted" }))).status, "failed");
});

test("2 番目の読み手は Celo と Arc だけに有る。本番の配線で Celo の 2 番目に聞く", async () => {
  for (const id of [8453, 42161, 43114, 56, 4663]) assert.equal(secondReceiptReaderFor(id), null, String(id));
  const arc = (secondReceiptReaderFor(5042) as unknown as { transport: { url: string; timeout: number } }).transport;
  assert.equal(arc.url, "https://rpc.mainnet.arc.io");
  assert.equal(arc.timeout, 2500);

  const prev = process.env.CELO_RPC_URL;
  process.env.CELO_RPC_URL = "https://first.example";
  const asked: string[] = [];
  const m = mock.method(globalThis, "fetch", async (input: unknown, init: { body: string }) => {
    const host = new URL(input instanceof Request ? input.url : String(input)).host;
    const { id, method } = JSON.parse(init.body);
    asked.push(`${host} ${method}`);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: method === "eth_chainId" ? "0xa4ec" : null }), {
      headers: { "content-type": "application/json" },
    });
  });
  try {
    const proof = await runCheckPaymentProof({ network: "eip155:42220", transaction: TX });
    assert.equal(proof.status, "not_found");
    assert.deepEqual([...new Set(asked)].sort(), [
      "celo-rpc.publicnode.com eth_chainId",
      "celo-rpc.publicnode.com eth_getTransactionReceipt",
      "first.example eth_chainId",
      "first.example eth_getTransactionReceipt",
    ]);
  } finally {
    m.mock.restore();
    if (prev === undefined) delete process.env.CELO_RPC_URL;
    else process.env.CELO_RPC_URL = prev;
  }
});

test("ERC-8004 の網をまたぐ照合: 読めない網が 1 つでもあれば unavailable、全部が無い時だけ not_found", async () => {
  const keys = ["OBSERVATORY_CELO_L1_ENABLED", "CELO_RPC_URL"] as const;
  const prev = keys.map((k) => process.env[k]);
  process.env.OBSERVATORY_CELO_L1_ENABLED = "true";
  process.env.CELO_RPC_URL = "http://localhost";
  const probe = (celo: Answer) =>
    probeRollupPaymentTx(TX, null, undefined, {
      evm: (chain: { chainId: number }) => client(chain.chainId === 42220 ? celo : "missing", { chainId: chain.chainId }),
    } as unknown as PaymentProofReaders, { lookupPurchaseNetwork: async () => null });
  try {
    assert.equal((await probe("error")).kind, "unavailable");
    assert.equal((await probe("missing")).kind, "not_found");
    assert.equal((await probe(receipt)).kind, "found");

    // 台帳が名指す網（Tempo）を読めず、ほかの網は全部「無い」。
    const pinned = await probeRollupPaymentTx(TX, null, undefined, {
      evm: (chain: { chainId: number }) => client("missing", { chainId: chain.chainId }),
      tempo: () => client("error", { chainId: 4217 }),
    } as unknown as PaymentProofReaders, { feedbackUri: "https://vet402.com/x.json", lookupPurchaseNetwork: async () => "eip155:4217" });
    assert.equal(pinned.kind, "unavailable");
  } finally {
    keys.forEach((k, i) => (prev[i] === undefined ? delete process.env[k] : (process.env[k] = prev[i])));
  }
});
