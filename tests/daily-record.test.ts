// ML-DSA-65 日次台帳署名（2026-12-31）。鍵は試験内で生成する。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import { appendMerkleRootLine, buildReceiptMerkleTree, merkleRootLine } from "@/lib/receipts/inclusion-proof";
import {
  buildDailyRecordMessage,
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
} from "@/lib/signing/daily-record";
import {
  buildDailyRecordMessageCli,
  dailyRecordPinnedKeyWellFormed,
  PINNED_DAILY_RECORD_KEYS,
  verifyDailyRecordChecks,
  type DailyRecordPinnedKey,
} from "../cli/verify-proof";

function testMldsaKey(): {
  privateDerB64: string;
  publicKey: ReturnType<typeof generateKeyPairSync>["publicKey"];
  pinned: DailyRecordPinnedKey;
} {
  if (!mldsa65SupportedInNode()) {
    throw new Error("ML-DSA-65 not supported in this Node");
  }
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
  assert.equal(noPayload.ok, true);
  assert.equal(parseDailyRecordMessage(noPayload.ok ? noPayload.message : "")?.leaf_count, 0);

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

test("signature verifies and one-byte changes fail", { skip: !mldsa65SupportedInNode() }, () => {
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
    bundle: { purchase_id: "p", day: "2026-12-10", receipt: { receipt: {}, receipt_sha256: shaHex("x"), signature: { alg: "ed25519", kid: "k", value: "v" } }, proof: [], merkle_root: shaHex("m"), leaf_count: 0, merkle_root_in_payload: false },
    receiptLineCount: 0,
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
  const fields = merkleFieldsFromSealedPayload("2026-12-09", `{"v":1}\npurchase-receipt:v1:${shas(1)[0]}`);
  assert.equal(fields.ok, true);
  assert.equal(fields.ok && fields.merkle_root_in_payload, false);
});