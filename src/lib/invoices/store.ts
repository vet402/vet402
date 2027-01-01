// ============================================================
// invoices 表の 1 文操作（S7 r4 SQL。対話トランザクション無し）。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import type { InvoiceAuthKey, InvoiceRow, InvoiceStatus, InvoiceTakeProof } from "./types";
import { paymentKeyOf } from "./types";

type Exec = { execute(q: SQL): Promise<unknown> };

export async function invoicesSchemaReady(db: Exec): Promise<boolean> {
  try {
    await db.execute(sql`SELECT 1 FROM invoices LIMIT 0`);
    return true;
  } catch (error) {
    if (isMissingSchemaError(error)) return false;
    throw error;
  }
}

type Raw = Record<string, unknown>;

function asDate(v: unknown): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === "string" && v) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function rowFromRaw(r: Raw): InvoiceRow {
  return {
    id: String(r.id),
    sellerId: String(r.seller_id),
    network: String(r.network),
    asset: String(r.asset),
    payTo: String(r.pay_to),
    amountAtomic: String(r.amount_atomic),
    expiresAt: asDate(r.expires_at)!,
    status: r.status as InvoiceStatus,
    boundPaymentKey: (r.bound_payment_key as string | null) ?? null,
    paidTx: (r.paid_tx as string | null) ?? null,
    paidPayer: (r.paid_payer as string | null) ?? null,
    offerKid: (r.offer_kid as string | null) ?? null,
    merchantText: String(r.merchant_text ?? ""),
    refundTx: (r.refund_tx as string | null) ?? null,
    cancelReason: (r.cancel_reason as InvoiceRow["cancelReason"]) ?? null,
    createdAt: asDate(r.created_at)!,
    openedAt: asDate(r.opened_at),
    paidAt: asDate(r.paid_at),
    cancelledAt: asDate(r.cancelled_at),
  };
}

const INVOICE_COLS = sql.raw(`id::text, seller_id::text, network, asset, pay_to, amount_atomic::text, expires_at,
  status, bound_payment_key, paid_tx, paid_payer, offer_kid, merchant_text, refund_tx, cancel_reason,
  created_at, opened_at, paid_at, cancelled_at`);

export async function getInvoice(db: Exec, id: string): Promise<InvoiceRow | null> {
  const r = rowsOf<Raw>(await db.execute(sql`SELECT ${INVOICE_COLS} FROM invoices WHERE id = ${id}::uuid`))[0];
  return r ? rowFromRaw(r) : null;
}

export async function insertOpenInvoice(
  db: Exec,
  row: {
    id: string;
    sellerId: string;
    network: string;
    asset: string;
    payTo: string;
    amountAtomic: string;
    expiresAt: Date;
    merchantText?: string;
    offerKid?: string | null;
  },
): Promise<boolean> {
  const payTo = row.payTo.toLowerCase();
  const asset = row.asset.toLowerCase();
  const n = rowsOf(
    await db.execute(sql`
      INSERT INTO invoices (id, seller_id, network, asset, pay_to, amount_atomic, expires_at, status, merchant_text, offer_kid, opened_at)
      VALUES (${row.id}::uuid, ${row.sellerId}::uuid, ${row.network}, ${asset}, ${payTo}, ${row.amountAtomic}::numeric,
        ${row.expiresAt.toISOString()}::timestamptz, 'open', ${row.merchantText ?? ""}, ${row.offerKid ?? null}, now())
      ON CONFLICT (id) DO NOTHING
      RETURNING 1`),
  ).length;
  return n === 1;
}

export async function countActivePaymentRequestsForSeller(db: Exec, sellerId: string): Promise<number> {
  const r = rowsOf<Raw>(
    await db.execute(sql`
      SELECT count(*)::int AS n
      FROM invoices
      WHERE seller_id = ${sellerId}::uuid
        AND status IN ('open', 'settling')
        AND expires_at > now()`),
  )[0];
  return Number(r?.n ?? 0);
}

export async function listInvoicesForPayTo(
  db: Exec,
  payTo: string,
  beforeId?: string | null,
): Promise<InvoiceRow[]> {
  const wallet = payTo.toLowerCase();
  const rows = rowsOf<Raw>(
    beforeId
      ? await db.execute(sql`
          SELECT ${INVOICE_COLS}
          FROM invoices
          WHERE pay_to = ${wallet}
            AND opened_at IS NOT NULL
            AND opened_at < (SELECT opened_at FROM invoices WHERE id = ${beforeId}::uuid AND pay_to = ${wallet})
          ORDER BY opened_at DESC
          LIMIT 50`)
      : await db.execute(sql`
          SELECT ${INVOICE_COLS}
          FROM invoices
          WHERE pay_to = ${wallet} AND opened_at IS NOT NULL
          ORDER BY opened_at DESC
          LIMIT 50`),
  );
  return rows.map(rowFromRaw);
}

/** 額・宛先・契約・網が請求と同じ認可だけを記録する。違えば 0 行。 */
export async function insertReceivedInvoiceAuth(
  db: Exec,
  auth: InvoiceAuthKey & {
    authHash: string;
    payTo: string;
    asset: string;
    valueAtomic: string;
    validAfter: number;
    validBefore: number;
    invoiceId: string;
  },
): Promise<boolean> {
  return (
    rowsOf(
      await db.execute(sql`
        INSERT INTO payment_authorizations (network, payer, nonce, rail, product, facilitator, auth_hash, pay_to, asset, value_atomic,
          valid_after, valid_before, binding_kind, binding_value, origin, state)
        SELECT i.network, ${auth.payer}, ${auth.nonce}, 'x402_exact', 'invoice', 'cdp', ${auth.authHash}, i.pay_to, i.asset,
          i.amount_atomic, ${auth.validAfter}::bigint, ${auth.validBefore}::bigint, 'invoice', i.id::text, 'request', 'received'
        FROM invoices AS i
        WHERE i.id = ${auth.invoiceId}::uuid AND i.network = ${auth.network} AND i.pay_to = ${auth.payTo.toLowerCase()}
          AND i.asset = ${auth.asset.toLowerCase()} AND i.amount_atomic = ${auth.valueAtomic}::numeric
        ON CONFLICT DO NOTHING
        RETURNING 1`),
    ).length === 1
  );
}

/** r4: 請求を取る（認可行を FOR UPDATE）。成功で InvoiceTakeProof。 */
export async function takeInvoice(
  db: Exec,
  invoiceId: string,
  key: InvoiceAuthKey,
): Promise<InvoiceTakeProof | null> {
  const pk = paymentKeyOf(key);
  const n = rowsOf(
    await db.execute(sql`
      WITH lock_auth AS (
        SELECT a.state
        FROM payment_authorizations AS a
        WHERE a.network = ${key.network}
          AND a.payer = ${key.payer}
          AND a.nonce = ${key.nonce}
          AND a.product = 'invoice'
          AND a.binding_value = ${invoiceId}
          AND a.state IN ('received', 'settling', 'pending')
        FOR UPDATE
      )
      UPDATE invoices AS i
      SET status = 'settling',
          bound_payment_key = ${pk}
      WHERE i.id = ${invoiceId}::uuid
        AND EXISTS (SELECT 1 FROM lock_auth)
        AND (
          (
            i.status = 'open'
            AND i.bound_payment_key IS NULL
            AND i.expires_at > now()
            AND EXISTS (SELECT 1 FROM lock_auth AS la WHERE la.state = 'received')
          )
          OR (
            i.status = 'settling'
            AND i.bound_payment_key = ${pk}
            AND EXISTS (
              SELECT 1 FROM lock_auth AS la
              WHERE la.state IN ('received', 'settling', 'pending')
            )
          )
        )
      RETURNING i.id::text`),
  ).length;
  return n === 1 ? { kind: "invoice-take", invoiceId, paymentKey: pk } : null;
}

/** 見回り: 認可 failed + 請求を open / expired / cancelled へ（同一文）。 */
export async function failInvoiceAuthAndReleaseInvoice(
  db: Exec,
  input: {
    invoiceId: string;
    key: InvoiceAuthKey;
    leaseToken: string | null;
    sellerBlocked: boolean;
    reason: "expired_unused" | "used_elsewhere";
  },
): Promise<{ authFailed: number; invoiceReleased: number }> {
  const pk = paymentKeyOf(input.key);
  const raw = rowsOf<Raw>(
    await db.execute(sql`
      WITH doomed AS (
        UPDATE payment_authorizations AS a
        SET state = 'failed',
            failure_reason = ${input.reason},
            failed_at = now(),
            lease_token = NULL,
            lease_until = NULL
        WHERE a.network = ${input.key.network}
          AND a.payer = ${input.key.payer}
          AND a.nonce = ${input.key.nonce}
          AND a.product = 'invoice'
          AND a.binding_value = ${input.invoiceId}
          AND a.state IN ('received', 'pending', 'settling', 'released')
          AND a.lease_token IS NOT DISTINCT FROM ${input.leaseToken}::uuid
          AND (a.lease_until IS NULL OR a.lease_until <= now())
        RETURNING 1
      ),
      inv AS (
        UPDATE invoices AS i
        SET status = CASE
              WHEN ${input.sellerBlocked} THEN 'cancelled'
              WHEN i.expires_at > now() THEN 'open'
              ELSE 'expired'
            END,
            cancel_reason = CASE WHEN ${input.sellerBlocked} THEN 'wallet_blocked' END,
            cancelled_at = CASE
              WHEN ${input.sellerBlocked} THEN now()
              WHEN i.expires_at <= now() THEN now()
            END,
            bound_payment_key = NULL
        WHERE i.id = ${input.invoiceId}::uuid
          AND i.status = 'settling'
          AND i.bound_payment_key = ${pk}
          AND EXISTS (SELECT 1 FROM doomed)
        RETURNING 1
      )
      SELECT
        (SELECT count(*)::int FROM doomed) AS auth_n,
        (SELECT count(*)::int FROM inv) AS inv_n`),
  )[0];
  return {
    authFailed: Number(raw?.auth_n ?? 0),
    invoiceReleased: Number(raw?.inv_n ?? 0),
  };
}

export async function touchInvoiceSweepMark(db: Exec, key: InvoiceAuthKey): Promise<void> {
  const pk = paymentKeyOf(key);
  await db.execute(sql`
    INSERT INTO invoice_sweep_marks (payment_key, last_sweep_at)
    VALUES (${pk}, now())
    ON CONFLICT (payment_key) DO UPDATE SET last_sweep_at = now()`);
}

export async function recordTerminalPaymentSeenAt(db: Exec, key: InvoiceAuthKey): Promise<void> {
  const pk = paymentKeyOf(key);
  await db.execute(sql`
    INSERT INTO invoice_sweep_marks (payment_key, last_sweep_at, terminal_payment_seen_at)
    VALUES (${pk}, now(), now())
    ON CONFLICT (payment_key) DO UPDATE SET
      last_sweep_at = now(),
      terminal_payment_seen_at = now()`);
}

export async function cancelOpenInvoiceWhenSellerBlocked(db: Exec, invoiceId: string): Promise<boolean> {
  return (
    rowsOf(
      await db.execute(sql`
        UPDATE invoices
        SET status = 'cancelled', cancel_reason = 'wallet_blocked', cancelled_at = now()
        WHERE id = ${invoiceId}::uuid AND status = 'open'
        RETURNING 1`),
    ).length === 1
  );
}

/** r4: 戻す（doomed 認可あり）。 */
export async function releaseInvoiceWithAuthFailed(
  db: Exec,
  input: {
    invoiceId: string;
    key: InvoiceAuthKey;
    leaseToken: string | null;
    blocked: boolean;
  },
): Promise<boolean> {
  const r = await failInvoiceAuthAndReleaseInvoice(db, {
    invoiceId: input.invoiceId,
    key: input.key,
    leaseToken: input.leaseToken,
    sellerBlocked: input.blocked,
    reason: "expired_unused",
  });
  return r.invoiceReleased === 1;
}

/** r4: 認可が failed / released のとき請求だけ戻す。 */
export async function releaseInvoiceAfterAuthTerminal(
  db: Exec,
  input: { invoiceId: string; key: InvoiceAuthKey; blocked: boolean },
): Promise<boolean> {
  const pk = paymentKeyOf(input.key);
  return (
    rowsOf(
      await db.execute(sql`
        UPDATE invoices AS i
        SET status = CASE
              WHEN ${input.blocked} THEN 'cancelled'
              WHEN i.expires_at > now() THEN 'open'
              ELSE 'expired'
            END,
            cancel_reason = CASE WHEN ${input.blocked} THEN 'wallet_blocked' END,
            cancelled_at = CASE WHEN ${input.blocked} THEN now() WHEN i.expires_at <= now() THEN now() END,
            bound_payment_key = NULL
        WHERE i.id = ${input.invoiceId}::uuid
          AND i.status = 'settling'
          AND i.bound_payment_key = ${pk}
          AND EXISTS (
            SELECT 1
            FROM payment_authorizations AS a
            WHERE a.network = ${input.key.network}
              AND a.payer = ${input.key.payer}
              AND a.nonce = ${input.key.nonce}
              AND a.product = 'invoice'
              AND a.binding_value = ${input.invoiceId}
              AND a.state IN ('failed', 'released')
          )
        RETURNING 1`),
    ).length === 1
  );
}

/**
 * 正しい着金があるのに、請求がもうこの認可では paid にならないと決まった時だけ、認可を failed にする。
 * 他の key の settling は open に戻りうるので、まだ決まっていない（failed は後から動かせない）。
 */
export async function failInvoiceAuthUsedElsewhereOnly(
  db: Exec,
  input: { invoiceId: string; key: InvoiceAuthKey; leaseToken: string | null },
): Promise<boolean> {
  return (
    rowsOf(
      await db.execute(sql`
        UPDATE payment_authorizations AS a
        SET state = 'failed',
            failure_reason = 'used_elsewhere',
            failed_at = now(),
            lease_token = NULL,
            lease_until = NULL
        WHERE a.network = ${input.key.network}
          AND a.payer = ${input.key.payer}
          AND a.nonce = ${input.key.nonce}
          AND a.product = 'invoice'
          AND a.binding_value = ${input.invoiceId}
          AND a.state IN ('received', 'pending', 'settling', 'released')
          AND a.lease_token IS NOT DISTINCT FROM ${input.leaseToken}::uuid
          AND (a.lease_until IS NULL OR a.lease_until <= now())
          AND NOT EXISTS (
            SELECT 1
            FROM invoices AS i
            WHERE i.id = ${input.invoiceId}::uuid
              AND (i.status IN ('open', 'settling') OR (i.status = 'cancelled' AND i.cancel_reason = 'wallet_blocked'))
          )
        RETURNING 1`),
    ).length === 1
  );
}

/** facilitator 返答後: tx を控えて pending（finishSettled は請求では使わない）。 */
export async function recordInvoiceSettleResponse(
  db: Exec,
  proof: InvoiceTakeProof,
  input: { key: InvoiceAuthKey; leaseToken: string; tx: string; paymentResponse: string | null },
): Promise<boolean> {
  const pk = paymentKeyOf(input.key);
  if (proof.paymentKey !== pk) return false;
  return (
    rowsOf(
      await db.execute(sql`
        UPDATE payment_authorizations AS a
        SET state = 'pending',
            facilitator_tx = ${input.tx},
            payment_response = COALESCE(payment_response, ${input.paymentResponse}),
            lease_token = NULL,
            lease_until = NULL
        WHERE a.network = ${input.key.network}
          AND a.payer = ${input.key.payer}
          AND a.nonce = ${input.key.nonce}
          AND a.product = 'invoice'
          AND a.binding_kind = 'invoice'
          AND a.binding_value = ${proof.invoiceId}
          AND a.state = 'settling'
          AND a.lease_token = ${input.leaseToken}::uuid
        RETURNING 1`),
    ).length === 1
  );
}

/** r4: settled + paid + 台帳 1 文。チェーン確定後だけ呼ぶ。 */
export async function markInvoicePaid(
  db: Exec,
  input: { invoiceId: string; key: InvoiceAuthKey; tx: string; payer: string },
): Promise<{ invoicePaid: boolean; ledgerInserted: boolean }> {
  const pk = paymentKeyOf(input.key);
  const raw = rowsOf<Raw>(
    await db.execute(sql`
      WITH u AS (
        UPDATE payment_authorizations AS a
        SET state = 'settled',
            tx = ${input.tx},
            evidence = 'chain_pair',
            settled_at = now(),
            chain_confirmed_at = now(),
            lease_token = NULL,
            lease_until = NULL
        WHERE a.network = ${input.key.network}
          AND a.payer = ${input.key.payer}
          AND a.nonce = ${input.key.nonce}
          AND a.product = 'invoice'
          AND a.binding_value = ${input.invoiceId}
          AND a.state IN ('received', 'pending', 'settling', 'released')
        RETURNING network, payer, nonce, value_atomic, tx
      ),
      p AS (
        UPDATE invoices AS i
        SET status = 'paid',
            paid_tx = ${input.tx},
            paid_payer = ${input.payer},
            paid_at = now(),
            bound_payment_key = ${pk},
            cancel_reason = NULL,
            cancelled_at = NULL
        WHERE i.id = ${input.invoiceId}::uuid
          AND (i.status IN ('settling', 'open') OR (i.status = 'cancelled' AND i.cancel_reason = 'wallet_blocked'))
          AND (i.bound_payment_key IS NULL OR i.bound_payment_key = ${pk})
          AND EXISTS (SELECT 1 FROM u)
        RETURNING i.id, i.network, i.amount_atomic
      ),
      led AS (
        INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet, payment_key)
        SELECT p.network, 'x402', ${input.payer}, p.amount_atomic::text, ${input.tx}, 'invoice', false, ${pk}
        FROM p
        ON CONFLICT DO NOTHING
        RETURNING 1
      )
      SELECT
        (SELECT count(*)::int FROM p) AS paid_n,
        (SELECT count(*)::int FROM led) AS led_n,
        (SELECT count(*)::int FROM u) AS auth_n`),
  )[0];
  return {
    invoicePaid: Number(raw?.paid_n ?? 0) === 1,
    ledgerInserted: Number(raw?.led_n ?? 0) === 1,
  };
}

/** 認可は既に settled。同じ tx のチェーン証拠だけで請求を paid にする（認可は触らない）。 */
export async function markInvoicePaidFromSettledAuth(
  db: Exec,
  input: { invoiceId: string; key: InvoiceAuthKey; chainTx: string; payer: string },
): Promise<{ invoicePaid: boolean; ledgerInserted: boolean; txMatched: boolean }> {
  const pk = paymentKeyOf(input.key);
  const raw = rowsOf<Raw>(
    await db.execute(sql`
      WITH auth_ok AS (
        SELECT 1 AS ok
        FROM payment_authorizations AS a
        WHERE a.network = ${input.key.network}
          AND a.payer = ${input.key.payer}
          AND a.nonce = ${input.key.nonce}
          AND a.product = 'invoice'
          AND a.binding_value = ${input.invoiceId}
          AND a.state = 'settled'
          AND a.tx = ${input.chainTx}
      ),
      p AS (
        UPDATE invoices AS i
        SET status = 'paid',
            paid_tx = ${input.chainTx},
            paid_payer = ${input.payer},
            paid_at = now(),
            bound_payment_key = ${pk}
        WHERE i.id = ${input.invoiceId}::uuid
          AND i.status = 'settling'
          AND i.bound_payment_key = ${pk}
          AND EXISTS (SELECT 1 FROM auth_ok)
        RETURNING i.id, i.network, i.amount_atomic
      ),
      led AS (
        INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet, payment_key)
        SELECT p.network, 'x402', ${input.payer}, p.amount_atomic::text, ${input.chainTx}, 'invoice', false, ${pk}
        FROM p
        ON CONFLICT DO NOTHING
        RETURNING 1
      )
      SELECT
        (SELECT count(*)::int FROM p) AS paid_n,
        (SELECT count(*)::int FROM led) AS led_n,
        (SELECT count(*)::int FROM auth_ok) AS tx_ok`),
  )[0];
  const txMatched = Number(raw?.tx_ok ?? 0) === 1;
  return {
    invoicePaid: Number(raw?.paid_n ?? 0) === 1,
    ledgerInserted: Number(raw?.led_n ?? 0) === 1,
    txMatched,
  };
}

export async function readAuthAndInvoice(
  db: Exec,
  invoiceId: string,
  key: InvoiceAuthKey,
): Promise<{ authState: string | null; invoiceStatus: string | null; boundPaymentKey: string | null }> {
  const r = rowsOf<Raw>(
    await db.execute(sql`
      SELECT a.state AS auth_state, i.status AS invoice_status, i.bound_payment_key
      FROM payment_authorizations AS a
      JOIN invoices AS i ON i.id = ${invoiceId}::uuid AND a.binding_value = ${invoiceId}
      WHERE a.network = ${key.network} AND a.payer = ${key.payer} AND a.nonce = ${key.nonce} AND a.product = 'invoice'`),
  )[0];
  return {
    authState: r?.auth_state == null ? null : String(r.auth_state),
    invoiceStatus: r?.invoice_status == null ? null : String(r.invoice_status),
    boundPaymentKey: r?.bound_payment_key == null ? null : String(r.bound_payment_key),
  };
}

export async function recordRefundTx(db: Exec, invoiceId: string, refundTx: string): Promise<boolean> {
  return (
    rowsOf(
      await db.execute(sql`
        UPDATE invoices SET refund_tx = ${refundTx}
        WHERE id = ${invoiceId}::uuid AND status = 'paid' AND refund_tx IS NULL
        RETURNING 1`),
    ).length === 1
  );
}

export async function cancelOpenInvoiceSeller(db: Exec, invoiceId: string): Promise<boolean> {
  return (
    rowsOf(
      await db.execute(sql`
        UPDATE invoices SET status = 'cancelled', cancel_reason = 'seller', cancelled_at = now()
        WHERE id = ${invoiceId}::uuid AND status = 'open'
        RETURNING 1`),
    ).length === 1
  );
}

export async function expireOpenInvoice(db: Exec, invoiceId: string): Promise<boolean> {
  return (
    rowsOf(
      await db.execute(sql`
        UPDATE invoices SET status = 'expired', cancelled_at = now()
        WHERE id = ${invoiceId}::uuid AND status = 'open' AND expires_at <= now()
        RETURNING 1`),
    ).length === 1
  );
}

