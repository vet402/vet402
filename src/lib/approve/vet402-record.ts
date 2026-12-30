import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { canonicalNetwork } from "@/lib/diagnose/assets";
import type * as schema from "@/lib/db/schema";
import { decide } from "@/lib/decision/decide";
import { recordNetworkOf } from "@/lib/decision/network-terms";
import type { SellerFacts } from "@/lib/decision/types";
import { publicChainLabel } from "@/lib/observatory/chains";
import { listPurchaseReceiptsByUrl } from "@/lib/receipts/purchase-receipt-store";
import { resolve } from "@/lib/resolve/lookup";
import { APPROVAL_BASE } from "./networks";

type Db = NodePgDatabase<typeof schema>;

export type ApprovalVet402Record = {
  /** 読んだ出品の記録のページ。 */
  record_path: string;
  delivered: number;
  last_delivered_at: string | null;
  /** 最後の配達の網の名前。delivered は全部の網の合計。 */
  last_delivered_on: string | null;
  receipts: { purchase_id: string; receipt_sha256: string; href: string }[];
};

const RECEIPTS_SHOWN = 5;
/** 網で絞る前に読む本数。ほかの網の新しい領収書に押し出されない分を取る。 */
const RECEIPTS_READ_ON_CHAIN = 50;

/** 同じ URL と method が Base にも載っているか。 */
export async function listedOnBase(listingUrl: string, method: "GET" | "POST"): Promise<boolean> {
  const found = await resolve(listingUrl, { method, network: APPROVAL_BASE.caip2, skipDomainEndpointsOnResourceHit: true });
  return Boolean(found.resource);
}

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
  // 領収書は URL で引くので、網を渡された時は、その網の購入の物だけを残す。
  const read = await listPurchaseReceiptsByUrl(db, listingUrl, network ? RECEIPTS_READ_ON_CHAIN : RECEIPTS_SHOWN);
  const listed =
    read === "missing_table" || !network
      ? read
      : read.filter(({ receipt }) => receipt.network !== null && canonicalNetwork(receipt.network) === network).slice(0, RECEIPTS_SHOWN);
  const receipts =
    listed === "missing_table"
      ? []
      : listed.map((row) => ({
          purchase_id: row.receipt.purchase_id,
          receipt_sha256: row.receipt_sha256,
          href: `/api/v1/receipts/${encodeURIComponent(row.receipt.purchase_id)}`,
        }));

  const deliveredOn = recordNetworkOf(decision);
  return {
    record_path: `/observatory/e/${endpoint.observatory_id}`,
    delivered: facts.l1.n_delivered,
    last_delivered_at: decision.evidence_age?.last_delivered_at ?? null,
    last_delivered_on: deliveredOn ? publicChainLabel(deliveredOn) : null,
    receipts,
  };
}