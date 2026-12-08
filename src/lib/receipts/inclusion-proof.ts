// ============================================================
// 配達の包含証明（2026-12-08 唸らせる案 ③・段1。新しい契約を置かない形）。
//
// 何を言うか: 「この受領証（purchase_receipt.v1）は、その UTC 日に封印した日次 root のバイト列の中の
// merkle-root:v1:<root> に入っている」。証明 1 つと root だけで、手元で確かめられる。
//
// 木の規則は contracts/stellar-roots（Celo・Stellar の DeliveryRoots）と同じ:
//   digest = その日の受領証の receipt_sha256（32 バイト。日次 root の purchase-receipt:v1: の行と同じ値）
//   leaf   = sha256(0x00 || digest)
//   node   = sha256(0x01 || min(a, b) || max(a, b))
//   一段の末尾の奇数の節は、そのまま上へ運ぶ（運んだ段は兄弟を持たない）
//   葉の並び = receipt_sha256 の昇順（日次 root の受領証の行と同じ並び）
// 対を小さい順に並べてから畳むので、証明に左右の印は要らない。
//
// 日次 root のバイト列への足し方: 受領証の行（purchase-receipt:v1:...）の後ろに 1 行
//   merkle-root:v1:<root>
// を足す。鎖の式（sha256(prev ?? "genesis" + "\n" + payload)）は変えない。受領証が無い日は足さない。
// MERKLE_ROOT_LINE_FROM_DAY より前の日は足さない（封印済みの日のバイト列と root を変えない）。
// 形を変えるときは v2 として別の接頭辞にする（v1 の検算を壊さない）。
// ============================================================
import { createHash } from "node:crypto";
import { PURCHASE_RECEIPT_ANCHOR_LINE_PREFIX } from "@/lib/receipts/purchase-receipt";

/** 日次 root のバイト列に足す行の頭。 */
export const MERKLE_ROOT_LINE_PREFIX = "merkle-root:v1:" as const;

/**
 * merkle-root の行を足す最初の UTC 日。これより前の日のバイト列は1バイトも変えない。
 * 日 D は D+1 の 10:30 UTC に封印する。この日付より前に本番へ出ていれば、封印済みの日の root は変わらない。
 * 本番へ出す日がこの日の封印（D+1 10:30 UTC）より遅れるなら、出す前に日付を後ろへずらす。
 */
export const MERKLE_ROOT_LINE_FROM_DAY = "2026-12-10";

let fromDayOverrideForTests: string | null | undefined;

/** 試験だけで使う（今日の日付で受領証を出す試験が、行を足す日を前へ動かす）。undefined で元に戻す。 */
export function setMerkleRootLineFromDayForTests(day: string | null | undefined): void {
  fromDayOverrideForTests = day;
}

/** 行を足す最初の日。null = 足さない。 */
export function merkleRootLineFromDay(): string | null {
  return fromDayOverrideForTests === undefined ? MERKLE_ROOT_LINE_FROM_DAY : fromDayOverrideForTests;
}

export function dayCarriesMerkleRoot(day: string): boolean {
  const from = merkleRootLineFromDay();
  return from !== null && day >= from;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

function sha(...parts: Buffer[]): Buffer {
  return createHash("sha256").update(Buffer.concat(parts)).digest();
}

function digestOf(receiptSha256: string): Buffer {
  if (!SHA256_HEX.test(receiptSha256)) throw new Error("inclusion-proof: not a sha256 hex");
  return Buffer.from(receiptSha256, "hex");
}

/** 葉の値（hex）。 */
export function merkleLeafOf(receiptSha256: string): string {
  return sha(Buffer.from([0]), digestOf(receiptSha256)).toString("hex");
}

export type MerkleTree = {
  /** 葉の並び（receipt_sha256 の昇順） */
  digests: string[];
  root: string;
  /** digests と同じ並び。各葉の兄弟を下から順に（hex） */
  proofs: string[][];
};

/** その日の受領証の receipt_sha256 から木を作る。並びは昇順に揃える。空なら例外。 */
export function buildReceiptMerkleTree(receiptSha256s: readonly string[]): MerkleTree {
  if (receiptSha256s.length === 0) throw new Error("inclusion-proof: a root needs at least one receipt");
  const digests = [...receiptSha256s].sort();
  let level = digests.map((d) => sha(Buffer.from([0]), digestOf(d)));
  const proofs: Buffer[][] = digests.map(() => []);
  const index = digests.map((_, i) => i);
  while (level.length > 1) {
    const next: Buffer[] = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 === level.length) {
        next.push(level[i]);
        continue;
      }
      const [a, b] = Buffer.compare(level[i], level[i + 1]) <= 0 ? [level[i], level[i + 1]] : [level[i + 1], level[i]];
      next.push(sha(Buffer.from([1]), a, b));
    }
    for (let r = 0; r < index.length; r++) {
      const at = index[r];
      const sibling = at % 2 === 0 ? at + 1 : at - 1;
      if (sibling < level.length) proofs[r].push(level[sibling]);
      index[r] = Math.floor(at / 2);
    }
    level = next;
  }
  return { digests, root: level[0].toString("hex"), proofs: proofs.map((p) => p.map((b) => b.toString("hex"))) };
}

/** 証明を葉から畳んだ root（hex）。形が悪ければ null。 */
export function foldInclusionProof(receiptSha256: string, proof: readonly string[]): string | null {
  if (!SHA256_HEX.test(receiptSha256) || !proof.every((p) => typeof p === "string" && SHA256_HEX.test(p))) return null;
  let node = sha(Buffer.from([0]), digestOf(receiptSha256));
  for (const hex of proof) {
    const s = Buffer.from(hex, "hex");
    const [a, b] = Buffer.compare(node, s) <= 0 ? [node, s] : [s, node];
    node = sha(Buffer.from([1]), a, b);
  }
  return node.toString("hex");
}

export function verifyInclusionProof(receiptSha256: string, proof: readonly string[], root: string): boolean {
  return SHA256_HEX.test(root) && foldInclusionProof(receiptSha256, proof) === root;
}

export function merkleRootLine(root: string): string {
  if (!SHA256_HEX.test(root)) throw new Error("merkleRootLine: not a sha256 hex");
  return `${MERKLE_ROOT_LINE_PREFIX}${root}`;
}

/**
 * 日次 root のバイト列（受領証の行まで足したもの）の末尾に merkle-root の行を足す。
 * 足さない日（受領証が無い・MERKLE_ROOT_LINE_FROM_DAY より前）は元のバイト列のまま。
 */
export function appendMerkleRootLine(payload: string, day: string, receiptSha256s: readonly string[]): string {
  if (receiptSha256s.length === 0 || !dayCarriesMerkleRoot(day)) return payload;
  return `${payload}\n${merkleRootLine(buildReceiptMerkleTree(receiptSha256s).root)}`;
}

/** 封印したバイト列から、受領証の行と merkle-root の行を読む。 */
export function readMerkleLinesFromPayload(payload: string): { receiptSha256s: string[]; merkleRoot: string | null } {
  const receiptSha256s: string[] = [];
  let merkleRoot: string | null = null;
  for (const line of payload.split("\n")) {
    if (line.startsWith(PURCHASE_RECEIPT_ANCHOR_LINE_PREFIX)) {
      const v = line.slice(PURCHASE_RECEIPT_ANCHOR_LINE_PREFIX.length);
      if (SHA256_HEX.test(v)) receiptSha256s.push(v);
    } else if (line.startsWith(MERKLE_ROOT_LINE_PREFIX)) {
      const v = line.slice(MERKLE_ROOT_LINE_PREFIX.length);
      if (SHA256_HEX.test(v)) merkleRoot = v;
    }
  }
  return { receiptSha256s, merkleRoot };
}

/** 公開の本文に載せる木の規則（CLI と別実装が同じ規則で作り直せるように）。 */
export const INCLUSION_PROOF_RULE = {
  scheme: "vet402-receipt-merkle.v1",
  digest: "receipt_sha256 (32 bytes, the value on the purchase-receipt:v1: line of the day payload)",
  leaf: "sha256(0x00 || digest)",
  node: "sha256(0x01 || min(a, b) || max(a, b))",
  odd: "an odd node at the end of a level is carried up unchanged and has no sibling in the proof",
  order: "leaves in ascending receipt_sha256 order",
  day_line: `${MERKLE_ROOT_LINE_PREFIX}<root>, the last line of the day payload`,
  day_root: 'sha256((prev_root ?? "genesis") + "\\n" + day payload)',
} as const;
