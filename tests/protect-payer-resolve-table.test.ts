// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-payer-resolve-table.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { encodeAbiParameters, encodeEventTopics } from "viem";
import { resolvePayerForRow, buildBatchIndex, type ProtectRpc } from "@/lib/protect/payer-resolve";
import { selectDeduplicatedRows, type ProtectOutcomeRow } from "@/lib/protect/evidence";
import { payerKeyFromAddress } from "@/lib/protect/payer-hash";
import { runProtectPayerResolveBatch } from "@/lib/protect/payer-worker";
import { __setDbForTests } from "@/lib/db/client";

const HASH = ("0x" + "cc".repeat(32)) as `0x${string}`;
const TX = ("0x" + "dd".repeat(32)) as `0x${string}`;
const PAYER = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const RECEIVER = "0x1111111111111111111111111111111111111111";
const TOKEN = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const SECRET = "s".repeat(32);

const PAYMENT_AUTHORIZED_ABI = [
  {
    type: "event",
    name: "PaymentAuthorized",
    inputs: [
      { name: "paymentInfoHash", type: "bytes32", indexed: true },
      {
        name: "paymentInfo",
        type: "tuple",
        indexed: false,
        components: [
          { name: "operator", type: "address" },
          { name: "payer", type: "address" },
          { name: "receiver", type: "address" },
          { name: "token", type: "address" },
          { name: "maxAmount", type: "uint120" },
          { name: "preApprovalExpiry", type: "uint48" },
          { name: "authorizationExpiry", type: "uint48" },
          { name: "refundExpiry", type: "uint48" },
          { name: "minFeeBps", type: "uint16" },
          { name: "maxFeeBps", type: "uint16" },
          { name: "feeReceiver", type: "address" },
          { name: "salt", type: "uint256" },
        ],
      },
      { name: "amount", type: "uint256", indexed: false },
      { name: "collector", type: "address", indexed: false },
    ],
  },
] as const;

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  __setDbForTests(null);
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function sampleRow(overrides: Partial<ProtectOutcomeRow> = {}): ProtectOutcomeRow {
  return {
    idempotencyKey: HASH,
    paymentInfoHash: HASH,
    itemIndex: 0,
    lane: "lite",
    amount: "1",
    verdict: "pass",
    reasonCodes: [],
    captureTxHash: TX,
    voidTxHash: null,
    decidedAt: new Date().toISOString(),
    affiliated: false,
    origin: "seller.example",
    receiver: RECEIVER,
    chain: "eip155:8453",
    ...overrides,
  };
}

function authorizedLog(payer: string) {
  const paymentInfo = {
    operator: RECEIVER as `0x${string}`,
    payer: payer as `0x${string}`,
    receiver: RECEIVER as `0x${string}`,
    token: TOKEN as `0x${string}`,
    maxAmount: 1n,
    preApprovalExpiry: 0,
    authorizationExpiry: 0,
    refundExpiry: 0,
    minFeeBps: 0,
    maxFeeBps: 0,
    feeReceiver: RECEIVER as `0x${string}`,
    salt: 1n,
  };
  const topics = encodeEventTopics({
    abi: PAYMENT_AUTHORIZED_ABI,
    eventName: "PaymentAuthorized",
    args: { paymentInfoHash: HASH },
  });
  const data = encodeAbiParameters(
    [
      PAYMENT_AUTHORIZED_ABI[0].inputs[1],
      { name: "amount", type: "uint256" },
      { name: "collector", type: "address" },
    ],
    [paymentInfo, 1n, RECEIVER],
  );
  return {
    topics: topics.filter((t): t is `0x${string}` => typeof t === "string"),
    data,
  };
}

function rpcWithPayer(payer: string): ProtectRpc {
  const log = authorizedLog(payer);
  return {
    async getTransactionReceipt() {
      return { logs: [log] };
    },
    async getLogs() {
      return [];
    },
  };
}

const TABLE: {
  name: string;
  row: Partial<ProtectOutcomeRow>;
  batch?: Partial<ProtectOutcomeRow>;
  rpc: "receipt" | "logs" | "empty";
  expectResolution: "tier1_tx" | "tier2_batch_tx" | "tier3_logs" | "unresolved";
}[] = [
  { name: "tier1 succeeds from the item capture tx", row: { captureTxHash: TX, itemIndex: 0 }, rpc: "receipt", expectResolution: "tier1_tx" },
  { name: "tier1 stays unresolved when the item tx is missing and later tiers are empty", row: { captureTxHash: null, itemIndex: 0 }, rpc: "empty", expectResolution: "unresolved" },
  {
    name: "tier2 succeeds from the batch capture tx when the item tx is null",
    row: { captureTxHash: null, voidTxHash: null, itemIndex: 0 },
    batch: { itemIndex: null, captureTxHash: TX, voidTxHash: null },
    rpc: "receipt",
    expectResolution: "tier2_batch_tx",
  },
  {
    name: "tier3 succeeds from a single escrow log when item and batch tx are null",
    row: { captureTxHash: null, voidTxHash: null, itemIndex: 0 },
    batch: { itemIndex: null, captureTxHash: null, voidTxHash: null },
    rpc: "logs",
    expectResolution: "tier3_logs",
  },
];

function rpcFor(kind: "receipt" | "logs" | "empty"): ProtectRpc {
  if (kind === "receipt") return rpcWithPayer(PAYER);
  if (kind === "logs") {
    const log = authorizedLog(PAYER);
    return {
      async getTransactionReceipt() {
        return null;
      },
      async getLogs() {
        return [log];
      },
    };
  }
  return {
    async getTransactionReceipt() {
      return null;
    },
    async getLogs() {
      return [];
    },
  };
}

for (const row of TABLE) {
  test(`payer resolve table: ${row.name}`, async () => {
    setEnv("VET402_PAYER_HASH_SECRET", SECRET);
    const item = sampleRow(row.row);
    const rows = row.batch ? [item, sampleRow(row.batch)] : [item];
    const result = await resolvePayerForRow(item, buildBatchIndex(rows), rpcFor(row.rpc), "eip155:8453", new Set(), 0n);
    assert.equal(result.resolution, row.expectResolution);
    if (row.expectResolution === "unresolved") {
      assert.equal(result.payerKey, null);
    } else {
      assert.equal(result.payerKey, payerKeyFromAddress("eip155:8453", PAYER));
      assert.notEqual(result.payerKey, PAYER);
      assert.equal(result.payerKey?.includes(PAYER.slice(2)), false);
    }
  });
}

test("internal payer_key is HMAC hex and never the raw address", () => {
  setEnv("VET402_PAYER_HASH_SECRET", SECRET);
  const key = payerKeyFromAddress("eip155:8453", PAYER);
  assert.ok(key);
  assert.match(key!, /^[0-9a-f]{64}$/);
  assert.equal(key!.includes(PAYER.slice(2).toLowerCase()), false);
  assert.notEqual(key, PAYER.toLowerCase());
});

test("item rows win and batch rows are not double counted", () => {
  const item = sampleRow({ itemIndex: 0, amount: "10" });
  const batch = sampleRow({ itemIndex: null, amount: "10" });
  const picked = selectDeduplicatedRows([batch, item]);
  assert.equal(picked.length, 1);
  assert.equal(picked[0]!.itemIndex, 0);
  const batchOnly = selectDeduplicatedRows([batch]);
  assert.equal(batchOnly.length, 1);
  assert.equal(batchOnly[0]!.itemIndex, null);
});

test("payer worker writes hashed payer_key and never the raw address", async () => {
  setEnv("VET402_PAYER_HASH_SECRET", SECRET);
  const writes: string[] = [];
  let calls = 0;
  __setDbForTests({
    execute: async (query: unknown) => {
      calls += 1;
      writes.push(JSON.stringify(query));
      if (calls === 1) {
        return [
          {
            id: "00000000-0000-4000-8000-000000000001",
            idempotency_key: HASH,
            payment_info_hash: HASH,
            item_index: 0,
            lane: "lite",
            amount: "1",
            verdict: "pass",
            reason_codes: [],
            capture_tx_hash: TX,
            void_tx_hash: null,
            decided_at: new Date().toISOString(),
            affiliated: false,
            origin: "seller.example",
            receiver: RECEIVER,
            chain: "eip155:8453",
          },
        ];
      }
      return [];
    },
  });
  const result = await runProtectPayerResolveBatch({
    rpc: rpcWithPayer(PAYER),
    latestBlock: 1n,
  });
  assert.equal(result.skipped, false);
  assert.equal(result.resolved, 1);
  const insert = writes.slice(1).join("\n");
  const expected = payerKeyFromAddress("eip155:8453", PAYER);
  assert.ok(expected);
  assert.equal(insert.includes(expected!), true);
  assert.equal(insert.toLowerCase().includes(PAYER.slice(2).toLowerCase()), false);
});
