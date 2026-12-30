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

export function paymentResourceDeclaredUnusableOnRow(meta: unknown): boolean {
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

export type PaymentEnvelopeJudgement = "mismatch" | "aligned" | "unknown";

function isBooleanFlag(v: unknown): v is boolean {
  return v === true || v === false;
}

function pairJudgement(declaredOrRequired: unknown, echoedOrSent: unknown): PaymentEnvelopeJudgement {
  if (!isBooleanFlag(declaredOrRequired) || !isBooleanFlag(echoedOrSent)) return "unknown";
  if (declaredOrRequired === true && echoedOrSent === false) return "mismatch";
  return "aligned";
}

function amountJudgement(aligned: unknown): PaymentEnvelopeJudgement {
  if (aligned === false) return "mismatch";
  if (aligned === true) return "aligned";
  return "unknown";
}

function combineJudgements(parts: PaymentEnvelopeJudgement[]): PaymentEnvelopeJudgement {
  if (parts.includes("mismatch")) return "mismatch";
  if (parts.includes("unknown")) return "unknown";
  return "aligned";
}

/**
 * Amount, resource copy, and identifier flags as mismatch, aligned, or unknown.
 * Missing or non-boolean flags stay unknown unless another flag is an explicit mismatch.
 */
export function paymentEnvelopeJudgementOnRow(meta: unknown): PaymentEnvelopeJudgement {
  if (paymentResourceDeclaredUnusableOnRow(meta)) return "mismatch";
  const shape = paymentShapeOnRow(meta);
  if (!shape) return "unknown";
  return combineJudgements([
    amountJudgement(shape.paymentAmountAligned),
    pairJudgement(shape.paymentResourceDeclared, shape.paymentResourceEchoed),
    pairJudgement(shape.paymentIdentifierRequired, shape.paymentIdentifierSent),
  ]);
}

/**
 * PAYMENT-SIGNATURE facts show vet402's envelope disagreed with the 402 declaration or requirement
 * (independent of the seller's error message text).
 */
export function paymentVet402EnvelopeMismatchOnRow(meta: unknown): boolean {
  return paymentEnvelopeJudgementOnRow(meta) === "mismatch";
}

export function paymentEnvelopeFlagsAlignedOnRow(meta: unknown): boolean {
  return !paymentVet402EnvelopeMismatchOnRow(meta);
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
  const shape = paymentShapeOnRow(meta);
  if (!shape) return false;
  if (shape.paymentIdentifierRequired === true && shape.paymentIdentifierSent === false) return true;
  if (shape.paymentResourceDeclared === true && shape.paymentResourceEchoed === false) return true;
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
  return paymentEnvelopeFlagsAlignedOnRow(meta) && paidAnswerIndicatesClearSellerRefusal(meta);
}

/**
 * Aligned URL rows that should fall to unsorted without reading the seller message further
 * (invalid_payload, query missing, …). Excludes traditional seller bodies such as
 * payment_identifier_required when the 402 did not require an identifier.
 */
export function alignedUrlBodyBlindUnsorted(meta: unknown): boolean {
  if (paidAnswerIndicatesClearSellerRefusal(meta)) return false;
  const fields = paidAnswerFields(meta);
  if (fields?.err === "payment_identifier_required" && !paymentIdentifierRequiredOnRow(meta)) {
    return false;
  }
  return true;
}

/**
 * 買う要求と同じ要求で 402 を読むより前の行の印（SQL）。分類の読み手（sellers/reader.ts・decision/l1-window-purchases.ts）が
 * meta の resourceFromOtherRequest に写す。paymentResourceUrlAligned = false だけでは印にしない（成功した行にも付く）。
 * 条件は全部要る: 未決済の 402・宣言のクエリか本文を足した・同じ要求で読んだ行（termsReadOnPaidRequest）でない・答えの語が下の一覧のどれか。
 */
export function resourceFromOtherRequestSql(alias = ""): string {
  if (alias !== "" && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) throw new Error("resourceFromOtherRequestSql: alias must be a plain identifier");
  const p = alias === "" ? "" : `${alias}.`;
  const m = `${p}raw_response_meta`;
  return (
    `coalesce((${p}status = 'settle_failed' AND ${p}http_status_paid = 402 AND coalesce(${p}tx_hash, '') = ''` +
    ` AND jsonb_typeof(${m}) = 'object' AND ${m}->'paymentShape'->'paymentResourceUrlAligned' = 'false'::jsonb` +
    ` AND (${m}->>'requestQuery' = 'declared' OR ${m}->>'requestBody' = 'declared')` +
    ` AND NOT (${m} ? 'termsReadOnPaidRequest')` +
    ` AND (${m}->>'bodyHead' ~ '"(error|code|reason)"\\s*:\\s*"(payment_resource_mismatch|resource_url_mismatch|resource_mismatch)"'` +
    ` OR ${m}->>'bodyHead' ~ '"(error|detail|message)"\\s*:\\s*"(Payment verification failed: )?x402 payment payload resource does not match route resource')), false)`
  );
}

/** resourceFromOtherRequestSql の印が付いた行。 */
export function resourceFromOtherRequestOnRow(meta: unknown): boolean {
  return asRecord(meta)?.resourceFromOtherRequest === true;
}
