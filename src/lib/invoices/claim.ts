// ============================================================
// 請求を取った後だけ payment store の claim を呼べる（設計 r2・試験 11）。
// ============================================================
import type { PaymentRow, PaymentStore } from "@/lib/payments/core/store";
import type { AuthorizationKey } from "@/lib/payments/core/identity";
import type { InvoiceTakeProof } from "./types";
import { paymentKeyOf } from "./types";

function assertTakeProof(proof: InvoiceTakeProof, key: AuthorizationKey): void {
  const pk = paymentKeyOf(key);
  if (proof.paymentKey !== pk) {
    throw new Error("invoice-claim: payment_key does not match authorization key");
  }
}

/** proof が無いと型上も呼べない（第4引数が必須）。 */
export function claimInvoiceAuthorization(
  store: PaymentStore,
  proof: InvoiceTakeProof,
  key: AuthorizationKey,
  authHash: string,
  leaseToken: string,
): Promise<PaymentRow | null> {
  assertTakeProof(proof, key);
  return store.claim(key, authHash, leaseToken);
}

/** @internal 試験で型を確かめるため */
export type ClaimRequiresProof = typeof claimInvoiceAuthorization extends (
  s: PaymentStore,
  p: InvoiceTakeProof,
  k: AuthorizationKey,
  h: string,
  t: string,
) => unknown
  ? true
  : false;