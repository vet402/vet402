// ============================================================
// purchase_receipt.v1 — vet402 の L1 購入 1 行ごとの Ed25519 署名つき受領証（2026-11-30 A-L4・A-W3）。
//
// 何を言うか: 「vet402 はこの時刻（issued_at）に、購入行 purchase_id をこの値で記録していた」。
// 売り手の応答の中身が正しいとは言わない。応答の本文は出さず、SHA-256 とバイト数だけを出す。
//
// 既存の署名との違い:
//   - 判定の受領証（verdict-receipt.ts）は EIP-191 で「判定」を署名する。これは「購入の記録」を署名する。
//   - 応答署名（response-signature.ts）は応答全体の JCS を署名する。これは同じ Ed25519 鍵（新しい鍵は作らない）で、
//     先頭に PURCHASE_RECEIPT_PREFIX を付けたバイト列を署名する。応答署名のバイト列は JCS の "{" で始まるので、
//     片方の署名をもう片方として通すことはできない。
//
// 署名するバイト列 = UTF-8( PURCHASE_RECEIPT_PREFIX + JCS(receipt) )。receipt_sha256 は同じバイト列の SHA-256。
// 日次の台帳 root（anchors.ts）には、その UTC 日に出した受領証の receipt_sha256 を 1 行ずつ足す（R8）。
// 形を変えるときは v2 として別の接頭辞にする（v1 の検算を壊さない）。
// ============================================================
import { createHash, createPublicKey, verify } from "node:crypto";
import { jcsSerialize } from "@/lib/signing/jcs";
import type { Vet402Jwks } from "@/lib/signing/response-signature";

export const PURCHASE_RECEIPT_TYPE = "purchase_receipt.v1" as const;
export const PURCHASE_RECEIPT_PREFIX = "vet402-purchase-receipt.v1." as const;
export const TERMS_HASH_SCHEME = "x402-terms.v1" as const;
/** 日次 root のペイロードに足す行の頭。 */
export const PURCHASE_RECEIPT_ANCHOR_LINE_PREFIX = "purchase-receipt:v1:" as const;
/** これより前に試行した購入行には受領証を出さない（新しい購入行から。過去の行は export.csv と日次 root が持つ）。 */
export const PURCHASE_RECEIPTS_FROM = "2026-12-01T00:00:00Z" as const;

/** 受領証を出す status。in_flight（予約中）と settle_claimed（照合待ち）は途中の状態なので出さない。 */
export const PURCHASE_RECEIPT_STATUSES = [
  "settled",
  "settle_failed",
  "settle_claim_refuted",
  "settle_claimed_unverifiable",
  "delivered_no_receipt",
  "no_402",
  "no_eligible_accept",
  "price_mismatch",
  "payto_mismatch",
  "payto_operator_self",
  "over_cap",
] as const;

export type ResponseBasis = "full_body" | "truncated" | "partial" | "not_read";

/** 公開の財布の行は実値。隠し財布（A-L5・未実施）は commitment の形を予約している。 */
export type PayerRef = { kind: "address"; value: string | null };
export type TxRef = { kind: "tx"; value: string | null };

/** 署名する本文。キーの順は JCS が決める（ここでの並びは読みやすさのため）。 */
export type PurchaseReceiptBody = {
  type: typeof PURCHASE_RECEIPT_TYPE;
  purchase_id: string;
  /** export.csv・delivery.csv と同じ resource_key（host と path。scheme と query は持たない）。 */
  resource_key: string;
  method: string | null;
  network: string | null;
  asset: string | null;
  scheme: string | null;
  amount_quoted: string | null;
  amount_paid: string;
  pay_to: string | null;
  terms_hash: string;
  response_sha256: string | null;
  response_bytes: number | null;
  response_basis: ResponseBasis;
  content_type_match: boolean | null;
  http_status: number | null;
  outcome: string;
  delivery: string | null;
  attempted_at: string;
  rules_version: string;
  payer_ref: PayerRef;
  tx_ref: TxRef;
  issued_at: string;
  supersedes: string | null;
};

export type PurchaseReceiptState = Omit<PurchaseReceiptBody, "issued_at" | "supersedes" | "rules_version" | "terms_hash">;

export type SignedPurchaseReceipt = {
  type: typeof PURCHASE_RECEIPT_TYPE;
  receipt: PurchaseReceiptBody;
  receipt_sha256: string;
  signature: { alg: "ed25519"; kid: string; value: string };
};

const SHA256_HEX = /^[0-9a-f]{64}$/;

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * 約束（出品）の指紋。受領証の項目だけから再計算できる。
 * sha256( JCS({ v, resource_key, method, network, asset, scheme, amount, pay_to }) ) を "x402-terms.v1:" の後ろに付ける。
 */
export function termsHashOf(fields: {
  resource_key: string;
  method: string | null;
  network: string | null;
  asset: string | null;
  scheme: string | null;
  amount_quoted: string | null;
  pay_to: string | null;
}): string {
  const canonical = jcsSerialize({
    v: TERMS_HASH_SCHEME,
    resource_key: fields.resource_key,
    method: fields.method,
    network: fields.network,
    asset: fields.asset,
    scheme: fields.scheme,
    amount: fields.amount_quoted,
    pay_to: fields.pay_to,
  });
  return `${TERMS_HASH_SCHEME}:${sha256Hex(canonical)}`;
}

/** 状態が変わったかを見るための指紋。発行時刻・前の受領証・規則の版・terms_hash（他の項目から決まる）を除く。 */
export function receiptStateSha256(state: PurchaseReceiptState): string {
  return sha256Hex(jcsSerialize(state));
}

export function buildPurchaseReceiptBody(
  state: PurchaseReceiptState,
  meta: { issuedAt: string; supersedes: string | null; rulesVersion: string },
): PurchaseReceiptBody {
  return {
    ...state,
    terms_hash: termsHashOf(state),
    rules_version: meta.rulesVersion,
    issued_at: meta.issuedAt,
    supersedes: meta.supersedes,
  };
}

/** 署名するバイト列（UTF-8）。 */
export function purchaseReceiptSignedText(body: PurchaseReceiptBody): string {
  return `${PURCHASE_RECEIPT_PREFIX}${jcsSerialize(body)}`;
}

export function purchaseReceiptSha256(body: PurchaseReceiptBody): string {
  return sha256Hex(purchaseReceiptSignedText(body));
}

export function purchaseReceiptAnchorLine(receiptSha256: string): string {
  if (!SHA256_HEX.test(receiptSha256)) throw new Error("purchaseReceiptAnchorLine: not a sha256 hex");
  return `${PURCHASE_RECEIPT_ANCHOR_LINE_PREFIX}${receiptSha256}`;
}

/**
 * 日次ペイロードの末尾に受領証の行を足す。行は receipt_sha256 の昇順。受領証が無い日は元のバイト列のまま
 * （受領証を出す前の日の root は変わらない）。
 */
export function appendPurchaseReceiptLines(payload: string, receiptSha256s: readonly string[]): string {
  if (receiptSha256s.length === 0) return payload;
  const lines = [...receiptSha256s].sort().map(purchaseReceiptAnchorLine);
  return `${payload}\n${lines.join("\n")}`;
}

export type PurchaseReceiptVerifyResult =
  | { ok: true; kid: string }
  | {
      ok: false;
      error: "invalid_input" | "receipt_sha256_mismatch" | "terms_hash_mismatch" | "unknown_kid" | "invalid_signature";
    };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 鍵なしで確かめる 3 つのうち 2 つ（署名と、受領証の中で決まる指紋）。日次 root への包含は
 * scripts/verify-receipt.ts と /docs/receipts の手順 3。
 */
export function verifyPurchaseReceipt(input: unknown, jwks: Vet402Jwks): PurchaseReceiptVerifyResult {
  if (!isRecord(input) || !isRecord(input.receipt) || !isRecord(input.signature)) return { ok: false, error: "invalid_input" };
  const receipt = input.receipt as unknown as PurchaseReceiptBody;
  const sig = input.signature;
  if (receipt.type !== PURCHASE_RECEIPT_TYPE || typeof receipt.resource_key !== "string" || typeof receipt.terms_hash !== "string") {
    return { ok: false, error: "invalid_input" };
  }
  if (sig.alg !== "ed25519" || typeof sig.kid !== "string" || typeof sig.value !== "string") {
    return { ok: false, error: "invalid_input" };
  }
  if (!/^[A-Za-z0-9_-]{86}$/.test(sig.value)) return { ok: false, error: "invalid_input" };
  let text: string;
  try {
    text = purchaseReceiptSignedText(receipt);
  } catch {
    return { ok: false, error: "invalid_input" };
  }
  if (typeof input.receipt_sha256 === "string" && input.receipt_sha256 !== sha256Hex(text)) {
    return { ok: false, error: "receipt_sha256_mismatch" };
  }
  if (termsHashOf(receipt) !== receipt.terms_hash) return { ok: false, error: "terms_hash_mismatch" };
  const jwk = jwks.keys.find((k) => k.kid === sig.kid);
  if (!jwk) return { ok: false, error: "unknown_kid" };
  let ok = false;
  try {
    ok = verify(null, Buffer.from(text, "utf8"), createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(sig.value, "base64url"));
  } catch {
    ok = false;
  }
  return ok ? { ok: true, kid: sig.kid } : { ok: false, error: "invalid_signature" };
}
