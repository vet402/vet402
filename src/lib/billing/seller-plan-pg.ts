// ============================================================
// 売り手枠の Postgres。支払いの芯（payment_authorizations）には入れない。
// 入口: createPgSellerPlanStore。呼び手: seller-plan-handler。
// ============================================================
import { sql, type SQL } from "drizzle-orm";

import { isMissingSchemaError } from "@/lib/db/pg-errors";
import { sellerPlanBrowserRefusedLedgerHasBeenReady } from "./seller-plan-refused-ready";
import { rowsOf } from "@/lib/settlements/upsert";
import { readHostReceipt } from "@/lib/sellers/seller-plan-offer";
import { sellerPlanBuyableListingWhere } from "@/lib/observatory/seller-plan-retest-waitlist";
import { MAX_PER_PURCHASE_UNITS } from "@/lib/observatory/x402-payer";

import { SELLER_PLAN_ROUTE } from "./seller-plan-terms";
import type {
  SellerAuthKey,
  SellerAuthRow,
  SellerAuthState,
  SellerBrowserInsertResult,
  SellerGrant,
  SellerInsert,
  SellerPlanStore,
} from "./seller-plan-store";
import type { SellerPlanTierName } from "./seller-plan-tiers";

type Exec = { execute(q: SQL): Promise<unknown> };
type Raw = Record<string, unknown>;

const COLS = sql.raw(`network, payer, nonce, auth_hash, host, state, tx, payment_response, failure_reason,
  fulfilled_at IS NOT NULL AS fulfilled, settle_calls, pay_to, value_atomic::text AS value_atomic, tier, valid_after, valid_before`);

function asIso(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString();
  if (v && typeof v === "object" && "toISOString" in v && typeof v.toISOString === "function") {
    const d = v.toISOString();
    if (typeof d === "string" && !Number.isNaN(Date.parse(d))) return new Date(d).toISOString();
  }
  if (typeof v === "string" && v) {
    const normalized = /^\d{4}-\d{2}-\d{2} /.test(v) ? v.replace(" ", "T") : v;
    const d = new Date(normalized);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  return null;
}

function toRow(r: Raw): SellerAuthRow {
  return {
    network: String(r.network),
    payer: String(r.payer),
    nonce: String(r.nonce),
    authHash: String(r.auth_hash),
    host: String(r.host),
    state: String(r.state) as SellerAuthState,
    tx: (r.tx as string | null) ?? null,
    paymentResponse: (r.payment_response as string | null) ?? null,
    failureReason: (r.failure_reason as string | null) ?? null,
    fulfilled: r.fulfilled === true || r.fulfilled === "t" || r.fulfilled === "true",
    settleCalls: Number(r.settle_calls),
    payTo: String(r.pay_to),
    valueAtomic: String(r.value_atomic),
    tier: String(r.tier) as SellerPlanTierName,
    validAfter: Number(r.valid_after),
    validBefore: Number(r.valid_before),
  };
}

const keyWhere = (k: SellerAuthKey) => sql`network = ${k.network} AND payer = ${k.payer} AND nonce = ${k.nonce}`;

/** その host に、決済済みで付与だけがまだの行がある。索引（開いた行は 1 つ）はこの行を数えないので、入れる文の中で見る。 */
const paidNotGranted = (host: string) => sql`EXISTS (
  SELECT 1 FROM seller_plan_authorizations paid
  WHERE paid.host = ${host} AND paid.state = 'settled' AND paid.tx IS NOT NULL AND paid.fulfilled_at IS NULL
)`;

const CHECK_VIOLATION = "23514";

function isCheckViolationError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current === "object" && current !== null && "code" in current && (current as { code?: unknown }).code === CHECK_VIOLATION) {
      return true;
    }
    current =
      typeof current === "object" && current !== null && "cause" in current ? (current as { cause?: unknown }).cause : undefined;
  }
  return false;
}

function ledgerFrom(upd: string, isOwnWallet: boolean) {
  return sql`
    INSERT INTO x402_overage_payments (network, rail, payer, amount_atomic, tx, route, is_own_wallet, payment_key)
    SELECT network, 'x402', payer, trim(to_char(value_atomic, 'FM999999999999999999')), tx, ${SELLER_PLAN_ROUTE}, ${isOwnWallet},
           network || ':' || payer || ':' || nonce
    FROM ${sql.raw(upd)}
    ON CONFLICT DO NOTHING
    RETURNING 1`;
}

export function createPgSellerPlanStore(db: Exec): SellerPlanStore {
  const one = async (q: SQL) => {
    const r = rowsOf<Raw>(await db.execute(q))[0];
    return r ? toRow(r) : null;
  };
  const changed = async (q: SQL) => rowsOf<Raw>(await db.execute(q)).length === 1;
  let verifyingReadyAt: number | null = null;
  let verifyingNotReadyUntil = 0;
  const verifyingStateReady = async () => {
    const nowMs = Date.now();
    if (verifyingReadyAt !== null) return true;
    if (nowMs < verifyingNotReadyUntil) return false;
    try {
      const row = rowsOf<{ ready: boolean }>(
        await db.execute(sql`
          SELECT
            COALESCE(pg_get_constraintdef(c.oid), '') LIKE '%verifying%'
            AND COALESCE(pg_get_indexdef(i.oid), '') LIKE '%verifying%' AS ready
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          LEFT JOIN pg_class i ON i.relname = 'seller_plan_authorizations_one_open_per_host'
          WHERE t.relname = 'seller_plan_authorizations'
            AND c.conname = 'seller_plan_authorizations_state_check'
        `),
      )[0];
      if (row?.ready === true) {
        verifyingReadyAt = nowMs;
        return true;
      }
    } catch {
      /* SQL 前 */
    }
    verifyingNotReadyUntil = nowMs + 60_000;
    return false;
  };
  const rememberVerifyingUnavailable = () => {
    verifyingReadyAt = null;
    verifyingNotReadyUntil = Date.now() + 60_000;
  };

  return {
    receipt: (host) => readHostReceipt(db, host),
    async proven(host) {
      const row = rowsOf<Raw>(await db.execute(sql`SELECT 1 AS n FROM seller_plan_proofs WHERE host = ${host}`))[0];
      return Boolean(row);
    },
    async proofMatches(host, tokenHash) {
      const row = rowsOf<Raw>(
        await db.execute(sql`SELECT 1 AS n FROM seller_plan_proofs WHERE host = ${host} AND token_hash = ${tokenHash}`),
      )[0];
      return Boolean(row);
    },
    // 枠の中身（測り直し）を届ける側が買える listing があるかだけを見る。条件は届ける側と同じ式・同じ上限
    // （l1-runner が sellerPlanWaitlistRetestRequests に渡す MAX_PER_PURCHASE_UNITS）。2026-12-14 監査 中A。
    async listed(host) {
      const row = rowsOf<Raw>(
        await db.execute(sql`
          SELECT 1 AS n FROM x402_endpoints e
          WHERE ${sellerPlanBuyableListingWhere(host, MAX_PER_PURCHASE_UNITS)}
          LIMIT 1
        `),
      )[0];
      return Boolean(row);
    },
    async issueChallenge(host, tokenHash, expiresAtIso, nowIso) {
      // 期限内の他のトークンは残す。上書きすると、連打した他人が持ち主の証明を消せる（2026-12-14 監査 中5）。
      await db.execute(sql`
        WITH swept AS (
          DELETE FROM seller_plan_challenges WHERE host = ${host} AND expires_at <= ${nowIso}::timestamptz
        )
        INSERT INTO seller_plan_challenges (host, token_hash, expires_at)
        VALUES (${host}, ${tokenHash}, ${expiresAtIso}::timestamptz)
        ON CONFLICT (host, token_hash) DO NOTHING
      `);
    },
    async consumeChallenge(host, tokenHash, nowIso) {
      const row = rowsOf<Raw>(
        await db.execute(sql`
          WITH consumed AS (
            DELETE FROM seller_plan_challenges
            WHERE host = ${host} AND token_hash = ${tokenHash} AND expires_at > ${nowIso}::timestamptz
            RETURNING host
          )
          INSERT INTO seller_plan_proofs (host, method, token_hash)
          SELECT DISTINCT host, 'well_known', ${tokenHash} FROM consumed
          ON CONFLICT (host) DO UPDATE SET method = EXCLUDED.method, token_hash = EXCLUDED.token_hash
          RETURNING host
        `),
      )[0];
      return Boolean(row);
    },
    get: (k) => one(sql`SELECT ${COLS} FROM seller_plan_authorizations WHERE ${keyWhere(k)}`),
    canWriteVerifying: () => verifyingStateReady(),
    insertReceived: async (row: SellerInsert) => {
      const write = async (state: "verifying" | "received") =>
        changed(sql`
          INSERT INTO seller_plan_authorizations (
            network, payer, nonce, auth_hash, host, state, pay_to, value_atomic, valid_after, valid_before, tier
          )
          SELECT
            ${row.network}, ${row.payer}, ${row.nonce}, ${row.authHash}, ${row.host}, ${state},
            ${row.payTo}, ${row.valueAtomic}::numeric, ${row.validAfter}::bigint, ${row.validBefore}::bigint, ${row.tier}
          WHERE NOT ${paidNotGranted(row.host)}
          ON CONFLICT DO NOTHING
          RETURNING 1
        `);
      if (!(await verifyingStateReady())) return write("received");
      try {
        return await write("verifying");
      } catch (error) {
        if (!isCheckViolationError(error)) throw error;
        rememberVerifyingUnavailable();
        throw error;
      }
    },
    insertReceivedBrowser: async (row, payer, nowIso) => {
      const write = async (state: "verifying" | "received"): Promise<SellerBrowserInsertResult> => {
        const out = rowsOf<Raw>(
          await db.execute(sql`
            WITH blocked AS (
              SELECT to_char(g.period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS period_end
              FROM seller_plan_grants g
              WHERE g.host = ${row.host}
                AND g.period_end > ${nowIso}::timestamptz
              LIMIT 1
            ),
            ins AS (
              INSERT INTO seller_plan_authorizations (
                network, payer, nonce, auth_hash, host, state, pay_to, value_atomic, valid_after, valid_before, tier
              )
              SELECT
                ${row.network}, ${row.payer}, ${row.nonce}, ${row.authHash}, ${row.host}, ${state},
                ${row.payTo}, ${row.valueAtomic}::numeric, ${row.validAfter}, ${row.validBefore}, ${row.tier}
              WHERE NOT EXISTS (SELECT 1 FROM blocked) AND NOT ${paidNotGranted(row.host)}
              ON CONFLICT DO NOTHING
              RETURNING 1
            )
            SELECT (SELECT period_end FROM blocked) AS blocked_period, EXISTS (SELECT 1 FROM ins) AS inserted
          `),
        )[0];
        const blockedPeriod = asIso(out?.blocked_period);
        if (blockedPeriod) return { kind: "active_grant", periodEnd: blockedPeriod };
        if (out?.inserted === true || out?.inserted === "t" || out?.inserted === "true") return { kind: "inserted" };
        return { kind: "not_inserted" };
      };
      if (!(await verifyingStateReady())) return write("received");
      try {
        return await write("verifying");
      } catch (error) {
        if (!isCheckViolationError(error)) throw error;
        rememberVerifyingUnavailable();
        throw error;
      }
    },
    markVerified: (k) =>
      changed(sql`
        UPDATE seller_plan_authorizations SET state = 'received'
        WHERE ${keyWhere(k)} AND state = 'verifying'
        RETURNING 1
      `),
    // 行を入れる文は、同時に確定した前の支払いを見落とし得る。送る直前の文でもう一度見る。
    markSettling: (k) =>
      changed(sql`
        UPDATE seller_plan_authorizations SET state = 'settling'
        WHERE ${keyWhere(k)} AND state = 'received'
          AND NOT EXISTS (
            SELECT 1 FROM seller_plan_authorizations paid
            WHERE paid.host = seller_plan_authorizations.host
              AND paid.state = 'settled' AND paid.tx IS NOT NULL AND paid.fulfilled_at IS NULL
          )
        RETURNING 1
      `),
    releaseUnsent: (k, reason) =>
      changed(sql`
        UPDATE seller_plan_authorizations SET state = 'released', failure_reason = ${reason}
        WHERE ${keyWhere(k)} AND state = 'received'
        RETURNING 1
      `),
    finishSettled: (k, tx, paymentResponse, isOwnWallet) =>
      changed(sql`
        WITH upd AS (
          UPDATE seller_plan_authorizations
          SET state = 'settled', tx = ${tx}, payment_response = ${paymentResponse}, settle_calls = settle_calls + 1
          WHERE ${keyWhere(k)} AND state = 'settling'
          RETURNING network, payer, nonce, tx, value_atomic
        ),
        led AS (${ledgerFrom("upd", isOwnWallet)})
        SELECT 1 FROM upd
      `),
    finishPending: (k, reason) =>
      changed(sql`
        UPDATE seller_plan_authorizations
        SET state = 'pending', failure_reason = ${reason}, settle_calls = settle_calls + 1
        WHERE ${keyWhere(k)} AND state = 'settling'
        RETURNING 1
      `),
    finishReleased: (k, reason) =>
      changed(sql`
        UPDATE seller_plan_authorizations
        SET state = 'released', failure_reason = ${reason}
        WHERE ${keyWhere(k)} AND state = 'settling'
        RETURNING 1
      `),
    resolveSettled: (k, tx, isOwnWallet) =>
      changed(sql`
        WITH upd AS (
          UPDATE seller_plan_authorizations
          SET state = 'settled', tx = ${tx}
          WHERE ${keyWhere(k)} AND state IN ('verifying', 'received', 'settling', 'pending', 'released') AND tx IS NULL
          RETURNING network, payer, nonce, tx, value_atomic
        ),
        led AS (${ledgerFrom("upd", isOwnWallet)})
        SELECT 1 FROM upd
      `),
    markFailed: (k, reason) =>
      changed(sql`
        UPDATE seller_plan_authorizations
        SET state = 'failed', failure_reason = ${reason}
        WHERE ${keyWhere(k)} AND state IN ('verifying', 'received', 'settling', 'pending', 'released')
        RETURNING 1
      `),
    async grantIfNeeded(k, nowIso, days): Promise<SellerGrant | null> {
      const granted = rowsOf<Raw>(
        await db.execute(sql`
          WITH claimed AS (
            UPDATE seller_plan_authorizations
            SET fulfilled_at = now()
            WHERE ${keyWhere(k)} AND state = 'settled' AND tx IS NOT NULL AND fulfilled_at IS NULL
            RETURNING host, payer, tier, value_atomic
          )
          INSERT INTO seller_plan_grants (host, payer, granted_at, period_end, updated_at, tier, amount_atomic)
          SELECT host, payer, ${nowIso}::timestamptz,
                 ${nowIso}::timestamptz + (${days}::int * interval '1 day'),
                 ${nowIso}::timestamptz,
                 tier, value_atomic
          FROM claimed
          ON CONFLICT (host) DO UPDATE SET
            period_end = GREATEST(seller_plan_grants.period_end, ${nowIso}::timestamptz) + (${days}::int * interval '1 day'),
            payer = EXCLUDED.payer,
            updated_at = ${nowIso}::timestamptz,
            tier = EXCLUDED.tier,
            amount_atomic = EXCLUDED.amount_atomic
          RETURNING to_char(period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS period_end
        `),
      )[0];
      const fresh = asIso(granted?.period_end);
      if (fresh) return { periodEnd: fresh, extended: true };
      const again = rowsOf<Raw>(
        await db.execute(sql`
          SELECT to_char(g.period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS period_end
          FROM seller_plan_authorizations a
          JOIN seller_plan_grants g ON g.host = a.host
          WHERE a.network = ${k.network} AND a.payer = ${k.payer} AND a.nonce = ${k.nonce}
            AND a.state = 'settled' AND a.fulfilled_at IS NOT NULL
        `),
      )[0];
      const end = asIso(again?.period_end);
      return end ? { periodEnd: end, extended: false } : null;
    },
    async periodEnd(host) {
      const row = rowsOf<Raw>(await db.execute(sql`SELECT period_end FROM seller_plan_grants WHERE host = ${host}`))[0];
      return asIso(row?.period_end);
    },
    async grantForHost(host) {
      const row = rowsOf<Raw>(
        await db.execute(sql`
          SELECT
            to_char(g.period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS period_end,
            g.tier,
            g.amount_atomic::text AS amount_atomic
          FROM seller_plan_grants g
          WHERE g.host = ${host}
        `),
      )[0];
      if (!row?.period_end) return null;
      const periodEnd = asIso(row.period_end);
      if (!periodEnd) return null;
      return {
        periodEnd,
        tier: String(row.tier) as SellerPlanTierName,
        amountAtomic: String(row.amount_atomic),
      };
    },
    async latestFulfilledGrant(host, payer, nowIso) {
      const row = rowsOf<Raw>(
        await db.execute(sql`
          SELECT
            to_char(g.period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS period_end,
            g.tier,
            g.amount_atomic::text AS amount_atomic
          FROM seller_plan_grants g
          WHERE g.host = ${host}
            AND lower(g.payer) = lower(${payer})
            AND g.period_end > ${nowIso}::timestamptz
            AND EXISTS (
              SELECT 1 FROM seller_plan_authorizations a
              WHERE a.host = g.host
                AND lower(a.payer) = lower(${payer})
                AND a.state = 'settled'
                AND a.fulfilled_at IS NOT NULL
            )
        `),
      )[0];
      if (!row?.period_end) return null;
      const periodEnd = asIso(row.period_end);
      if (!periodEnd) return null;
      if (!(Date.parse(periodEnd) > Date.parse(nowIso))) return null;
      return {
        periodEnd,
        tier: String(row.tier) as SellerPlanTierName,
        amountAtomic: String(row.amount_atomic),
      };
    },
    openRowsForHost: async (host, payer, nowSec, limit) =>
      rowsOf<Raw>(
        await db.execute(sql`
          SELECT ${COLS} FROM seller_plan_authorizations
          WHERE host = ${host}
            AND (
              state IN ('verifying', 'received', 'settling', 'pending')
              OR (state = 'released' AND valid_before > ${nowSec} AND payer = ${payer.toLowerCase()})
              OR (state = 'settled' AND tx IS NOT NULL AND fulfilled_at IS NULL)
            )
          ORDER BY (state = 'settled') DESC, created_at ASC
          LIMIT ${limit}
        `),
      ).map(toRow),
    rowsToResolve: async (minAgeSec, limit) =>
      rowsOf<Raw>(
        await db.execute(sql`
          SELECT ${COLS} FROM seller_plan_authorizations
          WHERE state IN ('pending', 'released')
             OR (state IN ('verifying', 'received', 'settling') AND created_at <= now() - make_interval(secs => ${minAgeSec}::int))
          ORDER BY created_at ASC
          LIMIT ${limit}
        `),
      ).map(toRow),
    settledUnfulfilled: async (limit) =>
      rowsOf<Raw>(
        await db.execute(sql`
          SELECT ${COLS} FROM seller_plan_authorizations
          WHERE state = 'settled' AND tx IS NOT NULL AND fulfilled_at IS NULL
          ORDER BY created_at ASC
          LIMIT ${limit}
        `),
      ).map(toRow),
    async proofBindingMissing(host) {
      const row = rowsOf<Raw>(
        await db.execute(sql`
          SELECT token_hash FROM seller_plan_proofs WHERE host = ${host} LIMIT 1
        `),
      )[0];
      if (!row) return false;
      const hash = row.token_hash;
      return hash === null || hash === undefined;
    },
    async rememberBrowserRefusedAuthorization(k) {
      await db.execute(sql`
        INSERT INTO seller_plan_browser_refused_nonces (network, payer, nonce)
        VALUES (${k.network}, ${k.payer.toLowerCase()}, ${k.nonce})
        ON CONFLICT DO NOTHING
      `);
    },
    async isBrowserRefusedAuthorization(k) {
      try {
        const row = rowsOf<Raw>(
          await db.execute(sql`
            SELECT 1 AS n FROM seller_plan_browser_refused_nonces
            WHERE network = ${k.network} AND payer = ${k.payer.toLowerCase()} AND nonce = ${k.nonce}
            LIMIT 1
          `),
        )[0];
        return Boolean(row);
      } catch (error) {
        if (isMissingSchemaError(error)) {
          if (sellerPlanBrowserRefusedLedgerHasBeenReady()) throw error;
          return false;
        }
        throw error;
      }
    },
  };
}
