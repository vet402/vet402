import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "@/lib/db/schema";

type Db = NodePgDatabase<typeof schema>;
import { verifySecretSha256 } from "./secrets";
import { clearExpiredApprovalHeaders, getApprovalById, takePaymentHeader } from "./store";

export type PaymentApprovalPublic = {
  id: string;
  status: "pending" | "approved" | "expired" | "rejected";
  listing_url: string;
  method: string;
  network: string;
  asset: string;
  amount: string;
  pay_to: string;
  expires_at: string | null;
  approved_at: string | null;
  payer_address: string | null;
  payment_header: { name: string; value: string } | null;
  after_pay: {
    check_payment_proof: string;
    check_after_payment: string;
    get_purchase_receipts: string;
  };
};

const AFTER_PAY_DOCS = "https://vet402.com/docs/after-payment";
const RECEIPTS_DOCS = "https://vet402.com/docs/receipts";

export async function getPaymentApproval(
  db: Db,
  id: string,
  retrievalToken?: string,
): Promise<PaymentApprovalPublic | "missing"> {
  await clearExpiredApprovalHeaders(db).catch(() => undefined);
  const row = await getApprovalById(db, id);
  if (!row) return "missing";

  let header: { name: string; value: string } | null = null;
  if (
    row.status === "approved" &&
    row.paymentHeaderValue &&
    retrievalToken &&
    verifySecretSha256(retrievalToken, row.retrievalTokenSha256)
  ) {
    header = await takePaymentHeader(db, id);
  }

  return {
    id: row.id,
    status: row.status as PaymentApprovalPublic["status"],
    listing_url: row.listingUrl,
    method: row.method,
    network: row.network,
    asset: row.asset,
    amount: row.amount,
    pay_to: row.payTo,
    expires_at: row.expiresAt?.toISOString() ?? null,
    approved_at: row.approvedAt?.toISOString() ?? null,
    payer_address: row.payerAddress,
    payment_header: header,
    after_pay: {
      check_payment_proof: "After paying the seller with payment_header, call MCP check_payment_proof with payment_response or network and transaction.",
      check_after_payment: `For refund grounds and delivery counts, call MCP check_after_payment. See ${AFTER_PAY_DOCS}.`,
      get_purchase_receipts: `vet402 signed purchase receipts apply only to vet402's own test purchases, not yours. See ${RECEIPTS_DOCS}.`,
    },
  };
}
