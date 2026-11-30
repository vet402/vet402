// ============================================================
// 盲検購入（Integrity 1.3）— 公開面で payer / tx を隠す共通規則（PR1 土台）。
// blind_until が未来の行は、期限まで公開の payer と tx_hash を出さない。
// blind_salt は commitment の塩で、どの公開面にも出さない。
// ============================================================
import { createHash } from "node:crypto";
import { jcsSerialize } from "@/lib/signing/jcs";

/** 日次刻印で payer / tx を commitment に置き換える最初の UTC 日（それより前の封印本文は変えない）。 */
export const BLIND_COMMIT_FROM_DAY = "2026-12-15";

export type BlindRowLike = {
  blind_until?: Date | string | null;
};

/** SQL: この alias の行を公開の payer / tx として返してよい条件。 */
export function publicPurchaseVisible(alias: string): string {
  return `(${alias}.blind_until IS NULL OR ${alias}.blind_until <= now())`;
}

/** SQL: いま盲検中（payer / tx を隠す）か。 */
export function isBlindNowSql(alias: string): string {
  return `(${alias}.blind_until IS NOT NULL AND ${alias}.blind_until > now())`;
}

/** 公開 SELECT 用: 盲検中なら tx_hash を NULL。 */
export function publicTxHashSql(alias: string): string {
  return `CASE WHEN ${isBlindNowSql(alias)} THEN NULL ELSE ${alias}.tx_hash END`;
}

/** 公開 SELECT 用: 盲検中なら payer を NULL。 */
export function publicPayerSql(alias: string): string {
  return `CASE WHEN ${isBlindNowSql(alias)} THEN NULL ELSE ${alias}.payer END`;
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