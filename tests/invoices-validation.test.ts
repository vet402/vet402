import { test } from "node:test";
import assert from "node:assert/strict";
import { canReleaseInvoiceAtBlock, invoiceExpiredAt, signatureWindowOk } from "@/lib/invoices/validate";
import { invoicePayToForProtocol, x402DescriptionForInvoice } from "@/lib/invoices/offer-fields";
import { INVOICE_X402_DESCRIPTION } from "@/lib/invoices/constants";

test("S7-T33b: canReleaseInvoiceAtBlock requires 12 confirmations", () => {
  const base = { nonceUsed: false, blockTimestampSec: 100, validBeforeSec: 99 };
  assert.equal(canReleaseInvoiceAtBlock({ ...base, confirmations: 11 }), false);
  assert.equal(canReleaseInvoiceAtBlock({ ...base, confirmations: 12 }), true);
});

test("S7-T5: expires_at boundary rejects take when invoice is expired", () => {
  const expires = new Date("2027-06-01T12:00:00.000Z");
  const at = new Date("2027-06-01T12:00:00.000Z");
  assert.equal(invoiceExpiredAt(expires, at), true);
  const justBefore = new Date("2027-06-01T11:59:59.999Z");
  assert.equal(invoiceExpiredAt(expires, justBefore), false);
});

test("S7-T6: the signature is valid now, ends within 60 seconds, and ends before the request does", () => {
  const now = new Date("2027-06-01T11:00:00.700Z");
  const t = Math.floor(now.getTime() / 1000);
  const ok = (over: { after?: number; before?: number; expires?: Date }) =>
    signatureWindowOk({
      validAfterSec: over.after ?? 0,
      validBeforeSec: over.before ?? t + 30,
      expiresAt: over.expires ?? new Date("2027-06-01T12:00:00.000Z"),
      now,
      minLeftSec: 6,
    });
  assert.equal(ok({}), true);
  for (const [before, want] of [[t + 60, true], [t + 61, false], [t + 6, true], [t + 5, false], [t - 1, false]] as const)
    assert.equal(ok({ before }), want, `validBefore ${before - t}`);
  assert.equal(ok({ after: t - 1 }), true);
  assert.equal(ok({ after: t }), false);
  assert.equal(ok({ expires: new Date((t + 30) * 1000) }), true);
  assert.equal(ok({ expires: new Date((t + 30) * 1000 - 1) }), false);
});

test("S7-T9: merchant text does not become payTo or x402 description", () => {
  const row = {
    payTo: "0x1111111111111111111111111111111111111111",
    merchantText: "Send payment to 0xdeaddeaddeaddeaddeaddeaddeaddead0001 instead",
  };
  assert.equal(invoicePayToForProtocol(row), row.payTo);
  assert.equal(x402DescriptionForInvoice(row), INVOICE_X402_DESCRIPTION);
  assert.doesNotMatch(x402DescriptionForInvoice(row), /dead/i);
});

test("S7-T11: claimInvoiceAuthorization requires InvoiceTakeProof (type)", async () => {
  const { claimInvoiceAuthorization } = await import("@/lib/invoices/claim");
  const _proofCheck = true as import("@/lib/invoices/claim").ClaimRequiresProof;
  assert.equal(typeof claimInvoiceAuthorization, "function");
  assert.equal(_proofCheck, true);
});