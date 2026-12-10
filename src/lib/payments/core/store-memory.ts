import { paymentKey, type AuthorizationKey } from "./identity";
import { canTransition, LEASE_MS, MAX_SETTLE_CALLS, type FailureReason } from "./machine";
import type { LedgerEntry, NewAuthorization, PaymentRow, PaymentStore } from "./store";

/**
 * 試験用のメモリの PaymentStore（2026-12-10 D1）。scripts/sql/2026-12-11-payment-core.sql のトリガー（rule 1〜9）と
 * 同じ規則を guard() で持ち、破れば例外を投げて violations に数える。1 つの操作は 1 つの SQL 文と同じく原子的。
 */
type Stored = Omit<PaymentRow, "leaseActive"> & { leaseToken: string | null; leaseUntil: number | null };

export type MemoryLedgerRow = LedgerEntry & { paymentKey: string; network: string; tx: string; amountAtomic: string };

export type MemoryPaymentStore = PaymentStore & {
  rows: Map<string, Stored>;
  ledger: Map<string, MemoryLedgerRow>;
  violations: string[];
  /** 次の n 回の台帳の挿入を落とす（I11 の試験）。 */
  failLedgerTimes: number;
};

export function createMemoryPaymentStore(opts: { now?: () => number } = {}): MemoryPaymentStore {
  const now = opts.now ?? Date.now;
  const rows = new Map<string, Stored>();
  const ledger = new Map<string, MemoryLedgerRow>();
  const violations: string[] = [];

  const view = (r: Stored): PaymentRow => {
    const { leaseToken: _t, leaseUntil, ...rest } = r;
    void _t;
    return { ...rest, leaseActive: r.state === "settling" && leaseUntil !== null && leaseUntil > now() };
  };
  const fail = (msg: string): never => {
    violations.push(msg);
    throw new Error(`payment_authorizations: ${msg}`);
  };

  const FIXED = ["network", "payer", "nonce", "authHash", "payTo", "asset", "valueAtomic", "validAfter", "validBefore", "bindingKind", "bindingValue", "product", "rail", "facilitator", "origin"] as const;

  /** トリガーと同じ規則で old → next を確かめ、通れば書く。 */
  function write(old: Stored, next: Stored): void {
    for (const c of FIXED) if (old[c] !== next[c]) fail(`fixed column ${c} changed (rule 2)`);
    if (old.state === "failed") fail("failed is final (rule 3)");
    if (old.state === "settled") fail("settled is final (rule 3)");
    const tokenChanged = old.state === "settling" && next.leaseToken !== old.leaseToken;
    if (next.state !== old.state || tokenChanged) {
      if (!canTransition(old.state, next.state)) fail(`${old.state} -> ${next.state} refused (rule 4)`);
      if (old.state === "settling" && next.state === "settling" && (old.leaseUntil ?? 0) > now()) fail("live lease taken over (rule 7)");
    }
    if (next.settleCalls < old.settleCalls || next.unresolvedCalls < old.unresolvedCalls) fail("call counters went down (rule 5)");
    if (
      next.settleCalls > old.settleCalls &&
      !(old.state === "settling" && next.state === "settling" && next.leaseToken === old.leaseToken && (old.leaseUntil ?? 0) > now())
    ) {
      fail("settle_calls raised without a live lease (rule 5)");
    }
    if (next.settleCalls > MAX_SETTLE_CALLS) fail("settle_calls over the cap (check)");
    if (old.firstSent && !next.firstSent) fail("write-once column changed (rule 6)");
    if (old.paymentResponse !== null && next.paymentResponse !== old.paymentResponse) fail("write-once column changed (rule 6)");
    if (next.state === "released" && next.unresolvedCalls !== 0) fail("released with unresolved calls (rule 8)");
    if ((next.state === "settled") !== (next.tx !== null)) fail("settled iff tx (check)");
    if ((next.state === "settling") !== (next.leaseToken !== null && next.leaseUntil !== null)) fail("lease iff settling (check)");
    rows.set(paymentKey(next), next);
  }

  function insertLedger(r: Stored, tx: string, entry: LedgerEntry): void {
    if (store.failLedgerTimes > 0) {
      store.failLedgerTimes--;
      throw new Error("x402_overage_payments: insert failed (injected)");
    }
    const key = paymentKey(r);
    if (!ledger.has(key)) ledger.set(key, { ...entry, paymentKey: key, network: r.network, tx, amountAtomic: r.valueAtomic });
  }

  const get = (k: AuthorizationKey) => rows.get(paymentKey(k)) ?? null;
  const fresh = (a: NewAuthorization, origin: Stored["origin"]): Stored => ({
    ...a,
    rail: "x402_exact",
    product: "paid_check",
    facilitator: "cdp",
    bindingKind: "target",
    origin,
    state: "received",
    settleCalls: 0,
    unresolvedCalls: 0,
    firstSent: false,
    leaseToken: null,
    leaseUntil: null,
    tx: null,
    evidence: null,
    paymentResponse: null,
    failureReason: null,
    releaseReason: null,
    lastError: null,
  });

  /** 開いた行（切れていないリースを除く）。チェーンの答えで決めてよい行。 */
  const resolvable = (r: Stored) =>
    r.state === "received" || r.state === "pending" || r.state === "released" || (r.state === "settling" && (r.leaseUntil ?? 0) <= now());

  const store: MemoryPaymentStore = {
    rows,
    ledger,
    violations,
    failLedgerTimes: 0,
    async get(k) {
      const r = get(k);
      return r ? view(r) : null;
    },
    async insertReceived(a) {
      if (rows.has(paymentKey(a))) return false;
      rows.set(paymentKey(a), fresh(a, "request"));
      return true;
    },
    async claim(k, authHash, token) {
      const r = get(k);
      if (!r || r.authHash !== authHash) return null;
      const ok = r.state === "received" || (r.state === "settling" && (r.leaseUntil ?? 0) <= now() && r.settleCalls === 0);
      if (!ok) return null;
      const next = { ...r, state: "settling" as const, leaseToken: token, leaseUntil: now() + LEASE_MS };
      write(r, next);
      return view(next);
    },
    async markSending(k, token) {
      const r = get(k);
      if (!r || r.state !== "settling" || r.leaseToken !== token || (r.leaseUntil ?? 0) <= now() || r.settleCalls >= MAX_SETTLE_CALLS) return false;
      write(r, { ...r, settleCalls: r.settleCalls + 1, firstSent: true });
      return true;
    },
    async finishSettled(k, token, s) {
      const r = get(k);
      if (!r || !((r.state === "settling" && r.leaseToken === token) || r.state === "pending")) return false;
      const next: Stored = {
        ...r,
        state: "settled",
        tx: s.tx,
        evidence: "facilitator_tx",
        paymentResponse: r.paymentResponse ?? s.paymentResponse,
        leaseToken: null,
        leaseUntil: null,
      };
      insertLedger(r, s.tx, s.ledger); // 落ちれば例外で、行は書かない（1 文と同じ）
      write(r, next);
      return true;
    },
    async finishPending(k, token, lastError) {
      const r = get(k);
      if (!r || r.state !== "settling" || r.leaseToken !== token) return false;
      write(r, { ...r, state: "pending", unresolvedCalls: r.unresolvedCalls + 1, lastError, leaseToken: null, leaseUntil: null });
      return true;
    },
    async finishReleased(k, token, reason) {
      const r = get(k);
      if (!r || r.state !== "settling" || r.leaseToken !== token || r.unresolvedCalls !== 0) return false;
      write(r, { ...r, state: "released", releaseReason: reason, leaseToken: null, leaseUntil: null });
      return true;
    },
    async releaseReceived(k, authHash, reason) {
      const r = get(k);
      if (!r || r.authHash !== authHash || r.state !== "received") return false;
      write(r, { ...r, state: "released", releaseReason: reason });
      return true;
    },
    async abandonExpired(k, authHash) {
      const r = get(k);
      if (!r || r.authHash !== authHash || r.state !== "settling" || (r.leaseUntil ?? 0) > now() || r.settleCalls === 0) return false;
      write(r, { ...r, state: "pending", unresolvedCalls: r.unresolvedCalls + 1, lastError: "lease_expired_after_send", leaseToken: null, leaseUntil: null });
      return true;
    },
    async resolveSettled(k, s) {
      const r = get(k);
      if (!r || !resolvable(r)) return false;
      insertLedger(r, s.tx, s.ledger);
      write(r, { ...r, state: "settled", tx: s.tx, evidence: "chain_pair", leaseToken: null, leaseUntil: null });
      return true;
    },
    async resolveFailed(k, reason: FailureReason) {
      const r = get(k);
      if (!r || !resolvable(r)) return false;
      write(r, { ...r, state: "failed", failureReason: reason, leaseToken: null, leaseUntil: null });
      return true;
    },
    async insertFirstSightSettled(a, s) {
      if (rows.has(paymentKey(a))) return false;
      const r = fresh(a, "first_sight");
      insertLedger(r, s.tx, s.ledger);
      rows.set(paymentKey(a), { ...r, state: "settled", tx: s.tx, evidence: "chain_pair" });
      return true;
    },
  };
  return store;
}
