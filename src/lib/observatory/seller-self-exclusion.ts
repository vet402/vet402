// ============================================================
// 所有者の payee 申告と、メールのドメインが売り手ホストと一致するかを見る。
// 入口: emailDomainOf, emailDomainMatchesSellerHost, ownerHasCatalogPayToClaim, ownerEmailMatchesSellerHost, SellerSelfExclusionReason, sellerSelfExclusionForOwner, paidNotifyBlockedForOwner。
// 注意: paidNotifyBlockedForOwner は ownerHasCatalogPayToClaim が真のとき真。
// ============================================================
import { eq, inArray, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { accounts, apiKeys, x402Endpoints, x402PayeeWatchers } from "@/lib/db/schema";
import { sellerHostOf } from "@/lib/sellers/host";

export function emailDomainOf(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at <= 0 || at >= email.length - 1) return null;
  return email.slice(at + 1).toLowerCase().trim();
}

/** Clue B: account email domain equals host or is a parent domain of the seller host. */
export function emailDomainMatchesSellerHost(email: string, sellerHost: string): boolean {
  const domain = emailDomainOf(email);
  if (!domain) return false;
  const h = sellerHostOf(sellerHost);
  if (domain === h) return true;
  return h.endsWith(`.${domain}`);
}

async function allApiKeyIdsForOwner(userId: string): Promise<string[]> {
  const db = getDb();
  if (!db) return [];
  const rows = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(or(eq(apiKeys.userId, userId), eq(apiKeys.id, userId)));
  return rows.map((r) => r.id);
}

/** Clue A: any claimed payee wallet for this owner appears on any catalog pay_to (Q2=A global). */
export async function ownerHasCatalogPayToClaim(userId: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const keyIds = await allApiKeyIdsForOwner(userId);
  if (keyIds.length === 0) return false;
  const watchers = await db
    .select({ wallet: x402PayeeWatchers.wallet })
    .from(x402PayeeWatchers)
    .where(inArray(x402PayeeWatchers.apiKeyId, keyIds));
  const wallets = [...new Set(watchers.map((w) => w.wallet.toLowerCase()))];
  if (wallets.length === 0) return false;
  const payToMatch = or(...wallets.map((w) => sql`lower(${x402Endpoints.payTo}) = ${w}`));
  const hit = await db.select({ id: x402Endpoints.id }).from(x402Endpoints).where(payToMatch).limit(1);
  return hit.length > 0;
}

export async function ownerEmailMatchesSellerHost(userId: string, sellerHost: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const [row] = await db.select({ email: accounts.email }).from(accounts).where(eq(accounts.id, userId)).limit(1);
  if (!row?.email) return false;
  return emailDomainMatchesSellerHost(row.email, sellerHost);
}

export type SellerSelfExclusionReason = "payee_claimed" | "email_domain";

export async function sellerSelfExclusionForOwner(
  userId: string,
  sellerHost: string,
): Promise<SellerSelfExclusionReason | null> {
  if (await ownerHasCatalogPayToClaim(userId)) return "payee_claimed";
  if (await ownerEmailMatchesSellerHost(userId, sellerHost)) return "email_domain";
  return null;
}

/** Q2=A: claimed payee blocks the whole paid notify surface for the owner. */
export async function paidNotifyBlockedForOwner(userId: string): Promise<boolean> {
  return ownerHasCatalogPayToClaim(userId);
}