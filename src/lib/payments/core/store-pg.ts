import { sql, type SQL } from "drizzle-orm";
import { rowsOf } from "@/lib/settlements/upsert";
import type { AuthorizationKey } from "./identity";
import { LEASE_MS, MAX_SETTLE_CALLS, type FailureReason } from "./machine";
import type { LedgerEntry, NewAuthorization, PaymentRow, PaymentStore } from "./store";

/**
 * Postgres の PaymentStore（2026-12-10 D1）。表とトリガーは scripts/sql/2026-12-11-payment-core.sql。
 * どの操作も 1 文（neon-http は対話のトランザクションを持たない）。リースの時刻は DB の now() で決める。
 */
type Exec = { execute(q: SQL): Promise<unknown> };

const LEASE_SECONDS = Math.round(LEASE_MS / 1000);

const COLS = sql.raw(`network, payer, nonce, auth_hash, pay_to, asset, value_atomic::text AS value_atomic, valid_after, valid_before,
  rail, product, facilitator, binding_kind, binding_value, origin, state, settle_calls, unresolved_calls,
  first_sent_at IS NOT NULL AS first_sent, (state = 'settling' AND lease_until > now()) AS lease_active,
  tx, evidence, payment_response, failure_reason, release_reason, last_error`);

type Raw = Record<string, unknown>;

function toRow(r: Raw): PaymentRow {
  return {
    network: String(r.network),
    payer: String(r.payer),
    nonce: String(r.nonce),
    authHash: String(r.auth_hash),
    payTo: String(r.pay_to),
    asset: String(r.asset),
    valueAtomic: String(r.value_atomic),
    validAfter: Number(r.valid_after),
    validBefore: Number(r.valid_before),
    rail: r.rail as PaymentRow["rail"],
    product: r.product as PaymentRow["product"],
    facilitator: r.facilitator as PaymentRow["facilitator"],
    bindingKind: r.binding_kind as PaymentRow["bindingKind"],
    bindingValue: String(r.binding_value),
    origin: r.origin as PaymentRow["origin"],
    state: r.state as PaymentRow["state"],
    settleCalls: Number(r.settle_calls),
    unresolvedCalls: Number(r.unresolved_calls),
    firstSent: r.first_sent === true,
    leaseActive: r.lease_active === true,
    tx: (r.tx as string | null) ?? null,
    evidence: (r.evidence as PaymentRow["evidence"]) ?? null,
    paymentResponse: (r.payment_response as string | null) ?? null,
    failureReason: (r.failure_reason as FailureReason | null) ?? null,
    releaseReason: (r.release_reason as string | null) ?? null,
    lastError: (r.last_error as string | null) ?? null,
  };
}

const keyWhere = (k: AuthorizationKey) => sql`network = ${k.network} AND payer = ${k.payer} AND nonce = ${k.nonce}`;
const count = (raw: unknown, col = "n") => Number(rowsOf<Raw>(raw)[0]?.[col] ?? 0);

/** 台帳の 1 行を、行（upd / ins の CTE）から作る挿入。payment_key は SQL の式で作る（identity.ts の paymentKey と同じ）。 */
const ledgerInsert = (from: string, l: LedgerEntry) => sql`
  INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet, payment_key)
  SELECT network, ${l.rail}, ${l.payer}, value_atomic::text, tx, ${l.route}, ${l.isOwnWallet}, network || ':' || payer || ':' || nonce
  FROM ${sql.raw(from)}
  ON CONFLICT DO NOTHING
  RETURNING 1`;

export function createPgPaymentStore(db: Exec): PaymentStore {
  const one = async (q: SQL) => {
    const r = rowsOf<Raw>(await db.execute(q))[0];
    return r ? toRow(r) : null;
  };
  const updated = async (q: SQL) => rowsOf<Raw>(await db.execute(q)).length === 1;

  return {
    get: (k) => one(sql`SELECT ${COLS} FROM payment_authorizations WHERE ${keyWhere(k)}`),

    async insertReceived(a) {
      return updated(sql`
        INSERT INTO payment_authorizations (network, payer, nonce, rail, product, facilitator, auth_hash, pay_to, asset, value_atomic,
          valid_after, valid_before, binding_kind, binding_value, origin, state)
        VALUES (${a.network}, ${a.payer}, ${a.nonce}, 'x402_exact', 'paid_check', 'cdp', ${a.authHash}, ${a.payTo}, ${a.asset},
          ${a.valueAtomic}::numeric, ${a.validAfter}, ${a.validBefore}, 'target', ${a.bindingValue}, 'request', 'received')
        ON CONFLICT DO NOTHING
        RETURNING 1`);
    },

    claim: (k, authHash, token) =>
      one(sql`
        UPDATE payment_authorizations
        SET state = 'settling', lease_token = ${token}::uuid, lease_until = now() + make_interval(secs => ${LEASE_SECONDS})
        WHERE ${keyWhere(k)} AND auth_hash = ${authHash}
          AND (state = 'received' OR (state = 'settling' AND lease_until <= now() AND settle_calls = 0))
        RETURNING ${COLS}`),

    markSending: (k, token) =>
      updated(sql`
        UPDATE payment_authorizations
        SET settle_calls = settle_calls + 1, first_sent_at = COALESCE(first_sent_at, now())
        WHERE ${keyWhere(k)} AND state = 'settling' AND lease_token = ${token}::uuid AND lease_until > now()
          AND settle_calls < ${MAX_SETTLE_CALLS}
        RETURNING 1`),

    async finishSettled(k, token, s) {
      const raw = await db.execute(sql`
        WITH upd AS (
          UPDATE payment_authorizations
          SET state = 'settled', tx = ${s.tx}, facilitator_tx = ${s.tx}, evidence = 'facilitator_tx',
              payment_response = COALESCE(payment_response, ${s.paymentResponse}), settled_at = now(),
              lease_token = NULL, lease_until = NULL
          WHERE ${keyWhere(k)} AND ((state = 'settling' AND lease_token = ${token}::uuid) OR state = 'pending')
          RETURNING network, payer, nonce, value_atomic, tx
        ), led AS (${ledgerInsert("upd", s.ledger)})
        SELECT (SELECT count(*) FROM upd) AS n, (SELECT count(*) FROM led) AS ledgered`);
      return count(raw) === 1;
    },

    finishPending: (k, token, lastError) =>
      updated(sql`
        UPDATE payment_authorizations
        SET state = 'pending', unresolved_calls = unresolved_calls + 1, last_error = ${lastError}, lease_token = NULL, lease_until = NULL
        WHERE ${keyWhere(k)} AND state = 'settling' AND lease_token = ${token}::uuid
        RETURNING 1`),

    finishReleased: (k, token, reason) =>
      updated(sql`
        UPDATE payment_authorizations
        SET state = 'released', release_reason = ${reason}, released_at = now(), lease_token = NULL, lease_until = NULL
        WHERE ${keyWhere(k)} AND state = 'settling' AND lease_token = ${token}::uuid AND unresolved_calls = 0
        RETURNING 1`),

    releaseReceived: (k, authHash, reason) =>
      updated(sql`
        UPDATE payment_authorizations SET state = 'released', release_reason = ${reason}, released_at = now()
        WHERE ${keyWhere(k)} AND auth_hash = ${authHash} AND state = 'received'
        RETURNING 1`),

    abandonExpired: (k, authHash) =>
      updated(sql`
        UPDATE payment_authorizations
        SET state = 'pending', unresolved_calls = unresolved_calls + 1, last_error = 'lease_expired_after_send',
            lease_token = NULL, lease_until = NULL
        WHERE ${keyWhere(k)} AND auth_hash = ${authHash} AND state = 'settling' AND lease_until <= now() AND settle_calls > 0
        RETURNING 1`),

    async resolveSettled(k, s) {
      const raw = await db.execute(sql`
        WITH upd AS (
          UPDATE payment_authorizations
          SET state = 'settled', tx = ${s.tx}, evidence = 'chain_pair', settled_at = now(), chain_confirmed_at = now(),
              last_chain_check_at = now(), lease_token = NULL, lease_until = NULL
          WHERE ${keyWhere(k)}
            AND (state IN ('received', 'pending', 'released') OR (state = 'settling' AND lease_until <= now()))
          RETURNING network, payer, nonce, value_atomic, tx
        ), led AS (${ledgerInsert("upd", s.ledger)})
        SELECT (SELECT count(*) FROM upd) AS n`);
      return count(raw) === 1;
    },

    resolveFailed: (k, reason) =>
      updated(sql`
        UPDATE payment_authorizations
        SET state = 'failed', failure_reason = ${reason}, failed_at = now(), last_chain_check_at = now(), lease_token = NULL, lease_until = NULL
        WHERE ${keyWhere(k)}
          AND (state IN ('received', 'pending', 'released') OR (state = 'settling' AND lease_until <= now()))
        RETURNING 1`),

    async insertFirstSightSettled(a, s) {
      const raw = await db.execute(sql`
        WITH ins AS (
          INSERT INTO payment_authorizations (network, payer, nonce, rail, product, facilitator, auth_hash, pay_to, asset, value_atomic,
            valid_after, valid_before, binding_kind, binding_value, origin, state, tx, evidence, settled_at, chain_confirmed_at, last_chain_check_at)
          VALUES (${a.network}, ${a.payer}, ${a.nonce}, 'x402_exact', 'paid_check', 'cdp', ${a.authHash}, ${a.payTo}, ${a.asset},
            ${a.valueAtomic}::numeric, ${a.validAfter}, ${a.validBefore}, 'target', ${a.bindingValue}, 'first_sight', 'settled',
            ${s.tx}, 'chain_pair', now(), now(), now())
          ON CONFLICT DO NOTHING
          RETURNING network, payer, nonce, value_atomic, tx
        ), led AS (${ledgerInsert("ins", s.ledger)})
        SELECT (SELECT count(*) FROM ins) AS n`);
      return count(raw) === 1;
    },
  };
}

/**
 * 芯を通ってよいか: payment_authorizations と x402_overage_payments.payment_key の両方が DB にあるか。
 * コードを SQL より先に出すため（scripts/sql/2026-12-11-*.sql の頭の順序）。揃っていれば以後このプロセスでは聞かない。
 * 揃っていない・聞けないときは 60 秒あけて聞き直す（その間は旧経路）。
 */
let readyAt: number | null = null;
let notReadyUntil = 0;

export async function paymentCoreSchemaReady(db: Exec, nowMs: number = Date.now()): Promise<boolean> {
  if (readyAt !== null) return true;
  if (nowMs < notReadyUntil) return false;
  try {
    const r = rowsOf<Raw>(
      await db.execute(sql`
        SELECT to_regclass('public.payment_authorizations') IS NOT NULL
           AND EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_schema = 'public' AND table_name = 'x402_overage_payments' AND column_name = 'payment_key') AS ready`),
    )[0];
    if (r?.ready === true) {
      readyAt = nowMs;
      return true;
    }
  } catch {
    /* 聞けない: 旧経路のまま */
  }
  notReadyUntil = nowMs + 60_000;
  return false;
}

/** 試験用: 判定の覚えを消す。 */
export function resetPaymentCoreSchemaReadyForTest(): void {
  readyAt = null;
  notReadyUntil = 0;
}
