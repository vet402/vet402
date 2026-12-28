// ============================================================
// 売り手枠の試験用の置き場（Postgres を使わない）。
// 入口: createMemorySellerPlanStore。呼び手: tests/seller-plan.test.ts。
// ============================================================
import { SELLER_PLAN_ROUTE } from "./seller-plan-terms";
import type { SellerPlanTierName } from "./seller-plan-tiers";
import type {
  SellerAuthKey,
  SellerAuthRow,
  SellerBrowserInsertResult,
  SellerGrant,
  SellerInsert,
  SellerLedgerRow,
  SellerPlanStore,
  SellerReceipt,
} from "./seller-plan-store";

type Challenge = { tokenHash: string; expiresAtMs: number };
type MemRow = SellerAuthRow & { createdAtMs: number };
type GrantRow = { periodEnd: number; payer: string; tier: string; amountAtomic: string };

function schemaMissing(): Error {
  const error = new Error('relation "settlements" does not exist') as Error & { code: string };
  error.code = "42P01";
  return error;
}

/** 決済済みで付与だけがまだの行。 */
const paidNotGranted = (row: SellerAuthRow) => row.state === "settled" && row.tx !== null && !row.fulfilled;

function idOf(k: SellerAuthKey): string {
  return `${k.network}:${k.payer}:${k.nonce}`;
}

export type MemorySellerPlanStore = SellerPlanStore & {
  ledger: SellerLedgerRow[];
  setReceipt(receivedAtomic: string, windowEnd: string): void;
  failSchema(step: "proven" | "receipt"): void;
  grantOf(host: string): { periodEnd: string; tier: string; amountAtomic: string } | null;
  /** Test helper: host proven before token_hash column existed. */
  proveWithoutTokenHash(host: string): void;
};

export type MemorySellerPlanOptions = {
  /** 行の作成時刻に使う時計（cron の「古い行」の判定用）。既定は Date.now。 */
  now?: () => number;
  /** 目録にある host。省略は全部ある扱い。 */
  listedHosts?: readonly string[];
  /** false なら SQL 前の DB と同じ。insertReceived は received。既定は verifying 可。 */
  verifyingWritable?: boolean;
};

export function createMemorySellerPlanStore(options: MemorySellerPlanOptions = {}): MemorySellerPlanStore {
  const clock = options.now ?? Date.now;
  const listedHosts = options.listedHosts ? new Set(options.listedHosts) : null;
  const verifyingWritable = options.verifyingWritable !== false;
  const challenges = new Map<string, Challenge[]>();
  const proofs = new Set<string>();
  const proofHashes = new Map<string, string | null>();
  const refusedBrowser = new Set<string>();
  const rows = new Map<string, MemRow>();
  const grants = new Map<string, GrantRow>();
  const ledger: SellerLedgerRow[] = [];
  let receipt: SellerReceipt = { receivedAtomic: "0", windowEnd: "1970-01-01T00:00:00.000Z" };
  let provenFailure: Error | null = null;
  let receiptFailure: Error | null = null;

  const view = (row: MemRow): SellerAuthRow => {
    const { createdAtMs: _created, ...rest } = row;
    void _created;
    return { ...rest };
  };
  const get = async (k: SellerAuthKey) => {
    const row = rows.get(idOf(k));
    return row ? view(row) : null;
  };
  const ordered = () => [...rows.values()].sort((a, b) => a.createdAtMs - b.createdAtMs);

  function rememberLedger(row: SellerAuthRow, tx: string, isOwnWallet: boolean): void {
    const paymentKey = idOf(row);
    if (ledger.some((item) => item.paymentKey === paymentKey)) return;
    ledger.push({
      route: SELLER_PLAN_ROUTE,
      payer: row.payer,
      amountAtomic: row.valueAtomic,
      tx,
      isOwnWallet,
      paymentKey,
    });
  }

  return {
    ledger,
    setReceipt(receivedAtomic, windowEnd) {
      receipt = { receivedAtomic, windowEnd };
    },
    failSchema(step) {
      const error = schemaMissing();
      if (step === "proven") provenFailure = error;
      else receiptFailure = error;
    },
    grantOf(host) {
      const found = grants.get(host);
      return found
        ? { periodEnd: new Date(found.periodEnd).toISOString(), tier: found.tier, amountAtomic: found.amountAtomic }
        : null;
    },
    async receipt() {
      if (receiptFailure) throw receiptFailure;
      return receipt;
    },
    async proven(host) {
      if (provenFailure) throw provenFailure;
      return proofs.has(host);
    },
    async proofMatches(host, tokenHash) {
      if (provenFailure) throw provenFailure;
      const bound = proofHashes.get(host);
      return proofs.has(host) && typeof bound === "string" && bound === tokenHash;
    },
    async proofBindingMissing(host) {
      if (provenFailure) throw provenFailure;
      return proofs.has(host) && proofHashes.get(host) == null;
    },
    proveWithoutTokenHash(host) {
      proofs.add(host);
      proofHashes.set(host, null);
    },
    async rememberBrowserRefusedAuthorization(k) {
      refusedBrowser.add(idOf(k));
    },
    async isBrowserRefusedAuthorization(k) {
      return refusedBrowser.has(idOf(k));
    },
    async issueChallenge(host, tokenHash, expiresAtIso, nowIso) {
      const nowMs = Date.parse(nowIso);
      const live = (challenges.get(host) ?? []).filter((c) => c.expiresAtMs > nowMs && c.tokenHash !== tokenHash);
      live.push({ tokenHash, expiresAtMs: Date.parse(expiresAtIso) });
      challenges.set(host, live);
    },
    async consumeChallenge(host, tokenHash, nowIso) {
      const list = challenges.get(host) ?? [];
      const found = list.find((c) => c.tokenHash === tokenHash && c.expiresAtMs > Date.parse(nowIso));
      if (!found) return false;
      challenges.set(host, list.filter((c) => c !== found));
      proofs.add(host);
      proofHashes.set(host, tokenHash);
      return true;
    },
    async listed(host) {
      return listedHosts === null || listedHosts.has(host);
    },
    get,
    async canWriteVerifying() {
      return verifyingWritable;
    },
    async insertReceived(row: SellerInsert) {
      const key = idOf(row);
      if (rows.has(key)) return false;
      // pg の部分一意索引（host ごとに開いた行は 1 つ）と同じ。
      for (const other of rows.values()) {
        if (
          other.host === row.host &&
          (other.state === "verifying" || other.state === "received" || other.state === "settling" || other.state === "pending" || paidNotGranted(other))
        ) {
          return false;
        }
      }
      rows.set(key, {
        ...row,
        createdAtMs: clock(),
        state: verifyingWritable ? "verifying" : "received",
        tx: null,
        paymentResponse: null,
        failureReason: null,
        fulfilled: false,
        settleCalls: 0,
      });
      return true;
    },
    async insertReceivedBrowser(row, payer, nowIso): Promise<SellerBrowserInsertResult> {
      const nowMs = Date.parse(nowIso);
      const who = payer.toLowerCase();
      const hasFulfilled = [...rows.values()].some(
        (r) =>
          r.host === row.host &&
          r.payer.toLowerCase() === who &&
          r.state === "settled" &&
          r.fulfilled,
      );
      const grant = grants.get(row.host);
      let activePeriodEnd: string | null = null;
      if (hasFulfilled && grant && grant.payer.toLowerCase() === who && grant.periodEnd > nowMs) {
        activePeriodEnd = new Date(grant.periodEnd).toISOString();
      } else if (grant && grant.periodEnd > nowMs) {
        activePeriodEnd = new Date(grant.periodEnd).toISOString();
      }
      if (activePeriodEnd) {
        return { kind: "active_grant", periodEnd: activePeriodEnd };
      }
      const inserted = await (async () => {
        const key = idOf(row);
        if (rows.has(key)) return false;
        for (const other of rows.values()) {
          if (
            other.host === row.host &&
            (other.state === "verifying" ||
              other.state === "received" ||
              other.state === "settling" ||
              other.state === "pending" ||
              paidNotGranted(other))
          ) {
            return false;
          }
        }
        rows.set(key, {
          ...row,
          createdAtMs: clock(),
          state: verifyingWritable ? "verifying" : "received",
          tx: null,
          paymentResponse: null,
          failureReason: null,
          fulfilled: false,
          settleCalls: 0,
        });
        return true;
      })();
      return inserted ? { kind: "inserted" } : { kind: "not_inserted" };
    },
    async markVerified(k) {
      const row = rows.get(idOf(k));
      if (!row || row.state !== "verifying") return false;
      row.state = "received";
      return true;
    },
    async markSettling(k) {
      const row = rows.get(idOf(k));
      if (!row || row.state !== "received") return false;
      if ([...rows.values()].some((other) => other.host === row.host && paidNotGranted(other))) return false;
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
    async releaseUnsent(k, reason) {
      const row = rows.get(idOf(k));
      if (!row || row.state !== "received") return false;
      row.state = "released";
      row.failureReason = reason;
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
      if (!row || row.tx || row.state === "settled" || row.state === "failed") return false;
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
      grants.set(row.host, {
        periodEnd: end,
        payer: row.payer,
        tier: row.tier,
        amountAtomic: row.valueAtomic,
      });
      row.fulfilled = true;
      return { periodEnd: new Date(end).toISOString(), extended: true };
    },
    async periodEnd(host) {
      const found = grants.get(host);
      return found ? new Date(found.periodEnd).toISOString() : null;
    },
    async grantForHost(host) {
      const grant = grants.get(host);
      if (!grant) return null;
      return {
        periodEnd: new Date(grant.periodEnd).toISOString(),
        tier: grant.tier as SellerPlanTierName,
        amountAtomic: grant.amountAtomic,
      };
    },
    async latestFulfilledGrant(host, payer, nowIso) {
      const who = payer.toLowerCase();
      const has = [...rows.values()].some(
        (row) =>
          row.host === host &&
          row.payer.toLowerCase() === who &&
          row.state === "settled" &&
          row.fulfilled,
      );
      if (!has) return null;
      const grant = grants.get(host);
      if (!grant || grant.payer.toLowerCase() !== who) return null;
      if (!(grant.periodEnd > Date.parse(nowIso))) return null;
      return {
        periodEnd: new Date(grant.periodEnd).toISOString(),
        tier: grant.tier as SellerPlanTierName,
        amountAtomic: grant.amountAtomic,
      };
    },
    async openRowsForHost(host, payer, nowSec, limit) {
      const who = payer.toLowerCase();
      return ordered()
        .filter(
          (row) =>
            row.host === host &&
            (row.state === "verifying" ||
              row.state === "received" ||
              row.state === "settling" ||
              row.state === "pending" ||
              paidNotGranted(row) ||
              (row.state === "released" && row.validBefore > nowSec && row.payer === who)),
        )
        .sort((a, b) => Number(paidNotGranted(b)) - Number(paidNotGranted(a)))
        .slice(0, limit)
        .map(view);
    },
    async rowsToResolve(minAgeSec, limit) {
      const cutoff = clock() - minAgeSec * 1000;
      return ordered()
        .filter(
          (row) =>
            row.state === "pending" ||
            row.state === "released" ||
            ((row.state === "verifying" || row.state === "received" || row.state === "settling") && row.createdAtMs <= cutoff),
        )
        .slice(0, limit)
        .map(view);
    },
    async settledUnfulfilled(limit) {
      return ordered()
        .filter(paidNotGranted)
        .slice(0, limit)
        .map(view);
    },
  };
}
