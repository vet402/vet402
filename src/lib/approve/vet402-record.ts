import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "@/lib/db/schema";
import { decide } from "@/lib/decision/decide";
import { recordNetworkOf } from "@/lib/decision/network-terms";
import type { SellerFacts } from "@/lib/decision/types";
import { publicChainLabel } from "@/lib/observatory/chains";
import { listPurchaseReceiptsByUrl } from "@/lib/receipts/purchase-receipt-store";
import { resolve } from "@/lib/resolve/lookup";

type Db = NodePgDatabase<typeof schema>;

export type ApprovalVet402Record = {
  delivered: number;
  last_delivered_at: string | null;
  /** 最後の配達の網の名前。delivered は全部の網の合計。 */
  last_delivered_on: string | null;
  receipts: { purchase_id: string; receipt_sha256: string; href: string }[];
};

export async function loadApprovalVet402Record(
  db: Db,
  listingUrl: string,
  method: "GET" | "POST",
): Promise<ApprovalVet402Record | null> {
  const found = await resolve(listingUrl, { method });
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

  const network = recordNetworkOf(decision);
  return {
    delivered: facts.l1.n_delivered,
    last_delivered_at: decision.evidence_age?.last_delivered_at ?? null,
    last_delivered_on: network ? publicChainLabel(network) : null,
    receipts,
  };
}