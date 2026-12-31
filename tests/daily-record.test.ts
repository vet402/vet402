// ML-DSA-65 日次台帳署名（2026-12-31）。鍵は試験内で生成する。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { appendMerkleRootLine, buildReceiptMerkleTree, merkleRootLine } from "@/lib/receipts/inclusion-proof";
import { jcsSerialize } from "@/lib/signing/jcs";
import {
  buildDailyRecordMessage,
  getDailyRecordPublicKeys,
  HISTORICAL_DAILY_RECORD_KEYS,
  kidFromMldsaPublicKey,
  loadDailyRecordSigningKey,
  merkleFieldsFromSealedPayload,
  mldsa65SupportedInNode,
  parseDailyRecordMessage,
  prepareDailyRecordMessage,
  resetDailyRecordSigningCacheForTests,
  rootHashOfSealedPayload,
  signDailyRecordMessage,
  verifyDailyRecordSignature,
  type DailyRecordPublicKey,
} from "@/lib/signing/daily-record";
import {
  buildDailyRecordMessageCli,
  dailyRecordPinnedKeyWellFormed,
  nodeSupportsMldsa65,
  PINNED_DAILY_RECORD_KEYS,
  run,
  verifyAll,
  verifyProofBundle,
  verifyDailyRecordChecks,
  type DailyRecordPinnedKey,
  type DayHead,
  type ProofBundle,
} from "../cli/verify-proof";

function requireMldsa(): void {
  if (!mldsa65SupportedInNode()) assert.fail("ML-DSA-65 requires Node 24.7+");
}

function testMldsaKey(): {
  privateDerB64: string;
  publicKey: ReturnType<typeof generateKeyPairSync>["publicKey"];
  pinned: DailyRecordPinnedKey;
} {
  requireMldsa();
  const { privateKey, publicKey } = generateKeyPairSync("ml-dsa-65");
  const privateDerB64 = privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  const raw = Buffer.from((publicKey.export({ format: "jwk" }) as { pub: string }).pub, "base64url");
  const kid = createHash("sha256").update(raw).digest("hex").slice(0, 16);
  const pinned: DailyRecordPinnedKey = {
    alg: "ML-DSA-65",
    kid,
    public_key: raw.toString("base64url"),
    valid_from: null,
    valid_until: null,
  };
  return { privateDerB64, publicKey, pinned };
}

const shaHex = (s: string) => createHash("sha256").update(s).digest("hex");
const shas = (n: number) => Array.from({ length: n }, (_, i) => shaHex(`r-${i}`));

const DAY = "2026-12-10";
const PRE_10 = "2026-12-09";
const PREV = shaHex("prev");
const PURCHASE = "11111111-1111-4111-8111-111111111111";

function edKey(): { priv: KeyObject; kid: string; x: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const x = (publicKey.export({ format: "jwk" }) as { x: string }).x;
  const kid = createHash("sha256").update(Buffer.from(x, "base64url")).digest("hex").slice(0, 16);
  return { priv: privateKey, kid, x };
}

function signedReceipt(priv: KeyObject, kid: string, purchaseId: string, day: string) {
  const receipt = { type: "purchase_receipt.v1", purchase_id: purchaseId, amount_paid: "1000", issued_at: `${day}T11:00:00.000Z` };
  const text = `vet402-purchase-receipt.v1.${jcsSerialize(receipt)}`;
  return {
    receipt,
    receipt_sha256: shaHex(text),
    signature: { alg: "ed25519", kid, value: sign(null, Buffer.from(text, "utf8"), priv).toString("base64url") },
  };
}

function sealedWorld(day: string, withMerkleLine: boolean) {
  const { priv, kid } = edKey();
  const r1 = signedReceipt(priv, kid, PURCHASE, day);
  const r2 = signedReceipt(priv, kid, "22222222-2222-4222-8222-222222222222", day);
  const rs = [r1.receipt_sha256, r2.receipt_sha256].sort();
  const tree = buildReceiptMerkleTree(rs);
  let payload =
    `{"v":1,"day":"${day}","rows":[]}\n` + rs.map((s) => `purchase-receipt:v1:${s}`).join("\n");
  if (withMerkleLine) payload = appendMerkleRootLine(payload, day, rs);
  const target = r1;
  const bundle: ProofBundle = {
    purchase_id: PURCHASE,
    day,
    receipt: target,
    proof: tree.proofs[tree.digests.indexOf(target.receipt_sha256)],
    merkle_root: tree.root,
    leaf_count: tree.digests.length,
    merkle_root_in_payload: withMerkleLine,
    daily_signature_url: "https://evil.example/fake-signature",
  };
  const root = createHash("sha256").update(PREV).update("\n").update(payload).digest("hex");
  const pubX = (priv.export({ format: "jwk" }) as { x: string }).x;
  return { payload, bundle, root, tree, priv, kid, pinnedEd: { kid, x: pubX, valid_from: null, valid_until: null } };
}

function dailyDoc(
  day: string,
  root: string,
  tree: ReturnType<typeof buildReceiptMerkleTree>,
  inPayload: boolean,
  pinned: DailyRecordPinnedKey,
  privateDerB64: string,
) {
  resetDailyRecordSigningCacheForTests();
  process.env.VET402_DAILY_RECORD_MLDSA_KEY = privateDerB64;
  const message = buildDailyRecordMessage({
    day,
    root_hash: root,
    prev_root: PREV,
    merkle_root: tree.digests.length ? tree.root : null,
    leaf_count: tree.digests.length,
    merkle_root_in_payload: inPayload,
  });
  const loaded = loadDailyRecordSigningKey();
  assert.ok(loaded);
  const signed = signDailyRecordMessage(message, loaded!);
  assert.ok(signed);
  return { message, alg: "ML-DSA-65" as const, kid: pinned.kid, signature: signed!.signature };
}

async function verifyHarness(o: {
  bundle: ProofBundle;
  payload: string;
  head: DayHead | null;
  pinnedEd: { kid: string; x: string; valid_from: string | null; valid_until: string | null };
  dailyKeys?: DailyRecordPinnedKey[];
  dailySignature?: ReturnType<typeof dailyDoc> | null;
  anchors?: DayHead[];
  nowMs?: number;
}) {
  const defaultNow = Date.parse(`${o.bundle.day}T00:00:00Z`) + 86_400_000 + 12 * 3_600_000;
  return verifyAll({
    purchaseId: o.bundle.purchase_id,
    bundle: o.bundle,
    servedJwks: { keys: [{ kid: o.pinnedEd.kid, x: o.pinnedEd.x }] },
    dayPayload: o.payload,
    head: o.head,
    rpc: async () => null,
    requireOnchain: false,
    pinnedKeys: [o.pinnedEd],
    dailyKeys: o.dailyKeys ?? [],
    dailySignature: o.dailySignature ?? null,
    getCommitments: async () => ({}),
    heldReceipt: null,
    anchors: o.anchors,
    nowMs: o.nowMs ?? defaultNow,
  });
}

function withNodeVersion<T>(version: string, fn: () => T): T {
  const desc = Object.getOwnPropertyDescriptor(process.versions, "node");
  Object.defineProperty(process.versions, "node", { value: version, configurable: true, enumerable: true });
  try {
    return fn();
  } finally {
    if (desc) Object.defineProperty(process.versions, "node", desc);
    else delete (process.versions as { node?: string }).node;
  }
}

/** 最後の1文字を、必ず元と違う文字に替える（固定の文字だと、元が同じ時に改ざんにならない）。 */
function withOtherLastChar(signature: string): string {
  return `${signature.slice(0, -1)}${signature.endsWith("x") ? "y" : "x"}`;
}

test("JCS message: receipts, no receipts, no sealed payload, merkle line mismatch", () => {
  const prev = shaHex("prev");
  const root = shaHex("root");
  const rs = shas(2).sort();
  const tree = buildReceiptMerkleTree(rs);
  const payload = appendMerkleRootLine(
    `{"v":1}\n` + rs.map((r) => `purchase-receipt:v1:${r}`).join("\n"),
    "2026-12-10",
    rs,
  );
  const ok = prepareDailyRecordMessage({
    day: "2026-12-10",
    root_hash: rootHashOfSealedPayload(prev, payload),
    prev_root: prev,
    sealed_payload: payload,
  });
  assert.equal(ok.ok, true);
  const parsed = parseDailyRecordMessage(ok.ok ? ok.message : "");
  assert.equal(parsed?.merkle_root, tree.root);
  assert.equal(parsed?.merkle_root_in_payload, true);

  const ledgerOnly = '{"v":1}';
  const noReceipts = prepareDailyRecordMessage({
    day: "2026-12-10",
    root_hash: rootHashOfSealedPayload(prev, ledgerOnly),
    prev_root: prev,
    sealed_payload: ledgerOnly,
  });
  assert.equal(noReceipts.ok, true);
  assert.equal(parseDailyRecordMessage(noReceipts.ok ? noReceipts.message : "")?.merkle_root, null);

  const noPayload = prepareDailyRecordMessage({
    day: "2026-12-10",
    root_hash: root,
    prev_root: prev,
    sealed_payload: null,
  });
  assert.deepEqual(noPayload, { ok: false, reason: "no_sealed_payload" });

  const badLine =
    `{"v":1}\n` + rs.map((r) => `purchase-receipt:v1:${r}`).join("\n") + "\n" + merkleRootLine(shaHex("wrong"));
  const mismatch = prepareDailyRecordMessage({
    day: "2026-12-10",
    root_hash: rootHashOfSealedPayload(prev, badLine),
    prev_root: prev,
    sealed_payload: badLine,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.ok ? "" : mismatch.reason, "merkle_line_mismatch");

  const rootMismatch = prepareDailyRecordMessage({
    day: "2026-12-10",
    root_hash: shaHex("wrong-root"),
    prev_root: prev,
    sealed_payload: payload,
  });
  assert.equal(rootMismatch.ok, false);
  assert.equal(rootMismatch.ok ? "" : rootMismatch.reason, "sealed_payload_root_mismatch");
});

test("missing, broken, and wrong-type signing keys do not sign", () => {
  resetDailyRecordSigningCacheForTests();
  delete process.env.VET402_DAILY_RECORD_MLDSA_KEY;
  assert.equal(loadDailyRecordSigningKey(), null);

  resetDailyRecordSigningCacheForTests();
  process.env.VET402_DAILY_RECORD_MLDSA_KEY = "not-base64-key!!!";
  assert.equal(loadDailyRecordSigningKey(), null);

  resetDailyRecordSigningCacheForTests();
  const ed = generateKeyPairSync("ed25519");
  process.env.VET402_DAILY_RECORD_MLDSA_KEY = ed.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  assert.equal(loadDailyRecordSigningKey(), null);
});

test("signature verifies and one-byte changes fail", () => {
  requireMldsa();
  const { privateDerB64, publicKey, pinned } = testMldsaKey();
  resetDailyRecordSigningCacheForTests();
  process.env.VET402_DAILY_RECORD_MLDSA_KEY = privateDerB64;
  const loaded = loadDailyRecordSigningKey();
  assert.ok(loaded);
  assert.equal(loaded!.kid, pinned.kid);
  const message = buildDailyRecordMessage({
    day: "2026-12-10",
    root_hash: shaHex("r"),
    prev_root: null,
    merkle_root: null,
    leaf_count: 0,
    merkle_root_in_payload: false,
  });
  const signed = signDailyRecordMessage(message, loaded!);
  assert.ok(signed);
  assert.ok(verifyDailyRecordSignature(message, signed!.signature, publicKey));
  assert.equal(verifyDailyRecordSignature(message + "x", signed!.signature, publicKey), false);
  const other = generateKeyPairSync("ml-dsa-65").publicKey;
  assert.equal(verifyDailyRecordSignature(message, signed!.signature, other), false);
  const tampered = sign(null, Buffer.from(message, "utf8"), generateKeyPairSync("ml-dsa-65").privateKey).toString("base64url");
  assert.equal(verifyDailyRecordSignature(message, tampered, publicKey), false);

  assert.ok(dailyRecordPinnedKeyWellFormed(pinned));
  const checks = verifyDailyRecordChecks({
    daily: { message, alg: "ML-DSA-65", kid: pinned.kid, signature: signed!.signature },
    dailyKeys: [pinned],
    head: { day: "2026-12-10", rootHash: shaHex("r"), prevRoot: null },
    bundle: {
      purchase_id: "p",
      day: "2026-12-10",
      receipt: { receipt: {}, receipt_sha256: shaHex("x"), signature: { alg: "ed25519", kid: "k", value: "v" } },
      proof: [],
      merkle_root: shaHex("m"),
      leaf_count: 0,
      merkle_root_in_payload: false,
    },
    receiptLineCount: 0,
    rootLineCount: 0,
    rebuiltMerkle: null,
  });
  assert.ok(checks.every((c) => c.pass));

  const cliMsg = buildDailyRecordMessageCli({
    day: "2026-12-10",
    root_hash: shaHex("r"),
    prev_root: null,
    merkle_root: null,
    leaf_count: 0,
    merkle_root_in_payload: false,
  });
  assert.equal(cliMsg, message);
  assert.deepEqual(PINNED_DAILY_RECORD_KEYS, []);
  assert.ok(kidFromMldsaPublicKey(publicKey) === pinned.kid);
  const fields = merkleFieldsFromSealedPayload(`{"v":1}\npurchase-receipt:v1:${shas(1)[0]}`, PRE_10);
  assert.equal(fields.ok, true);
  assert.equal(fields.ok && fields.merkle_root_in_payload, false);
});

test("12/10 以降: 受領証ありで merkle 行なしは merkle_line_mismatch、0 枚は null", () => {
  const prev = shaHex("prev");
  const rs = shas(2).sort();
  const payload = `{"v":1}\n` + rs.map((r) => `purchase-receipt:v1:${r}`).join("\n");
  const noLine = prepareDailyRecordMessage({
    day: DAY,
    root_hash: rootHashOfSealedPayload(prev, payload),
    prev_root: prev,
    sealed_payload: payload,
  });
  assert.equal(noLine.ok, false);
  assert.equal(noLine.ok ? "" : noLine.reason, "merkle_line_mismatch");

  const preOk = prepareDailyRecordMessage({
    day: PRE_10,
    root_hash: rootHashOfSealedPayload(prev, payload),
    prev_root: prev,
    sealed_payload: payload,
  });
  assert.equal(preOk.ok, true);

  const ledgerOnly = '{"v":1}';
  const empty = prepareDailyRecordMessage({
    day: DAY,
    root_hash: rootHashOfSealedPayload(prev, ledgerOnly),
    prev_root: prev,
    sealed_payload: ledgerOnly,
  });
  assert.equal(empty.ok, true);
  assert.equal(parseDailyRecordMessage(empty.ok ? empty.message : "")?.merkle_root, null);
});

test("getDailyRecordPublicKeys: HISTORICAL と env の鍵を kid で dedupe", () => {
  requireMldsa();
  const mldsa = testMldsaKey();
  const hist = HISTORICAL_DAILY_RECORD_KEYS as DailyRecordPublicKey[];
  const saved = hist.slice();
  hist.push({
    alg: "ML-DSA-65",
    kid: "hist111111111111",
    public_key: mldsa.pinned.public_key,
    valid_from: null,
    valid_until: null,
  });
  try {
    resetDailyRecordSigningCacheForTests();
    process.env.VET402_DAILY_RECORD_MLDSA_KEY = mldsa.privateDerB64;
    const keys = getDailyRecordPublicKeys();
    assert.equal(keys.length, 2);
    assert.ok(keys.some((k) => k.kid === "hist111111111111"));
    assert.ok(keys.some((k) => k.kid === mldsa.pinned.kid));
  } finally {
    hist.length = 0;
    hist.push(...saved);
    delete process.env.VET402_DAILY_RECORD_MLDSA_KEY;
    resetDailyRecordSigningCacheForTests();
  }
});

test("verifyAll: 12/10 以降は日次の3行が PASS で、鍵なしと同じ全体結果", async () => {
  requireMldsa();
  const mldsa = testMldsaKey();
  const w = sealedWorld(DAY, true);
  const head: DayHead = { day: DAY, rootHash: w.root, prevRoot: PREV, anchoredTx: null };
  const daily = dailyDoc(DAY, w.root, w.tree, true, mldsa.pinned, mldsa.privateDerB64);

  const without = await verifyHarness({ bundle: w.bundle, payload: w.payload, head, pinnedEd: w.pinnedEd, dailyKeys: [] });
  const withDaily = await verifyHarness({
    bundle: w.bundle,
    payload: w.payload,
    head,
    pinnedEd: w.pinnedEd,
    dailyKeys: [mldsa.pinned],
    dailySignature: daily,
  });

  for (const name of ["daily_record_message", "daily_record_message_exact", "daily_record_signature"] as const) {
    assert.ok(withDaily.lines.some((l) => l.startsWith(`PASS ${name} `)), name);
  }
  assert.equal(without.verdict, withDaily.verdict);
  assert.equal(without.code, withDaily.code);
});

test("verifyAll: 日次まわりの改ざんで全体が mismatch", async () => {
  requireMldsa();
  const mldsa = testMldsaKey();
  const w = sealedWorld(DAY, true);
  const head: DayHead = { day: DAY, rootHash: w.root, prevRoot: PREV, anchoredTx: null };
  const daily = dailyDoc(DAY, w.root, w.tree, true, mldsa.pinned, mldsa.privateDerB64);

  const tamperCases: { label: string; daily?: typeof daily; bundle?: ProofBundle; keys?: DailyRecordPinnedKey[] }[] = [
    {
      label: "signature char",
      daily: { ...daily, signature: withOtherLastChar(daily.signature) },
    },
    { label: "leaf_count in message", daily: { ...daily, message: daily.message.replace(`"leaf_count":2`, `"leaf_count":3`) } },
    {
      label: "merkle_root in message",
      daily: {
        ...daily,
        message: daily.message.replace(`"merkle_root":"${w.tree.root}"`, `"merkle_root":"${"a".repeat(64)}"`),
      },
    },
    {
      label: "merkle_root_in_payload in message",
      daily: { ...daily, message: daily.message.replace(`"merkle_root_in_payload":true`, `"merkle_root_in_payload":false`) },
    },
    { label: "day in message", daily: { ...daily, message: daily.message.replace(`"day":"${DAY}"`, `"day":"2026-12-11"`) } },
    {
      label: "other key",
      keys: [
        (() => {
          const o = testMldsaKey();
          return o.pinned;
        })(),
      ],
    },
    { label: "null signature", daily: null as unknown as typeof daily },
    {
      label: "valid_until past",
      keys: [{ ...mldsa.pinned, valid_until: `${DAY}T00:00:00.000Z` }],
    },
  ];

  for (const c of tamperCases) {
    const r = await verifyHarness({
      bundle: c.bundle ?? w.bundle,
      payload: w.payload,
      head,
      pinnedEd: w.pinnedEd,
      dailyKeys: c.keys ?? [mldsa.pinned],
      dailySignature: c.daily === undefined ? daily : c.daily,
    });
    assert.equal(r.verdict, "mismatch", c.label);
  }
});

test("verifyProofBundle: 束の leaf_count と merkle_root_in_payload を嘘にしても文が正しければ日次の message は PASS", async () => {
  requireMldsa();
  const mldsa = testMldsaKey();
  const w = sealedWorld(DAY, true);
  const head: DayHead = { day: DAY, rootHash: w.root, prevRoot: PREV, anchoredTx: null };
  const daily = dailyDoc(DAY, w.root, w.tree, true, mldsa.pinned, mldsa.privateDerB64);
  const lyingBundle: ProofBundle = {
    ...w.bundle,
    leaf_count: 99,
    merkle_root_in_payload: false,
  };
  const lines = w.payload.split("\n");
  const receiptCount = lines.filter((l) => l.startsWith("purchase-receipt:v1:")).length;
  const rootCount = lines.filter((l) => l.startsWith("merkle-root:v1:")).length;
  const checks = verifyDailyRecordChecks({
    daily,
    dailyKeys: [mldsa.pinned],
    head,
    bundle: lyingBundle,
    receiptLineCount: receiptCount,
    rootLineCount: rootCount,
    rebuiltMerkle: w.tree.root,
  });
  assert.equal(checks.find((c) => c.name === "daily_record_message")?.pass, true);
  assert.equal(checks.find((c) => c.name === "daily_record_message_exact")?.pass, true);
  assert.equal(checks.find((c) => c.name === "daily_record_signature")?.pass, true);

  const pre = sealedWorld(PRE_10, false);
  const preHead: DayHead = { day: PRE_10, rootHash: pre.root, prevRoot: PREV, anchoredTx: null };
  const preDaily = dailyDoc(PRE_10, pre.root, pre.tree, false, mldsa.pinned, mldsa.privateDerB64);
  const preLying: ProofBundle = { ...pre.bundle, merkle_root_in_payload: true, leaf_count: 0 };
  const preChecks = verifyDailyRecordChecks({
    daily: preDaily,
    dailyKeys: [mldsa.pinned],
    head: preHead,
    bundle: preLying,
    receiptLineCount: 2,
    rootLineCount: 0,
    rebuiltMerkle: pre.tree.root,
  });
  assert.equal(preChecks.find((c) => c.name === "daily_record_message")?.pass, true);
});

test("12/10 より前: 鍵なしは covered_day が FAIL、正しい署名で通り、違えば落ちる", async () => {
  requireMldsa();
  const mldsa = testMldsaKey();
  const w = sealedWorld(PRE_10, false);
  const head: DayHead = { day: PRE_10, rootHash: w.root, prevRoot: PREV, anchoredTx: null };
  const daily = dailyDoc(PRE_10, w.root, w.tree, false, mldsa.pinned, mldsa.privateDerB64);

  const noKey = verifyProofBundle({
    purchaseId: w.bundle.purchase_id,
    bundle: w.bundle,
    servedJwks: null,
    dayPayload: w.payload,
    head,
    pinnedKeys: [],
    dailyKeys: [],
  });
  assert.equal(noKey.checks.find((c) => c.name === "covered_day")?.pass, false);

  const ok = await verifyHarness({
    bundle: w.bundle,
    payload: w.payload,
    head,
    pinnedEd: w.pinnedEd,
    dailyKeys: [mldsa.pinned],
    dailySignature: daily,
  });
  assert.match(ok.verdict, /^ok /);

  const bundleOnly = verifyProofBundle({
    purchaseId: w.bundle.purchase_id,
    bundle: w.bundle,
    servedJwks: null,
    dayPayload: w.payload,
    head,
    pinnedKeys: [],
    dailyKeys: [mldsa.pinned],
  });
  assert.equal(bundleOnly.checks.find((c) => c.name === "covered_day")?.pass, true);

  const bad = await verifyHarness({
    bundle: w.bundle,
    payload: w.payload,
    head,
    pinnedEd: w.pinnedEd,
    dailyKeys: [mldsa.pinned],
    dailySignature: { ...daily, signature: withOtherLastChar(daily.signature) },
  });
  assert.equal(bad.verdict, "mismatch");
});

test("Node が ML-DSA 非対応のとき SKIP 行、12/10 以降は鍵なしと同じ、以前の日は通らない", async () => {
  requireMldsa();
  const mldsa = testMldsaKey();
  const post = sealedWorld(DAY, true);
  const postHead: DayHead = { day: DAY, rootHash: post.root, prevRoot: PREV, anchoredTx: null };
  const postDaily = dailyDoc(DAY, post.root, post.tree, true, mldsa.pinned, mldsa.privateDerB64);

  const pre = sealedWorld(PRE_10, false);
  const preHead: DayHead = { day: PRE_10, rootHash: pre.root, prevRoot: PREV, anchoredTx: null };
  const preDaily = dailyDoc(PRE_10, pre.root, pre.tree, false, mldsa.pinned, mldsa.privateDerB64);

  const rPost = await withNodeVersion("20.0.0", () =>
    verifyHarness({
      bundle: post.bundle,
      payload: post.payload,
      head: postHead,
      pinnedEd: post.pinnedEd,
      dailyKeys: [mldsa.pinned],
      dailySignature: postDaily,
    }),
  );
  const rPostNoKeys = await withNodeVersion("20.0.0", () =>
    verifyHarness({ bundle: post.bundle, payload: post.payload, head: postHead, pinnedEd: post.pinnedEd, dailyKeys: [] }),
  );
  assert.ok(rPost.lines.some((l) => l.startsWith("SKIP daily_record_signature")));
  assert.ok(!/^ok /.test(rPost.verdict));
  assert.ok(/^ok /.test(rPostNoKeys.verdict));
  assert.equal(nodeSupportsMldsa65(), true);

  const rPre = await withNodeVersion("20.0.0", () =>
    verifyHarness({
      bundle: pre.bundle,
      payload: pre.payload,
      head: preHead,
      pinnedEd: pre.pinnedEd,
      dailyKeys: [mldsa.pinned],
      dailySignature: preDaily,
    }),
  );
  assert.ok(rPre.lines.some((l) => l.startsWith("SKIP daily_record_signature")));
  assert.equal(rPre.verdict, "mismatch");
  assert.equal(
    withNodeVersion("20.0.0", () =>
      verifyProofBundle({
        purchaseId: pre.bundle.purchase_id,
        bundle: pre.bundle,
        servedJwks: null,
        dayPayload: pre.payload,
        head: preHead,
        pinnedKeys: [],
        dailyKeys: [mldsa.pinned],
      }).checks.find((c) => c.name === "covered_day")?.pass,
    ),
    false,
  );
});

test("verifyAll: head が null で日次署名欠如のとき retry にならず mismatch", async () => {
  requireMldsa();
  const mldsa = testMldsaKey();
  const w = sealedWorld(DAY, true);
  const r = await verifyHarness({
    bundle: w.bundle,
    payload: w.payload,
    head: null,
    pinnedEd: w.pinnedEd,
    dailyKeys: [mldsa.pinned],
    dailySignature: null,
  });
  assert.equal(r.verdict, "mismatch");
  assert.equal(r.code, 1);
  assert.ok(!r.lines.some((l) => l.startsWith("retry ")));

  const okRetry = await verifyHarness({
    bundle: w.bundle,
    payload: w.payload,
    head: null,
    pinnedEd: w.pinnedEd,
    dailyKeys: [],
    dailySignature: null,
    anchors: [{ day: "2026-12-09", rootHash: "9".repeat(64), prevRoot: null, anchoredTx: null }],
  });
  assert.ok(okRetry.lines.some((l) => l.startsWith("retry ")));
});

test("verifyAll: 一覧にこの日の行がまだ無く日次署名が正しければ retry、署名か文か封印が違えば mismatch", async () => {
  requireMldsa();
  const mldsa = testMldsaKey();
  const w = sealedWorld(DAY, true);
  const good = dailyDoc(DAY, w.root, w.tree, true, mldsa.pinned, mldsa.privateDerB64);
  const anchors: DayHead[] = [{ day: "2026-12-09", rootHash: PREV, prevRoot: null, anchoredTx: null }];
  const go = (dailySignature: typeof good) =>
    verifyHarness({ bundle: w.bundle, payload: w.payload, head: null, pinnedEd: w.pinnedEd, dailyKeys: [mldsa.pinned], dailySignature, anchors });
  const ok = await go(good);
  assert.ok(ok.lines.some((l) => l.startsWith("retry ")), ok.lines.join("\n"));
  assert.ok(!/^ok /.test(ok.verdict));
  assert.ok(ok.lines.some((l) => l.startsWith("PASS daily_record_message ") && l.includes("no row for this day yet")));

  const flipped = (good.signature[0] === "A" ? "B" : "A") + good.signature.slice(1);
  const otherRoot = dailyDoc(DAY, "5".repeat(64), w.tree, true, mldsa.pinned, mldsa.privateDerB64); // 鍵は本物、root が封印と違う
  for (const bad of [{ ...good, signature: flipped }, otherRoot]) {
    const r = await go(bad);
    assert.equal(r.verdict, "mismatch");
    assert.ok(!r.lines.some((l) => l.startsWith("retry ")));
  }
});

test("run: daily_signature_url を開かず base の signature だけ。503 は error、404 は mismatch", async () => {
  requireMldsa();
  const mldsa = testMldsaKey();
  const w = sealedWorld(DAY, true);
  const head: DayHead = { day: DAY, rootHash: w.root, prevRoot: PREV, anchoredTx: null };
  const daily = dailyDoc(DAY, w.root, w.tree, true, mldsa.pinned, mldsa.privateDerB64);
  const base = "https://vet402.example.test";
  const urls: string[] = [];

  const mkFetch =
    (sigStatus: number): typeof fetch =>
    (async (input: string | URL | Request) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/proof")) {
        return new Response(JSON.stringify(w.bundle), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.includes("/.well-known/vet402-keys.json")) {
        return new Response(JSON.stringify({ keys: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.includes("/observatory/anchors/day")) {
        return new Response(w.payload, { status: 200, headers: { "content-type": "text/plain" } });
      }
      if (url.includes("/observatory/anchors?")) {
        const chainHeads: DayHead[] = [
          { day: "2026-12-07", rootHash: "7".repeat(64), prevRoot: null, anchoredTx: null },
          { day: "2026-12-08", rootHash: "8".repeat(64), prevRoot: "7".repeat(64), anchoredTx: null },
          { day: "2026-12-09", rootHash: "9".repeat(64), prevRoot: "8".repeat(64), anchoredTx: null },
          head,
        ];
        return new Response(JSON.stringify({ anchors: chainHeads }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.includes("/observatory/anchors/signature")) {
        if (sigStatus === 200) {
          return new Response(JSON.stringify(daily), { status: 200, headers: { "content-type": "application/json" } });
        }
        return new Response("x", { status: sigStatus });
      }
      if (url.includes("/commitments")) {
        return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
      }
      throw new Error(`unexpected ${url}`);
    }) as typeof fetch;

  const origFetch = globalThis.fetch;
  const origLog = console.log;
  const out: string[] = [];
  globalThis.fetch = mkFetch(200);
  console.log = (...a: unknown[]) => out.push(a.join(" "));
  try {
    const code = await run(PURCHASE, base, { dailyKeys: [mldsa.pinned], pinnedKeys: [] });
    assert.equal(code, 1);
    assert.ok(urls.some((u) => u.startsWith(`${base}/api/v1/observatory/anchors/signature`)));
    assert.equal(urls.some((u) => u.includes("evil.example")), false);
  } finally {
    globalThis.fetch = origFetch;
    console.log = origLog;
  }

  urls.length = 0;
  out.length = 0;
  globalThis.fetch = mkFetch(404);
  console.log = (...a: unknown[]) => out.push(a.join(" "));
  try {
    const code404 = await run(PURCHASE, base, { dailyKeys: [mldsa.pinned], pinnedKeys: [] });
    assert.equal(code404, 1);
    assert.equal(out.at(-1), "mismatch");
  } finally {
    globalThis.fetch = origFetch;
    console.log = origLog;
  }

  out.length = 0;
  globalThis.fetch = mkFetch(503);
  console.log = (...a: unknown[]) => out.push(a.join(" "));
  try {
    let err: unknown = null;
    try {
      await run(PURCHASE, base, { dailyKeys: [mldsa.pinned], pinnedKeys: [] });
    } catch (e) {
      err = e;
    }
    assert.ok(err);
    assert.match(String(err), /HTTP 503/);
  } finally {
    globalThis.fetch = origFetch;
    console.log = origLog;
  }
});