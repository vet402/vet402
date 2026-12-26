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
import {
  isReviewedTx,
  loadPayerReconcileReviewedTxs,
  REVIEWED_LIST_UNREADABLE,
} from "@/lib/settlements/payer-reconcile-explained";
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

test("Stellar 大小は openUnrecordedKey で同一視", () => {
  assert.equal(
    openUnrecordedKey(STELLAR, PAYER, TX_REVIEWED),
    openUnrecordedKey(STELLAR, PAYER, TX_REVIEWED.toUpperCase()),
  );
});

test("説明済みの大小は openUnrecordedKey と同じ", () => {
  const upper = TX_REVIEWED.toUpperCase();
  const reviewed = loadPayerReconcileReviewedTxs(
    reviewedEnv([
      { network: STELLAR, tx: TX_REVIEWED, reason: "case", reviewedAt: "2026-12-01T00:00:00.000Z" },
    ]),
  );
  const folded =
    openUnrecordedKey(STELLAR, PAYER, TX_REVIEWED) === openUnrecordedKey(STELLAR, PAYER, upper);
  assert.equal(isReviewedTx(reviewed, STELLAR, upper), folded);
});

test("説明済み Solana は trim して鍵にする", () => {
  const sig = "5Kd3NBUJKP4kD87vTss9HDqH8kBWcNnpr6nYgKxFG7wz".padEnd(87, "x");
  const reviewed = loadPayerReconcileReviewedTxs(
    reviewedEnv([
      {
        network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
        tx: `${sig}\n`,
        reason: "trim",
        reviewedAt: "2026-12-01T00:00:00.000Z",
      },
    ]),
  );
  assert.equal(
    isReviewedTx(reviewed, "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", sig),
    true,
  );
});

test("DB 無しで loadHistory 既定 → history_unreadable・ok:false", async () => {
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () => payerOutgoingOk([]),
    ownWallets: emptyOwn,
  });
  assert.equal(result.historyLoadFailed, true);
  assert.equal(result.historyLoadReason, "history_unreadable");
  assert.equal(result.ok, false);
  assert.equal(result.totalUnrecorded, 0);
  const blob = JSON.stringify(result);
  assert.ok(!blob.includes("postgres"));
  assert.ok(!blob.includes("SQL"));
});

test("履歴読みの理由に例外文を出さない", async () => {
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadHistory: async () => ({ ok: false, reason: "history_unreadable" }),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () => payerOutgoingOk([stellarTransfer(TX_OPEN)]),
    ownWallets: emptyOwn,
  });
  assert.equal(result.historyLoadReason, "history_unreadable");
  assert.ok(!JSON.stringify(result).includes("Error"));
});

test("matrix: 窓の中・購入台帳にある → 数えない", async () => {
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadHistory: async () => ({ ok: true, items: [] }),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set([TX_OPEN]),
    readOutgoing: async () => payerOutgoingOk([stellarTransfer(TX_OPEN)]),
    ownWallets: emptyOwn,
  });
  const c = result.chains[0];
  assert.equal(c && c.status === "ok" && c.unrecorded, 0);
  assert.equal(result.totalUnrecorded, 0);
  assert.equal(result.ok, true);
});

test("matrix: 窓の中・外の台帳にある → matchedExternal、未記録にしない", async () => {
  const loadExternalLedger: LoadExternalLedger = async () => ({
    ok: true,
    ledger: "vet402_delivery_remeasure",
    txHashes: new Set([TX_OPEN]),
    days: [],
    missingDays: [],
  });
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadExternalLedger,
    loadHistory: async () => ({ ok: true, items: [] }),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () => payerOutgoingOk([stellarTransfer(TX_OPEN)]),
    ownWallets: emptyOwn,
  });
  const c = result.chains[0];
  assert.equal(c && c.status === "ok" && c.matchedExternal, 1);
  assert.equal(result.totalUnrecorded, 0);
});

test("matrix: 窓の外・外の台帳にある → run 経由で数えない", async () => {
  const loadExternalLedger: LoadExternalLedger = async () => ({
    ok: true,
    ledger: "vet402_delivery_remeasure",
    txHashes: new Set([TX_OPEN]),
    days: [],
    missingDays: [],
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
  assert.equal(result.totalUnrecorded, 0);
  assert.equal(result.ok, true);
});

test("matrix: 窓の中・外の台帳が読めない → unavailable、未記録を成功の 0 にしない", async () => {
  const loadExternalLedger: LoadExternalLedger = async () => ({
    ok: false,
    ledger: "vet402_delivery_remeasure",
    detail: "unavailable",
  });
  const saved: Date[] = [];
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadExternalLedger,
    loadHistory: async () => ({ ok: true, items: [] }),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () => payerOutgoingOk([stellarTransfer(TX_OPEN)]),
    saveWindowEnd: async (_n, _p, end) => {
      saved.push(end);
    },
    ownWallets: emptyOwn,
  });
  const c = result.chains[0];
  assert.equal(c && c.status, "unavailable");
  assert.equal(result.ok, false);
  assert.equal(saved.length, 0);
});

test("環境変数が無い日は reviewed_list_unreadable にしない", async () => {
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadReviewed: () => {
      const env = { ...process.env };
      delete env.PAYER_RECONCILE_REVIEWED_TXS;
      return loadPayerReconcileReviewedTxs(env);
    },
    loadHistory: async () => ({ ok: true, items: [] }),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set([TX_OPEN]),
    readOutgoing: async () => payerOutgoingOk([stellarTransfer(TX_OPEN)]),
    ownWallets: emptyOwn,
  });
  assert.equal(result.reviewedListUnreadable, undefined);
  assert.equal(result.totalUnrecorded, 0);
  assert.equal(result.ok, true);
});

test("説明済みの tx と理由は、未記録と混ざった警告文にも出ない", async () => {
  const alerts: string[] = [];
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadHistory: async () => ({ ok: true, items: [] }),
    loadReviewed: () =>
      loadPayerReconcileReviewedTxs(
        reviewedEnv([
          { network: STELLAR, tx: TX_REVIEWED, reason: "ops", reviewedAt: "2026-12-01T00:00:00.000Z" },
        ]),
      ),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () => payerOutgoingOk([stellarTransfer(TX_REVIEWED), stellarTransfer(TX_OPEN)]),
    onUnrecorded: (d) => alerts.push(d),
    ownWallets: emptyOwn,
  });
  const blob = JSON.stringify(result) + alerts.join("\n");
  assert.ok(!blob.includes(TX_REVIEWED));
  assert.ok(!blob.includes("ops"));
  assert.equal(result.totalUnrecorded, 1);
});

test("同じ未記録鍵は早い firstSeenAt を残す", async () => {
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadHistory: history([
      {
        network: STELLAR,
        payer: PAYER,
        tx: TX_OPEN,
        firstSeenAt: "2026-11-18T10:00:00.000Z",
        windowFrom: "2026-11-18T00:00:00.000Z",
        windowTo: "2026-11-20T00:00:00.000Z",
      },
    ]),
    loadNetworks: async () => [{ network: STELLAR, payer: PAYER }],
    loadTxHashes: async () => new Set(),
    readOutgoing: async () => payerOutgoingOk([stellarTransfer(TX_OPEN)]),
    ownWallets: emptyOwn,
  });
  assert.equal(result.openUnrecorded[0]?.firstSeenAt, "2026-11-18T10:00:00.000Z");
});

test("残りがあっても印は進む", async () => {
  const saved: string[] = [];
  const result = await runPayerReconcile({
    persistRun: noopPersist,
    deadlineAt: FAR,
    loadHistory: async () => ({ ok: true, items: [] }),
    loadNetworks: async () => [{ network: EVM, payer: EVM_PAYER }],
    loadTxHashes: async () => new Set(),
    loadWindowFrom: async (_n, _p, from) => from,
    readOutgoing: async () =>
      payerOutgoingOk([
        {
          txHash: TX_OPEN_EVM,
          from: EVM_PAYER,
          to: "0xdest",
          value: "1",
          blockTime: "2026-11-25T12:00:00.000Z",
        },
      ]),
    saveWindowEnd: async (_n, _p, end) => {
      saved.push(end.toISOString());
    },
    ownWallets: emptyOwn,
  });
  assert.equal(result.ok, false);
  assert.equal(result.totalUnrecorded, 1);
  assert.equal(saved.length, 1);
});