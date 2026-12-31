// cli/verify-proof.ts — 「vet402 を信じなくても確かめられる」の試験（2026-12-08）。DB・ネットワークなし。
// 手元で受領証・日のバイト列・日の root・Base の刻印を作り、vet402 の API が嘘をつく形と RPC の応答を差し替えて、CLI が mismatch を出すか見る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { COMMITMENTS_ANCHOR_SIGNER } from "@/lib/commitments/commitments-copy";
import { buildReceiptMerkleTree } from "@/lib/receipts/inclusion-proof";
import { jcsSerialize } from "@/lib/signing/jcs";
import { ANCHOR_OPERATOR as RWA_ANCHOR_OPERATOR } from "../packages/rwa/addresses";
import {
  ANCHOR_SIGNER,
  ANCHOR_SIGNERS,
  PINNED_SIGNING_KEYS,
  NONCE_CHECK_FROM_NONCE,
  PENDING_LISTING_HOURS,
  batchFromRpc,
  checkSignerHistory as checkSignerHistoryReal,
  verifyProofBundle,
  PROOF_FROM_DAY,
  run as runReal,
  checkCommitments,
  dayRootOf,
  finalVerdict,
  parseAnchorCalldata,
  pinnedKeyIsWellFormed,
  verifyAll as verifyAllReal,
  verifyBaseAnchor as verifyBaseAnchorReal,
  type CommitmentsDoc,
  type DayHead,
  type HeldReceipt,
  type JsonRpc,
  type JsonRpcBatch,
  type PinnedKey,
  type ProofBundle,
} from "../cli/verify-proof";

// この試験の台は、財布が1つの頃の並び（nonce 117 から途切れない）で作ってある。財布の切り替えは anchor-signers-1231.test.ts が見る。
const ONE = [{ ...ANCHOR_SIGNERS[0]!, lastDay: null }];
const checkSignerHistory: typeof checkSignerHistoryReal = (i) => checkSignerHistoryReal({ signers: ONE, ...i });
const verifyBaseAnchor: typeof verifyBaseAnchorReal = (i) => verifyBaseAnchorReal({ signers: ONE, ...i });
const verifyAll: typeof verifyAllReal = (i) => verifyAllReal({ signers: ONE, ...i });
const run: typeof runReal = (id, base, opts = {}) => runReal(id, base, { signers: ONE, ...opts });

const DAY = "2026-12-10";
const OTHER_DAY = "2026-12-09";
const PREV = createHash("sha256").update("prev").digest("hex");
const hexOf = (s: string) => `0x${Buffer.from(s, "utf8").toString("hex")}`;
const shaHex = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const STRANGER = `0x${"1".repeat(40)}`;
const TX = `0x${"ab".repeat(32)}`;
const OTHER_TX = `0x${"cd".repeat(32)}`;

function keyOf(): { priv: KeyObject; pinned: PinnedKey } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const x = (publicKey.export({ format: "jwk" }) as { x: string }).x;
  const kid = createHash("sha256").update(Buffer.from(x, "base64url")).digest("hex").slice(0, 16);
  return { priv: privateKey, pinned: { kid, x, valid_from: null, valid_until: null } };
}

function signedReceipt(priv: KeyObject, kid: string, purchaseId: string, amount = "1000") {
  const receipt = { type: "purchase_receipt.v1", purchase_id: purchaseId, amount_paid: amount, issued_at: `${DAY}T11:00:00.000Z` };
  const text = `vet402-purchase-receipt.v1.${jcsSerialize(receipt)}`;
  return {
    receipt,
    receipt_sha256: shaHex(text),
    signature: { alg: "ed25519", kid, value: sign(null, Buffer.from(text, "utf8"), priv).toString("base64url") },
  };
}

/** vet402 が出す材料一式（日のバイト列・証明・ヘッド）を、受領証の並びから作る。 */
function world(receipts: ReturnType<typeof signedReceipt>[], targetIndex = 0) {
  const shas = receipts.map((r) => r.receipt_sha256);
  const tree = buildReceiptMerkleTree(shas);
  const payload = ['{"v":1,"day":"' + DAY + '","rows":[]}', ...[...shas].sort().map((s) => `purchase-receipt:v1:${s}`), `merkle-root:v1:${tree.root}`].join("\n");
  const target = receipts[targetIndex];
  const bundle: ProofBundle = {
    purchase_id: String(target.receipt.purchase_id),
    day: DAY,
    receipt: target,
    proof: tree.proofs[tree.digests.indexOf(target.receipt_sha256)],
    merkle_root: tree.root,
  };
  const root = dayRootOf(PREV, payload);
  return { payload, bundle, root };
}

type Tx = { from: string; to: string; input: string; value?: string; status?: string; chainId?: string; nonce?: number; block?: number };
/**
 * 差し替えの Base RPC。txs の nonce を省くと 0 から順に振る。block を省くと 1000 + nonce（1 ブロックに 1 本）。
 * 財布の nonce はブロックごとに数える（eth_getTransactionCount に block を渡せる）。txCount は今の nonce の上書き。
 */
function chain(txs: Record<string, Tx>, txCount?: number, calls?: string[]): JsonRpc {
  const entries = Object.entries(txs);
  const nonceOf = (hash: string) => txs[hash].nonce ?? entries.findIndex(([h]) => h === hash);
  const blockOf = (hash: string) => txs[hash].block ?? 1000 + nonceOf(hash);
  const signerTxs = entries.filter(([, t]) => t.from === ANCHOR_SIGNER);
  const latest = Math.max(1000, ...entries.map(([h]) => blockOf(h))) + 5;
  const countAt = (at: number) => Math.max(0, ...signerTxs.filter(([h]) => blockOf(h) <= at).map(([h]) => nonceOf(h) + 1));
  const view = (hash: string) => {
    const t = txs[hash];
    return { hash, from: t.from, to: t.to, input: t.input, value: t.value ?? "0x0", blockNumber: `0x${blockOf(hash).toString(16)}`, nonce: `0x${nonceOf(hash).toString(16)}` };
  };
  return async (method, params) => {
    calls?.push(method);
    const p = params as unknown[];
    const hash = String(p[0] ?? "");
    if (method === "eth_chainId") return Object.values(txs)[0]?.chainId ?? "0x2105";
    if (method === "eth_blockNumber") return `0x${latest.toString(16)}`;
    if (method === "eth_getTransactionCount") {
      if (p[1] === "latest") return `0x${(txCount ?? countAt(latest)).toString(16)}`;
      return `0x${countAt(Number(BigInt(String(p[1])))).toString(16)}`;
    }
    if (method === "eth_getTransactionByHash") return txs[hash] ? view(hash) : null;
    if (method === "eth_getTransactionReceipt") return txs[hash] ? { status: txs[hash].status ?? "0x1" } : null;
    if (method === "eth_getBlockByNumber") {
      const n = Number(BigInt(hash));
      return {
        timestamp: `0x${Math.floor(Date.parse(`${DAY}T00:00:00Z`) / 1000 + 86_400 + 11 * 3600).toString(16)}`,
        transactions: p[1] === true ? entries.filter(([h]) => blockOf(h) === n).map(([h]) => view(h)) : [],
      };
    }
    throw new Error(`unexpected ${method}`);
  };
}
const anchorTx = (day: string, root: string, from: string = ANCHOR_SIGNER, extra: Partial<Tx> = {}): Tx => ({
  from,
  to: from,
  input: hexOf(`vet402-anchor:v1:${day}:${root}`),
  ...extra,
});
const noCommitments = async (): Promise<CommitmentsDoc> => ({});

async function runAll(o: {
  bundle: ProofBundle;
  payload: string;
  head: DayHead | null;
  rpc: JsonRpc;
  pinned: PinnedKey[];
  served?: { keys: { kid: string; x: string }[] };
  requireOnchain?: boolean;
  getCommitments?: () => Promise<CommitmentsDoc>;
  held?: HeldReceipt | null;
  nowMs?: number;
  anchors?: DayHead[];
  nonceCheckFromDay?: string;
  rpcBatch?: JsonRpcBatch;
}) {
  return verifyAll({
    purchaseId: o.bundle.purchase_id,
    bundle: o.bundle,
    servedJwks: o.served ?? { keys: o.pinned.map((k) => ({ kid: k.kid, x: k.x })) },
    dayPayload: o.payload,
    head: o.head,
    rpc: o.rpc,
    requireOnchain: o.requireOnchain ?? false,
    pinnedKeys: o.pinned,
    getCommitments: o.getCommitments ?? noCommitments,
    heldReceipt: o.held === undefined ? { body: o.bundle.receipt.receipt, receiptSha256: null } : o.held,
    nowMs: o.nowMs ?? DAY_END + 12 * 3_600_000,
    anchors: o.anchors,
    nonceCheckFromDay: o.nonceCheckFromDay,
    rpcBatch: o.rpcBatch,
  });
}
const DAY_END = Date.parse(`${DAY}T00:00:00Z`) + 86_400_000;

const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];

test("固定の値: 刻む財布は /commitments の公開値（RwaAnchor の財布ではない）・固定の鍵は形が正しい", () => {
  assert.equal(ANCHOR_SIGNER, ANCHOR_SIGNERS[0]!.address);
  assert.equal(ANCHOR_SIGNERS.at(-1)!.address, COMMITMENTS_ANCHOR_SIGNER);
  assert.notEqual(ANCHOR_SIGNER.toLowerCase(), RWA_ANCHOR_OPERATOR.toLowerCase());
  assert.ok(PINNED_SIGNING_KEYS.length >= 1);
  for (const k of PINNED_SIGNING_KEYS) assert.ok(pinnedKeyIsWellFormed(k), k.kid);
});

test("正直な vet402: 全部一致 → ok (on-chain)。刻印が無ければ ok (not yet anchored on Base)、--require-onchain で exit 2", async () => {
  const { priv, pinned } = keyOf();
  const w = world(ids.map((id) => signedReceipt(priv, pinned.kid, id)));
  const head: DayHead = { day: DAY, rootHash: w.root, prevRoot: PREV, anchoredTx: TX };
  const ok = await runAll({ bundle: w.bundle, payload: w.payload, head, rpc: chain({ [TX]: anchorTx(DAY, w.root) }), pinned: [pinned] });
  assert.equal(ok.verdict, "ok (on-chain)", ok.lines.join("\n"));
  assert.equal(ok.code, 0);
  const noCopy = await runAll({ bundle: w.bundle, payload: w.payload, head, rpc: chain({ [TX]: anchorTx(DAY, w.root) }), pinned: [pinned], held: null });
  assert.equal(noCopy.verdict, "ok (on-chain, receipt as vet402 serves it now, not compared with a copy you saved)");
  assert.equal(noCopy.code, 0);
  assert.ok(ok.lines.some((l) => l.startsWith("NOTE not checked")), "照合していないことを毎回出す");

  const pending = await runAll({ bundle: w.bundle, payload: w.payload, head: { ...head, anchoredTx: null }, rpc: chain({}), pinned: [pinned] });
  assert.match(pending.verdict, /^ok \(not yet anchored on Base\).*not against Base/);
  assert.ok(pending.lines.some((l) => l.startsWith("NOTE not checked") && l.includes("only Base anchor")), "刻印が無ければ nonce も確かめていないと書く");
  assert.equal(pending.code, 0);
  const strict = await runAll({ bundle: w.bundle, payload: w.payload, head: { ...head, anchoredTx: null }, rpc: chain({}), pinned: [pinned], requireOnchain: true });
  assert.equal(strict.code, 2);
});

test("敵対1 鍵の差し替え: vet402 が新しい鍵で受領証を作り、その鍵を配る → 固定の鍵に無いので mismatch", async () => {
  const real = keyOf();
  const fake = keyOf();
  const w = world(ids.map((id) => signedReceipt(fake.priv, fake.pinned.kid, id, "999999")));
  const head: DayHead = { day: DAY, rootHash: w.root, prevRoot: PREV, anchoredTx: null };
  const r = await runAll({ bundle: w.bundle, payload: w.payload, head, rpc: chain({}), pinned: [real.pinned], served: { keys: [{ kid: fake.pinned.kid, x: fake.pinned.x }] } });
  assert.equal(r.verdict, "mismatch", r.lines.join("\n"));
  assert.ok(r.lines.some((l) => l.startsWith("FAIL signing_key") && l.includes("not a pinned key")));
  assert.ok(r.lines.some((l) => l.startsWith("FAIL signature")));

  // 同じ kid で別の鍵を配る（kid だけ真似る）→ 配られた鍵が固定の鍵と食い違うので mismatch。
  const w2 = world(ids.map((id) => signedReceipt(real.priv, real.pinned.kid, id)));
  const r2 = await runAll({
    bundle: w2.bundle,
    payload: w2.payload,
    head: { ...head, rootHash: w2.root },
    rpc: chain({}),
    pinned: [real.pinned],
    served: { keys: [{ kid: real.pinned.kid, x: fake.pinned.x }] },
  });
  assert.equal(r2.verdict, "mismatch");
  assert.ok(r2.lines.some((l) => l.includes("serves a different key")));
});

test("敵対2 日のバイト列と root を一緒に作り直す: /anchors の root も合わせても、Base に刻んだ root と合わず mismatch", async () => {
  const { priv, pinned } = keyOf();
  const honest = world(ids.map((id) => signedReceipt(priv, pinned.kid, id)));
  // 後から受領証を1件足して（本物の鍵で署名したとしても）、木・日のバイト列・/anchors の root を全部作り直す。
  const forged = world([...ids, "44444444-4444-4444-8444-444444444444"].map((id) => signedReceipt(priv, pinned.kid, id)), 3);
  const head: DayHead = { day: DAY, rootHash: forged.root, prevRoot: PREV, anchoredTx: TX };
  const r = await runAll({ bundle: forged.bundle, payload: forged.payload, head, rpc: chain({ [TX]: anchorTx(DAY, honest.root) }), pinned: [pinned] });
  assert.ok(r.lines.filter((l) => l.startsWith("FAIL")).every((l) => l.startsWith("FAIL base_anchor")), "vet402 の材料どうしは辻褄が合っている");
  assert.equal(r.verdict, "mismatch");
  assert.ok(r.lines.some((l) => l.startsWith("FAIL base_anchor calldata root")));

  // prevRoot だけを作り直しても同じ（root は prev とバイト列の両方を束ねる）。
  const r2 = await runAll({
    bundle: honest.bundle,
    payload: honest.payload,
    head: { day: DAY, rootHash: dayRootOf(shaHex("other prev"), honest.payload), prevRoot: shaHex("other prev"), anchoredTx: TX },
    rpc: chain({ [TX]: anchorTx(DAY, honest.root) }),
    pinned: [pinned],
  });
  assert.equal(r2.verdict, "mismatch");
});

test("敵対3 anchored_tx を別の日の tx にする → calldata の day が違い mismatch", async () => {
  const { priv, pinned } = keyOf();
  const w = world(ids.map((id) => signedReceipt(priv, pinned.kid, id)));
  const head: DayHead = { day: DAY, rootHash: w.root, prevRoot: PREV, anchoredTx: OTHER_TX };
  const r = await runAll({ bundle: w.bundle, payload: w.payload, head, rpc: chain({ [OTHER_TX]: anchorTx(OTHER_DAY, shaHex("x")) }), pinned: [pinned] });
  assert.equal(r.verdict, "mismatch");
  assert.ok(r.lines.some((l) => l.startsWith("FAIL base_anchor calldata day")));
});

test("敵対4 他人の財布が送った刻印の tx を指す（day と root は正しい）→ from が違い mismatch", async () => {
  const { priv, pinned } = keyOf();
  const w = world(ids.map((id) => signedReceipt(priv, pinned.kid, id)));
  const head: DayHead = { day: DAY, rootHash: w.root, prevRoot: PREV, anchoredTx: OTHER_TX };
  const r = await runAll({ bundle: w.bundle, payload: w.payload, head, rpc: chain({ [OTHER_TX]: anchorTx(DAY, w.root, STRANGER) }), pinned: [pinned] });
  assert.equal(r.verdict, "mismatch");
  assert.ok(r.lines.some((l) => l.startsWith("FAIL base_anchor from")));
});

test("日のバイト列の中の行: merkle-root の行が2本・最後でない・受領証の行と木が合わない → mismatch", async () => {
  const { priv, pinned } = keyOf();
  const w = world(ids.map((id) => signedReceipt(priv, pinned.kid, id)));
  const cases = [
    `${w.payload}\nmerkle-root:v1:${w.bundle.merkle_root}`,
    w.payload.replace(`\nmerkle-root:v1:${w.bundle.merkle_root}`, "") + `\nmerkle-root:v1:${w.bundle.merkle_root}\n{"x":1}`,
    w.payload.replace(/purchase-receipt:v1:[0-9a-f]{64}\n/, (l) => `${l}purchase-receipt:v1:${shaHex("extra")}\n`),
  ];
  for (const payload of cases) {
    const root = dayRootOf(PREV, payload);
    const r = await runAll({ bundle: w.bundle, payload, head: { day: DAY, rootHash: root, prevRoot: PREV, anchoredTx: TX }, rpc: chain({ [TX]: anchorTx(DAY, root) }), pinned: [pinned] });
    assert.equal(r.verdict, "mismatch", payload);
    assert.ok(r.lines.some((l) => l.startsWith("FAIL day_lines")));
  }
});

test("RPC の応答の差し替え: root が1文字違う・from が別・day が違う・status 失敗・chainId が Base でない → mismatch", async () => {
  const root = shaHex("day-root");
  const other = (root[0] === "0" ? "1" : "0") + root.slice(1);
  const at = (t: Tx) => verifyBaseAnchor({ txHash: TX, day: DAY, dayRoot: root, rpc: chain({ [TX]: t }) });
  assert.equal((await at(anchorTx(DAY, root))).status, "on_chain");
  assert.match((await at(anchorTx(DAY, other))).detail, /calldata root/);
  assert.match((await at(anchorTx(DAY, root, STRANGER))).detail, /^from /);
  assert.match((await at(anchorTx(OTHER_DAY, root))).detail, /calldata day/);
  assert.match((await at(anchorTx(DAY, root, ANCHOR_SIGNER, { status: "0x0" }))).detail, /did not succeed/);
  assert.match((await at(anchorTx(DAY, root, ANCHOR_SIGNER, { chainId: "0x1" }))).detail, /not Base/);
  assert.match((await at(anchorTx(DAY, root, ANCHOR_SIGNER, { to: STRANGER }))).detail, /not the sender/);
  assert.match((await at(anchorTx(DAY, root, ANCHOR_SIGNER, { value: "0x1" }))).detail, /not 0/);
  assert.equal((await verifyBaseAnchor({ txHash: TX, day: DAY, dayRoot: root, rpc: chain({}) })).status, "mismatch", "tx が無い");
  let called = false;
  const none = await verifyBaseAnchor({ txHash: null, day: DAY, dayRoot: root, rpc: async () => ((called = true), null) });
  assert.equal(none.status, "not_anchored");
  assert.equal(called, false, "anchored_tx が無ければ RPC を叩かない");
});

test("commitments の指紋: calldata にあれば公開の一覧と照らす。一覧から消えていれば mismatch", async () => {
  const { priv, pinned } = keyOf();
  const w = world(ids.map((id) => signedReceipt(priv, pinned.kid, id)));
  const canonicalJson = '{"v":1}';
  const fp = shaHex(canonicalJson);
  const head: DayHead = { day: DAY, rootHash: w.root, prevRoot: PREV, anchoredTx: TX };
  const tx = anchorTx(DAY, w.root, ANCHOR_SIGNER, { input: hexOf(`vet402-anchor:v1:${DAY}:${w.root}:commitments:${fp}`) });
  const base = { bundle: w.bundle, payload: w.payload, head, rpc: chain({ [TX]: tx }), pinned: [pinned] };
  const listed = await runAll({ ...base, getCommitments: async () => ({ hash: fp, canonicalJson, history: [{ hash: fp }] }) });
  assert.equal(listed.verdict, "ok (on-chain)", listed.lines.join("\n"));
  const newer = '{"v":2}';
  const kept = await runAll({ ...base, getCommitments: async () => ({ hash: shaHex(newer), canonicalJson: newer, history: [{ hash: fp }, { hash: shaHex(newer) }] }) });
  assert.equal(kept.verdict, "ok (on-chain)", "変わった後も古い指紋が一覧に残っていればよい");
  const erased = await runAll({ ...base, getCommitments: async () => ({ hash: shaHex(newer), canonicalJson: newer, history: [{ hash: shaHex(newer) }] }) });
  assert.equal(erased.verdict, "mismatch");
  assert.equal(checkCommitments(fp, { hash: fp, canonicalJson: '{"v":"tampered"}', history: [{ hash: fp }] }).pass, false, "文書が自分の指紋に合わない");
});

test("遅れた刻印は ok の行に遅れを書く", () => {
  const late = finalVerdict(true, { status: "on_chain", detail: "", commitments: null, anchoredAtMs: DAY_END + 72 * 3_600_000 }, false, { day: DAY, heldChecked: true });
  assert.equal(late.line, "ok (on-chain, anchored 72.0h after the day ended)");
  assert.equal(late.code, 0);
});

test("calldata の読み方（大小を問わず・commitments の指紋も読む）", () => {
  const root = shaHex("r");
  assert.deepEqual(parseAnchorCalldata(hexOf(`vet402-anchor:v1:${DAY}:${root.toUpperCase()}`)), { day: DAY, root, commitments: null });
  assert.deepEqual(parseAnchorCalldata(hexOf(`vet402-anchor:v1:${DAY}:${root}:commitments:${"c".repeat(64)}`)), { day: DAY, root, commitments: "c".repeat(64) });
  assert.equal(parseAnchorCalldata("0xzz"), null);
  assert.equal(parseAnchorCalldata(hexOf("hello")), null);
});

test("隠1 刻印を出さないまま: 日の終わりから48時間以内は not yet anchored、過ぎたら ok を出さず fail（exit 3）", async () => {
  const { priv, pinned } = keyOf();
  const honest = world(ids.map((id) => signedReceipt(priv, pinned.kid, id)));
  // 作り直した日（受領証を1件足す）を、刻印を出さずに配る。
  const forged = world([...ids, "44444444-4444-4444-8444-444444444444"].map((id) => signedReceipt(priv, pinned.kid, id)), 3);
  const head: DayHead = { day: DAY, rootHash: forged.root, prevRoot: PREV, anchoredTx: null };
  const base = { bundle: forged.bundle, payload: forged.payload, head, rpc: chain({ [TX]: anchorTx(DAY, honest.root) }), pinned: [pinned] };
  const within = await runAll({ ...base, nowMs: DAY_END + 47 * 3_600_000 });
  assert.match(within.verdict, /^ok \(not yet anchored on Base\)/);
  assert.equal(within.code, 0);
  for (const hours of [49, 24 * 30]) {
    const after = await runAll({ ...base, nowMs: DAY_END + hours * 3_600_000 });
    assert.equal(after.verdict, "fail (not anchored on Base within 48h of the day's end)", `${hours}h`);
    assert.equal(after.code, 3);
    const strict = await runAll({ ...base, nowMs: DAY_END + hours * 3_600_000, requireOnchain: true });
    assert.equal(strict.code, 3);
  }
});

test("受1 同じ purchase_id で中身を差し替えた受領証を日に入れて刻む: 写しがあれば mismatch、無ければ ok と区別できる行", async () => {
  const { priv, pinned } = keyOf();
  const original = ids.map((id) => signedReceipt(priv, pinned.kid, id));
  const swapped = signedReceipt(priv, pinned.kid, ids[0], "1");
  const w = world([swapped, original[1], original[2]], 0);
  const head: DayHead = { day: DAY, rootHash: w.root, prevRoot: PREV, anchoredTx: TX };
  const base = { bundle: w.bundle, payload: w.payload, head, rpc: chain({ [TX]: anchorTx(DAY, w.root) }), pinned: [pinned] };
  const byBody = await runAll({ ...base, held: { body: original[0].receipt, receiptSha256: null } });
  assert.equal(byBody.verdict, "mismatch", byBody.lines.join("\n"));
  assert.ok(byBody.lines.some((l) => l.startsWith("FAIL held_copy")));
  const bySha = await runAll({ ...base, held: { body: null, receiptSha256: original[0].receipt_sha256 } });
  assert.equal(bySha.verdict, "mismatch");
  // 写しの本文と sha が食い違う写しも落とす。
  const torn = await runAll({ ...base, held: { body: swapped.receipt, receiptSha256: original[0].receipt_sha256 } });
  assert.equal(torn.verdict, "mismatch");
  assert.ok(torn.lines.some((l) => l.includes("does not match its own body")));
  const none = await runAll({ ...base, held: null });
  assert.notEqual(none.verdict, "ok (on-chain)");
  assert.match(none.verdict, /not compared with a copy you saved/);
});

// ---- 刻む財布の全 tx の照合（checkSignerHistory）。Base の模型: 財布の取引を nonce 順に並べ、1 日分（43,200 ブロック）ずつ置く。
// eth_getTransactionCount はブロックごとに数え、eth_getBlockByNumber のブロック時刻はどれも DAY_END + 11h。
type STx = { hash: string; day?: string; root?: string; from?: string; to?: string; input?: string; status?: string; sameBlockAsPrev?: boolean };
let stxSeq = 0x5000;
const newHash = () => `0x${(++stxSeq).toString(16).padStart(64, "0")}`;
const A = (day: string, root = shaHex(`r${day}`), extra: Partial<STx> = {}): STx => ({ hash: newHash(), day, root, ...extra });
const BLOCK_TIME_MS = DAY_END + 11 * 3_600_000;

function seqChain(seq: STx[], opts: { start?: number; batches?: number[] } = {}) {
  const start = opts.start ?? 115;
  let blk = 1_000_000;
  const txs = seq.map((t, i) => ({ ...t, from: t.from ?? ANCHOR_SIGNER, nonce: start + i, block: t.sameBlockAsPrev ? blk : (blk += 43_200) }));
  const head = blk + 10;
  const view = (t: (typeof txs)[number]) => ({
    hash: t.hash,
    from: t.from,
    to: t.to ?? t.from,
    value: "0x0",
    nonce: `0x${t.nonce.toString(16)}`,
    blockNumber: `0x${t.block.toString(16)}`,
    input: t.input ?? hexOf(`vet402-anchor:v1:${t.day}:${t.root}`),
  });
  const find = (h: unknown) => txs.find((t) => t.hash === String(h).toLowerCase());
  const rpc: JsonRpc = async (method, params) => {
    const p = params as unknown[];
    if (method === "eth_chainId") return "0x2105";
    if (method === "eth_blockNumber") return `0x${head.toString(16)}`;
    if (method === "eth_getTransactionByHash") {
      const t = find(p[0]);
      return t ? view(t) : null;
    }
    if (method === "eth_getTransactionReceipt") {
      const t = find(p[0]);
      return t ? { status: t.status ?? "0x1" } : null;
    }
    if (method === "eth_getTransactionCount") {
      const b = p[1] === "latest" ? head : Number(BigInt(String(p[1])));
      return `0x${(start + txs.filter((t) => t.from === ANCHOR_SIGNER && t.block <= b).length).toString(16)}`;
    }
    if (method === "eth_getBlockByNumber") {
      const b = Number(BigInt(String(p[0])));
      return { timestamp: `0x${Math.floor(BLOCK_TIME_MS / 1000).toString(16)}`, transactions: p[1] === true ? txs.filter((t) => t.block === b).map(view) : [] };
    }
    throw new Error(`unexpected ${method}`);
  };
  const batch: JsonRpcBatch = async (calls) => {
    opts.batches?.push(calls.length);
    return Promise.all(calls.map((c) => rpc(c.method, c.params)));
  };
  return { rpc, batch, txs };
}

/** /anchors の一覧を Base の並びから作る（2026-12〜2027 の日だけ・成功した最初の刻印・skip の日は載せない・override で tx を差し替え）。 */
function listOf(seq: STx[], skip: string[] = [], override: Record<string, string | null> = {}): DayHead[] {
  const m = new Map<string, DayHead>();
  for (const t of seq) {
    if (!t.day || t.status === "0x0" || (t.from && t.from !== ANCHOR_SIGNER) || t.to || t.input || skip.includes(t.day) || m.has(t.day)) continue;
    if (t.day < "2026-12-01" || t.day > "2027-12-31") continue; // 攻撃に使う遠い日（2026-01-01・2099-…）は載せない
    m.set(t.day, { day: t.day, rootHash: t.root!, prevRoot: null, anchoredTx: t.hash });
  }
  for (const [d, h] of Object.entries(override)) m.set(d, { ...(m.get(d) ?? { day: d, rootHash: shaHex(`r${d}`), prevRoot: null }), anchoredTx: h });
  return [...m.values()].sort((a, b) => b.day.localeCompare(a.day));
}

function seqWorld() {
  const { priv, pinned } = keyOf();
  const w = world(ids.map((id) => signedReceipt(priv, pinned.kid, id)));
  const forged = world([...ids, "44444444-4444-4444-8444-444444444444"].map((id) => signedReceipt(priv, pinned.kid, id)), 3);
  const before = () => ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"].map((d) => A(d)); // nonce 115..119（12-07 = 117）
  return { w, forged, pinned: [pinned], before };
}

/** D の検算を全部通す。target は D の刻印として一覧が載せる tx。 */
async function seqRun(o: {
  seq: STx[];
  target: STx;
  w: ReturnType<typeof world>;
  pinned: PinnedKey[];
  anchors?: DayHead[];
  nowMs?: number;
  held?: HeldReceipt | null;
  nonceCheckFromDay?: string;
  start?: number;
  /** anchors をそのまま渡す（D の行を差し替えない）。 */
  exactAnchors?: boolean;
}) {
  const { rpc, batch } = seqChain(o.seq, { start: o.start });
  const head: DayHead = { day: DAY, rootHash: o.w.root, prevRoot: PREV, anchoredTx: o.target.hash };
  const anchors = o.exactAnchors ? o.anchors! : [...(o.anchors ?? listOf(o.seq)).filter((a) => a.day !== DAY), head];
  return runAll({ bundle: o.w.bundle, payload: o.w.payload, head, rpc, rpcBatch: batch, pinned: o.pinned, anchors, nowMs: o.nowMs, held: o.held, nonceCheckFromDay: o.nonceCheckFromDay });
}

test("全 tx の照合の固定値: 12/07 の刻印は nonce 117 から", () => {
  assert.equal(NONCE_CHECK_FROM_NONCE, 117);
  assert.equal(PENDING_LISTING_HOURS, 4);
});

test("出し分け攻撃（3周目 equiv.ts）: 同じ日に root の違う刻印を2本・遠い日の刻印で挟み・一覧を人ごとに出し分ける → 狙われた人もほかの人も mismatch", async () => {
  const x = seqWorld();
  const fakeD = A(DAY, x.forged.root);
  const realD = A(DAY, x.w.root);
  // nonce 117..125: 12-07, 12-08, 12-09, 偽の D, 2099-01-01, 2026-01-01, 本物の D, 12-11, 12-12
  const seq = [A("2026-12-07"), A("2026-12-08"), A("2026-12-09"), fakeD, A("2099-01-01"), A("2026-01-01"), realD, A("2026-12-11"), A("2026-12-12")];
  const others = listOf(seq).filter((a) => a.day !== DAY);
  const targeted = await seqRun({ seq, target: fakeD, w: x.forged, pinned: x.pinned, anchors: others, start: 117 });
  assert.equal(targeted.verdict, "mismatch", targeted.lines.join("\n"));
  assert.equal(targeted.code, 1);
  assert.ok(targeted.lines.some((l) => l.startsWith("FAIL anchor_nonce")), targeted.lines.join("\n"));
  const everyoneElse = await seqRun({ seq, target: realD, w: x.w, pinned: x.pinned, anchors: others, start: 117 });
  assert.equal(everyoneElse.verdict, "mismatch", everyoneElse.lines.join("\n"));
  assert.equal(everyoneElse.code, 1);
  assert.ok(targeted.lines.some((l) => l.includes("nonce 122") && l.includes("2026-01-01")), "挟んだ遠い日は一覧の途中の未登録の日");
  // 遠い日も一覧に載せて挟みを「説明」しても、同じ日 D の root の違う2本はどちらの一覧でも落ちる。
  const withFar = (dTx: STx, root: string) => [
    ...others,
    { day: "2099-01-01", rootHash: shaHex("r2099-01-01"), prevRoot: null, anchoredTx: seq[4].hash },
    { day: "2026-01-01", rootHash: shaHex("r2026-01-01"), prevRoot: null, anchoredTx: seq[5].hash },
    { day: DAY, rootHash: root, prevRoot: PREV, anchoredTx: dTx.hash },
  ];
  const t2 = await seqRun({ seq, target: fakeD, w: x.forged, pinned: x.pinned, anchors: withFar(fakeD, x.forged.root), exactAnchors: true, start: 117 });
  assert.equal(t2.code, 1, t2.lines.join("\n"));
  // 2026-12-09（確認役 5 回目 N2b）: 始まりより前の日（2026-01-01）を始まりの後に刻んだ nonce 122 で先に落ちる。どちらでも落ちることを見る。
  assert.ok(t2.lines.some((l) => /^FAIL anchor_nonce nonce 12[23] /.test(l) && /a second anchor of that day with another root|another root than the day bytes|a day outside the checked range was anchored again/.test(l)), t2.lines.join("\n"));
  const o2 = await seqRun({ seq, target: realD, w: x.w, pinned: x.pinned, anchors: withFar(realD, x.w.root), exactAnchors: true, start: 117 });
  assert.equal(o2.code, 1, o2.lines.join("\n"));
  assert.ok(o2.lines.some((l) => l.startsWith("FAIL anchor_nonce") && /a second anchor of that day with another root|another root than the day bytes|a day outside the checked range was anchored again/.test(l)), o2.lines.join("\n"));
  // 前後の日を確かめる人にも、どちらの一覧を出しても落ちる。
  const { batch } = seqChain(seq, { start: 117 });
  const L1 = [...others, { day: DAY, rootHash: x.forged.root, prevRoot: PREV, anchoredTx: fakeD.hash }];
  const L2 = [...others, { day: DAY, rootHash: x.w.root, prevRoot: PREV, anchoredTx: realD.hash }];
  for (const L of [L1, L2]) {
    const r = await checkSignerHistory({ fromDay: "2026-12-07", fromNonce: 117, anchors: L, batch, nowMs: DAY_END + 12 * 3_600_000 });
    assert.equal(r.status, "mismatch", r.detail);
  }
});

test("正直な vet402（3周目 attack3.ts の表の全行）: 偽の失敗なし。重複の刻印・失敗 tx・同じブロック・刻印の無い日も通る", async () => {
  const x = seqWorld();
  const ok = (r: Awaited<ReturnType<typeof seqRun>>, name: string) => {
    assert.equal(r.code, 0, `${name}\n${r.lines.join("\n")}`);
    assert.match(r.verdict, /^ok \(on-chain/, name);
    assert.ok(!r.lines.some((l) => l.startsWith("FAIL") || l.startsWith("WAIT")), name);
    assert.ok(r.lines.some((l) => l.startsWith("PASS anchor_nonce") && l.includes("every signer transaction from nonce 117")), `${name}\n${r.lines.join("\n")}`);
  };
  {
    const d = A(DAY, x.w.root);
    const s = [...x.before(), d, A("2026-12-11"), A("2026-12-12")];
    ok(await seqRun({ seq: s, target: d, w: x.w, pinned: x.pinned, held: null }), "正直・写しなし");
    ok(await seqRun({ seq: s, target: d, w: x.w, pinned: x.pinned }), "正直・写しあり");
  }
  const s0 = x.before();
  const d = A(DAY, x.w.root);
  const s = [...s0, d];
  ok(await seqRun({ seq: s, target: d, w: x.w, pinned: x.pinned }), "D が最新・次はまだ");
  const f = A("2026-12-11", undefined, { status: "0x0" });
  ok(await seqRun({ seq: [...s, f, A("2026-12-11")], target: d, w: x.w, pinned: x.pinned }), "次の日の刻印が失敗→送り直し成功（登録済）");
  ok(await seqRun({ seq: [...s, f], target: d, w: x.w, pinned: x.pinned }), "次の日の失敗だけ（送り直し前）");
  ok(await seqRun({ seq: [...s0, A(DAY, x.w.root, { status: "0x0" }), d, A("2026-12-11")], target: d, w: x.w, pinned: x.pinned }), "D の刻印が1回失敗→送り直し");
  ok(await seqRun({ seq: [...s, A("2026-12-12")], target: d, w: x.w, pinned: x.pinned }), "D+1 に刻印が無く D+2 が次");
  ok(await seqRun({ seq: [...s0, { ...d, sameBlockAsPrev: true }, A("2026-12-11")], target: d, w: x.w, pinned: x.pinned }), "同じブロックに財布の取引が2本");
  ok(await seqRun({ seq: [...s, A(DAY, x.w.root), A("2026-12-11")], target: d, w: x.w, pinned: x.pinned }), "同じ root の2本目（2026-08-14 型の重複）がすぐ後");
  ok(await seqRun({ seq: [...s, A("2026-12-11"), A("2026-12-12"), A(DAY, x.w.root), A("2026-12-13")], target: d, w: x.w, pinned: x.pinned }), "同じ root の2本目が何日も後");
  ok(await seqRun({ seq: [...s0, A(DAY, x.forged.root, { status: "0x0" }), d, A("2026-12-11")], target: d, w: x.w, pinned: x.pinned }), "別の root の刻印 calldata を持つ失敗 tx（何も刻まない）");
  ok(await seqRun({ seq: [...s0, A("2026-12-08", undefined, { status: "0x0" }), A("2026-12-08", undefined, { status: "0x0" }), d], target: d, w: x.w, pinned: x.pinned }), "失敗 tx が続けて2本");
  // 一覧に刻印の無い日（null）が挟まる・一覧の始まる日を --nonce-check-from で替える（nonce は一覧のその日の刻印から）。
  const noD8 = [...s0.filter((t) => t.day !== "2026-12-08"), d];
  ok(await seqRun({ seq: noD8, target: d, w: x.w, pinned: x.pinned, anchors: [...listOf(noD8), { day: "2026-12-08", rootHash: shaHex("r8"), prevRoot: null, anchoredTx: null }] }), "一覧の 12-08 が null で Base にも刻印が無い");
  const from5 = await seqRun({ seq: s, target: d, w: x.w, pinned: x.pinned, nonceCheckFromDay: "2026-12-05" });
  assert.equal(from5.code, 0, from5.lines.join("\n"));
  assert.ok(from5.lines.some((l) => l.includes("every signer transaction from nonce 115")), from5.lines.join("\n"));
});

test("一覧に未登録の末尾の刻印: ブロック時刻から4時間以内は retry（exit 4）、過ぎたら mismatch（exit 1・理由つき）", async () => {
  const x = seqWorld();
  const d = A(DAY, x.w.root);
  const s = [...x.before(), d, A("2026-12-11")];
  const unlisted = listOf(s, ["2026-12-11"]);
  const within = await seqRun({ seq: s, target: d, w: x.w, pinned: x.pinned, anchors: unlisted, nowMs: BLOCK_TIME_MS + 3.9 * 3_600_000 });
  assert.equal(within.code, 4, within.lines.join("\n"));
  assert.match(within.verdict, /^retry \(/);
  assert.ok(within.lines.some((l) => l.startsWith("WAIT anchor_nonce") && l.includes("nonce 121 for 2026-12-11")), within.lines.join("\n"));
  assert.ok(!within.lines.some((l) => l.startsWith("FAIL")));
  const after = await seqRun({ seq: s, target: d, w: x.w, pinned: x.pinned, anchors: unlisted, nowMs: BLOCK_TIME_MS + 4.1 * 3_600_000 });
  assert.equal(after.code, 1, after.lines.join("\n"));
  assert.equal(after.verdict, "mismatch");
  assert.ok(after.lines.some((l) => l.startsWith("FAIL anchor_nonce") && l.includes("vet402 has not registered this anchor in its list 4h after")), after.lines.join("\n"));
  // 一覧を D で止めたまま3日分の刻印を送り続けても、4時間を過ぎれば落ちる。遠い未来の日の刻印を末尾に置いても同じ。
  const frozen = [...x.before(), d, A("2026-12-11"), A("2026-12-12"), A("2026-12-13")];
  const r1 = await seqRun({ seq: frozen, target: d, w: x.w, pinned: x.pinned, anchors: listOf(frozen, ["2026-12-11", "2026-12-12", "2026-12-13"]), nowMs: BLOCK_TIME_MS + 96 * 3_600_000 });
  assert.equal(r1.code, 1, r1.lines.join("\n"));
  const far = [...x.before(), d, A("2099-01-01")];
  assert.equal((await seqRun({ seq: far, target: d, w: x.w, pinned: x.pinned, nowMs: BLOCK_TIME_MS + 3_600_000 })).code, 4);
  assert.equal((await seqRun({ seq: far, target: d, w: x.w, pinned: x.pinned, nowMs: BLOCK_TIME_MS + 5 * 3_600_000 })).code, 1);
});

test("全 tx の照合（敵対）: 2本目の刻印・刻印でない取引・一覧の途中の未登録の日・別の tx を載せる → どこにあっても mismatch", async () => {
  const x = seqWorld();
  const d = A(DAY, x.w.root);
  const fake = A(DAY, x.forged.root);
  const send = (extra: Partial<STx> = {}): STx => ({ hash: newHash(), to: STRANGER, input: "0x", ...extra });
  const b = x.before();
  const d11 = A("2026-12-11");
  const cases: [string, Parameters<typeof seqRun>[0]][] = [
    ["2本目がすぐ後・一覧は2本目", { seq: [...b, d, fake, A("2026-12-11")], target: fake, w: x.forged, pinned: x.pinned }],
    ["2本目がすぐ後・一覧は本物", { seq: [...b, d, fake, A("2026-12-11")], target: d, w: x.w, pinned: x.pinned }],
    ["2本目を先に・本物を後に・一覧は2本目", { seq: [...b, fake, d, A("2026-12-11")], target: fake, w: x.forged, pinned: x.pinned }],
    ["2本目を何日も後に・一覧は2本目", { seq: [...b, d, A("2026-12-11"), A("2026-12-12"), fake, A("2026-12-13")], target: fake, w: x.forged, pinned: x.pinned }],
    ["2本目を遠い日の刻印で二重に挟む", { seq: [...b, d, A("2026-12-11"), A("2099-01-02"), A("2026-01-01"), fake, A("2099-01-01"), A("2026-01-02"), A("2026-12-13")], target: fake, w: x.forged, pinned: x.pinned }],
    ["2本目を一覧の末尾より後に置く（未登録の末尾に見せかける）", { seq: [...b, d, A("2026-12-11"), fake], target: d, w: x.w, pinned: x.pinned }],
    ["本物を一覧で別の日（12-11）として載せる", { seq: [...b, d, fake], target: fake, w: x.forged, pinned: x.pinned, anchors: listOf([...b], [], { "2026-12-11": d.hash }) }],
    ["一覧の途中の日（12-08）を載せない", { seq: [...b, d, d11], target: d, w: x.w, pinned: x.pinned, anchors: listOf([...b, d, d11], ["2026-12-08"]) }],
    ["一覧の 12-09 が他人の財布の tx を指す", { seq: [...b, d], target: d, w: x.w, pinned: x.pinned, anchors: listOf(b, [], { "2026-12-09": OTHER_TX }) }],
    ["刻印でない取引（送金）が途中", { seq: [...b.slice(0, 3), send(), ...b.slice(3), d], target: d, w: x.w, pinned: x.pinned }],
    ["刻印でない取引が末尾", { seq: [...b, d, send()], target: d, w: x.w, pinned: x.pinned }],
    ["刻印でない失敗した取引", { seq: [...b, d, send({ to: undefined, status: "0x0" })], target: d, w: x.w, pinned: x.pinned }],
    ["一覧に同じ日が2行", { seq: [...b, d, A(DAY, x.w.root)], target: d, w: x.w, pinned: x.pinned, anchors: [...listOf(b), { day: DAY, rootHash: x.w.root, prevRoot: PREV, anchoredTx: d.hash }, { day: DAY, rootHash: x.w.root, prevRoot: PREV, anchoredTx: newHash() }], exactAnchors: true }],
  ];
  for (const [name, o] of cases) {
    const r = await seqRun(o);
    assert.equal(r.verdict, "mismatch", `${name}\n${r.lines.join("\n")}`);
    assert.equal(r.code, 1, name);
    assert.ok(r.lines.some((l) => l.startsWith("FAIL anchor_nonce") || l.startsWith("FAIL base_anchor")), `${name}\n${r.lines.join("\n")}`);
  }
});

test("全 tx の照合: --nonce-check-from を後ろの日にしても始まりは 117 のまま。呼び出しは配列でまとめ、往復の回数は日数で増えない", async () => {
  const x = seqWorld();
  const d = A(DAY, x.w.root);
  const fake = A(DAY, x.forged.root);
  const seq = [...x.before(), d, fake];
  // 4周目 S3b: 指定日を D や D より後にしても、照合は固定の nonce 117 から（後ろへずらして 2 本目を外へ出せない）。
  for (const from of ["2026-12-11", DAY]) {
    const later = await seqRun({ seq, target: d, w: x.w, pinned: x.pinned, nonceCheckFromDay: from });
    assert.equal(later.verdict, "mismatch", `${from}\n${later.lines.join("\n")}`);
    assert.ok(later.lines.some((l) => l.startsWith("FAIL anchor_nonce") && l.includes("nonce 121")), later.lines.join("\n"));
  }

  // 12-07 から 40 日分（全部一覧にある）: 往復は blockNumber・nonce・一覧の tx の 3 回。失敗 tx が混ざれば二分探索の分だけ増える（log）。
  const roundTrips = async (failedEvery: number) => {
    const days: STx[] = [];
    for (let i = 0; i < 40; i += 1) {
      const day = new Date(Date.parse("2026-12-07T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10);
      if (failedEvery > 0 && i % failedEvery === 1) days.push(A(day, undefined, { status: "0x0" }));
      days.push(A(day));
    }
    const batches: number[] = [];
    const { batch } = seqChain(days, { start: 117, batches });
    const r = await checkSignerHistory({ fromDay: "2026-12-07", fromNonce: 117, fromBlockHint: 1_043_200, anchors: listOf(days), batch, nowMs: BLOCK_TIME_MS });
    assert.equal(r.status, "pass", r.detail);
    return batches.length;
  };
  assert.equal(await roundTrips(0), 3);
  assert.ok((await roundTrips(5)) <= 3 + 1 + 25 + 2, "失敗 tx の二分探索は並べて叩く");
  // 一覧の古い日（照合の始まる日より前）が増えても呼び出しは増えない。
  const callsFor = async (extraDays: number) => {
    const batches: number[] = [];
    const { batch } = seqChain(seq.slice(0, 6), { batches });
    const older: DayHead[] = Array.from({ length: extraDays }, (_, i) => ({ day: `2026-11-${String((i % 28) + 1).padStart(2, "0")}`, rootHash: shaHex(`o${i}`), prevRoot: null, anchoredTx: newHash() }));
    const head: DayHead = { day: DAY, rootHash: x.w.root, prevRoot: PREV, anchoredTx: d.hash };
    const r = await checkSignerHistory({ fromDay: "2026-12-07", fromNonce: 117, anchors: [...older.slice(0, 28), ...listOf(seq.slice(0, 5)), head], batch, nowMs: BLOCK_TIME_MS });
    assert.equal(r.status, "pass", r.detail);
    return batches.reduce((a, b) => a + b, 0);
  };
  assert.equal(await callsFor(0), await callsFor(28));
  // 1 回ずつ叩く関数からも同じ形で作れる。
  assert.deepEqual(await batchFromRpc(seqChain(seq).rpc)([{ method: "eth_chainId", params: [] }]), ["0x2105"]);
});

test("4周目 S2 刻印を一覧から隠す: anchoredTx が null でも 117 から財布を走査し、Base にその日の刻印があれば ok を出さない", async () => {
  const x = seqWorld();
  const real = A(DAY, x.w.root);
  const seq = [...x.before(), real];
  const others = listOf(seq).filter((a) => a.day !== DAY);
  const hidden = (w: ReturnType<typeof world>): DayHead => ({ day: DAY, rootHash: w.root, prevRoot: PREV, anchoredTx: null });
  const runHidden = async (o: { w: ReturnType<typeof world>; seq: STx[]; anchors: DayHead[]; nowMs?: number; requireOnchain?: boolean }) => {
    const { rpc, batch } = seqChain(o.seq);
    return runAll({ bundle: o.w.bundle, payload: o.w.payload, head: hidden(o.w), rpc, rpcBatch: batch, pinned: x.pinned, anchors: o.anchors, nowMs: o.nowMs, requireOnchain: o.requireOnchain });
  };
  // 偽の日（root が Base の刻印と違う）を刻印なしとして出す → 48h 以内でも、--require-onchain でも、47h 後でも mismatch。
  for (const nowMs of [DAY_END + 12 * 3_600_000, DAY_END + 47 * 3_600_000]) {
    for (const requireOnchain of [false, true]) {
      const r = await runHidden({ w: x.forged, seq, anchors: [...others, hidden(x.forged)], nowMs, requireOnchain });
      assert.equal(r.verdict, "mismatch", r.lines.join("\n"));
      assert.equal(r.code, 1);
      assert.ok(r.lines.some((l) => l.startsWith("FAIL anchor_nonce") && l.includes("another root than the day bytes you were served")), r.lines.join("\n"));
    }
  }
  // 同じ root でも、一覧が刻印なしと言うなら: 刻印から 4h 以内は retry（一覧のキャッシュ）、過ぎれば mismatch（登録していないと書く）。
  const same = await runHidden({ w: x.w, seq, anchors: [...others, hidden(x.w)], nowMs: BLOCK_TIME_MS + 3_600_000 });
  assert.equal(same.code, 4, same.lines.join("\n"));
  const sameLate = await runHidden({ w: x.w, seq, anchors: [...others, hidden(x.w)], nowMs: BLOCK_TIME_MS + 5 * 3_600_000 });
  assert.equal(sameLate.code, 1, sameLate.lines.join("\n"));
  assert.ok(sameLate.lines.some((l) => l.includes("vet402 has not registered this anchor in its list")), sameLate.lines.join("\n"));
  // 後の日が一覧にあるのに D を刻印なしと言う（4周目 S7 の形）→ すぐ mismatch、理由は「一覧に登録していない」。
  const withLater = [...seq, A("2026-12-11")];
  const s7 = await runHidden({ w: x.w, seq: withLater, anchors: [...listOf(withLater).filter((a) => a.day !== DAY), hidden(x.w)], nowMs: BLOCK_TIME_MS + 3_600_000 });
  assert.equal(s7.code, 1, s7.lines.join("\n"));
  assert.ok(s7.lines.some((l) => l.startsWith("FAIL anchor_nonce") && l.includes("vet402 has not registered this anchor in its list (no anchoredTx for 2026-12-10")), s7.lines.join("\n"));
  // 正直: Base にもその日の刻印が無い → ok (not yet anchored)、走査したと書く。48h を過ぎれば exit 3。
  const none = x.before();
  const honest = await runHidden({ w: x.w, seq: none, anchors: [...listOf(none), hidden(x.w)] });
  assert.equal(honest.code, 0, honest.lines.join("\n"));
  assert.match(honest.verdict, /^ok \(not yet anchored on Base\).*Base has no anchor of this day from the anchor wallet since nonce 117/);
  const late = await runHidden({ w: x.w, seq: none, anchors: [...listOf(none), hidden(x.w)], nowMs: DAY_END + 49 * 3_600_000 });
  assert.equal(late.code, 3, late.lines.join("\n"));
});

test("4周目 S3g/S3e --nonce-check-from: 一覧の日の刻印を後の同 root の刻み直しに向けても、始まりは min(117, その nonce)", async () => {
  const x = seqWorld();
  // nonce 110..: 12-01..12-09、偽の D、12-09 の同 root の刻み直し、本物の D。一覧は 12-09 → 刻み直し、D → 本物。
  const days = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"].map((d) => A(d));
  const fakeD = A(DAY, x.forged.root);
  const re09 = A("2026-12-09");
  const realD = A(DAY, x.w.root);
  const seq = [...days, fakeD, re09, realD]; // 12-07 = nonce 116 だと固定値と合わないので start を 111 にして 12-07 = 117
  const anchors = [...listOf(days).filter((a) => a.day !== "2026-12-09"), { day: "2026-12-09", rootHash: shaHex("r2026-12-09"), prevRoot: null, anchoredTx: re09.hash }];
  for (const from of ["2026-12-09", "2026-12-01", undefined]) {
    const r = await seqRun({ seq, target: realD, w: x.w, pinned: x.pinned, anchors, nonceCheckFromDay: from, start: 111 });
    assert.equal(r.verdict, "mismatch", `${from}\n${r.lines.join("\n")}`);
    assert.ok(r.lines.some((l) => l.startsWith("FAIL anchor_nonce") && l.includes(fakeD.hash)), `${from}\n${r.lines.join("\n")}`);
  }
  // 正直な一覧なら、前の日を指定すればそこから（12-01 = nonce 111）照らして通る。
  const honestSeq = [...days, realD];
  const ok = await seqRun({ seq: honestSeq, target: realD, w: x.w, pinned: x.pinned, nonceCheckFromDay: "2026-12-01", start: 111 });
  assert.equal(ok.code, 0, ok.lines.join("\n"));
  assert.ok(ok.lines.some((l) => l.includes("every signer transaction from nonce 111")), ok.lines.join("\n"));
});

test("4周目 S5b RPC が receipt を null で返す: 失敗扱いにせず error（exit 1・理由つき）。刻印の tx 本体でも同じ", async () => {
  const x = seqWorld();
  const d = A(DAY, x.w.root);
  const seq = [...x.before(), d, A(DAY, x.forged.root)];
  const { rpc } = seqChain(seq);
  const nullFor = (hash: string): JsonRpc => async (m, p) => (m === "eth_getTransactionReceipt" && String((p as unknown[])[0]).toLowerCase() === hash ? null : rpc(m, p));
  const head: DayHead = { day: DAY, rootHash: x.w.root, prevRoot: PREV, anchoredTx: d.hash };
  const anchors = [...listOf(seq).filter((a) => a.day !== DAY), head];
  const second = nullFor(seq[6].hash);
  const r = await runAll({ bundle: x.w.bundle, payload: x.w.payload, head, rpc: second, rpcBatch: batchFromRpc(second), pinned: x.pinned, anchors });
  assert.equal(r.code, 1, r.lines.join("\n"));
  assert.match(r.verdict, /^error \(the RPC returned no receipt for/);
  assert.ok(r.lines.some((l) => l.startsWith("ERROR anchor_nonce")));
  const own = nullFor(d.hash);
  const r2 = await runAll({ bundle: x.w.bundle, payload: x.w.payload, head, rpc: own, rpcBatch: batchFromRpc(own), pinned: x.pinned, anchors });
  assert.equal(r2.code, 1, r2.lines.join("\n"));
  assert.match(r2.verdict, /^error \(the RPC returned no receipt for/);
});

test("4周目 S8 約1年後（2027-12）: from= で 2026-12-07 からの一覧を頼めば偽の失敗にならない。366 行しか返らなければ error で止まる", async () => {
  const x = seqWorld();
  const d = A(DAY, x.w.root);
  const seq: STx[] = [A("2026-12-07"), A("2026-12-08"), A("2026-12-09"), d];
  for (let t = Date.parse("2026-12-11T00:00:00Z"); t <= Date.parse("2027-12-20T00:00:00Z"); t += 86_400_000) seq.push(A(new Date(t).toISOString().slice(0, 10)));
  const { rpc, batch } = seqChain(seq, { start: 117 });
  const head: DayHead = { day: DAY, rootHash: x.w.root, prevRoot: PREV, anchoredTx: d.hash };
  const full = [...listOf(seq).filter((a) => a.day !== DAY), head].sort((a, b) => b.day.localeCompare(a.day));
  assert.ok(full.length > 366);
  const asked: string[] = [];
  const realFetch = globalThis.fetch;
  const serve = (anchors: DayHead[]) =>
    (async (url: string | URL) => {
      const u = new URL(String(url));
      asked.push(u.pathname + u.search);
      if (u.pathname.endsWith("/proof")) return Response.json(x.w.bundle);
      if (u.pathname === "/.well-known/vet402-keys.json") return Response.json({ keys: x.pinned.map((k) => ({ kid: k.kid, x: k.x })) });
      if (u.pathname === "/api/v1/observatory/anchors/day") return new Response(x.w.payload);
      if (u.pathname === "/api/v1/observatory/anchors") return Response.json({ anchors });
      return new Response("nf", { status: 404 });
    }) as typeof fetch;
  const logs: string[] = [];
  const realLog = console.log;
  try {
    console.log = (...a: unknown[]) => void logs.push(a.join(" "));
    globalThis.fetch = serve(full);
    const code = await run(x.w.bundle.purchase_id, "https://vet402.test", { rpc, rpcBatch: batch, pinnedKeys: x.pinned, heldReceipt: { body: x.w.bundle.receipt.receipt, receiptSha256: null } });
    assert.equal(code, 0, logs.join("\n"));
    assert.ok(asked.some((q) => q.startsWith("/api/v1/observatory/anchors?") && q.includes("from=2026-12-07")), asked.join("\n"));
    assert.ok(logs.some((l) => l.startsWith("PASS anchor_nonce") && l.includes(`to ${116 + seq.length}`)), logs.join("\n"));
    globalThis.fetch = serve(full.slice(0, 366));
    await assert.rejects(run(x.w.bundle.purchase_id, "https://vet402.test", { rpc, rpcBatch: batch, pinnedKeys: x.pinned }), /did not return days back to 2026-12-07/);
  } finally {
    globalThis.fetch = realFetch;
    console.log = realLog;
  }
});

test("固定の鍵の valid_from / valid_until を ISO の時刻で書いても、同じ日付なら落ちない", async () => {
  const { priv, pinned } = keyOf();
  const w = world(ids.map((id) => signedReceipt(priv, pinned.kid, id)));
  const head: DayHead = { day: DAY, rootHash: w.root, prevRoot: PREV, anchoredTx: TX };
  const iso = { ...pinned, valid_from: `${DAY}T00:00:00.000Z`, valid_until: "2027-01-01T00:00:00Z" };
  const r = await runAll({ bundle: w.bundle, payload: w.payload, head, rpc: chain({ [TX]: anchorTx(DAY, w.root) }), pinned: [iso] });
  assert.equal(r.verdict, "ok (on-chain)", r.lines.join("\n"));
  const outside = await runAll({ bundle: w.bundle, payload: w.payload, head, rpc: chain({ [TX]: anchorTx(DAY, w.root) }), pinned: [{ ...pinned, valid_until: `${DAY}T23:00:00Z` }] });
  assert.equal(outside.verdict, "mismatch", "valid_until の日は含まない");
});

// 2026-12-09 確認役 5 回目（N1a・N2・N3）
test("5周目 N1a: 正直・封印直後で一覧が封印前のキャッシュ（D の行なし）→ 封印から4時間は retry、過ぎれば mismatch", async () => {
  const x = seqWorld();
  const realD = A(DAY, x.w.root);
  const seq = [A("2026-12-07"), A("2026-12-08"), A("2026-12-09"), realD];
  const { rpc, batch } = seqChain(seq, { start: 117 });
  const anchors = listOf(seq).filter((a) => a.day !== DAY);
  const seal = DAY_END + (10 * 60 + 30) * 60_000;
  const early = await runAll({ bundle: x.w.bundle, payload: x.w.payload, head: null, rpc, rpcBatch: batch, pinned: x.pinned, anchors, nowMs: seal + 3_600_000 });
  assert.equal(early.code, 4, early.lines.join("\n"));
  assert.match(early.verdict, /^retry \(vet402's anchor list does not include 2026-12-10 yet/);
  const late = await runAll({ bundle: x.w.bundle, payload: x.w.payload, head: null, rpc, rpcBatch: batch, pinned: x.pinned, anchors, nowMs: seal + 5 * 3_600_000 });
  assert.equal(late.code, 1, late.lines.join("\n"));
  // 一覧に D より後の日があるのに D の行が無いのはキャッシュでは説明できない → すぐ mismatch
  const withLater = [...anchors, { day: "2026-12-11", rootHash: shaHex("r2026-12-11"), prevRoot: null, anchoredTx: null }];
  const hidden = await runAll({ bundle: x.w.bundle, payload: x.w.payload, head: null, rpc, rpcBatch: batch, pinned: x.pinned, anchors: withLater, nowMs: seal + 3_600_000 });
  assert.equal(hidden.code, 1, hidden.lines.join("\n"));
});

test("5周目 N2: 12/10 より前の日の証明は mismatch・12/07 より前の日を nonce 117 の後に刻み直せば他人の確かめも mismatch", async () => {
  const x = seqWorld();
  const old = { ...x.w.bundle, day: "2026-11-30" } as ProofBundle;
  const r = verifyProofBundle({ purchaseId: old.purchase_id, bundle: old, servedJwks: null, dayPayload: x.w.payload, head: null, pinnedKeys: x.pinned });
  const c = r.checks.find((k) => k.name === "covered_day");
  assert.ok(c && !c.pass, JSON.stringify(r.checks));
  assert.equal(PROOF_FROM_DAY, "2026-12-10");
  const realD = A(DAY, x.w.root);
  const seq = [A("2026-12-07"), A("2026-12-08"), A("2026-11-30", shaHex("forged-1130")), A("2026-12-09"), realD];
  const res = await seqRun({ seq, target: realD, w: x.w, pinned: x.pinned, start: 117, nowMs: DAY_END + 12 * 3_600_000 });
  assert.equal(res.code, 1, res.lines.join("\n"));
  assert.ok(res.lines.some((l) => l.startsWith("FAIL anchor_nonce") && l.includes("a day outside the checked range was anchored again")), res.lines.join("\n"));
});

test("5周目 N3: 照合関数を直接呼んで fromNonce を 117 より後ろにしても始まりは 117", async () => {
  const x = seqWorld();
  const fakeD = A(DAY, x.forged.root);
  const realD = A(DAY, x.w.root);
  const seq = [A("2026-12-07"), A("2026-12-08"), A("2026-12-09"), fakeD, realD];
  const { batch } = seqChain(seq, { start: 117 });
  const L = [...listOf(seq).filter((a) => a.day !== DAY), { day: DAY, rootHash: x.w.root, prevRoot: PREV, anchoredTx: realD.hash }];
  const r = await checkSignerHistory({ fromDay: DAY, fromNonce: 121, anchors: L, batch, nowMs: DAY_END + 12 * 3_600_000 });
  assert.equal(r.status, "mismatch", r.detail);
  assert.equal(r.start ?? 117, 117);
});

test("6周目 B1: 始まりの後に、範囲より前の日の同じ root の写しがあり元の刻印が範囲の前に確かめられれば通す・元と root が違う一覧は落とす", async () => {
  const x = seqWorld();
  const realD = A(DAY, x.w.root);
  const orig1206 = A("2026-12-06");
  // nonce 116: 12/06 の元の刻印（範囲の外）、117: 12/07、118..: 12/08, 12/06 の同じ root の写し, 12/09, D
  const seq = [orig1206, A("2026-12-07"), A("2026-12-08"), A("2026-12-06"), A("2026-12-09"), realD];
  const { batch } = seqChain(seq, { start: 116 });
  const L = [...listOf(seq).filter((a) => a.day !== "2026-12-06"), { day: "2026-12-06", rootHash: orig1206.root!, prevRoot: null, anchoredTx: orig1206.hash }];
  const ok = await checkSignerHistory({ fromDay: "2026-12-07", fromNonce: 117, anchors: L, batch, nowMs: DAY_END + 12 * 3_600_000 });
  assert.equal(ok.status, "pass", ok.detail);
  assert.match(ok.detail, /1 same-root duplicate/);
  // 偽の root で刻み直し、一覧はその日に偽の root と元の（本物の root の）tx を載せる → 元の刻印と root が合わないので落とす
  const forgedSeq = [orig1206, A("2026-12-07"), A("2026-12-08"), A("2026-12-06", shaHex("forged-1206")), A("2026-12-09"), realD];
  const f = seqChain(forgedSeq, { start: 116 });
  const LF = [...listOf(forgedSeq).filter((a) => a.day !== "2026-12-06"), { day: "2026-12-06", rootHash: shaHex("forged-1206"), prevRoot: null, anchoredTx: orig1206.hash }];
  const bad = await checkSignerHistory({ fromDay: "2026-12-07", fromNonce: 117, anchors: LF, batch: f.batch, nowMs: DAY_END + 12 * 3_600_000 });
  assert.equal(bad.status, "mismatch", bad.detail);
  assert.match(bad.detail, /not a same-root copy of that day's earlier anchor/);
});

test("7周目: 封印の時刻前（D+1 10:30 UTC より前）は一覧に D が無くても retry にしない（mismatch）", async () => {
  const x = seqWorld();
  const realD = A(DAY, x.w.root);
  const seq = [A("2026-12-07"), A("2026-12-08"), A("2026-12-09"), realD];
  const { rpc, batch } = seqChain(seq, { start: 117 });
  const anchors = listOf(seq).filter((a) => a.day !== DAY);
  const seal = DAY_END + (10 * 60 + 30) * 60_000;
  const before = await runAll({ bundle: x.w.bundle, payload: x.w.payload, head: null, rpc, rpcBatch: batch, pinned: x.pinned, anchors, nowMs: seal - 60_000 });
  assert.equal(before.code, 1, before.lines.join("\n"));
  const at = await runAll({ bundle: x.w.bundle, payload: x.w.payload, head: null, rpc, rpcBatch: batch, pinned: x.pinned, anchors, nowMs: seal });
  assert.equal(at.code, 4, at.lines.join("\n"));
});
