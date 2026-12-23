// ============================================================
// Solana 索引: getParsedTransaction が null／meta 無しのとき、カーソルを越えず次回に読む。
// 十分古い unreadable は log を残して 1 件だけ進め、受取先が永久に止まらない。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SOLANA_CHECKPOINT_SCOPE_PREFIX,
  SOLANA_UNPARSED_TX_MAX_AGE_MS,
  SOLANA_UNPARSED_TX_MAX_SLOT_LAG,
  isSolanaUnparsedTxStale,
  parseSolanaCursor,
  runSolanaIndex,
  type SolanaCheckpoint,
  type SolanaIndexDeps,
  type SolanaRpc,
  type SolanaSignatureInfo,
} from "@/lib/settlements/index-solana";

const MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const FRESH_BLOCK = 1_700_000_000;
const STALE_BLOCK = FRESH_BLOCK - Math.floor(SOLANA_UNPARSED_TX_MAX_AGE_MS / 1000) - 60;

function sig(n: number, slot = 5000 + n): SolanaSignatureInfo {
  return { signature: `sig${String(n).padStart(4, "0")}`, slot, err: null, blockTime: FRESH_BLOCK };
}

function memoryStore(payees: string[]) {
  const checkpoints = new Map<string, SolanaCheckpoint>();
  const persisted: string[] = [];
  const deps = (rpc: SolanaRpc): SolanaIndexDeps => ({
    rpc,
    signatureAddressFor: (p) => p,
    async listPayees() {
      return payees.map((payTo) => ({ payTo, checkpointUpdatedAt: null }));
    },
    async getCheckpoint(scope) {
      return checkpoints.get(scope) ?? null;
    },
    async setCheckpoint(scope, cp) {
      checkpoints.set(scope, cp);
    },
    async persist(input) {
      persisted.push(input.signature);
      return "inserted";
    },
  });
  return { deps, checkpoints, persisted };
}

/** unparsed 集合の署名だけ null（または meta 無し）を返す偽 RPC。 */
function rpcWithUnreadable(
  list: SolanaSignatureInfo[],
  unreadable: Set<string>,
  mode: "null" | "no_meta" = "null",
): SolanaRpc {
  const payee = "P";
  return {
    async getSignaturesForAddress(_address, opts) {
      let rows = [...list];
      if (opts.before) {
        const i = rows.findIndex((s) => s.signature === opts.before);
        rows = i >= 0 ? rows.slice(i + 1) : [];
      }
      if (opts.until) {
        const i = rows.findIndex((s) => s.signature === opts.until);
        if (i >= 0) rows = rows.slice(0, i);
      }
      return rows.slice(0, opts.limit);
    },
    async getParsedTransaction(signature) {
      if (unreadable.has(signature)) {
        if (mode === "null") return null;
        const s = list.find((x) => x.signature === signature)!;
        return { blockTime: s.blockTime ?? FRESH_BLOCK, meta: null };
      }
      return {
        blockTime: FRESH_BLOCK,
        meta: {
          preTokenBalances: [{ accountIndex: 1, mint: MINT, owner: payee, uiTokenAmount: { amount: "0" } }],
          postTokenBalances: [{ accountIndex: 1, mint: MINT, owner: payee, uiTokenAmount: { amount: "3" } }],
        },
      };
    },
  };
}

test("isSolanaUnparsedTxStale: blockTime・署名 blockTime・slot 遅れの順で古さを見る", () => {
  const now = FRESH_BLOCK * 1000 + 1000;
  const fresh = sig(1);
  assert.equal(isSolanaUnparsedTxStale(fresh, null, now, 10_000n), false);
  assert.equal(isSolanaUnparsedTxStale(fresh, { blockTime: STALE_BLOCK }, now, null), true);
  assert.equal(
    isSolanaUnparsedTxStale({ ...fresh, blockTime: STALE_BLOCK }, null, now, null),
    true,
    "署名一覧の blockTime",
  );
  const head = 5000n + 300_000n;
  assert.equal(
    isSolanaUnparsedTxStale({ signature: "x", slot: Number(head - SOLANA_UNPARSED_TX_MAX_SLOT_LAG - 1n), err: null }, null, now, head),
    true,
    "slot だけでも古ければ stale",
  );
});

test("null を 1 件挟む: カーソルは越えず、次の回で記帳される", async () => {
  const list = Array.from({ length: 8 }, (_, i) => sig(8 - i));
  const stuck = list[3].signature;
  const unreadable = new Set([stuck]);
  const store = memoryStore(["P"]);
  const nowMs = () => FRESH_BLOCK * 1000 + 500;

  const r1 = await runSolanaIndex(store.deps(rpcWithUnreadable(list, unreadable)), { now: nowMs });
  assert.equal(r1.errors, 1);
  assert.equal(r1.partialPayees, 1);
  assert.equal(store.persisted.length, 3, "unreadable より新しい 3 件だけ");
  assert.equal(store.persisted.includes(stuck), false);
  const cp1 = parseSolanaCursor(store.checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}P`)!.lastSignature);
  assert.equal(cp1.window?.resume, list[2].signature, "resume は unreadable の手前まで処理した署名");

  unreadable.clear();
  const r2 = await runSolanaIndex(store.deps(rpcWithUnreadable(list, unreadable)), { now: nowMs });
  assert.equal(r2.errors, 0);
  assert.deepEqual(new Set(store.persisted), new Set(list.map((s) => s.signature)));
});

test("meta 無しも unreadable として同じく止める", async () => {
  const list = [sig(2), sig(1)];
  const unreadable = new Set([list[1].signature]);
  const store = memoryStore(["P"]);
  await runSolanaIndex(store.deps(rpcWithUnreadable(list, unreadable, "no_meta")));
  assert.deepEqual(store.persisted, [list[0].signature]);
});

test("十分古い unreadable は 1 件だけ進み log に残る", async () => {
  const list = [sig(2, 9000), sig(1, 8000)];
  list[1] = { ...list[1], blockTime: STALE_BLOCK };
  const unreadable = new Set([list[1].signature]);
  const store = memoryStore(["P"]);
  const logs: string[] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => logs.push(args.map(String).join(" "));
  try {
    const s = await runSolanaIndex(store.deps(rpcWithUnreadable(list, unreadable)), {
      now: () => FRESH_BLOCK * 1000 + 500,
    });
    assert.equal(s.errors, 1);
    assert.equal(store.persisted.length, 1, "読めなかった古い取引は記帳しない");
    assert.equal(store.persisted[0], list[0].signature);
    const done = parseSolanaCursor(store.checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}P`)!.lastSignature);
    assert.equal(done.floor, list[0].signature, "stale unreadable の手前まで進んで窓が閉じる");
    assert.ok(logs.some((l) => l.includes("unparsed_stale")), logs.join(" | "));
  } finally {
    console.error = orig;
  }
});