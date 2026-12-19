// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/protect-payer-resolve.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolvePayerForRow, buildBatchIndex, type ProtectRpc } from "@/lib/protect/payer-resolve";
import type { ProtectOutcomeRow } from "@/lib/protect/evidence";

const HASH = "0x" + "cc".repeat(32);
const TX = "0x" + "dd".repeat(32);

function sampleRow(overrides: Partial<ProtectOutcomeRow> = {}): ProtectOutcomeRow {
  return {
    idempotencyKey: HASH,
    paymentInfoHash: HASH,
    itemIndex: 0,
    lane: "lite",
    amount: "1",
    verdict: "pass",
    reasonCodes: [],
    captureTxHash: null,
    voidTxHash: null,
    decidedAt: new Date().toISOString(),
    affiliated: false,
    origin: "x",
    receiver: "0x1111111111111111111111111111111111111111",
    chain: "eip155:8453",
    ...overrides,
  };
}

const emptyRpc: ProtectRpc = {
  async getTransactionReceipt() {
    return null;
  },
  async getLogs() {
    return [];
  },
};

test("tier2 falls back to batch row tx when item tx is null", async () => {
  const item = sampleRow({ captureTxHash: null });
  const batch = sampleRow({ itemIndex: null, captureTxHash: TX });
  const seen: string[] = [];
  const rpc: ProtectRpc = {
    async getTransactionReceipt(h) {
      seen.push(h);
      return { logs: [] };
    },
    async getLogs() {
      return [];
    },
  };
  const r = await resolvePayerForRow(item, buildBatchIndex([batch, item]), rpc, "eip155:8453", new Set(), 0n);
  assert.equal(r.resolution, "unresolved");
  assert.ok(seen.includes(TX as `0x${string}`));
});

test("getLogs receives paymentInfoHash topic filter", async () => {
  const row = sampleRow({ captureTxHash: null, itemIndex: null });
  let topics: [`0x${string}`, `0x${string}`] | undefined;
  const rpc: ProtectRpc = {
    async getTransactionReceipt() {
      return null;
    },
    async getLogs(args) {
      topics = args.topics;
      return [];
    },
  };
  await resolvePayerForRow(row, buildBatchIndex([row]), rpc, "eip155:8453", new Set(), 1_000_000n);
  assert.equal(topics?.[1], HASH.toLowerCase());
});