// ============================================================
// 払い手照合の「説明済み」取引一覧（本番環境変数のみ。公開リポには載せない）。
// ============================================================
import { toCaip2 } from "@/lib/observatory/chains";
import { SOLANA_MAINNET_CAIP2 } from "@/lib/observatory/sol402-payer";

function alertTxHash(network: string, txHash: string): string {
  const caip = toCaip2(network) ?? network;
  if (caip === SOLANA_MAINNET_CAIP2 || caip.startsWith("solana:")) return txHash;
  return txHash.trim().toLowerCase();
}

export const REVIEWED_LIST_UNREADABLE = "reviewed_list_unreadable" as const;

export type PayerReconcileReviewedRow = {
  network: string;
  tx: string;
  reason: string;
  reviewedAt: string;
};

export type PayerReconcileReviewedLoad =
  | {
      ok: true;
      unreadable: false;
      /** network+tx の照合キー（alertTxHash の規則）。理由・原文は含めない。 */
      txKeys: ReadonlySet<string>;
    }
  | {
      ok: false;
      unreadable: true;
      reason: typeof REVIEWED_LIST_UNREADABLE;
      txKeys: ReadonlySet<string>;
    };

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.trim() !== "";
}

function parseReviewedAt(v: string): boolean {
  return Number.isFinite(Date.parse(v));
}

function fullTxHash(network: string, tx: string): boolean {
  const caip = toCaip2(network) ?? network;
  const t = tx.trim();
  if (caip.startsWith("eip155:")) return /^0x[0-9a-fA-F]{64}$/.test(t);
  if (caip === SOLANA_MAINNET_CAIP2 || caip.startsWith("solana:")) return /^[1-9A-HJ-NP-Za-km-z]{87,88}$/.test(t);
  if (caip.startsWith("stellar:")) return /^[a-fA-F0-9]{64}$/.test(t);
  return t.length >= 8;
}

function reviewedRowKey(network: string, tx: string): string | null {
  if (!isNonEmptyString(network) || !fullTxHash(network, tx)) return null;
  const caip = toCaip2(network) ?? network;
  return `${caip}\0${alertTxHash(caip, tx)}`;
}

function parseReviewedRows(raw: string): { unreadable: boolean; keys: Set<string> } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { unreadable: true, keys: new Set() };
  }
  if (!Array.isArray(parsed)) return { unreadable: true, keys: new Set() };
  const keys = new Set<string>();
  let unreadable = false;
  for (const row of parsed) {
    if (typeof row !== "object" || row === null || Array.isArray(row)) {
      unreadable = true;
      continue;
    }
    const r = row as Record<string, unknown>;
    const network = r.network;
    const tx = r.tx;
    const reason = r.reason;
    const reviewedAt = r.reviewedAt;
    if (
      !isNonEmptyString(network) ||
      !isNonEmptyString(tx) ||
      !isNonEmptyString(reason) ||
      !isNonEmptyString(reviewedAt) ||
      !parseReviewedAt(reviewedAt)
    ) {
      unreadable = true;
      continue;
    }
    const key = reviewedRowKey(network, tx);
    if (!key) {
      unreadable = true;
      continue;
    }
    keys.add(key);
  }
  return { unreadable, keys };
}

/** 環境変数 PAYER_RECONCILE_REVIEWED_TXS を読む。値・取引・理由は返さない。 */
export function loadPayerReconcileReviewedTxs(
  env: NodeJS.ProcessEnv = process.env,
): PayerReconcileReviewedLoad {
  const raw = env.PAYER_RECONCILE_REVIEWED_TXS;
  if (raw === undefined || raw.trim() === "") {
    return { ok: true, unreadable: false, txKeys: new Set() };
  }
  const { unreadable, keys } = parseReviewedRows(raw);
  if (unreadable) {
    return { ok: false, unreadable: true, reason: REVIEWED_LIST_UNREADABLE, txKeys: keys };
  }
  return { ok: true, unreadable: false, txKeys: keys };
}

export function isReviewedTx(
  load: PayerReconcileReviewedLoad,
  network: string,
  tx: string,
): boolean {
  const caip = toCaip2(network) ?? network;
  const key = `${caip}\0${alertTxHash(caip, tx)}`;
  return load.txKeys.has(key);
}