// Base / Base Sepolia のブロック間隔 0.2 秒と、時間で見た幅が以前の 2 秒前提と同じであること。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CHAIN_PROFILES } from "../dist/chain-profile.js";
import {
  DEFAULT_CHAIN_LOOKBACK_BLOCKS,
  CHAIN_LOGS_SPAN,
  CHAIN_LOOKBACK_WALL_SECONDS,
  chainScanFromBlock,
  defaultChainLookbackBlocks,
  readTransferLogs,
} from "../dist/pay-or-refuse.js";
import { findSettlementTx } from "../dist/payment-guard.js";

const { base, "base-sepolia": sepolia, celo } = CHAIN_PROFILES;

test("Base と Base Sepolia の blockSeconds は 0.2・logBlocks は 90_000", () => {
  for (const profile of [base, sepolia]) {
    assert.equal(profile.blockSeconds, 0.2);
    assert.equal(profile.logBlocks, 90_000);
  }
});

test("支払い証拠の既定遡りと getLogs の幅は、2 秒時代と同じ壁時計の長さ", () => {
  const lookbackSeconds = Number(defaultChainLookbackBlocks(base.blockSeconds)) * base.blockSeconds;
  assert.equal(lookbackSeconds, CHAIN_LOOKBACK_WALL_SECONDS);
  assert.equal(Number(CHAIN_LOGS_SPAN), 2_000);
  assert.equal(Number(DEFAULT_CHAIN_LOOKBACK_BLOCKS), 100_000);
  const oldLookbackAt2s = 10_000 * 2;
  assert.equal(lookbackSeconds, oldLookbackAt2s);
  const oldLogCapSeconds = 9_000 * 2;
  assert.equal(base.logBlocks * base.blockSeconds, oldLogCapSeconds);
  assert.equal(defaultChainLookbackBlocks(2), 10_000n);
  assert.equal(defaultChainLookbackBlocks(celo.blockSeconds) * BigInt(celo.blockSeconds), 20_000n);
});

test("0.2 秒の模擬鎖では 2000 を超える getLogs を拒み、割って読めば 16000 秒前の決済が見つかる", async () => {
  const head = 200_000n;
  const ageBlocks = 80_000n;
  const paidAt = head - ageBlocks;
  const calls = [];
  const client = {
    async getBlockNumber() { return head; },
    async getLogs(q) {
      const width = q.toBlock - q.fromBlock + 1n;
      calls.push(width);
      if (width > 2_000n) throw new Error("block range exceeds 2000");
      if (q.fromBlock <= paidAt && paidAt <= q.toBlock) {
        return [{ transactionHash: "0x" + "ab".repeat(32), topics: q.topics }];
      }
      return [];
    },
  };
  const topics = ["0xevent", "0xpayer", "0xnonce"];
  const seen = await findSettlementTx(
    client,
    CHAIN_PROFILES.base,
    {
      address: "0x0000000000000000000000000000000000000001",
      topics,
      nonceMatches: (log) =>
        Array.isArray(log.topics)
        && topics.every((t, i) => String(log.topics[i]).toLowerCase() === t.toLowerCase()),
    },
    Number(head) * 0.2,
    Number(paidAt) * 0.2,
  );
  assert.equal(seen.kind, "used");
  assert.ok(calls.length >= 1);
  assert.ok(calls.every((width) => width <= 2_000n));
});

test("getLogs の拒否は未使用にならず、送金しない", async () => {
  let broadcasts = 0;
  const client = {
    async getBlockNumber() { return 90_000n; },
    async getLogs() { throw new Error("block range exceeds 2000"); },
  };
  const seen = await findSettlementTx(
    client,
    CHAIN_PROFILES.base,
    { address: "0x0000000000000000000000000000000000000001", topics: [], nonceMatches: () => true },
    18_000,
    null,
  );
  assert.equal(seen.kind, "unavailable");
  if (seen.kind === "unused") broadcasts += 1;
  assert.equal(broadcasts, 0);
});

test("時刻が無い既定遡りは 50 回、30 秒前は 1 回、失敗チャンクは証拠なし", async () => {
  const head = 20_000_000n;
  const full = chainScanFromBlock({
    head, chainFromBlock: null, blockSeconds: 0.2, nowSec: 1_000_000, notBeforeSec: null,
  });
  assert.equal(full, head + 1n - 100_000n);
  const recent = chainScanFromBlock({
    head, chainFromBlock: null, blockSeconds: 0.2, nowSec: 1_000_000, notBeforeSec: 1_000_000 - 30,
  });
  const recentSpan = head - recent + 1n;
  assert.ok(recentSpan <= 2_000n);
  let n = 0;
  const failed = await readTransferLogs(async () => {
    n += 1;
    if (n === 1) throw new Error("timeout");
    return [];
  }, head - 99_999n, head);
  assert.deepEqual(failed, { ok: false, reason: "chain_evidence_unavailable" });
  assert.equal(n, 1);
});

test("readChainReceipts は請求時刻を null に固定しない", () => {
  const src = readFileSync(new URL("../src/pay-or-refuse.ts", import.meta.url), "utf8");
  const at = src.indexOf("const scanStart = chainScanFromBlock");
  const block = src.slice(at, src.indexOf("});", at));
  assert.match(block, /notBeforeSec,/);
  assert.doesNotMatch(block, /notBeforeSec:\s*null/);
});

test("50_000 秒前の請求は、2 秒間隔では既定の 10_000 より広い 25_050 block を読む", () => {
  const head = 20_000_000n;
  const nowSec = 1_000_000;
  const start = chainScanFromBlock({
    head,
    chainFromBlock: null,
    blockSeconds: 2,
    nowSec,
    notBeforeSec: nowSec - 50_000,
  });
  assert.equal(start, head + 1n - 25_050n);
  assert.equal(defaultChainLookbackBlocks(2), 10_000n);
});

test("ミリ秒の notBeforeSec は無いものとして既定幅で読む", () => {
  const head = 20_000_000n;
  const nowSec = 1_735_689_600;
  const start = chainScanFromBlock({
    head,
    chainFromBlock: null,
    blockSeconds: 0.2,
    nowSec,
    notBeforeSec: 1_735_689_600_000,
  });
  assert.equal(start, head + 1n - defaultChainLookbackBlocks(0.2));
});

test("30 秒前の請求は 650 block（100 秒の余裕つき）より前を読まない", () => {
  const head = 20_000_000n;
  const nowSec = 1_000_000;
  const start = chainScanFromBlock({
    head,
    chainFromBlock: null,
    blockSeconds: 0.2,
    nowSec,
    notBeforeSec: nowSec - 30,
  });
  assert.equal(start, head + 1n - 650n);
});

test("予算を超えた getLogs は未使用にならない", async () => {
  let calls = 0;
  const seen = await findSettlementTx(
    {
      async getBlockNumber() { return 90_000n; },
      async getLogs() {
        calls += 1;
        return [{ transactionHash: "0x" + "ab".repeat(32) }];
      },
    },
    CHAIN_PROFILES.base,
    { address: "0x0000000000000000000000000000000000000001", topics: [], nonceMatches: () => true },
    18_000,
    null,
    { budgetMs: 0 },
  );
  assert.equal(seen.kind, "unavailable");
  assert.equal(calls, 0);
});

test("進行中の getLogs が予算を超えても未使用にしない", async () => {
  const seen = await findSettlementTx(
    {
      async getBlockNumber() { return 90_000n; },
      getLogs() {
        return new Promise((resolve) => {
          setTimeout(() => resolve([{ transactionHash: "0x" + "ab".repeat(32) }]), 200);
        });
      },
    },
    CHAIN_PROFILES.base,
    { address: "0x0000000000000000000000000000000000000001", topics: [], nonceMatches: () => true },
    18_000,
    null,
    { budgetMs: 30 },
  );
  assert.equal(seen.kind, "unavailable");
  assert.equal(seen.reason, "logs_timeout");
});

test("進行中の getLogs が予算超過後に拒否しても未処理拒否が残らない", async () => {
  const strayRejections = [];
  const onUnhandled = (reason) => strayRejections.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const seen = await findSettlementTx(
      {
        async getBlockNumber() { return 90_000n; },
        getLogs() {
          return new Promise((_, reject) => {
            setTimeout(() => reject(new Error("rpc down")), 200);
          });
        },
      },
      CHAIN_PROFILES.base,
      { address: "0x0000000000000000000000000000000000000001", topics: [], nonceMatches: () => true },
      18_000,
      null,
      { budgetMs: 30 },
    );
    assert.equal(seen.kind, "unavailable");
    assert.equal(seen.reason, "logs_timeout");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(strayRejections.length, 0);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("形式の違う取引番号を新しいチャンクが返しても、64 桁の古いログを採る", async () => {
  const head = 20_000n;
  const realHash = "0x" + "aa".repeat(32);
  const bogusHash = "0xbbb";
  const realBlock = 10_000n;
  const topics = ["0xused", "0xpayer", "0xnonce"];
  const client = {
    async getBlockNumber() { return head; },
    async getLogs(q) {
      if (q.fromBlock <= realBlock && realBlock <= q.toBlock) {
        return [{ transactionHash: realHash, topics }];
      }
      return [{ transactionHash: bogusHash, topics }];
    },
  };
  const seen = await findSettlementTx(
    client,
    CHAIN_PROFILES.base,
    {
      address: "0x0000000000000000000000000000000000000001",
      topics,
      nonceMatches: (log) =>
        /^0x[0-9a-fA-F]{64}$/.test(log.transactionHash)
        && Array.isArray(log.topics)
        && topics.every((t, i) => String(log.topics[i]).toLowerCase() === t.toLowerCase()),
    },
    0,
    null,
  );
  assert.equal(seen.kind, "used");
  assert.equal(seen.txHash, realHash);
});