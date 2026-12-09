// ============================================================
// 2026-12-09: 刻印の登録が抜けた日を、次の実行の始めに Base から探して登録する（刻み直さない・チェーンを読むだけ）。
// 409 のときは今登録されている tx を読み、自分の tx と違えばそう出す。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { stringToHex } from "viem";

const SIGNER = "0xd9dEe7E9382a73b365845CC8A989DF26b2386354";
const OTHER = "0x" + "9".repeat(40);
const ROOT = (c: string) => c.repeat(64);
const H = (n: number) => "0x" + n.toString(16).padStart(64, "0");

type Tx = { hash: string; from: string; to: string; nonce: number; value: bigint; input: string; block: bigint; ok: boolean };

/** viem の public client と同じ形の作り物。nonce k の tx はブロック block に載る。 */
function fakeChain(txs: Tx[], head = 1000n) {
  const calls = { getTransactionCount: 0, getBlock: 0, sent: 0 };
  const client = {
    async getTransactionCount({ address, blockNumber }: { address: string; blockNumber?: bigint }) {
      calls.getTransactionCount++;
      const b = blockNumber ?? head;
      return txs.filter((t) => t.from.toLowerCase() === address.toLowerCase() && t.block <= b).length;
    },
    async getBlockNumber() {
      return head;
    },
    async getBlock({ blockNumber }: { blockNumber: bigint }) {
      calls.getBlock++;
      return { transactions: txs.filter((t) => t.block === blockNumber).map((t) => ({ ...t, blockNumber: t.block })) };
    },
    async getTransaction({ hash }: { hash: string }) {
      const t = txs.find((x) => x.hash === hash);
      return t ? { ...t, blockNumber: t.block } : null;
    },
    async getTransactionReceipt({ hash }: { hash: string }) {
      const t = txs.find((x) => x.hash === hash);
      return t ? { status: t.ok ? "success" : "reverted" } : null;
    },
    // 送る口は持たせない（呼ばれたら落ちる）
    async sendTransaction() {
      calls.sent++;
      throw new Error("must not send");
    },
  };
  return { client, calls };
}

const anchorTx = (nonce: number, day: string, root: string, block: bigint, extra: Partial<Tx> = {}): Tx => ({
  hash: H(nonce + 1),
  from: SIGNER,
  to: SIGNER,
  nonce,
  value: 0n,
  input: stringToHex(`vet402-anchor:v1:${day}:${root}:commitments:${"c".repeat(64)}`),
  block,
  ok: true,
  ...extra,
});

test("登録の抜けた日を nonce で見つける（最新の登録済み tx の次から・その日・その root の成功した刻印だけ）", async () => {
  const { findUnregisteredAnchors } = await import("../scripts/anchor-base.mjs");
  const txs = [
    anchorTx(0, "2026-12-07", ROOT("a"), 100n),
    anchorTx(1, "2026-12-08", ROOT("b"), 200n),
    anchorTx(2, "2026-12-09", ROOT("d"), 300n, { ok: false }), // 失敗した刻印は登録しない
    anchorTx(3, "2026-12-09", ROOT("e"), 400n), // 一覧と違う root は登録しない
    anchorTx(4, "2026-12-09", ROOT("c"), 500n),
  ];
  const { client, calls } = fakeChain(txs);
  const rows = [
    { day: "2026-12-07", rootHash: ROOT("a"), anchoredTx: H(1) },
    { day: "2026-12-08", rootHash: ROOT("b"), anchoredTx: null },
    { day: "2026-12-09", rootHash: ROOT("c"), anchoredTx: null },
    { day: "2026-12-10", rootHash: ROOT("f"), anchoredTx: null },
  ];
  const found = await findUnregisteredAnchors({ client, signer: SIGNER, rows });
  assert.deepEqual(found, [
    { day: "2026-12-08", txHash: H(2), nonce: 1 },
    { day: "2026-12-09", txHash: H(5), nonce: 4 },
  ]);
  assert.equal(calls.sent, 0, "署名・送信はしない");
});

test("最新の tx が登録済みなら何も探さない。他の財布の tx・自分宛てでない tx は数えない", async () => {
  const { findUnregisteredAnchors } = await import("../scripts/anchor-base.mjs");
  const all = [anchorTx(0, "2026-12-07", ROOT("a"), 100n), anchorTx(1, "2026-12-08", ROOT("b"), 200n)];
  const r1 = await findUnregisteredAnchors({
    client: fakeChain(all).client,
    signer: SIGNER,
    rows: [
      { day: "2026-12-08", rootHash: ROOT("b"), anchoredTx: H(2) },
      { day: "2026-12-09", rootHash: ROOT("c"), anchoredTx: null },
    ],
  });
  assert.deepEqual(r1, []);
  const notSelf = [anchorTx(0, "2026-12-07", ROOT("a"), 100n), anchorTx(1, "2026-12-08", ROOT("b"), 200n, { to: OTHER })];
  const r2 = await findUnregisteredAnchors({
    client: fakeChain(notSelf).client,
    signer: SIGNER,
    rows: [
      { day: "2026-12-07", rootHash: ROOT("a"), anchoredTx: H(1) },
      { day: "2026-12-08", rootHash: ROOT("b"), anchoredTx: null },
    ],
  });
  assert.deepEqual(r2, []);
  // 封印日がすべて登録済みなら RPC を読まない
  const { client, calls } = fakeChain(all);
  assert.deepEqual(await findUnregisteredAnchors({ client, signer: SIGNER, rows: [{ day: "2026-12-08", rootHash: ROOT("b"), anchoredTx: H(2) }] }), []);
  assert.equal(calls.getTransactionCount, 0);
});

type Res = { status: number; body?: unknown };
function routedFetch(post: Res[], anchorsBody: unknown | "fail") {
  const log: string[] = [];
  const impl = async (url: string, init?: { method?: string }) => {
    if (init?.method === "POST") {
      log.push("POST");
      const r = post.shift() ?? { status: 500 };
      return { ok: r.status >= 200 && r.status < 300, status: r.status, statusText: "", json: async () => r.body ?? {} };
    }
    log.push(`GET ${url.replace(/fresh=\d+/, "fresh=N")}`);
    if (anchorsBody === "fail") return { ok: false, status: 503, statusText: "", json: async () => ({}) };
    return { ok: true, status: 200, statusText: "", json: async () => anchorsBody };
  };
  return { impl, log };
}

async function captureLog(fn: () => Promise<unknown>): Promise<{ out: string[]; ret: unknown }> {
  const out: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => out.push(a.join(" "));
  try {
    const ret = await fn();
    return { out, ret };
  } finally {
    console.log = orig;
  }
}

const TX = "0x" + "a".repeat(64);
const opts = (impl: unknown) => ({ fetchImpl: impl, sleep: async () => {}, apiBase: "http://x", postSecret: "s" });

test("409: 登録済みの tx が自分の tx なら registered、違えば another tx と出す（どちらも登録済みとして扱う）", async () => {
  const { registerTxWithRetry } = await import("../scripts/anchor-base.mjs");
  const same = routedFetch([{ status: 409, body: { error: "anchor_tx_already_set" } }], { anchors: [{ day: "2026-12-10", anchoredTx: TX.toUpperCase().replace("0X", "0x") }] });
  const a = await captureLog(() => registerTxWithRetry("2026-12-10", TX, opts(same.impl)));
  assert.equal(a.ret, true);
  assert.match(a.out.join("\n"), new RegExp(`^registered 2026-12-10 → ${TX} \\(already registered`, "m"));
  assert.ok(same.log.some((l) => l.startsWith("GET http://x/api/v1/observatory/anchors?days=366&from=2026-12-10")));

  const other = "0x" + "b".repeat(64);
  const diff = routedFetch([{ status: 409, body: { error: "anchor_tx_already_set" } }], { anchors: [{ day: "2026-12-10", anchoredTx: other }] });
  const b = await captureLog(() => registerTxWithRetry("2026-12-10", TX, opts(diff.impl)));
  assert.equal(b.ret, true);
  assert.match(b.out.join("\n"), new RegExp(`^already registered 2026-12-10 → ${other} \\(another tx; this tx ${TX} is not the registered one`, "m"));
  assert.doesNotMatch(b.out.join("\n"), new RegExp(`^registered 2026-12-10 → ${TX}`, "m"));

  const unread = routedFetch([{ status: 409, body: { error: "anchor_tx_already_set" } }], "fail");
  const c = await captureLog(() => registerTxWithRetry("2026-12-10", TX, opts(unread.impl)));
  assert.equal(c.ret, true);
  assert.match(c.out.join("\n"), /^already registered 2026-12-10 → unknown tx/m);
});

// ------------------------------------------------------------
// 監査 2 回目（F3・F4・F8・SRE#3・2026-12-09）
// ------------------------------------------------------------

test("F4: receipt が reverted の刻印は、その日・その root でも登録に回さない（後に成功した刻印があればそれを返す）", async () => {
  const { findUnregisteredAnchors } = await import("../scripts/anchor-base.mjs");
  const rows = [
    { day: "2026-12-07", rootHash: ROOT("a"), anchoredTx: H(1) },
    { day: "2026-12-08", rootHash: ROOT("b"), anchoredTx: null },
  ];
  // 一覧と同じ root の刻印が reverted だけ → 何も返さない
  const onlyReverted = [anchorTx(0, "2026-12-07", ROOT("a"), 100n), anchorTx(1, "2026-12-08", ROOT("b"), 200n, { ok: false })];
  assert.deepEqual(await findUnregisteredAnchors({ client: fakeChain(onlyReverted).client, signer: SIGNER, rows }), []);
  // reverted の後に同じ日・同じ root の成功した刻印 → 成功した方
  const thenOk = [...onlyReverted, anchorTx(2, "2026-12-08", ROOT("b"), 300n)];
  assert.deepEqual(await findUnregisteredAnchors({ client: fakeChain(thenOk).client, signer: SIGNER, rows }), [{ day: "2026-12-08", txHash: H(3), nonce: 2 }]);
});

test("F8: 最後の登録から 17 本以上 tx が空いても、その間の未登録の刻印を見落とさない", async () => {
  const { findUnregisteredAnchors, recoverScanStart } = await import("../scripts/anchor-base.mjs");
  const txs: Tx[] = [anchorTx(0, "2026-11-01", ROOT("a"), 100n)];
  // nonce 1: 未登録の刻印（11-02）。その後に他の自分宛てでない tx が 20 本
  txs.push(anchorTx(1, "2026-11-02", ROOT("b"), 110n));
  for (let k = 2; k < 22; k++) txs.push(anchorTx(k, "2026-11-01", ROOT("a"), BigInt(110 + k * 10), { to: OTHER }));
  const rows = [
    { day: "2026-11-01", rootHash: ROOT("a"), anchoredTx: H(1) },
    { day: "2026-11-02", rootHash: ROOT("b"), anchoredTx: null },
  ];
  const { client } = fakeChain(txs);
  assert.deepEqual(await recoverScanStart({ client, signer: SIGNER, rows, nonceNow: 22 }), { fromNonce: 1, lo: 100n });
  assert.deepEqual(await findUnregisteredAnchors({ client, signer: SIGNER, rows }), [{ day: "2026-11-02", txHash: H(2), nonce: 1 }]);
});

test("F8: 古い日の刻印が未登録のまま新しい日が登録されても、起点は一番古い未登録の日より前の登録済みの日", async () => {
  const { findUnregisteredAnchors } = await import("../scripts/anchor-base.mjs");
  const txs = [
    anchorTx(0, "2026-11-01", ROOT("a"), 100n),
    anchorTx(1, "2026-11-02", ROOT("b"), 200n), // 未登録
    anchorTx(2, "2026-11-03", ROOT("c"), 300n), // 登録済み
  ];
  const rows = [
    { day: "2026-11-01", rootHash: ROOT("a"), anchoredTx: H(1) },
    { day: "2026-11-02", rootHash: ROOT("b"), anchoredTx: null },
    { day: "2026-11-03", rootHash: ROOT("c"), anchoredTx: H(3) },
  ];
  assert.deepEqual(await findUnregisteredAnchors({ client: fakeChain(txs).client, signer: SIGNER, rows }), [{ day: "2026-11-02", txHash: H(2), nonce: 1 }]);
});

test("F8: 起点から今までが上限を超えたら読まずに止める（呼び手は刻まずに exit 2）。起点が無ければ最新の 16 本", async () => {
  const { recoverScanStart } = await import("../scripts/anchor-base.mjs");
  const txs = [anchorTx(0, "2026-11-01", ROOT("a"), 100n)];
  const rows = [
    { day: "2026-11-01", rootHash: ROOT("a"), anchoredTx: H(1) },
    { day: "2026-11-02", rootHash: ROOT("b"), anchoredTx: null },
  ];
  await assert.rejects(recoverScanStart({ client: fakeChain(txs).client, signer: SIGNER, rows, nonceNow: 600, maxSinceRegistered: 512 }), /more than 512/);
  const noRef = [{ day: "2026-11-02", rootHash: ROOT("b"), anchoredTx: null }];
  assert.deepEqual(await recoverScanStart({ client: fakeChain(txs).client, signer: SIGNER, rows: noRef, nonceNow: 40 }), { fromNonce: 24, lo: 0n });
});

test("F3: 刻む計画は拾い直した日を外し、登録に失敗したら新しく刻まずに exit 4", async () => {
  const { planAnchorRun } = await import("../scripts/anchor-base.mjs");
  const rows = [
    { day: "2026-11-01", rootHash: ROOT("a"), anchoredTx: H(1) },
    { day: "2026-11-02", rootHash: ROOT("b"), anchoredTx: null },
    { day: "2026-11-03", rootHash: ROOT("c"), anchoredTx: null },
    { day: "2026-11-04", rootHash: ROOT("d"), anchoredTx: null },
  ];
  const days = (p: { kind: string; rows?: { day: string }[] }) => (p.kind === "anchor" ? p.rows!.map((r) => r.day) : p.kind);
  assert.deepEqual(days(planAnchorRun({ rows, recoveredDays: new Set(["2026-11-02"]), recoverFailed: false, maxN: 1 })), ["2026-11-03"]);
  assert.deepEqual(days(planAnchorRun({ rows, recoveredDays: new Set(["2026-11-02"]), recoverFailed: false, maxN: 5 })), ["2026-11-03", "2026-11-04"]);
  assert.deepEqual(days(planAnchorRun({ rows, recoveredDays: new Set(), recoverFailed: false, maxN: 0 })), ["2026-11-02"], "maxN は 1 日以上");
  assert.deepEqual(planAnchorRun({ rows, recoveredDays: new Set(["2026-11-02"]), recoverFailed: true, maxN: 5 }), { kind: "exit", code: 4 });
  assert.deepEqual(planAnchorRun({ rows, recoveredDays: new Set(["2026-11-02", "2026-11-03", "2026-11-04"]), recoverFailed: false, maxN: 1 }), { kind: "none" });
});
