// ============================================================
// SIGNUP_OG_TITLE、SIGNUP_OG_DESCRIPTION、STATUS_OG_TITLE、STATUS_OG_DESCRIPTION、SELLERS_INDEX_OG_TITLE、SELLERS_INDEX_OG_DESCRIPTION を export する。
// 入口: SIGNUP_OG_TITLE、SIGNUP_OG_DESCRIPTION、STATUS_OG_TITLE、STATUS_OG_DESCRIPTION、SELLERS_INDEX_OG_TITLE、SELLERS_INDEX_OG_DESCRIPTION。
// ============================================================
import { BILLING_PLANS } from "@/lib/billing/plans";
import { SIGNUP_TITLE } from "@/lib/og/zero-click-1130-copy";

const FREE_QUOTA = BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US");

/** /signup share card. The page title stays SIGNUP_TITLE. The quota is the same plan constant Billing uses. */
export const SIGNUP_OG_TITLE = SIGNUP_TITLE;
export const SIGNUP_OG_DESCRIPTION =
  `Create a vet402 API key for keyed calls. Observatory, seller checks, and payee lookup stay public without a key. Free: ${FREE_QUOTA} keyed calls a month.`;

/** /status share card. The page title matches. */
export const STATUS_OG_TITLE = "vet402 uptime and health: rows from /api/health";
export const STATUS_OG_DESCRIPTION =
  "vet402's own uptime, measured like everything else here: rows written by requests to /api/health, published as observed, with no assumed 100% on quiet days.";

/**
 * /sellers index share card. The page title adds the ledger date. The image stays generic so a host name
 * is not baked into the index card.
 */
export const SELLERS_INDEX_OG_TITLE = "Sellers on Base: purchase results";
export const SELLERS_INDEX_OG_DESCRIPTION =
  "x402 sellers on Base: look up your domain to see what vet402 tried to buy from you, what it saw, what to fix, and whether a failure was on your side or vet402's.";
