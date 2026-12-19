/** Paid-response patterns that mean vet402's PAYMENT-SIGNATURE shape was wrong (sellers board only — no observatory imports). */

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function bodyHeadOf(meta: unknown): string | null {
  const h = asRecord(meta)?.bodyHead;
  return typeof h === "string" ? h : null;
}

function paymentShapeOnRow(meta: unknown): Record<string, unknown> | null {
  return asRecord(asRecord(meta)?.paymentShape);
}

function paymentResourceEchoedOnRow(meta: unknown): boolean {
  return paymentShapeOnRow(meta)?.paymentResourceEchoed === true;
}

function paymentIdentifierSentOnRow(meta: unknown): boolean {
  return paymentShapeOnRow(meta)?.paymentIdentifierSent === true;
}

function paymentAmountAlignedOnRow(meta: unknown): boolean {
  return paymentShapeOnRow(meta)?.paymentAmountAligned === true;
}

function paymentIdentifierRequiredOnRow(meta: unknown): boolean {
  return paymentShapeOnRow(meta)?.paymentIdentifierRequired === true;
}

function paymentResourceDeclaredOnRow(meta: unknown): boolean {
  return paymentShapeOnRow(meta)?.paymentResourceDeclared === true;
}

export function paymentResourceUrlAlignedOnRow(meta: unknown): boolean {
  return paymentShapeOnRow(meta)?.paymentResourceUrlAligned === true;
}

function amountEnglishFallbackAllowed(err: string | null): boolean {
  return err === null || err === "" || err === "verification_failed";
}

/** True when the 402 asked for an identifier or resource copy that the recorded header facts do not show. */
export function paymentEnvelopeFactsIncomplete(meta: unknown): boolean {
  if (paymentIdentifierRequiredOnRow(meta) && !paymentIdentifierSentOnRow(meta)) return true;
  if (paymentResourceDeclaredOnRow(meta) && !paymentResourceEchoedOnRow(meta)) return true;
  return false;
}

function jsonStringField(head: string, key: string): string | null {
  const match = head.match(new RegExp(`"${key}"\\s*:\\s*"([^"]*)`));
  return match ? match[1] : null;
}

export function paidAnswerIndicatesVet402PaymentShapeError(meta: unknown): boolean {
  const head = bodyHeadOf(meta)?.trim();
  if (!head) return false;
  let rec: Record<string, unknown> | null = null;
  try {
    rec = asRecord(JSON.parse(head));
  } catch {
    rec = null;
  }
  const err =
    (rec && typeof rec.error === "string" ? rec.error : null) ?? jsonStringField(head, "error");
  const reason =
    (rec && typeof rec.reason === "string" ? rec.reason : null) ?? jsonStringField(head, "reason");
  const msg =
    (rec && typeof rec.message === "string" ? rec.message : "") || jsonStringField(head, "message") || "";
  const hint =
    (rec && typeof rec.hint === "string" ? rec.hint : "") || jsonStringField(head, "hint") || "";
  const amountText = `${msg}\n${hint}`;
  if (err === "payment_identifier_required") return !paymentIdentifierSentOnRow(meta);
  if (err === "verification_failed") {
    if (/resource mismatch/i.test(msg) && !paymentResourceEchoedOnRow(meta)) return true;
  }
  if (err === "resource_mismatch") return !paymentResourceEchoedOnRow(meta);
  if (reason === "amount-below-price" || reason === "insufficient_authorized_amount") {
    return !paymentAmountAlignedOnRow(meta);
  }
  if (amountEnglishFallbackAllowed(err) && /authorization value too low/i.test(amountText)) {
    return !paymentAmountAlignedOnRow(meta);
  }
  if (amountEnglishFallbackAllowed(err) && /authorization pays \d+ but this route quotes \d+/i.test(amountText)) {
    return !paymentAmountAlignedOnRow(meta);
  }
  return false;
}