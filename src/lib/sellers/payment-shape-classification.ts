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

function paymentResourceDeclaredUnusableOnRow(meta: unknown): boolean {
  return paymentShapeOnRow(meta)?.paymentResourceDeclaredUnusable === true;
}

export function paymentResourceUrlAlignedOnRow(meta: unknown): boolean {
  return paymentShapeOnRow(meta)?.paymentResourceUrlAligned === true;
}

function jsonStringField(head: string, key: string): string | null {
  const match = head.match(new RegExp(`"${key}"\\s*:\\s*"([^"]*)`));
  return match ? match[1] : null;
}

function amountEnglishFallbackAllowed(err: string | null, jsonParsed: boolean): boolean {
  if (!jsonParsed && (err === null || err === "")) return false;
  return err === null || err === "" || err === "verification_failed";
}

function paidAnswerFields(meta: unknown): {
  jsonParsed: boolean;
  err: string | null;
  reason: string | null;
  msg: string;
  amountText: string;
} | null {
  const head = bodyHeadOf(meta)?.trim();
  if (!head) return null;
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
  return { jsonParsed: rec !== null, err, reason, msg, amountText: `${msg}\n${hint}` };
}

function amountEnglishInAnswer(fields: { reason: string | null; amountText: string }): boolean {
  if (fields.reason === "amount-below-price" || fields.reason === "insufficient_authorized_amount") return true;
  if (/authorization value too low/i.test(fields.amountText)) return true;
  if (/authorization pays \d+ but this route quotes \d+/i.test(fields.amountText)) return true;
  return false;
}

function resourceMismatchInAnswer(fields: { err: string | null; msg: string }): boolean {
  if (fields.err === "resource_mismatch") return true;
  return fields.err === "verification_failed" && /resource mismatch/i.test(fields.msg);
}

/** Amount English in the paid answer, independent of the error name. */
export function paidAnswerHasAmountEnglish(meta: unknown): boolean {
  const fields = paidAnswerFields(meta);
  return fields !== null && amountEnglishInAnswer(fields);
}

/** Recorded authorization did not match the declared accept amount. */
export function paymentAmountRecordedUnalignedOnRow(meta: unknown): boolean {
  return paymentShapeOnRow(meta)?.paymentAmountAligned === false;
}

/** Seller declared a resource.url vet402 could not use, and the paid answer is resource mismatch. */
export function paymentResourceDeclaredUnusableMismatchOnRow(meta: unknown): boolean {
  if (!paymentResourceDeclaredUnusableOnRow(meta)) return false;
  const fields = paidAnswerFields(meta);
  return fields !== null && resourceMismatchInAnswer(fields);
}

/** Declared resource was copied, yet the seller still answered resource mismatch. */
export function paymentResourceEchoedMismatchOnRow(meta: unknown): boolean {
  const fields = paidAnswerFields(meta);
  return paymentResourceEchoedOnRow(meta) && fields !== null && resourceMismatchInAnswer(fields);
}

/** True when the 402 asked for an identifier or resource copy that the recorded header facts do not show. */
export function paymentEnvelopeFactsIncomplete(meta: unknown): boolean {
  if (paymentIdentifierRequiredOnRow(meta) && !paymentIdentifierSentOnRow(meta)) return true;
  if (paymentResourceDeclaredOnRow(meta) && !paymentResourceEchoedOnRow(meta)) return true;
  return false;
}

export function paidAnswerIndicatesVet402PaymentShapeError(meta: unknown): boolean {
  const fields = paidAnswerFields(meta);
  if (!fields) return false;
  const { jsonParsed, err, reason, msg, amountText } = fields;
  if (err === "payment_identifier_required") {
    return paymentIdentifierRequiredOnRow(meta) && !paymentIdentifierSentOnRow(meta);
  }
  if (resourceMismatchInAnswer({ err, msg })) {
    if (paymentResourceDeclaredUnusableOnRow(meta)) return false;
    return paymentResourceDeclaredOnRow(meta) && !paymentResourceEchoedOnRow(meta);
  }
  if (reason === "amount-below-price" || reason === "insufficient_authorized_amount") {
    return paymentAmountRecordedUnalignedOnRow(meta);
  }
  if (amountEnglishFallbackAllowed(err, jsonParsed) && /authorization value too low/i.test(amountText)) {
    return paymentAmountRecordedUnalignedOnRow(meta);
  }
  if (amountEnglishFallbackAllowed(err, jsonParsed) && /authorization pays \d+ but this route quotes \d+/i.test(amountText)) {
    return paymentAmountRecordedUnalignedOnRow(meta);
  }
  return false;
}

/** Identifier was sent, yet the seller still answered payment_identifier_required. */
export function paymentIdentifierSentButRequiredOnRow(meta: unknown): boolean {
  const fields = paidAnswerFields(meta);
  return fields?.err === "payment_identifier_required" && paymentIdentifierSentOnRow(meta);
}

/** Amount English is present and the recorded authorization already matched the declared accept amount. */
export function paymentAmountEnglishWithAlignedAmountOnRow(meta: unknown): boolean {
  const fields = paidAnswerFields(meta);
  if (!fields || !paymentAmountAlignedOnRow(meta)) return false;
  return amountEnglishInAnswer(fields);
}

/** Seller clearly refused the payment (signature, echoed resource copy, amount quote, …), not an ambiguous payload. */
export function paidAnswerIndicatesClearSellerRefusal(meta: unknown): boolean {
  const fields = paidAnswerFields(meta);
  if (!fields) return false;
  if (fields.err === "invalid_signature") return true;
  if (/signature verification failed/i.test(fields.msg)) return true;
  if (paymentResourceEchoedMismatchOnRow(meta)) return true;
  if (paymentIdentifierSentButRequiredOnRow(meta)) return true;
  if (paymentAmountEnglishWithAlignedAmountOnRow(meta)) return true;
  return false;
}

/** Rows 2 and 3: aligned URL must not override traditional classification. */
export function alignedUrlRefusalKeepsTraditionalClass(meta: unknown): boolean {
  return paidAnswerIndicatesClearSellerRefusal(meta);
}
