import {
  payDecisionFromCheck,
  type FetchFn,
  type PayPolicy,
  vet402Check,
  vet402VerifyReceipt,
  type Vet402CheckResult,
  type Vet402ReceiptVerifyResult,
} from "./vet402.ts";

export type PayFn = (input: { resourceUrl: string }) => Promise<void>;

export type MppBuyOutcome =
  | { outcome: "no_402"; httpStatus: number }
  | { outcome: "blocked"; check: Vet402CheckResult; reason: string }
  | { outcome: "paid"; check: Vet402CheckResult; receiptVerify?: Vet402ReceiptVerifyResult };

export type MppBuyOptions = {
  resourceUrl: string;
  fetchFn?: FetchFn;
  pay?: PayFn;
  policy?: PayPolicy;
  checkBase?: string;
  receiptVerifyUrl?: string;
};

/**
 * MPP buyer path before payment:
 *   1. Request the listing URL and read the 402 challenge (WWW-Authenticate: Payment on Tempo listings).
 *   2. GET vet402 /api/v1/check?url=<resourceUrl>.
 *   3. BLOCK stops before pay. WARN follows policy (default: proceed). ALLOW proceeds.
 *   4. pay() is the caller's Tempo signer (stub in this example).
 *   5. When check carries receipt, POST /api/v1/receipts/verify once (does not sign or pay).
 */
export async function buyMppListingAfterCheck(options: MppBuyOptions): Promise<MppBuyOutcome> {
  const fetchFn = options.fetchFn ?? fetch;
  const resourceUrl = options.resourceUrl;

  const probe = await fetchFn(resourceUrl, { method: "GET" });
  if (probe.status !== 402) {
    return { outcome: "no_402", httpStatus: probe.status };
  }

  const check = await vet402Check(resourceUrl, fetchFn, options.checkBase);
  const decision = payDecisionFromCheck(check, options.policy ?? {});
  if (!decision.pay) {
    return { outcome: "blocked", check, reason: decision.reason };
  }

  let receiptVerify: Vet402ReceiptVerifyResult | undefined;
  if (check.receipt) {
    receiptVerify = await vet402VerifyReceipt(check.receipt, fetchFn, options.receiptVerifyUrl);
    // A receipt that does not verify means the answer above cannot be trusted as vet402's. Stop before paying.
    if (receiptVerify.ok !== true) {
      return { outcome: "blocked", check, reason: "receipt did not verify" };
    }
  }

  const pay = options.pay ?? defaultPayStub;
  await pay({ resourceUrl });

  return { outcome: "paid", check, receiptVerify };
}

async function defaultPayStub(_input: { resourceUrl: string }): Promise<void> {
  // Caller replaces this with Tempo / mppx signing. This example does not hold keys or send funds.
}