// ============================================================
// 包含証明の読み出し（2026-12-08 唸らせる案 ③・段1）。規則は inclusion-proof.ts。
//
// 証明は封印したバイト列（ledger_anchors.sealed_payload）から作る。今の受領証の表から木を作り直さない:
// 封印した後に受領証が増えても、証明は封印したときの root に対するものでなければ検算が通らない。
// 封印したバイト列に merkle-root の行が無い日（行を足す前に封印した日）は、日次の ML-DSA 署名が無ければ証明を出さない。
// 表は読むだけ。
// ============================================================
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import {
  buildReceiptMerkleTree,
  dayCarriesMerkleRoot,
  merkleLeafOf,
  readMerkleLinesFromPayload,
} from "@/lib/receipts/inclusion-proof";
import { listPurchaseReceiptsByPurchase, type PublishedPurchaseReceipt } from "@/lib/receipts/purchase-receipt-store";
import {
  dailySignatureUrl,
  parseDailyRecordMessage,
  readDailyRecordSignature,
} from "@/lib/signing/daily-record";

type Exec = Pick<NonNullable<ReturnType<typeof getDb>>, "execute">;

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as T[];
}

export type InclusionProofBundle = {
  purchase_id: string;
  day: string;
  receipt: PublishedPurchaseReceipt;
  leaf: string;
  proof: string[];
  merkle_root: string;
  leaf_count: number;
  merkle_root_in_payload: boolean;
  daily_signature_url: string | null;
  anchor: {
    day: string;
    root_hash: string;
    prev_root: string | null;
    anchored_tx: string | null;
    /** 次に封印した日の prev_root（鎖がこの日の値として持っているもの）。次の日が無ければ null。 */
    chain_root: string | null;
  };
};

export type InclusionProofResult =
  | { status: "ok"; bundle: InclusionProofBundle }
  | { status: "invalid" }
  | { status: "not_found"; receiptsEnabled: boolean }
  /** 受領証の日が MERKLE_ROOT_LINE_FROM_DAY より前で日次署名も無い、または merkle-root の行が無い */
  | { status: "not_covered"; day: string }
  /** その日をまだ封印していない（日 D は D+1 の 10:30 UTC に封印） */
  | { status: "not_sealed_yet"; day: string }
  /** 封印したバイト列が無い・行が木と合わない・受領証の行が無い（整合性の食い違い。作り直さない） */
  | { status: "inconsistent"; day: string; reason: "no_sealed_payload" | "root_line_mismatch" | "receipt_line_missing" | "daily_record_mismatch" };

/**
 * 1 つの購入の受領証について、その発行日の封印した木での証明を返す。receiptSha256 を渡せばその受領証（前の版を含む）、
 * 無ければ今の受領証（current）。手元に写しを持つ人が、出し直された後でも自分の写しの証明を取れるように（2026-12-08）。
 */
export async function readInclusionProof(db: Exec, purchaseId: string, receiptSha256?: string | null): Promise<InclusionProofResult> {
  if (receiptSha256 !== undefined && receiptSha256 !== null && !/^[0-9a-f]{64}$/.test(receiptSha256)) return { status: "invalid" };
  const receipts = await listPurchaseReceiptsByPurchase(db, purchaseId);
  if (receipts === "invalid") return { status: "invalid" };
  if (receipts === "missing_table" || receipts.length === 0) {
    return { status: "not_found", receiptsEnabled: receipts !== "missing_table" };
  }
  const current = receiptSha256 ? receipts.find((r) => r.receipt_sha256 === receiptSha256) : receipts[0];
  if (!current) return { status: "not_found", receiptsEnabled: true };
  const day = current.anchor.day;

  const headRows = rowsOf<{ root_hash: string; prev_root: string | null; anchored_tx: string | null; sealed_payload: string | null }>(
    await db.execute(sql`
      SELECT root_hash, prev_root, anchored_tx, sealed_payload FROM ledger_anchors WHERE day = ${day}
    `),
  );
  const head = headRows[0];
  const dailySigRow = await readDailyRecordSignature(db, day);
  const hasDailySig = dailySigRow !== null && dailySigRow !== "missing_table";
  const dailyUrl = hasDailySig ? dailySignatureUrl(day) : null;
  if (!dayCarriesMerkleRoot(day) && !hasDailySig) {
    return { status: "not_covered", day };
  }
  if (!head) {
    return dayCarriesMerkleRoot(day)
      ? { status: "not_sealed_yet", day }
      : { status: "not_covered", day };
  }
  if (head.sealed_payload === null) {
    return { status: "inconsistent", day, reason: "no_sealed_payload" };
  }

  if (!dayCarriesMerkleRoot(day)) {
    if (dailySigRow === null || dailySigRow === "missing_table") return { status: "not_covered", day };
    const parsed = parseDailyRecordMessage(dailySigRow.message);
    if (!parsed || parsed.day !== day) return { status: "inconsistent", day, reason: "daily_record_mismatch" };
    const headRoot = String(head.root_hash);
    const headPrev = head.prev_root === null ? null : String(head.prev_root);
    if (parsed.root_hash !== headRoot || parsed.prev_root !== headPrev) {
      return { status: "inconsistent", day, reason: "daily_record_mismatch" };
    }
    const { receiptSha256s } = readMerkleLinesFromPayload(head.sealed_payload);
    if (!receiptSha256s.includes(current.receipt_sha256)) {
      return { status: "inconsistent", day, reason: "receipt_line_missing" };
    }
    if (receiptSha256s.length === 0 || parsed.merkle_root === null) {
      return { status: "not_covered", day };
    }
    const tree = buildReceiptMerkleTree(receiptSha256s);
    if (tree.root !== parsed.merkle_root) return { status: "inconsistent", day, reason: "daily_record_mismatch" };
    const at = tree.digests.indexOf(current.receipt_sha256);
    const nextRows = rowsOf<{ prev_root: string | null }>(
      await db.execute(sql`SELECT prev_root FROM ledger_anchors WHERE day > ${day} ORDER BY day ASC LIMIT 1`),
    );
    return {
      status: "ok",
      bundle: {
        purchase_id: purchaseId.toLowerCase(),
        day,
        receipt: current,
        leaf: merkleLeafOf(current.receipt_sha256),
        proof: tree.proofs[at],
        merkle_root: parsed.merkle_root,
        leaf_count: tree.digests.length,
        merkle_root_in_payload: false,
        daily_signature_url: dailyUrl,
        anchor: {
          day,
          root_hash: headRoot,
          prev_root: headPrev,
          anchored_tx: head.anchored_tx === null ? null : String(head.anchored_tx),
          chain_root: nextRows[0]?.prev_root ?? null,
        },
      },
    };
  }

  const { receiptSha256s, merkleRoot } = readMerkleLinesFromPayload(head.sealed_payload);
  if (merkleRoot === null) return { status: "not_covered", day };
  if (!receiptSha256s.includes(current.receipt_sha256)) return { status: "inconsistent", day, reason: "receipt_line_missing" };
  const tree = buildReceiptMerkleTree(receiptSha256s);
  if (tree.root !== merkleRoot) return { status: "inconsistent", day, reason: "root_line_mismatch" };
  const at = tree.digests.indexOf(current.receipt_sha256);

  const nextRows = rowsOf<{ prev_root: string | null }>(
    await db.execute(sql`SELECT prev_root FROM ledger_anchors WHERE day > ${day} ORDER BY day ASC LIMIT 1`),
  );
  return {
    status: "ok",
    bundle: {
      purchase_id: purchaseId.toLowerCase(),
      day,
      receipt: current,
      leaf: merkleLeafOf(current.receipt_sha256),
      proof: tree.proofs[at],
      merkle_root: tree.root,
      leaf_count: tree.digests.length,
      merkle_root_in_payload: true,
      daily_signature_url: dailyUrl,
      anchor: {
        day,
        root_hash: String(head.root_hash),
        prev_root: head.prev_root === null ? null : String(head.prev_root),
        anchored_tx: head.anchored_tx === null ? null : String(head.anchored_tx),
        chain_root: nextRows[0]?.prev_root ?? null,
      },
    },
  };
}