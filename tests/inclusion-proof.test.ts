// 配達の包含証明（2026-12-08 唸らせる案 ③・段1）の純粋な部分。DB なし。
// 別実装（contracts/stellar-roots/tools/roots.mjs。Celo・Stellar の DeliveryRoots の試験の元）と root・証明が一致すること、
// 1 文字変えると false、奇数の葉、日次 root のバイト列を足す日より前は 1 バイトも変えないこと。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { tree as referenceTree } from "../contracts/stellar-roots/tools/roots.mjs";
import {
  MERKLE_ROOT_LINE_FROM_DAY,
  appendMerkleRootLine,
  buildReceiptMerkleTree,
  foldInclusionProof,
  merkleRootLine,
  readMerkleLinesFromPayload,
  setMerkleRootLineFromDayForTests,
  verifyInclusionProof,
} from "@/lib/receipts/inclusion-proof";
import { foldProof as cliFold } from "../cli/verify-proof";

const shaHex = (s: string) => createHash("sha256").update(s).digest("hex");
const shas = (n: number) => Array.from({ length: n }, (_, i) => shaHex(`receipt-${i}`));

test("別実装（roots.mjs）と root と証明が一致する（葉 1〜9・奇数を含む）", () => {
  for (let n = 1; n <= 9; n++) {
    const sorted = shas(n).sort();
    const ref = referenceTree(sorted.map((h) => Buffer.from(h, "hex")));
    const mine = buildReceiptMerkleTree(shas(n));
    assert.equal(mine.root, ref.root.toString("hex"), `n=${n}`);
    assert.deepEqual(mine.digests, sorted);
    assert.deepEqual(
      mine.proofs,
      ref.proofs.map((p: Buffer[]) => p.map((b) => b.toString("hex"))),
      `n=${n} proofs`,
    );
    for (let i = 0; i < n; i++) {
      assert.ok(verifyInclusionProof(mine.digests[i], mine.proofs[i], mine.root), `n=${n} i=${i}`);
      assert.equal(cliFold(mine.digests[i], mine.proofs[i]), mine.root, "CLI の別の畳み方も同じ root");
    }
  }
});

test("1 文字変えた受領証・別の葉の証明・壊れた証明は通らない", () => {
  const t = buildReceiptMerkleTree(shas(5));
  const [a, b] = t.digests;
  const flipped = (a[0] === "0" ? "1" : "0") + a.slice(1);
  assert.equal(verifyInclusionProof(flipped, t.proofs[0], t.root), false);
  assert.equal(verifyInclusionProof(a, t.proofs[1], t.root), false, "別の葉の証明");
  assert.equal(verifyInclusionProof(b, t.proofs[0], t.root), false);
  assert.equal(verifyInclusionProof(shaHex("not-in-tree"), t.proofs[0], t.root), false, "木に無い受領証");
  assert.equal(foldInclusionProof(a, ["zz"]), null);
  assert.equal(verifyInclusionProof(a, t.proofs[0], "nothex"), false);
});

test("日次のバイト列: 足す日より前・受領証の無い日は 1 バイトも変えない。足す日は末尾に 1 行", () => {
  setMerkleRootLineFromDayForTests(undefined);
  assert.equal(MERKLE_ROOT_LINE_FROM_DAY, "2026-12-10");
  const P = '{"v":1}\npurchase-receipt:v1:' + shas(1)[0];
  assert.equal(appendMerkleRootLine(P, "2026-12-09", shas(3)), P, "足す日より前は元のまま（封印済みの root を変えない）");
  assert.equal(appendMerkleRootLine(P, "2026-12-10", []), P, "受領証の無い日は元のまま");
  const out = appendMerkleRootLine(P, "2026-12-10", shas(3));
  assert.equal(out, `${P}\n${merkleRootLine(buildReceiptMerkleTree(shas(3)).root)}`);
  try {
    setMerkleRootLineFromDayForTests(null);
    assert.equal(appendMerkleRootLine(P, "2027-01-01", shas(3)), P, "null は足さない");
  } finally {
    setMerkleRootLineFromDayForTests(undefined);
  }
});

test("封印したバイト列から受領証の行と root の行を読む", () => {
  const rs = shas(4).sort();
  const root = buildReceiptMerkleTree(rs).root;
  const payload = ['{"v":1}', ...rs.map((r) => `purchase-receipt:v1:${r}`), `merkle-root:v1:${root}`].join("\n");
  assert.deepEqual(readMerkleLinesFromPayload(payload), { receiptSha256s: rs, merkleRoot: root });
  assert.deepEqual(readMerkleLinesFromPayload('{"v":1}'), { receiptSha256s: [], merkleRoot: null });
});
