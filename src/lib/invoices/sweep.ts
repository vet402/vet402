// ============================================================
// invoice 用見回り。チェーンは引数（本物 RPC は呼ばない）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { rowsOf } from "@/lib/settlements/upsert";
import { canReleaseInvoiceAtBlock } from "./validate";
import {
  cancelOpenInvoiceWhenSellerBlocked,
  failInvoiceAuthAndReleaseInvoice,
  failInvoiceAuthUsedElsewhereOnly,
  markInvoicePaid,
  markInvoicePaidFromSettledAuth,
  readAuthAndInvoice,
  recordTerminalPaymentSeenAt,
  releaseInvoiceAfterAuthTerminal,
  touchInvoiceSweepMark,
} from "./store";
import type { ChainPaymentView, ChainTransferView, InvoiceChainReader } from "./types";
import { paymentKeyOf } from "./types";

type Exec = { execute(q: SQL): Promise<unknown> };

export type InvoiceSweepRow = {
  invoiceId: string;
  invoiceStatus: string;
  invoicePaidTx: string | null;
  network: string;
  payer: string;
  nonce: string;
  asset: string;
  payTo: string;
  amountAtomic: string;
  validBefore: number;
  boundPaymentKey: string | null;
  authState: string;
  authTx: string | null;
  /** 見た時の貸し出し。時刻は JS に読むと桁が落ちて一致しなくなるので、番号で比べる。 */
  leaseToken: string | null;
  expiresAt: Date;
  lastSweepAt: Date | null;
};

const SWEEP_COLS = sql.raw(`i.id::text AS invoice_id, i.status AS invoice_status, i.paid_tx AS invoice_paid_tx,
  a.network, a.payer, a.nonce, i.asset, i.pay_to, i.amount_atomic::text, a.valid_before, i.bound_payment_key,
  a.state AS auth_state, a.tx AS auth_tx, a.lease_token::text, i.expires_at, m.last_sweep_at`);

const SWEEP_FROM = sql.raw(`
  FROM payment_authorizations AS a
  JOIN invoices AS i ON i.id::text = a.binding_value AND a.product = 'invoice' AND a.binding_kind = 'invoice'
  LEFT JOIN invoice_sweep_marks AS m ON m.payment_key = (a.network || ':' || a.payer || ':' || a.nonce)`);

/**
 * いつも見る行。released は「送ったが受け付けられなかった」だけで、署名は期限まで使えるので、received と同じに見る。
 * failed は、請求がまだこの鍵で settling の時だけ（1 文目と 2 文目の間で落ちた時に請求を戻すため）。
 * settled は、請求がこの鍵で paid になっていない時だけ。
 */
const LIVE_PRED = sql.raw(`
  a.state IN ('received', 'pending', 'released')
  OR (a.state = 'settling' AND a.lease_until <= now())
  OR (a.state = 'failed' AND i.status = 'settling' AND i.bound_payment_key = (a.network || ':' || a.payer || ':' || a.nonce))
  OR (a.state = 'settled' AND NOT (i.status = 'paid' AND i.bound_payment_key = (a.network || ':' || a.payer || ':' || a.nonce)))`);

/** failed にした後に着金が見えないか、7 日の間 1 日 1 回だけ読み直す行。一度知らせた行は読まない。 */
const RECHECK_PRED = sql.raw(`
  a.state = 'failed'
  AND a.failed_at > now() - interval '7 days'
  AND NOT (i.status = 'settling' AND i.bound_payment_key = (a.network || ':' || a.payer || ':' || a.nonce))
  AND (m.last_sweep_at IS NULL OR m.last_sweep_at <= now() - interval '24 hours')
  AND m.terminal_payment_seen_at IS NULL`);

function mapSweepRow(r: Record<string, unknown>): InvoiceSweepRow {
  return {
    invoiceId: String(r.invoice_id),
    invoiceStatus: String(r.invoice_status),
    invoicePaidTx: r.invoice_paid_tx == null ? null : String(r.invoice_paid_tx),
    network: String(r.network),
    payer: String(r.payer),
    nonce: String(r.nonce),
    asset: String(r.asset),
    payTo: String(r.pay_to),
    amountAtomic: String(r.amount_atomic),
    validBefore: Number(r.valid_before),
    boundPaymentKey: r.bound_payment_key == null ? null : String(r.bound_payment_key),
    authState: String(r.auth_state),
    authTx: r.auth_tx == null ? null : String(r.auth_tx),
    leaseToken: r.lease_token == null ? null : String(r.lease_token),
    expiresAt:
      r.expires_at instanceof Date ? r.expires_at : r.expires_at ? new Date(String(r.expires_at)) : new Date(0),
    lastSweepAt:
      r.last_sweep_at instanceof Date
        ? r.last_sweep_at
        : r.last_sweep_at
          ? new Date(String(r.last_sweep_at))
          : null,
  };
}

async function selectSweepRows(db: Exec, where: SQL, limit: number): Promise<InvoiceSweepRow[]> {
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT ${SWEEP_COLS}
      ${SWEEP_FROM}
      WHERE ${where}
      ORDER BY m.last_sweep_at ASC NULLS FIRST, a.nonce ASC
      LIMIT ${limit}`),
  );
  return rows.map(mapSweepRow);
}

/** 生きている行を先に取り、読み直しの行は limit の 4 分の 1 まで。 */
export async function listInvoiceRowsToSweep(db: Exec, limit: number): Promise<InvoiceSweepRow[]> {
  const recheckLimit = Math.floor(limit / 4);
  const live = await selectSweepRows(db, LIVE_PRED, limit - recheckLimit);
  const recheck = recheckLimit > 0 ? await selectSweepRows(db, RECHECK_PRED, recheckLimit) : [];
  return [...live, ...recheck];
}

async function markInvoiceSweepChecked(db: Exec, row: InvoiceSweepRow): Promise<void> {
  if (row.authState === "settled" || row.authState === "failed") return;
  await db.execute(sql`
    UPDATE payment_authorizations
    SET last_chain_check_at = now()
    WHERE network = ${row.network} AND payer = ${row.payer} AND nonce = ${row.nonce} AND product = 'invoice'
      AND state NOT IN ('settled', 'failed')`);
}

function addrEq(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function deepEnough(view: ChainPaymentView): boolean {
  return view.block.confirmations >= 12;
}

function transferIsExactPayment(view: ChainPaymentView, row: InvoiceSweepRow): boolean {
  if (!deepEnough(view)) return false;
  if (!view.nonceUsed || view.nonceTx == null) return false;
  if (view.transfer.kind !== "matched") return false;
  const tr = view.transfer;
  return (
    tr.tx === view.nonceTx &&
    addrEq(tr.from, row.payer) &&
    addrEq(tr.to, row.payTo) &&
    BigInt(tr.amountAtomic) === BigInt(row.amountAtomic) &&
    addrEq(tr.asset, row.asset)
  );
}

function transferWrongForUsedNonce(view: ChainPaymentView, row: InvoiceSweepRow): boolean {
  if (!deepEnough(view) || !view.nonceUsed) return false;
  if (view.transfer.kind === "other" || view.transfer.kind === "canceled") return true;
  if (view.transfer.kind === "matched") {
    if (view.nonceTx == null) return false;
    return !transferIsExactPayment(view, row);
  }
  return false;
}

function transferReachedPayTo(transfer: ChainTransferView, row: InvoiceSweepRow): boolean {
  if (transfer.kind === "matched") return addrEq(transfer.to, row.payTo);
  if (transfer.kind === "other") return transfer.reachedPayTo;
  return false;
}

/** 認可を failed にし、この鍵で settling の請求を戻す。正しい着金が見えた枝からは呼ばない。 */
async function failAuthAndRelease(
  db: Exec,
  row: InvoiceSweepRow,
  sellerBlocked: boolean,
  reason: "expired_unused" | "used_elsewhere",
): Promise<{ authFailed: boolean; invoiceReleased: boolean }> {
  const key = { network: row.network, payer: row.payer, nonce: row.nonce };
  const r = await failInvoiceAuthAndReleaseInvoice(db, {
    invoiceId: row.invoiceId,
    key,
    leaseToken: row.leaseToken,
    sellerBlocked,
    reason,
  });
  const authFailed = r.authFailed >= 1;
  if (r.invoiceReleased >= 1) return { authFailed, invoiceReleased: true };
  // 1 文目が認可の鎖錠を待つ間に取得が確定すると、1 文目の写しには settling が見えない。新しい文でもう一度戻す。
  // この文は認可が failed・released の時だけ動く。ここへ来るのは、この署名がこの請求を払わないと深さ 12 で分かった後だけ。
  const invoiceReleased = await releaseInvoiceAfterAuthTerminal(db, {
    invoiceId: row.invoiceId,
    key,
    blocked: sellerBlocked,
  });
  return { authFailed, invoiceReleased };
}

/** 請求が paid にできない時、台帳の無い settled を DB が断る（rule 9）。それ以外の失敗は隠さない。 */
function isLedgerRuleRefusal(e: unknown): boolean {
  for (let x: unknown = e, n = 0; x instanceof Error && n < 5; x = x.cause, n++) {
    if (x.message.includes("settled without a ledger row (rule 9)")) return true;
  }
  return false;
}

export type InvoiceSweepRowOutcome = {
  kind: "paid" | "released" | "nonceMisuse" | "unchanged" | "paidOutsideInvoice" | "expiredUnused";
  reachedPayTo: boolean;
  errorMessage?: string;
};

/**
 * この請求への正しい着金が、深さ 12 以上で見えた。一覧で読んだ状態で枝を選ばず、まず DB に paid を書かせる。
 * 着いたお金なので、ここから請求を open・expired・cancelled に戻す文は呼ばない。
 */
async function exactPaymentOutcome(db: Exec, row: InvoiceSweepRow, tx: string): Promise<InvoiceSweepRowOutcome> {
  const key = { network: row.network, payer: row.payer, nonce: row.nonce };
  const base = { invoiceId: row.invoiceId, key, payer: row.payer };
  let invoicePaid = false;
  try {
    invoicePaid = (await markInvoicePaid(db, { ...base, tx })).invoicePaid;
  } catch (e) {
    if (!isLedgerRuleRefusal(e)) throw e;
  }
  if (invoicePaid) return { kind: "paid", reachedPayTo: true };

  const fromSettled = await markInvoicePaidFromSettledAuth(db, { ...base, chainTx: tx });
  if (fromSettled.invoicePaid) return { kind: "paid", reachedPayTo: true };

  if (await failInvoiceAuthUsedElsewhereOnly(db, { invoiceId: row.invoiceId, key, leaseToken: row.leaseToken })) {
    await recordTerminalPaymentSeenAt(db, key);
    return { kind: "paidOutsideInvoice", reachedPayTo: true };
  }

  // 着金はあるのに、この回では請求も認可も動かせなかった。今の状態を読み直して、黙って残さない。
  const now = await readAuthAndInvoice(db, row.invoiceId, key);
  if (now.invoiceStatus === "paid" && now.boundPaymentKey === paymentKeyOf(key)) {
    return { kind: "unchanged", reachedPayTo: true };
  }
  if (now.authState === "failed") {
    await recordTerminalPaymentSeenAt(db, key);
    return { kind: "unchanged", reachedPayTo: true, errorMessage: "matched_but_auth_terminal" };
  }
  if (now.authState === "settled") {
    return {
      kind: "unchanged",
      reachedPayTo: true,
      errorMessage: fromSettled.txMatched ? "settled_auth_without_paid_invoice" : "settled_auth_tx_mismatch",
    };
  }
  // 他の支払いが請求を押さえている間は決めない。請求が open に戻れば、次の見回りでこの着金が paid にする。
  if (now.invoiceStatus === "settling" && now.boundPaymentKey !== paymentKeyOf(key)) {
    return { kind: "unchanged", reachedPayTo: true, errorMessage: "exact_while_other_key_settling" };
  }
  return { kind: "unchanged", reachedPayTo: true };
}

export async function sweepInvoiceRow(
  db: Exec,
  row: InvoiceSweepRow,
  readChain: InvoiceChainReader,
  opts?: { sellerBlocked?: boolean },
): Promise<InvoiceSweepRowOutcome> {
  const sellerBlocked = opts?.sellerBlocked ?? false;
  const view = await readChain({
    network: row.network,
    payer: row.payer,
    nonce: row.nonce,
    asset: row.asset,
    payTo: row.payTo,
    amountAtomic: row.amountAtomic,
    validBefore: row.validBefore,
  });
  if (!view) return { kind: "unchanged", reachedPayTo: false };

  const reachedPayTo = transferReachedPayTo(view.transfer, row);

  if (!deepEnough(view)) {
    return { kind: "unchanged", reachedPayTo };
  }

  if (transferIsExactPayment(view, row)) {
    return exactPaymentOutcome(db, row, (view.transfer as Extract<ChainTransferView, { kind: "matched" }>).tx);
  }

  if (transferWrongForUsedNonce(view, row)) {
    const r = await failAuthAndRelease(db, row, sellerBlocked, "used_elsewhere");
    if (r.authFailed || r.invoiceReleased) return { kind: "nonceMisuse", reachedPayTo };
    return { kind: "unchanged", reachedPayTo };
  }

  if (
    canReleaseInvoiceAtBlock({
      nonceUsed: view.nonceUsed,
      blockTimestampSec: view.block.timestamp,
      validBeforeSec: row.validBefore,
      confirmations: view.block.confirmations,
    })
  ) {
    const r = await failAuthAndRelease(db, row, sellerBlocked, "expired_unused");
    if (r.invoiceReleased) return { kind: "released", reachedPayTo: false };
    if (r.authFailed) return { kind: "expiredUnused", reachedPayTo: false };
  }

  if (
    sellerBlocked &&
    row.invoiceStatus === "open" &&
    (await cancelOpenInvoiceWhenSellerBlocked(db, row.invoiceId))
  ) {
    return { kind: "released", reachedPayTo };
  }

  return { kind: "unchanged", reachedPayTo };
}

/**
 * 1 件の支払いを、見回りと同じ決め方で今すぐ決める。生きている貸し出しと、決め終わった行には何もしない。
 * minGapSec: 前に読んでからこの秒数がたっていなければ読まない（頁の読み直しのたびにチェーンを読まないため）。
 */
export async function resolveInvoicePayment(
  db: Exec,
  key: { network: string; payer: string; nonce: string },
  readChain: InvoiceChainReader,
  isSellerBlocked: (payTo: string) => boolean,
  minGapSec = 0,
): Promise<void> {
  const [row] = await selectSweepRows(
    db,
    sql`a.network = ${key.network} AND a.payer = ${key.payer} AND a.nonce = ${key.nonce} AND (${LIVE_PRED})
      AND (m.last_sweep_at IS NULL OR m.last_sweep_at <= now() - make_interval(secs => ${minGapSec}))`,
    1,
  );
  if (!row) return;
  await touchInvoiceSweepMark(db, key);
  await sweepInvoiceRow(db, row, readChain, { sellerBlocked: isSellerBlocked(row.payTo) });
}

export type InvoiceSweepErrorRow = {
  invoiceId: string;
  nonce: string;
  message: string;
};

export type InvoiceSweepResult = {
  examined: number;
  paid: number;
  released: number;
  nonceMisuse: number;
  unchanged: number;
  paidOutsideInvoice: number;
  expiredUnused: number;
  reachedPayTo: number;
  errors: number;
  errorRows: InvoiceSweepErrorRow[];
};

export async function sweepInvoices(deps: {
  db: Exec;
  readChain: InvoiceChainReader;
  limit?: number;
  /** この時間を過ぎたら次の行を始めない。残りは順番が先のまま次の回へ。 */
  startWithinMs?: number;
  isSellerBlocked?: (network: string, payTo: string) => Promise<boolean>;
}): Promise<InvoiceSweepResult> {
  const limit = deps.limit ?? 50;
  const stopAt = Date.now() + (deps.startWithinMs ?? Number.POSITIVE_INFINITY);
  const rows = await listInvoiceRowsToSweep(deps.db, limit);
  const out: InvoiceSweepResult = {
    examined: 0,
    paid: 0,
    released: 0,
    nonceMisuse: 0,
    unchanged: 0,
    paidOutsideInvoice: 0,
    expiredUnused: 0,
    reachedPayTo: 0,
    errors: 0,
    errorRows: [],
  };
  const pushError = (invoiceId: string, nonce: string, message: string) => {
    out.errors++;
    if (out.errorRows.length < 20) out.errorRows.push({ invoiceId, nonce, message });
  };
  for (const row of rows) {
    if (Date.now() > stopAt) break;
    out.examined++;
    const sweepStartedAt = Date.now();
    const key = { network: row.network, payer: row.payer, nonce: row.nonce };
    try {
      await touchInvoiceSweepMark(deps.db, key);
      let sellerBlocked = false;
      if (deps.isSellerBlocked) {
        try {
          sellerBlocked = await deps.isSellerBlocked(row.network, row.payTo);
        } catch {
          pushError(row.invoiceId, row.nonce, "blocked_wallet_check_failed");
          continue;
        }
      }
      await markInvoiceSweepChecked(deps.db, row);
      const o = await sweepInvoiceRow(deps.db, row, deps.readChain, { sellerBlocked });
      if (o.errorMessage) pushError(row.invoiceId, row.nonce, o.errorMessage);
      if (
        o.kind === "unchanged" &&
        row.invoiceStatus === "settling" &&
        row.expiresAt.getTime() + 3_600_000 < sweepStartedAt
      ) {
        pushError(row.invoiceId, row.nonce, "settling_after_expiry_1h");
      }
      if (o.reachedPayTo) out.reachedPayTo++;
      out[
        o.kind === "paid"
          ? "paid"
          : o.kind === "released"
            ? "released"
            : o.kind === "nonceMisuse"
              ? "nonceMisuse"
              : o.kind === "paidOutsideInvoice"
                ? "paidOutsideInvoice"
                : o.kind === "expiredUnused"
                  ? "expiredUnused"
                  : "unchanged"
      ]++;
    } catch {
      pushError(row.invoiceId, row.nonce, "sweep_row_failed");
    }
  }
  return out;
}
