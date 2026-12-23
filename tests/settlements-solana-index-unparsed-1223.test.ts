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
  const checkpoints = new Map<string, SolanaCheckpoint & { updatedAt: number }>();
  const persisted: string[] = [];
  let clock = 0;
  const deps = (rpc: SolanaRpc): SolanaIndexDeps => ({
    rpc,
    signatureAddressFor: (p) => p,
    async listPayees() {
      return payees.map((payTo) => {
        const c = checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}${payTo}`);
        return { payTo, checkpointUpdatedAt: c ? new Date(c.updatedAt) : null };
      });
    },
    async getCheckpoint(scope) {
      const c = checkpoints.get(scope);
      return c ? { lastSlot: c.lastSlot, lastSignature: c.lastSignature } : null;
    },
    async setCheckpoint(scope, cp) {
      const prev = checkpoints.get(scope);
      checkpoints.set(scope, {
        lastSlot: prev && prev.lastSlot > cp.lastSlot ? prev.lastSlot : cp.lastSlot,
        lastSignature: cp.lastSignature ?? prev?.lastSignature ?? null,
        updatedAt: ++clock,
      });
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
  assert.equal(r1.budgetExhausted, false, "未読は時計切れではない");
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
  const stuck = list[1].signature;
  const unreadable = new Set([stuck]);
  const store = memoryStore(["P"]);
  const nowMs = () => FRESH_BLOCK * 1000 + 500;
  await runSolanaIndex(store.deps(rpcWithUnreadable(list, unreadable, "no_meta")), { now: nowMs });
  assert.deepEqual(store.persisted, [list[0].signature]);
  const cp = parseSolanaCursor(store.checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}P`)!.lastSignature);
  assert.equal(cp.window?.resume, list[0].signature, "resume は meta 無しの手前");

  unreadable.clear();
  await runSolanaIndex(store.deps(rpcWithUnreadable(list, unreadable, "no_meta")), { now: nowMs });
  assert.deepEqual(new Set(store.persisted), new Set(list.map((s) => s.signature)));
});

test("十分古い unreadable は 1 件だけ進み log に残る", async () => {
  const older = sig(3, 7000);
  const stuck = { ...sig(1, 8000), blockTime: STALE_BLOCK };
  const list = [sig(2, 9000), stuck, older];
  const unreadable = new Set([stuck.signature]);
  const store = memoryStore(["P"]);
  const logs: string[] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => logs.push(args.map(String).join(" "));
  try {
    const s = await runSolanaIndex(store.deps(rpcWithUnreadable(list, unreadable)), {
      now: () => FRESH_BLOCK * 1000 + 500,
    });
    assert.equal(s.errors, 1);
    assert.equal(store.persisted.length, 2, "stale の前後の読める入金は記帳");
    assert.deepEqual(new Set(store.persisted), new Set([list[0].signature, older.signature]));
    const done = parseSolanaCursor(store.checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}P`)!.lastSignature);
    assert.equal(done.floor, list[0].signature, "窓が閉じて床は最新の記帳済み");
    assert.ok(logs.some((l) => l.includes("unparsed_stale")), logs.join(" | "));
  } finally {
    console.error = orig;
  }
});

test("先頭1件が未読で resume が無いとき、床だけ保存して署名を越えない", async () => {
  const only = [sig(1)];
  const unreadable = new Set([only[0].signature]);
  const store = memoryStore(["P"]);
  await runSolanaIndex(store.deps(rpcWithUnreadable(only, unreadable)), { now: () => FRESH_BLOCK * 1000 + 500 });
  assert.equal(store.persisted.length, 0);
  const raw = store.checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}P`)!.lastSignature;
  assert.equal(raw, null, "床も resume も無いときは null のまま触る（updated_at だけ進む）");
  assert.ok(store.checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}P`)!.updatedAt > 0);
});

function rpcTwoPayees(
  payeeA: string,
  payeeB: string,
  listA: SolanaSignatureInfo[],
  listB: SolanaSignatureInfo[],
  opts: { unreadableA?: Set<string>; throwA?: Set<string> },
): SolanaRpc {
  const lists = new Map([
    [payeeA, listA],
    [payeeB, listB],
  ]);
  return {
    async getSignaturesForAddress(address, optsSig) {
      let rows = [...(lists.get(address) ?? [])];
      if (optsSig.before) {
        const i = rows.findIndex((s) => s.signature === optsSig.before);
        rows = i >= 0 ? rows.slice(i + 1) : [];
      }
      if (optsSig.until) {
        const i = rows.findIndex((s) => s.signature === optsSig.until);
        if (i >= 0) rows = rows.slice(0, i);
      }
      return rows.slice(0, optsSig.limit);
    },
    async getParsedTransaction(signature) {
      const payee = [...lists.entries()].find(([, l]) => l.some((s) => s.signature === signature))?.[0] ?? payeeB;
      if (opts.throwA?.has(signature)) throw new Error(`rpc down ${signature}`);
      if (opts.unreadableA?.has(signature)) return null;
      return {
        blockTime: FRESH_BLOCK,
        meta: {
          preTokenBalances: [{ accountIndex: 1, mint: MINT, owner: payee, uiTokenAmount: { amount: "0" } }],
          postTokenBalances: [{ accountIndex: 1, mint: MINT, owner: payee, uiTokenAmount: { amount: "5" } }],
        },
      };
    },
  };
}

test("未読の受取先 A があっても B は同じ回で記帳される（null）", async () => {
  const payeeA = "A";
  const payeeB = "B";
  const listA = [sig(1, 100)];
  const listB = [sig(1, 200)];
  listA[0] = { ...listA[0], signature: "A-stuck" };
  listB[0] = { ...listB[0], signature: "B-ok" };
  const store = memoryStore([payeeA, payeeB]);
  const r = await runSolanaIndex(
    store.deps(rpcTwoPayees(payeeA, payeeB, listA, listB, { unreadableA: new Set(["A-stuck"]) })),
    { now: () => FRESH_BLOCK * 1000 + 500 },
  );
  assert.equal(r.budgetExhausted, false);
  assert.deepEqual(store.persisted, ["B-ok"]);
});

test("未読の受取先 A が毎回例外でも B は 10 回連続で新着を記帳する", async () => {
  const payeeA = "A";
  const payeeB = "B";
  const store = memoryStore([payeeA, payeeB]);
  const bSigs: string[] = [];
  for (let run = 0; run < 10; run++) {
    const listA = [{ signature: "A-stuck", slot: 50, err: null, blockTime: FRESH_BLOCK }];
    bSigs.push(`B-${run}`);
    const listB = [{ signature: bSigs[run], slot: 100 + run, err: null, blockTime: FRESH_BLOCK }];
    await runSolanaIndex(
      store.deps(rpcTwoPayees(payeeA, payeeB, listA, listB, { throwA: new Set(["A-stuck"]) })),
      { now: () => FRESH_BLOCK * 1000 + 500 + run },
    );
  }
  assert.deepEqual(store.persisted, bSigs);
});

for (const [name, nullPayeeFirst] of [
  ["先に走った受取先の slot が閾値より新しければ、後の受取先の blockTime 無し null は stale になる", false],
  ["blockTime 無し null の受取先が先に走る時は、後の受取先の slot を使わず待つ", true],
] as const) test(name, async () => {
  const payeeA = "A";
  const payeeB = "B";
  const highSlot = 900_000;
  const lowSlot = Number(900_000n - SOLANA_UNPARSED_TX_MAX_SLOT_LAG - 5n);
  const listB = [{ signature: "B-high", slot: highSlot, err: null, blockTime: FRESH_BLOCK }];
  const listA = [{ signature: "A-null", slot: lowSlot, err: null, blockTime: null }];
  const store = memoryStore([payeeA, payeeB]);
  store.checkpoints.set(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}${payeeB}`, {
    lastSlot: 0n,
    lastSignature: null,
    updatedAt: 1,
  });
  store.checkpoints.set(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}${payeeA}`, {
    lastSlot: 0n,
    lastSignature: null,
    updatedAt: nullPayeeFirst ? 0 : 100,
  });
  const rpc = rpcTwoPayees(payeeA, payeeB, listA, listB, { unreadableA: new Set(["A-null"]) });
  const logs: string[] = [];
  const orig = console.error;
  console.error = (...args: unknown[]) => logs.push(args.map(String).join(" "));
  try {
    await runSolanaIndex(store.deps(rpc), { now: () => FRESH_BLOCK * 1000 + 500 });
    assert.deepEqual(store.persisted, ["B-high"]);
    assert.equal(logs.some((l) => l.includes("unparsed_stale")), !nullPayeeFirst, logs.join(" | "));
    const cursorA = store.checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}${payeeA}`)?.lastSignature ?? null;
    assert.equal(cursorA, nullPayeeFirst ? null : "A-null");
  } finally {
    console.error = orig;
  }
});

test("RPC 例外は古い署名でも越えず stale にならない", async () => {
  const oldSig = { signature: "old-throw", slot: 1, err: null, blockTime: STALE_BLOCK };
  const fresh = sig(2, 9000);
  const store = memoryStore(["P"]);
  const rpc: SolanaRpc = {
    async getSignaturesForAddress(_a, opts) {
      const list = [fresh, oldSig];
      let rows = [...list];
      if (opts.before) {
        const i = rows.findIndex((s) => s.signature === opts.before);
        rows = i >= 0 ? rows.slice(i + 1) : [];
      }
      return rows.slice(0, opts.limit);
    },
    async getParsedTransaction(signature) {
      if (signature === oldSig.signature) throw new Error("503");
      return {
        blockTime: FRESH_BLOCK,
        meta: {
          preTokenBalances: [{ accountIndex: 1, mint: MINT, owner: "P", uiTokenAmount: { amount: "0" } }],
          postTokenBalances: [{ accountIndex: 1, mint: MINT, owner: "P", uiTokenAmount: { amount: "1" } }],
        },
      };
    },
  };
  await runSolanaIndex(store.deps(rpc), { now: () => FRESH_BLOCK * 1000 + 500 });
  assert.deepEqual(store.persisted, [fresh.signature]);
  const cp = parseSolanaCursor(store.checkpoints.get(`${SOLANA_CHECKPOINT_SCOPE_PREFIX}P`)!.lastSignature);
  assert.equal(cp.window?.resume, fresh.signature);
});
