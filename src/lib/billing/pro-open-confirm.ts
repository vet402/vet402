// ============================================================
// ProOpenHold、ProGrantBody、AccountOpenDecision、ConfirmOne、confirmProOpenRow、confirmAccountOpenRows を export する。
// 入口: ProOpenHold、ProGrantBody、AccountOpenDecision、ConfirmOne、confirmProOpenRow、confirmAccountOpenRows。
// ============================================================
import { applyResolution, type ChainResolver } from "@/lib/payments/core/resolve";
import type { LedgerEntry, PaymentRow, PaymentStore, ProGrantResult } from "@/lib/payments/core/store";
import { PRO_USDC_CONFIRM_SEC, PRO_USDC_PERIOD_DAYS } from "./pro-usdc-plan";

/**
 * 口座の未確定行を、チェーンの読みで 1 行ずつ終わらせる。
 *
 * authorizationState と validBefore だけでは「使った／もう使えない」は決まらない。
 * 取り消しでも authorizationState は true になる。未使用は、チェーン時刻が
 * validBefore + PRO_USDC_CONFIRM_SEC に達してからしか failed にしない
 * （resolveProUsdcAuthorization の expired_unused）。サーバ時刻が validBefore でも
 * チェーンが遅れていれば、古い署名はまだ動く。
 */

export type ProOpenHold =
  | { shape: "previous_authorization_live"; untilSec: number }
  | { shape: "settling"; untilSec: number }
  | { shape: "confirming"; untilSec: number; confirmWindow: boolean };

export type ProGrantBody = { periodEnd: string | null; extended: boolean; plan: string; tx: string };

export type AccountOpenDecision =
  | ({ kind: "granted" } & ProGrantBody)
  | { kind: "already"; tx: string }
  | { kind: "hold"; hold: ProOpenHold }
  | { kind: "clear" };

export type ConfirmOne =
  | { kind: "settled"; tx: string; grant: ProGrantResult | null }
  | { kind: "failed" }
  | { kind: "open" }
  | { kind: "unread"; reason: string }
  | { kind: "held" };

const keyOf = (row: PaymentRow) => ({ network: row.network, payer: row.payer, nonce: row.nonce });

/** cron と入金口が同じ 1 行を終わらせる。書けなければ held（生きているリースは奪わない）。 */
export async function confirmProOpenRow(input: {
  store: PaymentStore;
  resolver: ChainResolver;
  row: PaymentRow;
  ledger: LedgerEntry;
  nowIso: string;
  periodDays?: number;
}): Promise<ConfirmOne> {
  const resolution = await input.resolver.resolve(input.row);
  if (resolution.kind === "open") return { kind: "open" };
  if (resolution.kind === "pending") return { kind: "unread", reason: resolution.reason };
  const wrote = await applyResolution(input.store, input.row, resolution, input.ledger);
  if (!wrote) return { kind: "held" };
  if (resolution.kind === "failed") return { kind: "failed" };
  const grant = await input.store.fulfillProGrant(keyOf(input.row), input.nowIso, input.periodDays ?? PRO_USDC_PERIOD_DAYS);
  return { kind: "settled", tx: resolution.tx, grant };
}

function holdFor(row: PaymentRow, nowSec: number): ProOpenHold {
  if (row.leaseActive) return { shape: "settling", untilSec: row.validBefore };
  if (row.state === "released" && nowSec < row.validBefore) {
    return { shape: "previous_authorization_live", untilSec: row.validBefore };
  }
  if (nowSec < row.validBefore) return { shape: "confirming", untilSec: row.validBefore, confirmWindow: false };
  return { shape: "confirming", untilSec: row.validBefore + PRO_USDC_CONFIRM_SEC, confirmWindow: true };
}

function prefer(current: ProOpenHold | null, next: ProOpenHold): ProOpenHold {
  const rank = { settling: 3, previous_authorization_live: 2, confirming: 1 } as const;
  if (!current || rank[next.shape] > rank[current.shape]) return next;
  if (rank[next.shape] < rank[current.shape]) return current;
  if (current.shape === "settling" && next.shape === "settling") {
    return next.untilSec < current.untilSec ? next : current;
  }
  if (current.shape === "previous_authorization_live" && next.shape === "previous_authorization_live") {
    return next.untilSec > current.untilSec ? next : current;
  }
  if (current.shape === "confirming" && next.shape === "confirming") {
    return {
      shape: "confirming",
      untilSec: Math.max(current.untilSec, next.untilSec),
      confirmWindow: current.confirmWindow || next.confirmWindow,
    };
  }
  return current;
}

function rememberGrant(grant: ProGrantBody | null, next: ProGrantBody): ProGrantBody {
  if (!grant || next.extended) return next;
  return grant;
}

/**
 * 新しい nonce を settle する前に、その口座の未確定行を全部チェーンで確かめる。
 * 署名なしも署名付きも cron の 1 行確定も、ここへ来る。
 *
 * 着金が証明できた行は settled にして 30 日を 1 回付与し、granted を返す（新しい署名は settle しない）。
 * まだ使える、確認待ち、読めない、は hold（202）。全部 failed なら clear（新しい支払いを通す）。
 * validBefore から確認待ちが終わるまで、付与済みの行があっても新しい nonce は settle しない。
 */
export async function confirmAccountOpenRows(input: {
  store: PaymentStore;
  resolver: ChainResolver | null;
  accountId: string;
  ledgerFor: (row: PaymentRow) => Promise<LedgerEntry>;
  nowMs: number;
  rowBudgetMs: () => number;
  minResolveMs: number;
  maxRows: number;
  periodDays?: number;
}): Promise<AccountOpenDecision> {
  const nowSec = Math.floor(input.nowMs / 1000);
  const nowIso = new Date(input.nowMs).toISOString();
  const periodDays = input.periodDays ?? PRO_USDC_PERIOD_DAYS;
  const rows = await input.store.listUnconfirmedProRows(input.accountId, input.maxRows + 1);
  const batch = rows.slice(0, input.maxRows);
  let grant: ProGrantBody | null = null;
  let hold: ProOpenHold | null = null;

  for (const row of batch) {
    if (!input.resolver || input.rowBudgetMs() < input.minResolveMs) {
      hold = prefer(hold, holdFor(row, nowSec));
      continue;
    }
    let one: ConfirmOne;
    try {
      one = await confirmProOpenRow({
        store: input.store,
        resolver: input.resolver,
        row,
        ledger: await input.ledgerFor(row),
        nowIso,
        periodDays,
      });
    } catch {
      // チェーンが投げたら未読。新しい nonce は settle しない。
      hold = prefer(hold, holdFor(row, nowSec));
      continue;
    }
    if (one.kind === "settled") {
      const body: ProGrantBody = one.grant
        ? { periodEnd: one.grant.periodEnd, extended: one.grant.extended, plan: one.grant.plan, tx: one.tx }
        : { periodEnd: null, extended: false, plan: "pro", tx: one.tx };
      grant = rememberGrant(grant, body);
    } else if (one.kind === "open" || one.kind === "unread" || one.kind === "held") {
      hold = prefer(hold, holdFor(row, nowSec));
    }
  }

  if (rows.length > input.maxRows && !grant) {
    hold = prefer(hold, { shape: "confirming", untilSec: nowSec + PRO_USDC_CONFIRM_SEC, confirmWindow: true });
  }
  if (grant) return { kind: "granted", ...grant };
  if (hold) return { kind: "hold", hold };

  const recent = await input.store.listSettledProInConfirmWindow(input.accountId, nowSec, PRO_USDC_CONFIRM_SEC, input.maxRows);
  for (const row of recent) {
    if (!row.tx) continue;
    const fulfilled = await input.store.fulfillProGrant(keyOf(row), nowIso, periodDays);
    if (fulfilled) {
      grant = rememberGrant(grant, { periodEnd: fulfilled.periodEnd, extended: fulfilled.extended, plan: fulfilled.plan, tx: row.tx });
    }
  }
  if (grant) return { kind: "granted", ...grant };
  const tx = recent.find((row) => row.tx)?.tx;
  if (tx) return { kind: "already", tx };
  return { kind: "clear" };
}
