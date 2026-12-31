// 刻む財布を日付で切り替える一覧と checkSignerHistory / verifyBaseAnchor（2026-12-31）
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ANCHOR_SIGNERS as SRC_ANCHOR_SIGNERS, anchorSignerFor as srcAnchorSignerFor, validateAnchorSigners } from "@/lib/commitments/anchor-signers";
import {
  ANCHOR_SIGNER,
  ANCHOR_SIGNERS,
  anchorSignerFor,
  batchFromRpc,
  checkSignerHistory,
  validateAnchorSigners as cliValidateAnchorSigners,
  verifyBaseAnchor,
  type AnchorSignerRow,
  type DayHead,
  type JsonRpc,
  type JsonRpcBatch,
} from "../cli/verify-proof";

const OLD = ANCHOR_SIGNER;
const NEW = `0x${"11".repeat(20)}`;
const TWO_SIGNERS: readonly AnchorSignerRow[] = [
  { address: OLD, firstDay: null, lastDay: "2026-12-29", fromNonce: 117, fromBlock: 67_690_658 },
  { address: NEW, firstDay: "2026-12-30", lastDay: null, fromNonce: 0, fromBlock: null },
];

const ONE: readonly AnchorSignerRow[] = [{ address: OLD, firstDay: null, lastDay: null, fromNonce: 117, fromBlock: 67_690_658 }];

test("固定の一覧: 2026-12-29 までは前の財布、2026-12-30 からは今の財布", () => {
  for (const f of [anchorSignerFor, srcAnchorSignerFor]) {
    assert.equal(f("2026-12-29").address, "0xd9dEe7E9382a73b365845CC8A989DF26b2386354");
    assert.equal(f("2026-12-30").address, "0xDCa32C99BD3706eDf7952a1A47385d9C008CDce9");
    assert.equal(f("2027-06-01").address, "0xDCa32C99BD3706eDf7952a1A47385d9C008CDce9");
  }
  assert.equal(ANCHOR_SIGNERS.at(-1)!.fromNonce, 0);
});

test("CLI と src の一覧が一致する", () => {
  assert.deepEqual(ANCHOR_SIGNERS, SRC_ANCHOR_SIGNERS);
  assert.equal(anchorSignerFor("2026-12-10").address, srcAnchorSignerFor("2026-12-10").address);
});

test("壊れた住所・fromNonce・日は src と CLI の両方が断る", () => {
  const good = { address: OLD, firstDay: "2024-02-29", lastDay: null, fromNonce: 0, fromBlock: null };
  validateAnchorSigners([good]);
  cliValidateAnchorSigners([good]);

  const badAddress = { address: "nope", firstDay: null, lastDay: null, fromNonce: 0, fromBlock: null };
  assert.throws(() => validateAnchorSigners([badAddress]), /address is invalid/);
  assert.throws(() => cliValidateAnchorSigners([badAddress]), /address is invalid/);

  const badNonce = { address: OLD, firstDay: null, lastDay: null, fromNonce: -1, fromBlock: null };
  assert.throws(() => validateAnchorSigners([badNonce]), /fromNonce is invalid/);
  assert.throws(() => cliValidateAnchorSigners([badNonce]), /fromNonce is invalid/);

  const badFrac = { address: OLD, firstDay: null, lastDay: null, fromNonce: 1.5, fromBlock: null };
  assert.throws(() => validateAnchorSigners([badFrac]), /fromNonce is invalid/);
  assert.throws(() => cliValidateAnchorSigners([badFrac]), /fromNonce is invalid/);

  const badFirst = { address: OLD, firstDay: "2026-02-31", lastDay: null, fromNonce: 0, fromBlock: null };
  assert.throws(() => validateAnchorSigners([badFirst]), /firstDay is invalid/);
  assert.throws(() => cliValidateAnchorSigners([badFirst]), /firstDay is invalid/);

  const badLast = { address: OLD, firstDay: "2026-12-01", lastDay: "2026-02-31", fromNonce: 0, fromBlock: null };
  assert.throws(() => validateAnchorSigners([badLast]), /lastDay is invalid/);
  assert.throws(() => cliValidateAnchorSigners([badLast]), /lastDay is invalid/);
});

const hexOf = (s: string) => `0x${Buffer.from(s, "utf8").toString("hex")}`;
const shaHex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const rootOf = (day: string) => shaHex(`r${day}`);

type Tx = {
  hash: string;
  from: string;
  to?: string;
  day?: string;
  root?: string;
  nonce: number;
  block: number;
  status?: string;
  input?: string;
};

function multiChain(txs: Tx[], head = 2_000_000): { rpc: JsonRpc; batch: JsonRpcBatch } {
  const view = (t: Tx) => ({
    hash: t.hash,
    from: t.from,
    to: t.to ?? t.from,
    value: "0x0",
    nonce: `0x${t.nonce.toString(16)}`,
    blockNumber: `0x${t.block.toString(16)}`,
    input: t.input ?? hexOf(`vet402-anchor:v1:${t.day}:${t.root}`),
  });
  const countAt = (addr: string, at: number) =>
    Math.max(0, ...txs.filter((t) => t.from.toLowerCase() === addr.toLowerCase() && t.block <= at).map((t) => t.nonce + 1));
  const rpc: JsonRpc = async (method, params) => {
    const p = params as unknown[];
    if (method === "eth_chainId") return "0x2105";
    if (method === "eth_blockNumber") return `0x${head.toString(16)}`;
    if (method === "eth_getTransactionCount") {
      const addr = String(p[0]);
      const b = p[1] === "latest" ? head : Number(BigInt(String(p[1])));
      return `0x${countAt(addr, b).toString(16)}`;
    }
    if (method === "eth_getTransactionByHash") {
      const t = txs.find((x) => x.hash === String(p[0]).toLowerCase());
      return t ? view(t) : null;
    }
    if (method === "eth_getTransactionReceipt") {
      const t = txs.find((x) => x.hash === String(p[0]).toLowerCase());
      return t ? { status: t.status ?? "0x1" } : null;
    }
    if (method === "eth_getBlockByNumber") {
      const n = Number(BigInt(String(p[0])));
      return {
        timestamp: "0x67ea0000",
        transactions: p[1] === true ? txs.filter((t) => t.block === n).map(view) : [],
      };
    }
    throw new Error(method);
  };
  return { rpc, batch: batchFromRpc(rpc) };
}

let h = 0;
const txHash = () => `0x${(++h).toString(16).padStart(64, "0")}`;

const anchor = (from: string, day: string, nonce: number, block: number, extra: Partial<Tx> = {}): Tx => ({
  hash: txHash(),
  from,
  day,
  root: rootOf(day),
  nonce,
  block,
  ...extra,
});

function anchorsList(rows: { day: string; tx: Tx }[]): DayHead[] {
  return rows.map((r) => ({ day: r.day, rootHash: r.tx.root!, prevRoot: null, anchoredTx: r.tx.hash }));
}

const NOW = Date.parse("2027-01-01T00:00:00Z");

function reachRow(tx: Tx): DayHead {
  return { day: "2026-12-07", rootHash: tx.root!, prevRoot: null, anchoredTx: tx.hash };
}

test("2 財布一覧: 前の日は前の財布・後の日は後の財布だけが通る", async () => {
  const d1 = "2026-12-28";
  const d2 = "2026-12-31";
  const reach = anchor(OLD, "2026-12-07", 117, 800_000);
  const t1 = anchor(OLD, d1, 118, 1_000_000);
  const t2 = anchor(NEW, d2, 0, 1_100_000);
  const { batch } = multiChain([reach, t1, t2]);
  const L = [reachRow(reach), ...anchorsList([
    { day: d1, tx: t1 },
    { day: d2, tx: t2 },
  ])];
  const ok = await checkSignerHistory({ fromDay: "2026-12-07", fromNonce: 117, anchors: L, batch, nowMs: NOW, signers: TWO_SIGNERS });
  assert.equal(ok.status, "pass", ok.detail);
});

test("2 財布: 前の財布が後の日を刻むと mismatch", async () => {
  const reach = anchor(OLD, "2026-12-07", 117, 800_000);
  const good = anchor(OLD, "2026-12-28", 118, 900_000);
  const bad = anchor(OLD, "2026-12-31", 119, 1_000_000);
  const { batch } = multiChain([reach, good, bad]);
  const L = [reachRow(reach), ...anchorsList([{ day: "2026-12-28", tx: good }])];
  const r = await checkSignerHistory({ fromDay: "2026-12-07", fromNonce: 117, anchors: L, batch, nowMs: NOW, signers: TWO_SIGNERS });
  assert.equal(r.status, "mismatch");
  assert.match(r.detail, /outside its assigned range/);
});

test("2 財布: 後の財布が前の日を刻むと mismatch", async () => {
  const reach = anchor(OLD, "2026-12-07", 117, 800_000);
  const bad = anchor(NEW, "2026-12-25", 0, 1_100_000);
  const { batch } = multiChain([reach, bad]);
  const L = [reachRow(reach)];
  const r = await checkSignerHistory({ fromDay: "2026-12-07", fromNonce: 117, anchors: L, batch, nowMs: NOW, signers: TWO_SIGNERS });
  assert.equal(r.status, "mismatch");
  assert.match(r.detail, /outside its assigned range/);
});

test("2 財布: 後の財布が未送信で受け持ち日の一覧が空なら通る", async () => {
  const reach = anchor(OLD, "2026-12-07", 117, 800_000);
  const t1 = anchor(OLD, "2026-12-28", 118, 1_000_000);
  const { batch } = multiChain([reach, t1]);
  const L = [reachRow(reach), ...anchorsList([{ day: "2026-12-28", tx: t1 }])];
  const r = await checkSignerHistory({ fromDay: "2026-12-07", fromNonce: 117, anchors: L, batch, nowMs: NOW, signers: TWO_SIGNERS });
  assert.equal(r.status, "pass", r.detail);
});

test("2 財布: 一覧に後の日があるのに後の財布が未送信なら mismatch", async () => {
  const reach = anchor(OLD, "2026-12-07", 117, 800_000);
  const t1 = anchor(OLD, "2026-12-28", 118, 1_000_000);
  const ghost = { hash: txHash(), from: NEW, day: "2026-12-31", root: rootOf("2026-12-31"), nonce: 0, block: 1_100_000 };
  const { batch } = multiChain([reach, t1]);
  const L = [
    reachRow(reach),
    ...anchorsList([{ day: "2026-12-28", tx: t1 }]),
    { day: "2026-12-31", rootHash: ghost.root, prevRoot: null, anchoredTx: ghost.hash },
  ];
  const r = await checkSignerHistory({
    fromDay: "2026-12-07",
    fromNonce: 117,
    anchors: L,
    batch,
    nowMs: NOW,
    signers: TWO_SIGNERS,
  });
  assert.equal(r.status, "mismatch");
  assert.match(r.detail, /has sent no transactions/);
});

test("2 財布: 後の財布の刻印でない取引で mismatch", async () => {
  const stray = anchor(NEW, "2026-12-31", 0, 1_100_000, { to: OLD, input: "0x1234" });
  const { batch } = multiChain([stray]);
  const L: DayHead[] = [];
  const r = await checkSignerHistory({ fromDay: "2026-12-07", fromNonce: 117, anchors: L, batch, nowMs: NOW, signers: TWO_SIGNERS });
  assert.equal(r.status, "mismatch");
  assert.match(r.detail, /not an anchor/);
});

test("重なり・隙間のある一覧は投げる", () => {
  assert.throws(
    () =>
      validateAnchorSigners([
        { address: OLD, firstDay: null, lastDay: "2026-12-29", fromNonce: 117, fromBlock: null },
        { address: NEW, firstDay: "2026-12-31", lastDay: null, fromNonce: 0, fromBlock: null },
      ]),
    /gap or overlap/,
  );
});

test("1 日だけ重なる一覧も、画面側と CLI の両方が投げる", () => {
  const list = [
    { address: OLD, firstDay: null, lastDay: "2026-12-30", fromNonce: 117, fromBlock: null },
    { address: NEW, firstDay: "2026-12-30", lastDay: null, fromNonce: 0, fromBlock: null },
  ];
  assert.throws(() => validateAnchorSigners(list), /gap or overlap/);
  assert.throws(() => cliValidateAnchorSigners(list), /gap or overlap/);
});

test("行の中で始まりが終わりより後の一覧は、画面側も CLI も投げる", () => {
  const row = (address: string, firstDay: string | null, lastDay: string | null) => ({ address, firstDay, lastDay, fromNonce: 0, fromBlock: null });
  const gap = [row(OLD, "2026-12-30", "2026-12-01"), row(NEW, "2026-12-02", null)];
  const overlap = [row(OLD, null, "2027-01-01"), row(NEW, "2027-01-02", "2026-12-29"), row(OLD, "2026-12-30", null)];
  for (const list of [gap, overlap]) {
    assert.throws(() => validateAnchorSigners(list), /firstDay is after lastDay/);
    assert.throws(() => cliValidateAnchorSigners(list), /firstDay is after lastDay/);
  }
});

test("1 行の一覧は、形の外れた日でも投げずにその財布を返す（切り替え前と同じ）", async () => {
  for (const day of ["not-a-day", "9999-99-99", "0000-00-00", "2026-12-31"]) {
    assert.equal(srcAnchorSignerFor(day, ONE).address, OLD);
    assert.equal(anchorSignerFor(day, ONE).address, OLD);
  }
  const rpc = async () => assert.fail("RPC を呼んではいけない");
  const r = await verifyBaseAnchor({ txHash: "", day: "not-a-day", dayRoot: "00", rpc, signers: ONE });
  assert.deepEqual(r, { status: "not_anchored", detail: "no anchoredTx for not-a-day yet" });
});

test("1 行の一覧で今の checkSignerHistory の detail と一致", async () => {
  const days = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"];
  const txs = days.map((day, i) => anchor(OLD, day, 117 + i, 1_000_000 + i * 43_200));
  const { batch } = multiChain(txs);
  const L = anchorsList(days.map((day, i) => ({ day, tx: txs[i]! })));
  const r = await checkSignerHistory({
    fromDay: "2026-12-07",
    fromNonce: 117,
    fromBlockHint: 67_690_658,
    anchors: L,
    batch,
    nowMs: Date.parse("2026-12-13T00:00:00Z"),
    signers: ANCHOR_SIGNERS,
  });
  const rDefault = await checkSignerHistory({
    fromDay: "2026-12-07",
    fromNonce: 117,
    fromBlockHint: 67_690_658,
    anchors: L,
    batch,
    nowMs: Date.parse("2026-12-13T00:00:00Z"),
  });
  assert.equal(r.status, "pass", r.detail);
  assert.equal(r.detail, rDefault.detail);
  assert.match(r.detail, /^every signer transaction from nonce 117 to 122/);

  const d = "2026-12-10";
  const t = txs[3]!;
  const base = await verifyBaseAnchor({ txHash: t.hash, day: d, dayRoot: t.root!, rpc: multiChain(txs).rpc });
  assert.equal(base.status, "on_chain");
  assert.match(base.detail, new RegExp(`from ${OLD}`));
});

test("recoverScanStart: 登録済みが前の財布の刻印なら現行財布は nonce 0 から", async () => {
  const { recoverScanStart } = await import("../scripts/anchor-base.mjs");
  const client = {
    async getTransaction() {
      return { from: OLD, nonce: 200, blockNumber: 50n };
    },
  };
  const rows = [
    { day: "2026-12-28", rootHash: rootOf("2026-12-28"), anchoredTx: "0xabc" },
    { day: "2026-12-31", rootHash: rootOf("2026-12-31"), anchoredTx: null },
  ];
  const args = { client, signer: NEW, rows, nonceNow: 3 } as const;
  assert.deepEqual(await recoverScanStart({ ...args, walletFromNonce: 0, legacySigners: [OLD] }), {
    fromNonce: 0,
    lo: 0n,
  });
  assert.deepEqual(await recoverScanStart(args), { fromNonce: 0, lo: 0n });
});

test("2 財布: 链上の root と一覧の rootHash が違えば mismatch", async () => {
  const d = "2026-12-31";
  const reach = anchor(OLD, "2026-12-07", 117, 800_000);
  const onChain = anchor(NEW, d, 0, 1_100_000);
  const { batch } = multiChain([reach, onChain]);
  const wrongRoot = shaHex("other-root");
  const L = [
    reachRow(reach),
    { day: d, rootHash: wrongRoot, prevRoot: null, anchoredTx: onChain.hash },
  ];
  const r = await checkSignerHistory({ fromDay: "2026-12-07", fromNonce: 117, anchors: L, batch, nowMs: NOW, signers: TWO_SIGNERS });
  assert.equal(r.status, "mismatch");
  assert.match(r.detail, /another root/);
});
test("始まりの刻印に届かない前の財布は、一覧に受け持つ日の刻印が無くても通さない", async () => {
  const { batch } = multiChain([anchor(NEW, "2026-12-31", 0, 1_100_000)]);
  const L: DayHead[] = [{ day: "2026-12-07", rootHash: rootOf("2026-12-07"), prevRoot: null, anchoredTx: null }];
  for (const signers of [ANCHOR_SIGNERS, TWO_SIGNERS]) {
    const r = await checkSignerHistory({ fromDay: "2026-12-07", anchors: L, batch, nowMs: NOW, signers });
    assert.equal(r.status, "mismatch");
    assert.match(r.detail, /not past the starting anchor \(nonce 117\)/);
  }
});

test("始まりの nonce は、確かめている日を受け持つ財布の物を返す", async () => {
  const reach = anchor(OLD, "2026-12-07", 117, 800_000);
  const { batch } = multiChain([reach]);
  for (const [day, start] of [["2026-12-28", 117], ["2026-12-31", 0]] as const) {
    const r = await checkSignerHistory({ fromDay: "2026-12-07", anchors: [reachRow(reach)], batch, nowMs: NOW, signers: TWO_SIGNERS, day, dayRoot: rootOf(day) });
    assert.equal(r.status, "pass", r.detail);
    assert.equal(r.start, start);
  }
});

test("verifyBaseAnchor は、その日を受け持つ財布からの刻印だけを認める", async () => {
  for (const [day, from, want] of [
    ["2026-12-29", OLD, "on_chain"],
    ["2026-12-30", NEW, "on_chain"],
    ["2026-12-29", NEW, "mismatch"],
    ["2026-12-30", OLD, "mismatch"],
  ] as const) {
    const t = anchor(from, day, 5, 1_000_000);
    const r = await verifyBaseAnchor({ txHash: t.hash, day, dayRoot: t.root!, rpc: multiChain([t]).rpc, signers: TWO_SIGNERS });
    assert.equal(r.status, want, `${day} ${from}`);
  }
});
