// ============================================================
// AccountRecord、readAccountPlanClock、getAccountById、getAccountByEmail、getAccountByStripeCustomerId、isWalletVet402ReservedEmail、createAccountWithApiKey、setAccountStripeIds、updateAccountPlan、applyAccountBilling を export する。
// 入口: AccountRecord、readAccountPlanClock、getAccountById、getAccountByEmail、getAccountByStripeCustomerId、isWalletVet402ReservedEmail、createAccountWithApiKey、setAccountStripeIds、updateAccountPlan、applyAccountBilling。
// ============================================================
import { eq, sql } from "drizzle-orm";
import { isProduction } from "@/lib/config/env";
import { generateApiKey, hashApiKey, normalizePlan } from "./api-keys";
import { getDb } from "./client";
import { isMissingSchemaError, isUniqueViolationError } from "./pg-errors";
import { accounts, apiKeys } from "./schema";

export type AccountRecord = {
  id: string;
  email: string;
  plan: string;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  proUntil: Date | null;
};

function rowsOf<T>(raw: unknown): T[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: T[] }).rows ?? [])) as T[];
}

function asDate(v: Date | string | null | undefined): Date | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === "string" && v) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/**
 * Account clock the key's stored plan is judged against.
 * pro_until may be absent on a database that has not applied the Pro grant SQL;
 * then the clock is null and the stored plan stands (Stripe and comped Pro stay).
 */
export async function readAccountPlanClock(accountId: string): Promise<{
  proUntil: Date | null;
  stripeSubscriptionId: string | null;
} | null> {
  const db = getDb();
  if (!db) return null;
  try {
    const rows = rowsOf<{ pro_until: Date | string | null; stripe_subscription_id: string | null }>(
      await db.execute(sql`
        SELECT pro_until, stripe_subscription_id
        FROM accounts
        WHERE id = ${accountId}::uuid
      `),
    );
    const row = rows[0];
    if (!row) return null;
    return {
      proUntil: asDate(row.pro_until),
      stripeSubscriptionId: row.stripe_subscription_id ? String(row.stripe_subscription_id) : null,
    };
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    try {
      const rows = rowsOf<{ stripe_subscription_id: string | null }>(
        await db.execute(sql`
          SELECT stripe_subscription_id FROM accounts WHERE id = ${accountId}::uuid
        `),
      );
      const row = rows[0];
      if (!row) return null;
      return {
        proUntil: null,
        stripeSubscriptionId: row.stripe_subscription_id ? String(row.stripe_subscription_id) : null,
      };
    } catch (again) {
      if (isMissingSchemaError(again)) return null;
      throw again;
    }
  }
}

function accountFromRow(row: Record<string, unknown> | undefined, proUntil: Date | null): AccountRecord | null {
  if (!row) return null;
  return {
    id: String(row.id),
    email: String(row.email),
    plan: normalizePlan(String(row.plan ?? "free")),
    stripeCustomerId: row.stripe_customer_id ? String(row.stripe_customer_id) : null,
    stripeSubscriptionId: row.stripe_subscription_id ? String(row.stripe_subscription_id) : null,
    proUntil,
  };
}

/**
 * One account row. pro_until may be absent until the Pro grant SQL is applied.
 * A missing column is a null clock and the stored plan stands, the same as
 * readAccountPlanClock. The select must not require the column: drizzle's
 * full-row select names it and throws 42703 before any plan judgment.
 */
async function readAccount(whereSql: ReturnType<typeof sql>): Promise<AccountRecord | null> {
  const db = getDb();
  if (!db) return null;
  try {
    const rows = rowsOf<Record<string, unknown>>(
      await db.execute(sql`
        SELECT id, email, plan, stripe_customer_id, stripe_subscription_id, pro_until
        FROM accounts
        WHERE ${whereSql}
        LIMIT 1
      `),
    );
    const row = rows[0];
    return accountFromRow(row, asDate(row?.pro_until as Date | string | null | undefined));
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    const rows = rowsOf<Record<string, unknown>>(
      await db.execute(sql`
        SELECT id, email, plan, stripe_customer_id, stripe_subscription_id
        FROM accounts
        WHERE ${whereSql}
        LIMIT 1
      `),
    );
    return accountFromRow(rows[0], null);
  }
}

export async function getAccountById(id: string): Promise<AccountRecord | null> {
  return readAccount(sql`id = ${id}::uuid`);
}

export async function getAccountByEmail(email: string): Promise<AccountRecord | null> {
  const normalized = email.toLowerCase().trim();
  return readAccount(sql`email = ${normalized}`);
}

export async function getAccountByStripeCustomerId(
  customerId: string,
): Promise<AccountRecord | null> {
  return readAccount(sql`stripe_customer_id = ${customerId}`);
}

/** wallet.vet402.invalid とその下のメールは通常の登録に使えない（鍵なし Pro 専用の領域）。 */
export function isWalletVet402ReservedEmail(email: string): boolean {
  const normalized = email.toLowerCase().trim();
  const at = normalized.lastIndexOf("@");
  if (at < 0) return false;
  const domain = normalized.slice(at + 1);
  return domain === "wallet.vet402.invalid" || domain.endsWith(".wallet.vet402.invalid");
}

/**
 * Create the account and its first API key in a single SQL statement.
 * neon-http has no interactive transactions; a CTE still commits atomically,
 * so a key-insert failure cannot leave an email-locked account with no key.
 */
export async function createAccountWithApiKey(params: {
  email: string;
  keyName: string;
}): Promise<{
  account: AccountRecord;
  apiKey: { id: string; key: string; plan: string };
}> {
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not configured");
  if (isProduction() && !process.env.API_KEY_PEPPER) {
    throw new Error("API_KEY_PEPPER is required in production");
  }

  const normalized = params.email.toLowerCase().trim();
  if (isWalletVet402ReservedEmail(normalized)) {
    throw new Error("invalid_request");
  }
  const key = generateApiKey();
  const keyHash = hashApiKey(key);

  let raw: unknown;
  try {
    raw = await db.execute(sql`
      WITH acc AS (
        INSERT INTO accounts (email, plan)
        VALUES (${normalized}, 'free')
        RETURNING id, email, plan, stripe_customer_id, stripe_subscription_id
      ),
      k AS (
        INSERT INTO api_keys (user_id, name, key_hash, plan)
        SELECT id, ${params.keyName}, ${keyHash}, 'free' FROM acc
        RETURNING id, plan
      )
      SELECT
        acc.id AS account_id,
        acc.email,
        acc.plan AS account_plan,
        acc.stripe_customer_id,
        acc.stripe_subscription_id,
        k.id AS key_id,
        k.plan AS key_plan
      FROM acc, k
    `);
  } catch (error) {
    if (isUniqueViolationError(error)) {
      throw new Error("email_already_registered");
    }
    throw error;
  }

  const rows = (Array.isArray(raw) ? raw : (raw as { rows?: unknown[] }).rows ?? []) as Record<
    string,
    unknown
  >[];
  const row = rows[0];
  if (!row?.account_id || !row.key_id) {
    throw new Error("signup_failed");
  }

  return {
    account: {
      id: String(row.account_id),
      email: String(row.email),
      plan: normalizePlan(String(row.account_plan ?? "free")),
      stripeCustomerId:
        row.stripe_customer_id === null || row.stripe_customer_id === undefined
          ? null
          : String(row.stripe_customer_id),
      stripeSubscriptionId:
        row.stripe_subscription_id === null || row.stripe_subscription_id === undefined
          ? null
          : String(row.stripe_subscription_id),
      proUntil: null,
    },
    apiKey: {
      id: String(row.key_id),
      key,
      plan: normalizePlan(String(row.key_plan ?? "free")),
    },
  };
}

export async function setAccountStripeIds(
  accountId: string,
  params: { stripeCustomerId?: string; stripeSubscriptionId?: string | null },
): Promise<void> {
  const db = getDb();
  if (!db) return;

  await db
    .update(accounts)
    .set({
      ...(params.stripeCustomerId ? { stripeCustomerId: params.stripeCustomerId } : {}),
      ...(params.stripeSubscriptionId !== undefined
        ? { stripeSubscriptionId: params.stripeSubscriptionId }
        : {}),
    })
    .where(eq(accounts.id, accountId));
}

export async function updateAccountPlan(accountId: string, plan: string): Promise<void> {
  const db = getDb();
  if (!db) return;

  const normalized = normalizePlan(plan);

  // 2026-08-15 (audit): these are two separate statements (the Neon HTTP
  // driver's `.transaction()` batches writes and does not give this pair the
  // interactive-transaction guarantees that would make wrapping them
  // meaningfully safer here — introducing it untested was judged more risk
  // than the window it closes). apiKeys.plan is what quota enforcement
  // actually reads; accounts.plan only feeds the dashboard/billing display.
  // Updating apiKeys FIRST means that if the second write fails, a paying
  // customer's entitlement is already correct and only the display is
  // briefly stale — the safer direction to fail in, versus a customer who
  // paid for more quota and functionally does not have it yet while the UI
  // claims they do.
  await db
    .update(apiKeys)
    .set({ plan: normalized })
    .where(eq(apiKeys.userId, accountId));

  await db.update(accounts).set({ plan: normalized }).where(eq(accounts.id, accountId));
}

/** Stripe の一覧から決めた結果を、口座と鍵へ1文で残す。途中の状態は外から見えない。書いた後の行の値を返す。 */
export async function applyAccountBilling(
  accountId: string,
  params: { plan: string; stripeCustomerId: string; stripeSubscriptionId: string | null },
): Promise<{ plan: string; proUntil: Date | null }> {
  const db = getDb();
  // 黙って戻ると webhook が 200 を返し、払われたのに付かないまま Stripe も送り直さない。
  if (!db) throw new Error("applyAccountBilling: no database");
  const plan = normalizePlan(params.plan);
  // USDC の期間が残る口座に free を書かない。Stripe を読む間に期間が付くことがあるので、書く瞬間の行で決める。
  const row = rowsOf<{ plan: string; pro_until: Date | string | null }>(
    await db.execute(sql`
      WITH acc AS (
        UPDATE accounts
        SET plan = CASE WHEN ${plan}::text = 'free' AND accounts.pro_until > now() THEN 'pro' ELSE ${plan}::text END,
            stripe_customer_id = ${params.stripeCustomerId},
            stripe_subscription_id = ${params.stripeSubscriptionId}
        WHERE accounts.id = ${accountId}::uuid
        RETURNING accounts.id, accounts.plan, accounts.pro_until
      ),
      keys AS (
        UPDATE api_keys SET plan = acc.plan FROM acc WHERE api_keys.user_id = acc.id
        RETURNING api_keys.id
      )
      SELECT plan, pro_until FROM acc`),
  )[0];
  if (!row) throw new Error("applyAccountBilling: account not found");
  return { plan: row.plan, proUntil: asDate(row.pro_until) };
}
