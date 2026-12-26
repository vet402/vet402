// Run: env -u DATABASE_URL npx tsx --test --test-concurrency=2 tests/payer-reconcile-open.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  openUnrecordedKey,
  reconcilePayerTransfers,
  resolveOpenUnrecorded,
  runPayerReconcile,
  type LoadExternalLedger,
  type PayerReconcileHistoryLoad,
} from "@/lib/settlements/payer-reconcile";
import { loadPayerReconcileReviewedTxs, REVIEWED_LIST_UNREADABLE } from "@/lib/settlements/payer-reconcile-explained";
import { payerOutgoingOk } from "@/lib/settlements/payer-outgoing-readers";
import type { OwnWalletContext } from "@/lib/settlements/own-wallets";

const STELLAR = "stellar:pubnet";
const EVM = "eip155:8453";
const PAYER = "GPAYEREXAMPLE";
const EVM_PAYER = "0xabcdefabcdefabcdefabcdefabcdefabcdefabcd";
const TX_OPEN =
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const TX_OPEN_EVM =
  "0x00000000000000000000000000000000000000000000000000000000000000a1";
const TX_OPEN_EVM_ALT =
  "0x00000000000000000000000000000000000000000000000000000000000000A1";
const TX_REVIEWED =
  "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const noopPersist = async () => {};
const FAR = Date.now() + 25_000;
const emptyOwn: OwnWalletContext = { byNetwork: new Map() };

function reviewedEnv(json: unknown): NodeJS.ProcessEnv {
  return { ...process.env, PAYER_RECONCILE_REVIEWED_TXS: JSON.stringify(json) };
}

function stellarTransfer(tx: string) {
  return {
    txHash: tx,
    from: PAYER,
    to: "GDEST",
    value: "1",
    blockTime: "2026-11-25T12:00:00.000Z",
  };
}

function history(
  rows: {
    network: string;
    payer: string;
    tx: string;
    firstSeenAt: string;
    windowFrom: string;
    windowTo: string;
  }[],
): () => Promise<PayerReconcileHistoryLoad> {
  return async () => ({ ok: true, items: rows });
}

test("matrix: 窓の外・購入台帳にある → 数えない", async () => {
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadHistory: history([
      {
        network: STELLAR,
        payer: PAYER,
        tx: TX_OPEN,
        firstSeenAt: "2026-11-20T00:00:00.000Z",
        windowFrom: "2026-11-18T00:00:00.000Z",
        windowTo: "2026-11-20T00:00:00.000Z",
      },
    ]),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set([TX_OPEN]),
    readOutgoing: async () => payerOutgoingOk([]),
    ownWallets: emptyOwn,
  });
  assert.equal(result.totalUnrecorded, 0);
  assert.equal(result.openUnrecorded.length, 0);
});

test("matrix: 窓の外・どこにも無い → 残す", async () => {
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadHistory: history([
      {
        network: STELLAR,
        payer: PAYER,
        tx: TX_OPEN,
        firstSeenAt: "2026-11-20T00:00:00.000Z",
        windowFrom: "2026-11-18T00:00:00.000Z",
        windowTo: "2026-11-20T00:00:00.000Z",
      },
    ]),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () => payerOutgoingOk([]),
    ownWallets: emptyOwn,
  });
  assert.equal(result.totalUnrecorded, 1);
  assert.equal(result.openUnrecorded[0]?.tx, TX_OPEN);
  assert.equal(result.ok, false);
});

test("matrix: 窓の中・説明済み → explained・未記録に入れない", async () => {
  const reviewedAt = "2026-12-01T00:00:00.000Z";
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadHistory: async () => ({ ok: true, items: [] }),
    loadReviewed: () =>
      loadPayerReconcileReviewedTxs(
        reviewedEnv([{ network: STELLAR, tx: TX_REVIEWED, reason: "ops", reviewedAt }]),
      ),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () => payerOutgoingOk([stellarTransfer(TX_REVIEWED)]),
    ownWallets: emptyOwn,
  });
  const c = result.chains[0];
  assert.equal(c && c.status === "ok" && c.explained, 1);
  assert.equal(c && c.status === "ok" && c.unrecorded, 0);
  assert.equal(result.totalUnrecorded, 0);
  const blob = JSON.stringify(result);
  assert.ok(!blob.includes("ops"));
  assert.ok(!blob.includes(TX_REVIEWED));
});

test("matrix: 窓の外・説明済み → 数えない", async () => {
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadHistory: history([
      {
        network: STELLAR,
        payer: PAYER,
        tx: TX_REVIEWED,
        firstSeenAt: "2026-11-20T00:00:00.000Z",
        windowFrom: "2026-11-18T00:00:00.000Z",
        windowTo: "2026-11-20T00:00:00.000Z",
      },
    ]),
    loadReviewed: () =>
      loadPayerReconcileReviewedTxs(
        reviewedEnv([
          {
            network: STELLAR,
            tx: TX_REVIEWED,
            reason: "note",
            reviewedAt: "2026-12-01T00:00:00.000Z",
          },
        ]),
      ),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () => payerOutgoingOk([]),
    ownWallets: emptyOwn,
  });
  assert.equal(result.totalUnrecorded, 0);
});

test("matrix: 外の台帳が読めない・窓の外 → 残す", async () => {
  const loadExternalLedger: LoadExternalLedger = async () => ({
    ok: false,
    ledger: "vet402_delivery_remeasure",
    detail: "unavailable",
  });
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadExternalLedger,
    loadHistory: history([
      {
        network: STELLAR,
        payer: PAYER,
        tx: TX_OPEN,
        firstSeenAt: "2026-11-20T00:00:00.000Z",
        windowFrom: "2026-11-18T00:00:00.000Z",
        windowTo: "2026-11-20T00:00:00.000Z",
      },
    ]),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () => payerOutgoingOk([]),
    ownWallets: emptyOwn,
  });
  assert.equal(result.totalUnrecorded, 1);
});

test("matrix: 過去の回が読めない → ok:false・理由", async () => {
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadHistory: async () => ({ ok: false, reason: "history_read_failed" }),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () => payerOutgoingOk([stellarTransfer(TX_OPEN)]),
    ownWallets: emptyOwn,
  });
  assert.equal(result.ok, false);
  assert.equal(result.historyLoadFailed, true);
  assert.equal(result.totalUnrecorded, 1);
});

test("matrix: 払い手が今回の一覧に無い・窓の外 → 残す", async () => {
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadHistory: history([
      {
        network: STELLAR,
        payer: "GOTHERPAYER999",
        tx: TX_OPEN,
        firstSeenAt: "2026-11-20T00:00:00.000Z",
        windowFrom: "2026-11-18T00:00:00.000Z",
        windowTo: "2026-11-20T00:00:00.000Z",
      },
    ]),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () => payerOutgoingOk([]),
    ownWallets: emptyOwn,
  });
  assert.equal(result.totalUnrecorded, 1);
  assert.equal(result.openUnrecorded[0]?.payer, "GOTHERPAYER999");
});

test("matrix: 今回と過去で同じ tx を二重に数えない (EVM 大小)", async () => {
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadHistory: history([
      {
        network: EVM,
        payer: EVM_PAYER,
        tx: TX_OPEN_EVM,
        firstSeenAt: "2026-11-20T00:00:00.000Z",
        windowFrom: "2026-11-18T00:00:00.000Z",
        windowTo: "2026-11-20T00:00:00.000Z",
      },
    ]),
    loadNetworks: async () => [{ network: EVM, payer: EVM_PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () =>
      payerOutgoingOk([
        {
          txHash: TX_OPEN_EVM_ALT,
          from: EVM_PAYER,
          to: "0xdest",
          value: "1",
          blockTime: "2026-11-25T12:00:00.000Z",
        },
      ]),
    ownWallets: emptyOwn,
  });
  assert.equal(result.totalUnrecorded, 1);
});

test("reviewed 一覧が壊れている → unreadable・ok:false・正しい行は使う", async () => {
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadReviewed: () =>
      loadPayerReconcileReviewedTxs(
        reviewedEnv([
          { network: STELLAR, tx: TX_REVIEWED, reason: "ok", reviewedAt: "2026-12-01T00:00:00.000Z" },
          { network: STELLAR, tx: "short", reason: "bad", reviewedAt: "2026-12-01T00:00:00.000Z" },
        ]),
      ),
    loadHistory: async () => ({ ok: true, items: [] }),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () =>
      payerOutgoingOk([stellarTransfer(TX_REVIEWED), stellarTransfer(TX_OPEN)]),
    ownWallets: emptyOwn,
  });
  assert.equal(result.reviewedListReason, REVIEWED_LIST_UNREADABLE);
  assert.equal(result.ok, false);
  assert.equal(result.totalUnrecorded, 1);
  const c = result.chains[0];
  assert.equal(c && c.status === "ok" && c.explained, 1);
});

test("説明済みは宛先ではなく tx ハッシュで見る", () => {
  const reviewed = loadPayerReconcileReviewedTxs(
    reviewedEnv([
      {
        network: STELLAR,
        tx: TX_REVIEWED,
        reason: "only-tx",
        reviewedAt: "2026-12-01T00:00:00.000Z",
      },
    ]),
  );
  const r = reconcilePayerTransfers({
    network: STELLAR,
    payer: PAYER,
    transfers: [
      {
        txHash: TX_REVIEWED,
        from: PAYER,
        to: "GDIFFERENTDEST",
        value: "1",
        blockTime: "2026-11-25T12:00:00.000Z",
      },
    ],
    purchaseTxHashes: new Set(),
    reviewed,
    ownWallets: emptyOwn,
  });
  assert.equal(r.explained, 1);
  assert.equal(r.unrecorded, 0);
});

test("open carryover が警告に載る", async () => {
  const alerts: string[] = [];
  await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadHistory: history([
      {
        network: STELLAR,
        payer: PAYER,
        tx: TX_OPEN,
        firstSeenAt: "2026-11-20T00:00:00.000Z",
        windowFrom: "2026-11-18T00:00:00.000Z",
        windowTo: "2026-11-20T00:00:00.000Z",
      },
    ]),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () => payerOutgoingOk([]),
    onUnrecorded: (d) => alerts.push(d),
    ownWallets: emptyOwn,
  });
  assert.ok(alerts.some((a) => a.includes("open carryover")));
});

test("resolveOpenUnrecorded: 窓の中・外の台帳にある → 外す", async () => {
  const loadExternalLedger: LoadExternalLedger = async () => ({
    ok: true,
    ledger: "t",
    txHashes: new Set([TX_OPEN]),
    days: [],
    missingDays: [],
  });
  const open = await resolveOpenUnrecorded({
    at: "2026-12-01T00:00:00.000Z",
    chains: [],
    history: [
      {
        network: STELLAR,
        payer: PAYER,
        tx: TX_OPEN,
        firstSeenAt: "2026-11-20T00:00:00.000Z",
        windowFrom: "2026-11-18T00:00:00.000Z",
        windowTo: "2026-11-20T00:00:00.000Z",
      },
    ],
    reviewed: loadPayerReconcileReviewedTxs(process.env),
    loadTxHashes: async () => new Set(),
    txCache: new Map(),
    loadExternalLedger,
    deadlineAt: FAR,
  });
  assert.equal(open.length, 0);
});

test("openUnrecordedKey: Solana は大小を維持", () => {
  const sig = "5Kd3NBUJKP4kD87vTss9HDqH8kBWcNnpr6nYgKxFG7wz".padEnd(87, "x");
  const k1 = openUnrecordedKey("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "SoPayer", sig);
  const k2 = openUnrecordedKey("solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "SoPayer", sig.toLowerCase());
  assert.notEqual(k1, k2);
});