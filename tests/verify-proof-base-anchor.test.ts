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
  PINNED_SIGNING_KEYS,
  checkCommitments,
  dayRootOf,
  finalVerdict,
  parseAnchorCalldata,
  pinnedKeyIsWellFormed,
  verifyAll,
  verifyBaseAnchor,
  type CommitmentsDoc,
  type DayHead,
  type JsonRpc,
  type PinnedKey,
  type ProofBundle,
} from "../cli/verify-proof";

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

type Tx = { from: string; to: string; input: string; value?: string; status?: string; chainId?: string };
function chain(txs: Record<string, Tx>): JsonRpc {
  return async (method, params) => {
    const hash = String((params as unknown[])[0] ?? "");
    if (method === "eth_chainId") return Object.values(txs)[0]?.chainId ?? "0x2105";
    if (method === "eth_getTransactionByHash") {
      const t = txs[hash];
      return t ? { from: t.from, to: t.to, input: t.input, value: t.value ?? "0x0", blockNumber: "0x10" } : null;
    }
    if (method === "eth_getTransactionReceipt") return txs[hash] ? { status: txs[hash].status ?? "0x1" } : null;
    if (method === "eth_getBlockByNumber") return { timestamp: `0x${Math.floor(Date.parse(`${DAY}T00:00:00Z`) / 1000 + 86_400 + 11 * 3600).toString(16)}` };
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
  head: DayHead;
  rpc: JsonRpc;
  pinned: PinnedKey[];
  served?: { keys: { kid: string; x: string }[] };
  requireOnchain?: boolean;
  getCommitments?: () => Promise<CommitmentsDoc>;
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
  });
}

const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];

test("固定の値: 刻む財布は /commitments の公開値（RwaAnchor の財布ではない）・固定の鍵は形が正しい", () => {
  assert.equal(ANCHOR_SIGNER, COMMITMENTS_ANCHOR_SIGNER);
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
  assert.ok(ok.lines.some((l) => l.startsWith("NOTE not checked")), "照合していないことを毎回出す");

  const pending = await runAll({ bundle: w.bundle, payload: w.payload, head: { ...head, anchoredTx: null }, rpc: chain({}), pinned: [pinned] });
  assert.match(pending.verdict, /^ok \(not yet anchored on Base\).*not against Base/);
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
  const late = finalVerdict(true, { status: "on_chain", detail: "", commitments: null, anchoredAtMs: Date.parse(`${DAY}T00:00:00Z`) + 86_400_000 + 72 * 3_600_000 }, false, { day: DAY });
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
