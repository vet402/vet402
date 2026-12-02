// ============================================================
// 盲検購入（Integrity 1.3）— 公開面から隠す行を外す共通規則（PR1 土台）。
// blind_until が未来の行は、期限まで行ごと公開の読み手に出さない。
// 列を NULL にして行を残すことはしない（時刻・額・nonce で一致できるため）。
// blind_salt は commitment の塩で、どの公開面にも出さない。
// ============================================================
import { createHash } from "node:crypto";
import { jcsSerialize } from "@/lib/signing/jcs";
import { blindCommitFromDay, INTEGRITY_1_3_RELEASE } from "@/lib/decision/rules-version";

/** 日次刻印で payer / tx を commitment に置き換える最初の UTC 日。未発効なら null。 */
export const BLIND_COMMIT_FROM_DAY: string | null = blindCommitFromDay(INTEGRITY_1_3_RELEASE);

export type BlindRowLike = {
  blind_until?: Date | string | null;
};

/** SQL: この alias の行を公開の読み手に含めてよい条件。 */
export function publicPurchaseVisible(alias: string): string {
  return `(${alias}.blind_until IS NULL OR ${alias}.blind_until <= now())`;
}

/**
 * SQL: settlement の payer_id が、いま盲検中の財布ではない。
 * チェーン索引で入った行も、payer が盲検の財布なら公開の読み手から外す。
 */
export function settlementPayerPublic(payerIdSql: string): string {
  return `NOT EXISTS (
    SELECT 1
    FROM x402_l1_purchases bp
    -- blind-allow: reads active blind payers only to drop their settlements from public readers
    WHERE bp.payer IS NOT NULL
      AND bp.blind_until IS NOT NULL
      AND bp.blind_until > now()
      AND (
        lower(${payerIdSql}) = lower(bp.payer)
        OR lower(${payerIdSql}) LIKE '%:' || lower(bp.payer)
      )
  )`;
}

/** 刻印に tx か salt が足りない盲検行。生の payer の代わりに入れる固定値。 */
export function blindIncompleteMarker(purchaseId: string): string {
  const digest = createHash("sha256").update(purchaseId, "utf8").digest("hex");
  return `blind:incomplete:${digest}`;
}

export function isBlindNow(row: BlindRowLike, now: Date = new Date()): boolean {
  const u = row.blind_until;
  if (u === null || u === undefined) return false;
  const until = u instanceof Date ? u : new Date(u);
  return Number.isFinite(until.getTime()) && until.getTime() > now.getTime();
}

/** vet402-commit.v1 — 正典 TEN_OUT_OF_TEN_SPEC A-L5 R2。 */
export function blindCommitment(payer: string, tx: string, salt: string): string {
  const canonical = jcsSerialize(["vet402-commit.v1", payer, tx, salt]);
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}