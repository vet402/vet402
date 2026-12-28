// ============================================================
// createPgPaymentStore、paymentCoreSchemaReady、proUsdcSchemaReady、resetPaymentCoreSchemaReadyForTest を export する。
// 入口: createPgPaymentStore、paymentCoreSchemaReady、proUsdcSchemaReady、resetPaymentCoreSchemaReadyForTest。
// ============================================================
import { sql, type SQL } from "drizzle-orm";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { rowsOf } from "@/lib/settlements/upsert";
import type { AuthorizationKey } from "./identity";
import { LEASE_MS, MAX_SETTLE_CALLS, type FailureReason } from "./machine";
import type { LedgerEntry, NewAuthorization, PaymentRow, PaymentStore, ProGrantResult } from "./store";

type Exec = { execute(q: SQL): Promise<unknown> };

const LEASE_SECONDS = Math.round(LEASE_MS / 1000);

const COLS = sql.raw(`network, payer, nonce, auth_hash, pay_to, asset, value_atomic::text AS value_atomic, valid_after, valid_before,
  rail, product, facilitator, binding_kind, binding_value, api_key_id::text AS api_key_id, origin, state, settle_calls, unresolved_calls,
  first_sent_at IS NOT NULL AS first_sent, (state = 'settling' AND lease_until > now()) AS lease_active,
  tx, evidence, payment_response, failure_reason, release_reason, last_error, fulfilled_at`);

type Raw = Record<string, unknown>;

function asDate(v: unknown): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === "string" && v) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function asIso(v: unknown): string | null {
  const d = asDate(v);
  return d ? d.toISOString() : null;
}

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
    apiKeyId: (r.api_key_id as string | null) ?? null,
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
    fulfilledAt: asDate(r.fulfilled_at),
  };
}

const keyWhere = (k: AuthorizationKey) => sql`network = ${k.network} AND payer = ${k.payer} AND nonce = ${k.nonce}`;
const count = (raw: unknown, col = "n") => Number(rowsOf<Raw>(raw)[0]?.[col] ?? 0);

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
  const many = async (q: SQL) => rowsOf<Raw>(await db.execute(q)).map(toRow);
  const updated = async (q: SQL) => rowsOf<Raw>(await db.execute(q)).length === 1;

  return {
    get: (k) => one(sql`SELECT ${COLS} FROM payment_authorizations WHERE ${keyWhere(k)}`),

    async insertReceived(a) {
      return updated(sql`
        INSERT INTO payment_authorizations (network, payer, nonce, rail, product, facilitator, auth_hash, pay_to, asset, value_atomic,
          valid_after, valid_before, binding_kind, binding_value, api_key_id, origin, state, release_reason)
        VALUES (${a.network}, ${a.payer}, ${a.nonce}, 'x402_exact', ${a.product}, ${a.facilitator ?? "cdp"}, ${a.authHash}, ${a.payTo}, ${a.asset},
          ${a.valueAtomic}::numeric, ${a.validAfter}, ${a.validBefore}, ${a.bindingKind}, ${a.bindingValue},
          ${a.apiKeyId ?? null}::uuid, 'request', 'received', ${a.releaseReason ?? null})
        ON CONFLICT DO NOTHING
        RETURNING 1`);
    },

    claim: (k, authHash, token) =>
      one(sql`
        UPDATE payment_authorizations
        SET state = 'settling', lease_token = ${token}::uuid, lease_until = now() + make_interval(secs => ${LEASE_SECONDS})
        WHERE ${keyWhere(k)} AND auth_hash = ${authHash}
          AND state NOT IN ('settled', 'failed', 'pending')
          AND NOT (state = 'settling' AND (lease_until > now() OR settle_calls > 0))
          AND (state = 'received'
            OR (state = 'settling' AND lease_until <= now() AND settle_calls = 0)
            OR (state = 'released' AND product = 'pro_usdc' AND valid_before > extract(epoch FROM now())))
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
          VALUES (${a.network}, ${a.payer}, ${a.nonce}, 'x402_exact', ${a.product}, ${a.facilitator ?? "cdp"}, ${a.authHash}, ${a.payTo}, ${a.asset},
            ${a.valueAtomic}::numeric, ${a.validAfter}, ${a.validBefore}, ${a.bindingKind}, ${a.bindingValue}, 'first_sight', 'settled',
            ${s.tx}, 'chain_pair', now(), now(), now())
          ON CONFLICT DO NOTHING
          RETURNING network, payer, nonce, value_atomic, tx
        ), led AS (${ledgerInsert("ins", s.ledger)})
        SELECT (SELECT count(*) FROM ins) AS n`);
      return count(raw) === 1;
    },

    async countProRivals(k, accountId, withinMs) {
      return count(
        await db.execute(sql`
          SELECT count(*) AS n FROM payment_authorizations
          WHERE product = 'pro_usdc' AND binding_kind = 'account' AND binding_value = ${accountId}
            AND NOT (${keyWhere(k)})
            AND (
              state IN ('received', 'settling', 'pending')
              OR (state = 'settled' AND settled_at > now() - make_interval(secs => ${Math.max(0, withinMs) / 1000}::float8))
            )`),
      );
    },

    recordUnusedPro: (a, reason, elapsedMs) =>
      updated(sql`
        INSERT INTO payment_authorizations (network, payer, nonce, rail, product, facilitator, auth_hash, pay_to, asset, value_atomic,
          valid_after, valid_before, binding_kind, binding_value, api_key_id, origin, state, release_reason, released_at, created_at)
        VALUES (${a.network}, ${a.payer}, ${a.nonce}, 'x402_exact', 'pro_usdc', 'cdp', ${a.authHash}, ${a.payTo}, ${a.asset},
          ${a.valueAtomic}::numeric, ${a.validAfter}, ${a.validBefore}, 'account', ${a.bindingValue},
          ${a.apiKeyId ?? null}::uuid, 'request', 'released', ${reason}, now(),
          now() - make_interval(secs => ${Math.max(0, elapsedMs) / 1000}::float8))
        ON CONFLICT DO NOTHING
        RETURNING 1`),

    proSettledSibling: (k, accountId, sinceOwnRow) =>
      one(sql`
        SELECT ${COLS} FROM payment_authorizations
        WHERE product = 'pro_usdc' AND binding_kind = 'account' AND binding_value = ${accountId}
          AND state = 'settled' AND tx IS NOT NULL AND NOT (${keyWhere(k)})
          AND (NOT ${sinceOwnRow}::boolean OR settled_at >= (SELECT created_at FROM payment_authorizations WHERE ${keyWhere(k)}))
        ORDER BY settled_at DESC
        LIMIT 1`),

    // proRowBlocksNewPayment と同じ。released は valid_before より前だけ。生きているリースの settling も含む。
    listOpenProRows: (accountId, limit) =>
      many(sql`
        SELECT ${COLS} FROM payment_authorizations
        WHERE product = 'pro_usdc' AND binding_kind = 'account' AND binding_value = ${accountId}
          AND (
            state IN ('received', 'pending', 'settling')
            OR (state = 'released' AND valid_before > extract(epoch FROM now()))
          )
        ORDER BY created_at ASC
        LIMIT ${limit}`),

    async fulfillProGrant(k, nowIso, periodDays) {
      const raw = rowsOf<Raw>(
        await db.execute(sql`
          WITH claim AS (
            UPDATE payment_authorizations
            SET fulfilled_at = ${nowIso}::timestamptz
            WHERE ${keyWhere(k)} AND product = 'pro_usdc' AND state = 'settled' AND fulfilled_at IS NULL AND tx IS NOT NULL
            RETURNING network, payer, nonce, binding_value
          ),
          acc AS (
            UPDATE accounts
            SET pro_until = GREATEST(COALESCE(accounts.pro_until, ${nowIso}::timestamptz), ${nowIso}::timestamptz)
                  + make_interval(days => ${periodDays}::int),
                plan = CASE WHEN accounts.plan = 'scale' THEN accounts.plan ELSE 'pro' END
            FROM claim
            WHERE accounts.id = claim.binding_value::uuid
              AND NOT (
                accounts.plan = 'pro'
                AND accounts.stripe_subscription_id IS NULL
                AND accounts.pro_until IS NULL
              )
            RETURNING accounts.id, accounts.pro_until, accounts.plan
          ),
          keys AS (
            UPDATE api_keys
            SET plan = 'pro'
            FROM acc
            WHERE api_keys.user_id = acc.id AND acc.plan = 'pro' AND api_keys.plan IS DISTINCT FROM 'scale'
            RETURNING api_keys.id
          ),
          g AS (
            INSERT INTO pro_usdc_grants (payment_key, account_id, period_end)
            SELECT claim.network || ':' || claim.payer || ':' || claim.nonce, acc.id, acc.pro_until
            FROM claim JOIN acc ON acc.id = claim.binding_value::uuid
            ON CONFLICT DO NOTHING
            RETURNING period_end
          )
          SELECT
            (SELECT binding_value FROM claim) AS claimed,
            (SELECT id::text FROM acc) AS extended_id,
            (SELECT pro_until FROM acc) AS period_end,
            (SELECT plan FROM acc) AS plan,
            (SELECT a.plan FROM accounts a JOIN claim c ON a.id = c.binding_value::uuid) AS account_plan`),
      )[0];
      if (!raw?.claimed) {
        const again = rowsOf<Raw>(
          await db.execute(sql`
            SELECT fulfilled_at, binding_value FROM payment_authorizations WHERE ${keyWhere(k)} AND fulfilled_at IS NOT NULL LIMIT 1`),
        )[0];
        if (!again) return null;
        const acc = rowsOf<{ plan: string | null; pro_until: unknown }>(
          await db.execute(sql`SELECT plan, pro_until FROM accounts WHERE id = ${String(again.binding_value)}::uuid`),
        )[0];
        return { periodEnd: asIso(acc?.pro_until), extended: false, plan: acc?.plan ?? "pro" };
      }
      if (!raw.extended_id) return { periodEnd: null, extended: false, plan: String(raw.account_plan ?? "pro") };
      return { periodEnd: asIso(raw.period_end), extended: true, plan: String(raw.plan ?? "pro") };
    },

    async fulfillOutstandingProGrants(accountId, nowIso, periodDays) {
      const pending = rowsOf<{ network: string; payer: string; nonce: string; tx: string }>(
        await db.execute(sql`
          SELECT network, payer, nonce, tx FROM payment_authorizations
          WHERE product = 'pro_usdc' AND binding_kind = 'account' AND binding_value = ${accountId}
            AND state = 'settled' AND fulfilled_at IS NULL AND tx IS NOT NULL
          ORDER BY settled_at ASC NULLS LAST, nonce ASC`),
      );
      let last: (ProGrantResult & { tx: string }) | null = null;
      for (const row of pending) {
        const granted = await this.fulfillProGrant(
          { network: String(row.network), payer: String(row.payer), nonce: String(row.nonce) },
          nowIso,
          periodDays,
        );
        if (granted) last = { ...granted, tx: String(row.tx) };
      }
      return last;
    },

    async proPaymentInFlight(accountId) {
      return count(
        await db.execute(sql`
          SELECT count(*) AS n FROM payment_authorizations
          WHERE product = 'pro_usdc' AND binding_kind = 'account' AND binding_value = ${accountId}
            AND (
              state IN ('received', 'settling', 'pending')
              OR (state = 'settled' AND fulfilled_at IS NULL)
            )`),
      ) > 0;
    },

    // proRowNeedsChainRead と同じ。第三者の着金を拾うため、放送前に断った行も読む。
    listProRowsToResolve: (limit) =>
      many(sql`
        SELECT ${COLS} FROM payment_authorizations
        WHERE product = 'pro_usdc'
          AND (
            state IN ('received', 'pending', 'released')
            OR (state = 'settling' AND lease_until <= now())
          )
        ORDER BY created_at ASC
        LIMIT ${limit}`),

    listPaidCheckRowsToResolve: (limit) =>
      many(sql`
        SELECT ${COLS} FROM payment_authorizations
        WHERE product IN ('paid_check', 'paid_find')
          AND (
            state IN ('received', 'pending', 'released')
            OR (state = 'settling' AND lease_until <= now())
          )
        ORDER BY COALESCE(last_chain_check_at, created_at) ASC, nonce ASC
        LIMIT ${limit}`),

    markChainChecked: (k) =>
      updated(sql`
        UPDATE payment_authorizations SET last_chain_check_at = now()
        WHERE ${keyWhere(k)} AND state IN ('received', 'settling', 'pending', 'released')
        RETURNING 1`),

    listSettledUnfulfilledPro: (limit) =>
      many(sql`
        SELECT ${COLS} FROM payment_authorizations
        WHERE product = 'pro_usdc' AND state = 'settled' AND fulfilled_at IS NULL AND tx IS NOT NULL
        ORDER BY settled_at ASC NULLS LAST, nonce ASC
        LIMIT ${limit}`),

    listUnconfirmedProRows: (accountId, limit) =>
      many(sql`
        SELECT ${COLS} FROM payment_authorizations
        WHERE product = 'pro_usdc' AND binding_kind = 'account' AND binding_value = ${accountId}
          AND state IN ('received', 'settling', 'pending', 'released')
          AND NOT (state = 'released' AND release_reason IN ('held_for_other_payment', 'answered_by_other_payment'))
        ORDER BY created_at ASC
        LIMIT ${limit}`),

    listSettledProInConfirmWindow: (accountId, nowSec, confirmSec, limit) =>
      many(sql`
        SELECT ${COLS} FROM payment_authorizations
        WHERE product = 'pro_usdc' AND binding_kind = 'account' AND binding_value = ${accountId}
          AND state = 'settled' AND tx IS NOT NULL
          AND valid_before <= ${nowSec}
          AND valid_before + ${confirmSec} > ${nowSec}
        ORDER BY valid_before ASC
        LIMIT ${limit}`),
  };
}

let readyAt: number | null = null;
let notReadyUntil = 0;
let failedUntil = 0;
const PAYMENT_CORE_FAILED_CACHE_MS = 5_000;

export type PaymentCoreSchemaProbe = "ready" | "missing" | "failed";

export async function probePaymentCoreSchema(db: Exec, nowMs: number = Date.now()): Promise<PaymentCoreSchemaProbe> {
  if (readyAt !== null) return "ready";
  if (nowMs < failedUntil) return "failed";
  if (nowMs < notReadyUntil) return "missing";
  try {
    const r = rowsOf<Raw>(
      await db.execute(sql`
        SELECT to_regclass('public.payment_authorizations') IS NOT NULL
           AND EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_schema = 'public' AND table_name = 'x402_overage_payments' AND column_name = 'payment_key') AS ready`),
    )[0];
    if (r?.ready === true) {
      readyAt = nowMs;
      return "ready";
    }
  } catch {
    failedUntil = nowMs + PAYMENT_CORE_FAILED_CACHE_MS;
    return "failed";
  }
  notReadyUntil = nowMs + 60_000;
  return "missing";
}

export async function paymentCoreSchemaReady(db: Exec, nowMs: number = Date.now()): Promise<boolean> {
  return (await probePaymentCoreSchema(db, nowMs)) === "ready";
}

let proReadyAt: number | null = null;
let proNotReadyUntil = 0;

/** Pro 口: payment_authorizations・pro_usdc_grants・accounts.pro_until が揃っているか。 */
export async function proUsdcSchemaReady(db: Exec, nowMs: number = Date.now()): Promise<boolean> {
  if (!(await paymentCoreSchemaReady(db, nowMs))) return false;
  if (proReadyAt !== null) return true;
  if (nowMs < proNotReadyUntil) return false;
  try {
    const r = rowsOf<Raw>(
      await db.execute(sql`
        SELECT to_regclass('public.pro_usdc_grants') IS NOT NULL
           AND EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_schema = 'public' AND table_name = 'accounts' AND column_name = 'pro_until') AS ready`),
    )[0];
    if (r?.ready === true) {
      proReadyAt = nowMs;
      return true;
    }
  } catch {
    logServerErrorSafe("pro_usdc_schema_ready", new Error("probe_failed"));
  }
  proNotReadyUntil = nowMs + 60_000;
  return false;
}

export function resetPaymentCoreSchemaReadyForTest(): void {
  readyAt = null;
  notReadyUntil = 0;
  failedUntil = 0;
  proReadyAt = null;
  proNotReadyUntil = 0;
}