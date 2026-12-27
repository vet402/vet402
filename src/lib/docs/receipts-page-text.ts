// /docs/receipts の文（2026-11-30 A-L4 R6）。英語・事実だけ。
export const DOCS_RECEIPTS_TITLE = "Signed purchase receipts for x402 purchases";
export const DOCS_RECEIPTS_DESCRIPTION =
  "Ed25519 signed purchase_receipt.v1 receipts for vet402 test purchases: the terms offered, the payment, a hash of the response and the outcome, tied to the daily ledger root.";

/** 受領証の項目と意味（表の行）。 */
export const RECEIPT_FIELDS: readonly { name: string; group: string; text: string }[] = [
  { name: "purchase_id", group: "record", text: "The purchase row. The same id as purchase_id in export.csv and /api/v1/evidence/{purchase_id}." },
  { name: "resource_key", group: "promise", text: "Host and path of the listing, the same value as resource_key in export.csv." },
  { name: "method, network, asset, scheme", group: "promise", text: "The request method of the listing and the payment rail vet402 paid on. scheme is null in v1 because the ledger row does not record it yet." },
  { name: "amount_quoted", group: "promise", text: "Base units the seller asked for on that attempt." },
  { name: "pay_to", group: "promise", text: "The address the seller named to receive the payment." },
  { name: "terms_hash", group: "promise", text: "x402-terms.v1: followed by sha256 of JCS of v, resource_key, method, network, asset, scheme, amount (amount_quoted) and pay_to. Anyone can recompute it from the receipt." },
  { name: "amount_paid", group: "payment", text: "Base units vet402 re-read on chain as transferred. 0 until the settlement is confirmed on chain (confirmed_units in export.csv)." },
  { name: "payer_ref, tx_ref", group: "payment", text: "The paying wallet and the settlement transaction, as kind and value. value is null when there is none." },
  { name: "http_status, content_type_match", group: "response", text: "The HTTP status of the paid request, and whether its Content-Type header contained \"json\". The flag does not compare the header with the listing. null means vet402 did not compute it." },
  { name: "response_sha256, response_bytes", group: "response", text: "sha256 and length of the paid response body, when vet402 read it to the end. The body itself is not published." },
  { name: "response_basis", group: "response", text: "full_body when the hash covers the whole body. truncated or partial when the body was not read to the end. not_read when there was no paid body to read." },
  { name: "outcome, delivery", group: "outcome", text: "outcome is the status column of export.csv. delivery is the delivery value of delivery.csv for settled rows, null otherwise." },
  { name: "attempted_at", group: "record", text: "When the purchase was attempted, UTC to the microsecond, as in the daily ledger payload." },
  { name: "rules_version", group: "record", text: "The vet402 decision rules in force when the receipt was issued." },
  { name: "issued_at, supersedes", group: "record", text: "When vet402 issued the receipt, and the receipt_sha256 of the earlier receipt for the same purchase (null for the first one)." },
];

export const RECEIPT_PROVES: readonly string[] = [
  "vet402 recorded these values for this purchase at issued_at, signed with a key it publishes.",
  "The values have not changed since, because any change breaks the signature and receipt_sha256.",
  "The receipt existed when the daily ledger root of anchor.day was sealed, because its receipt_sha256 is a line of that day's payload.",
  "The terms in the receipt hash to terms_hash, so two receipts with the same terms_hash were offered the same terms.",
];

export const RECEIPT_DOES_NOT_PROVE: readonly string[] = [
  "That the response content was correct or useful. vet402 publishes a hash of the body, not a judgment of its content.",
  "That the seller will deliver next time. A receipt describes one past purchase.",
  "That a seller agrees with the record. Disputes and corrections are listed at /api/v1/observatory/corrections.",
  "Anything about purchases vet402 did not make.",
];
