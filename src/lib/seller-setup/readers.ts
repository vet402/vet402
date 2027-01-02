import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { diagnoseLive, DIAGNOSE_TIMEOUT_MS, type DiagnoseLiveInput } from "@/lib/diagnose/diagnose";
import type { ParsedAccept } from "@/lib/diagnose/parse";
import { endpointHash, resourceId } from "@/lib/ids/canonical";
import { invoicePagesEnabled } from "@/lib/invoices/config";
import { publicPurchaseVisible } from "@/lib/observatory/blind";
import { canonicalNetworkId } from "@/lib/observatory/chains";
import { protectSellerSignupEnabled } from "@/lib/protect-signup/config";
import type { GatherDeps, GatherTerms } from "@/lib/seller-setup/gather";
import type { Offer } from "@/lib/seller-setup/plan";
import { rowsOf } from "@/lib/settlements/upsert";

export type SellerSetupReaderCtx = Pick<DiagnoseLiveInput, "fetchImpl" | "resolve" | "dbPresent" | "catalogLookup"> & { nowMs?: () => number };

const fold = (v: string): string => (/^0x/i.test(v) ? v.toLowerCase() : v);

function offerOf(a: ParsedAccept): Offer | null {
  if (!a.amount || !a.asset || !a.payTo || !a.network) return null;
  return { network: canonicalNetworkId(a.network) ?? a.network, asset: fold(a.asset), pay_to: fold(a.payTo), amount: a.amount };
}

/** The unpaid read of diagnose: one request to the shop. The caller has already counted it against the limits. */
async function readTerms(url: string, method: string, ctx: SellerSetupReaderCtx): Promise<GatherTerms> {
  const live = await diagnoseLive({
    url,
    method,
    fetchImpl: ctx.fetchImpl,
    resolve: ctx.resolve,
    timeoutMs: DIAGNOSE_TIMEOUT_MS,
    dbPresent: ctx.dbPresent,
    catalogLookup: ctx.catalogLookup,
  });
  if (!live.ok || live.body.http_status !== 402) return "unread";
  const { checks, verdict } = live.body;
  // One option on a chain vet402 does not know does not stop a buyer who can pay another. Only a 402 without any such option has a problem.
  const failed = verdict === "BLOCK" ? checks.filter((c) => c.status === "fail").map((c) => c.id) : [];
  return {
    problems: verdict === "BLOCK" && failed.length === 0 ? ["no_payable_offer"] : failed,
    offers: live.challengeAccepts.map(offerOf).filter((o) => o !== null),
  };
}

/**
 * Whether the purchases that vet402 shows came with a receipt. The latest purchase with a recorded answer decides.
 * A purchase without one, or with a receipt too large to keep, says nothing.
 */
async function readReceipts(url: string, method: string): Promise<Awaited<ReturnType<GatherDeps["readReceipts"]>>> {
  const db = getDb();
  if (!db) return "unread";
  const raw = await db.execute(sql`
    SELECT p.raw_settlement #>> '{offerReceiptCheck,receipt}' AS receipt,
           floor(extract(epoch FROM p.attempted_at) * 1000)::text AS at_ms
    FROM x402_l1_purchases p
    WHERE p.endpoint_id IN (
        SELECT id FROM x402_endpoints
        WHERE endpoint_hash = ${endpointHash(url)} AND resource_id = ${resourceId(method, url)})
      AND ${sql.raw(publicPurchaseVisible("p"))}
      AND p.raw_settlement #>> '{offerReceiptCheck,receipt}' IN ('present', 'absent')
    ORDER BY p.attempted_at DESC, p.id DESC
    LIMIT 200
  `);
  const rows = rowsOf<{ receipt: string; at_ms: string }>(raw);
  if (rows.length === 0) return "unread";
  const issued = rows[0].receipt === "present";
  const other = rows.findIndex((r) => (r.receipt === "present") !== issued);
  const first = Number((other === -1 ? rows[rows.length - 1] : rows[other - 1]).at_ms);
  // The shop was already like this when that purchase was made, so the change is before it.
  return { issued, changed_at_ms: first - 1 };
}

/** The real readers. The registration and the invoice page are not known until their tables hold what is named below. */
export function sellerSetupReaders(ctx: SellerSetupReaderCtx = {}): Omit<GatherDeps, "readHistory"> {
  return {
    readTerms: (url, method) => readTerms(url, method, ctx),
    // The public registry has no time for one shop, so an old purchase could not be told from one after the registration.
    readRegistration: async () => (protectSellerSignupEnabled() ? "unread" : "not_open"),
    receiptsOpen: () => true,
    readReceipts,
    invoicesOpen: invoicePagesEnabled,
    // No column ties an invoice page to a listed URL.
    readInvoicePage: async () => "unread",
    nowMs: ctx.nowMs ?? Date.now,
  };
}
