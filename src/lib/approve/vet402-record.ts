import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "@/lib/db/schema";
import { decide } from "@/lib/decision/decide";
import type { SellerFacts } from "@/lib/decision/types";
import { listPurchaseReceiptsByUrl } from "@/lib/receipts/purchase-receipt-store";
import { resolve } from "@/lib/resolve/lookup";

type Db = NodePgDatabase<typeof schema>;

export type ApprovalVet402Record = {
  /** 読んだ出品の記録のページ。 */
  record_path: string;
  delivered: number;
  last_delivered_at: string | null;
  receipts: { purchase_id: string; receipt_sha256: string; href: string }[];
};

export async function loadApprovalVet402Record(
  db: Db,
  listingUrl: string,
  method: "GET" | "POST",
  /** Base 以外の承認の時だけ渡す。渡さないと resolve は Base の出品を先に取り、別の網の記録を出す。 */
  network?: string,
): Promise<ApprovalVet402Record | null> {
  const found = await resolve(listingUrl, { method, ...(network ? { network } : {}) });
  const endpoint = found.resource;
  if (!endpoint) return null;

  const decision = await decide({
    role: "payer",
    observatoryId: endpoint.observatory_id,
    operatorBlacklist: false,
    skipScore: true,
  });
  if (!decision) return null;

  const facts = decision.facts as SellerFacts;
  const listed = await listPurchaseReceiptsByUrl(db, listingUrl, 5);
  const receipts =
    listed === "missing_table"
      ? []
      : listed.map((row) => ({
          purchase_id: row.receipt.purchase_id,
          receipt_sha256: row.receipt_sha256,
          href: `/api/v1/receipts/${encodeURIComponent(row.receipt.purchase_id)}`,
        }));

  return {
    record_path: `/observatory/e/${endpoint.observatory_id}`,
    delivered: facts.l1.n_delivered,
    last_delivered_at: decision.evidence_age?.last_delivered_at ?? null,
    receipts,
  };
}