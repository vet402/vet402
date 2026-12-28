// ============================================================
// MemoryLedgerRow、MemoryAccountPro、MemoryPaymentStore、createMemoryPaymentStore を export する。
// 入口: MemoryLedgerRow、MemoryAccountPro、MemoryPaymentStore、createMemoryPaymentStore。
// ============================================================
import { paymentKey, type AuthorizationKey } from "./identity";
import { canTransition, LEASE_MS, MAX_SETTLE_CALLS, type FailureReason } from "./machine";
import { proRowBlocksNewPayment, proRowNeedsChainRead } from "./open-pro";
import { PRO_UNUSED_REASONS, type LedgerEntry, type NewAuthorization, type PaymentRow, type PaymentStore, type ProGrantResult } from "./store";

type Stored = Omit<PaymentRow, "leaseActive"> & { leaseToken: string | null; leaseUntil: number | null };

export type MemoryLedgerRow = LedgerEntry & { paymentKey: string; network: string; tx: string; amountAtomic: string };

export type MemoryAccountPro = { proUntil: number | null; plan: string; stripeSubscriptionId: string | null };

export type MemoryPaymentStore = PaymentStore & {
  rows: Map<string, Stored>;
  ledger: Map<string, MemoryLedgerRow>;
  violations: string[];
  failLedgerTimes: number;
  grants: Map<string, { accountId: string; periodEnd: number }>;
  accounts: Map<string, MemoryAccountPro>;
};

export function createMemoryPaymentStore(opts: { now?: () => number } = {}): MemoryPaymentStore {
  const now = opts.now ?? Date.now;
  const rows = new Map<string, Stored>();
  const ledger = new Map<string, MemoryLedgerRow>();
  const violations: string[] = [];
  const grants = new Map<string, { accountId: string; periodEnd: number }>();
  const accounts = new Map<string, MemoryAccountPro>();
  const settledAt = new Map<string, number>();
  const createdAt = new Map<string, number>();
  let chainReads = 0;
  const chainChecked = new Map<string, { at: number; seq: number }>();

  const view = (r: Stored): PaymentRow => {
    const { leaseToken: _t, leaseUntil, ...rest } = r;
    void _t;
    return { ...rest, leaseActive: r.state === "settling" && leaseUntil !== null && leaseUntil > now() };
  };
  const fail = (msg: string): never => {
    violations.push(msg);
    throw new Error(`payment_authorizations: ${msg}`);
  };

  const FIXED = [
    "network",
    "payer",
    "nonce",
    "authHash",
    "payTo",
    "asset",
    "valueAtomic",
    "validAfter",
    "validBefore",
    "bindingKind",
    "bindingValue",
    "product",
    "rail",
    "facilitator",
    "origin",
    "apiKeyId",
  ] as const;

  function write(old: Stored, next: Stored): void {
    for (const c of FIXED) if (old[c] !== next[c]) fail(`fixed column ${c} changed (rule 2)`);
    if (old.state === "failed") fail("failed is final (rule 3)");
    if (old.state === "settled" && next.state !== old.state) fail("settled is final (rule 3)");
    if (old.state === "settled" && next.state === old.state && old.fulfilledAt !== next.fulfilledAt) {
      rows.set(paymentKey(next), next);
      return;
    }
    const tokenChanged = old.state === "settling" && next.leaseToken !== old.leaseToken;
    if (next.state !== old.state || tokenChanged) {
      if (!canTransition(old.state, next.state)) fail(`${old.state} -> ${next.state} refused (rule 4)`);
      if (
        old.state === "released" &&
        next.state === "settling" &&
        (old.product !== "pro_usdc" || !(old.validBefore > Math.floor(now() / 1000)))
      ) {
        fail("released -> settling refused (rule 4)");
      }
      if (old.state === "settling" && next.state === "settling" && (old.leaseUntil ?? 0) > now())
        fail("live lease taken over (rule 7)");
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
    if (next.state === "settled" && old.state !== "settled") settledAt.set(paymentKey(next), now());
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
    facilitator: a.facilitator ?? "cdp",
    apiKeyId: a.apiKeyId ?? null,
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
    releaseReason: a.releaseReason ?? null,
    lastError: null,
    fulfilledAt: null,
  });

  const resolvable = (r: Stored) =>
    r.state === "received" || r.state === "pending" || r.state === "released" || (r.state === "settling" && (r.leaseUntil ?? 0) <= now());

  const PERIOD_MS = 30 * 24 * 60 * 60 * 1000;

  const store: MemoryPaymentStore = {
    rows,
    ledger,
    violations,
    failLedgerTimes: 0,
    grants,
    accounts,
    async get(k) {
      const r = get(k);
      return r ? view(r) : null;
    },
    async insertReceived(a) {
      if (rows.has(paymentKey(a))) return false;
      rows.set(paymentKey(a), fresh(a, "request"));
      createdAt.set(paymentKey(a), now());
      return true;
    },
    async claim(k, authHash, token) {
      const r = get(k);
      if (!r || r.authHash !== authHash) return null;
      const nowSec = Math.floor(now() / 1000);
      if (["settled", "failed", "pending"].includes(r.state)) return null;
      if (r.state === "settling" && ((r.leaseUntil ?? 0) > now() || r.settleCalls > 0)) return null;
      const ok =
        r.state === "received" ||
        (r.state === "settling" && (r.leaseUntil ?? 0) <= now() && r.settleCalls === 0) ||
        (r.state === "released" && r.product === "pro_usdc" && r.validBefore > nowSec);
      if (!ok) return null;
      const next = { ...r, state: "settling" as const, leaseToken: token, leaseUntil: now() + LEASE_MS };
      write(r, next);
      return view(next);
    },
    async markSending(k, token) {
      const r = get(k);
      if (!r || r.state !== "settling" || r.leaseToken !== token || (r.leaseUntil ?? 0) <= now() || r.settleCalls >= MAX_SETTLE_CALLS)
        return false;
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
      insertLedger(r, s.tx, s.ledger);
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
      write(r, {
        ...r,
        state: "pending",
        unresolvedCalls: r.unresolvedCalls + 1,
        lastError: "lease_expired_after_send",
        leaseToken: null,
        leaseUntil: null,
      });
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
    async countProRivals(k, accountId, withinMs) {
      return [...rows.values()].filter(
        (r) =>
          r.product === "pro_usdc" &&
          r.bindingKind === "account" &&
          r.bindingValue === accountId &&
          paymentKey(r) !== paymentKey(k) &&
          (r.state === "received" ||
            r.state === "settling" ||
            r.state === "pending" ||
            (r.state === "settled" && (settledAt.get(paymentKey(r)) ?? 0) > now() - withinMs)),
      ).length;
    },
    async recordUnusedPro(a, reason, elapsedMs) {
      if (rows.has(paymentKey(a))) return false;
      rows.set(paymentKey(a), { ...fresh(a, "request"), state: "released", releaseReason: reason });
      createdAt.set(paymentKey(a), now() - elapsedMs);
      return true;
    },
    async proSettledSibling(k, accountId, sinceOwnRow) {
      const since = sinceOwnRow ? (createdAt.get(paymentKey(k)) ?? Infinity) : -Infinity;
      const at = (r: Stored) => settledAt.get(paymentKey(r)) ?? 0;
      const found = [...rows.values()]
        .filter((r) => r.product === "pro_usdc" && r.bindingValue === accountId && r.state === "settled")
        .filter((r) => paymentKey(r) !== paymentKey(k) && at(r) >= since)
        .sort((x, y) => at(y) - at(x))[0];
      return found ? view(found) : null;
    },
    async listOpenProRows(accountId, limit) {
      const out: PaymentRow[] = [];
      for (const r of rows.values()) {
        if (r.product !== "pro_usdc" || r.bindingKind !== "account" || r.bindingValue !== accountId) continue;
        const seen = view(r);
        if (!proRowBlocksNewPayment({ ...seen, nowSec: Math.floor(now() / 1000) })) continue;
        out.push(seen);
      }
      out.sort((a, b) => a.nonce.localeCompare(b.nonce));
      return out.slice(0, limit);
    },
    async listUnconfirmedProRows(accountId, limit) {
      const out: PaymentRow[] = [];
      for (const r of rows.values()) {
        if (r.product !== "pro_usdc" || r.bindingKind !== "account" || r.bindingValue !== accountId) continue;
        if (r.state !== "received" && r.state !== "settling" && r.state !== "pending" && r.state !== "released") continue;
        if (r.state === "released" && (PRO_UNUSED_REASONS as readonly string[]).includes(r.releaseReason ?? "")) continue;
        out.push(view(r));
      }
      out.sort((a, b) => a.nonce.localeCompare(b.nonce));
      return out.slice(0, limit);
    },
    async listSettledProInConfirmWindow(accountId, nowSec, confirmSec, limit) {
      const out: PaymentRow[] = [];
      for (const r of rows.values()) {
        if (r.product !== "pro_usdc" || r.bindingKind !== "account" || r.bindingValue !== accountId) continue;
        if (r.state !== "settled" || !r.tx) continue;
        if (nowSec < r.validBefore || nowSec >= r.validBefore + confirmSec) continue;
        out.push(view(r));
      }
      out.sort((a, b) => a.nonce.localeCompare(b.nonce));
      return out.slice(0, limit);
    },
    async listProRowsToResolve(limit) {
      const out: PaymentRow[] = [];
      for (const r of rows.values()) {
        if (r.product !== "pro_usdc") continue;
        const seen = view(r);
        if (!proRowNeedsChainRead(seen)) continue;
        out.push(seen);
      }
      out.sort((a, b) => a.nonce.localeCompare(b.nonce));
      return out.slice(0, limit);
    },
    async listPaidCheckRowsToResolve(limit) {
      const out: PaymentRow[] = [];
      for (const r of rows.values()) {
        if (r.product !== "paid_check" && r.product !== "paid_find") continue;
        const seen = view(r);
        if (!proRowNeedsChainRead(seen)) continue;
        out.push(seen);
      }
      // 同じミリ秒の時は、見た順（pg の now() はもっと細かい）。
      const queued = (r: PaymentRow) => chainChecked.get(paymentKey(r)) ?? { at: createdAt.get(paymentKey(r)) ?? 0, seq: 0 };
      out.sort((a, b) => queued(a).at - queued(b).at || queued(a).seq - queued(b).seq || a.nonce.localeCompare(b.nonce));
      return out.slice(0, limit);
    },
    async markChainChecked(k) {
      const r = get(k);
      if (!r || r.state === "settled" || r.state === "failed") return false;
      chainChecked.set(paymentKey(k), { at: now(), seq: ++chainReads });
      return true;
    },
    async listSettledUnfulfilledPro(limit) {
      const out: PaymentRow[] = [];
      for (const r of rows.values()) {
        if (r.product !== "pro_usdc" || r.state !== "settled" || r.fulfilledAt || !r.tx) continue;
        out.push(view(r));
      }
      out.sort((a, b) => a.nonce.localeCompare(b.nonce));
      return out.slice(0, limit);
    },
    async fulfillProGrant(k, nowIso, periodDays) {
      const r = get(k);
      if (!r || r.product !== "pro_usdc" || r.state !== "settled" || !r.tx) return null;
      const nowMs = Date.parse(nowIso);
      if (r.fulfilledAt) {
        const acc = accounts.get(r.bindingValue);
        return { periodEnd: acc?.proUntil ? new Date(acc.proUntil).toISOString() : null, extended: false, plan: acc?.plan ?? "pro" };
      }
      const acc = accounts.get(r.bindingValue) ?? { proUntil: null, plan: "free", stripeSubscriptionId: null };
      const comped = acc.plan === "pro" && !acc.stripeSubscriptionId && acc.proUntil === null;
      if (comped) {
        write(r, { ...r, fulfilledAt: new Date(nowMs) });
        return { periodEnd: null, extended: false, plan: "pro" };
      }
      const base = Math.max(acc.proUntil ?? nowMs, nowMs);
      const end = base + periodDays * 24 * 60 * 60 * 1000;
      const plan = acc.plan === "scale" ? "scale" : "pro";
      accounts.set(r.bindingValue, { ...acc, proUntil: end, plan });
      write(r, { ...r, fulfilledAt: new Date(nowMs) });
      grants.set(paymentKey(r), { accountId: r.bindingValue, periodEnd: end });
      return { periodEnd: new Date(end).toISOString(), extended: true, plan };
    },
    async fulfillOutstandingProGrants(accountId, nowIso, periodDays) {
      let last: (ProGrantResult & { tx: string }) | null = null;
      const settled = [...rows.values()]
        .filter((r) => r.product === "pro_usdc" && r.bindingValue === accountId && r.state === "settled" && !r.fulfilledAt && r.tx)
        .sort((a, b) => a.nonce.localeCompare(b.nonce));
      for (const r of settled) {
        const g = await store.fulfillProGrant({ network: r.network, payer: r.payer, nonce: r.nonce }, nowIso, periodDays);
        if (g) last = { ...g, tx: r.tx! };
      }
      return last;
    },
    async proPaymentInFlight(accountId) {
      for (const r of rows.values()) {
        if (r.product !== "pro_usdc" || r.bindingKind !== "account" || r.bindingValue !== accountId) continue;
        if (r.state === "received" || r.state === "settling" || r.state === "pending") return true;
        if (r.state === "settled" && !r.fulfilledAt) return true;
      }
      return false;
    },
  };
  return store;
}