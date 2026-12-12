// ============================================================
// 売り手枠の試験用の置き場（Postgres を使わない）。
// 入口: createMemorySellerPlanStore。呼び手: tests/seller-plan.test.ts。
// ============================================================
import { SELLER_PLAN_PRICE_ATOMIC, SELLER_PLAN_ROUTE } from "./seller-plan-terms";
import type { SellerAuthKey, SellerAuthRow, SellerGrant, SellerInsert, SellerLedgerRow, SellerPlanStore } from "./seller-plan-store";

type Challenge = { tokenHash: string; expiresAtMs: number };
type GrantRow = { periodEnd: number; payer: string };

function idOf(k: SellerAuthKey): string {
  return `${k.network}:${k.payer}:${k.nonce}`;
}

export type MemorySellerPlanStore = SellerPlanStore & { ledger: SellerLedgerRow[] };

export function createMemorySellerPlanStore(): MemorySellerPlanStore {
  const challenges = new Map<string, Challenge>();
  const proofs = new Set<string>();
  const rows = new Map<string, SellerAuthRow>();
  const grants = new Map<string, GrantRow>();
  const ledger: SellerLedgerRow[] = [];

  const get = async (k: SellerAuthKey) => rows.get(idOf(k)) ?? null;

  function rememberLedger(row: SellerAuthRow, tx: string, isOwnWallet: boolean): void {
    const paymentKey = idOf(row);
    if (ledger.some((item) => item.paymentKey === paymentKey)) return;
    ledger.push({
      route: SELLER_PLAN_ROUTE,
      payer: row.payer,
      amountAtomic: SELLER_PLAN_PRICE_ATOMIC,
      tx,
      isOwnWallet,
      paymentKey,
    });
  }

  return {
    ledger,
    async proven(host) {
      return proofs.has(host);
    },
    async issueChallenge(host, tokenHash, expiresAtIso) {
      challenges.set(host, { tokenHash, expiresAtMs: Date.parse(expiresAtIso) });
    },
    async consumeChallenge(host, tokenHash, nowIso) {
      const found = challenges.get(host);
      if (!found || found.tokenHash !== tokenHash || found.expiresAtMs <= Date.parse(nowIso)) return false;
      challenges.delete(host);
      proofs.add(host);
      return true;
    },
    get,
    async insertReceived(row: SellerInsert) {
      const key = idOf(row);
      if (rows.has(key)) return false;
      rows.set(key, {
        ...row,
        state: "received",
        tx: null,
        paymentResponse: null,
        failureReason: null,
        fulfilled: false,
        settleCalls: 0,
      });
      return true;
    },
    async markSettling(k) {
      const row = rows.get(idOf(k));
      if (!row || row.state !== "received") return false;
      row.state = "settling";
      return true;
    },
    async finishSettled(k, tx, paymentResponse, isOwnWallet) {
      const row = rows.get(idOf(k));
      if (!row || row.state !== "settling") return false;
      row.state = "settled";
      row.tx = tx;
      row.paymentResponse = paymentResponse;
      row.settleCalls += 1;
      rememberLedger(row, tx, isOwnWallet);
      return true;
    },
    async finishPending(k, reason) {
      const row = rows.get(idOf(k));
      if (!row || row.state !== "settling") return false;
      row.state = "pending";
      row.failureReason = reason;
      row.settleCalls += 1;
      return true;
    },
    async finishReleased(k, reason) {
      const row = rows.get(idOf(k));
      if (!row || row.state !== "settling") return false;
      row.state = "released";
      row.failureReason = reason;
      return true;
    },
    async resolveSettled(k, tx, isOwnWallet) {
      const row = rows.get(idOf(k));
      if (!row || (row.state !== "pending" && row.state !== "settling")) return false;
      row.state = "settled";
      row.tx = tx;
      rememberLedger(row, tx, isOwnWallet);
      return true;
    },
    async markFailed(k, reason) {
      const row = rows.get(idOf(k));
      if (!row || row.state === "settled" || row.state === "failed") return false;
      row.state = "failed";
      row.failureReason = reason;
      return true;
    },
    async grantIfNeeded(k, nowIso, days): Promise<SellerGrant | null> {
      const row = rows.get(idOf(k));
      if (!row || row.state !== "settled" || !row.tx) return null;
      const nowMs = Date.parse(nowIso);
      const existing = grants.get(row.host);
      if (row.fulfilled) {
        return { periodEnd: new Date(existing?.periodEnd ?? nowMs).toISOString(), extended: false };
      }
      const base = Math.max(existing?.periodEnd ?? nowMs, nowMs);
      const end = base + days * 24 * 60 * 60 * 1000;
      grants.set(row.host, { periodEnd: end, payer: row.payer });
      row.fulfilled = true;
      return { periodEnd: new Date(end).toISOString(), extended: true };
    },
    async periodEnd(host) {
      const found = grants.get(host);
      return found ? new Date(found.periodEnd).toISOString() : null;
    },
  };
}
