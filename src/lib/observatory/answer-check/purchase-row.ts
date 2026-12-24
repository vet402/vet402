// ============================================================
// 購入行に残した 402 の記録を答えチェック用の文書にし、購入行から StoredAnswer を組む。
// 入口: sellerDocumentFromChallenge402, storedAnswerFromPurchaseRow。
// 注意: storedAnswerFromPurchaseRow のコメントはネットワーク無し、と書いている。
// ============================================================
import { l2ReadingOf } from "@/lib/observatory/l2-check";
import { PURCHASE_EVIDENCE_VERSION } from "@/lib/observatory/purchase-evidence";
import type { StoredAnswer } from "./types";

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * 購入の行に残した 402 の記録（列名は購入記録の関門で書き手と cron だけに許す）を、答えチェック用の売り手 402 文書に直す。
 * 2026-10-27 以降は purchase-evidence の封筒（document に本体）。それより前や手書きの行は accepts 等が最上位のまま。
 */
export function sellerDocumentFromChallenge402(challenge: unknown): unknown {
  const rec = asRecord(challenge);
  if (!rec) return challenge ?? {};
  if (Array.isArray(rec.accepts)) return challenge;
  const doc = rec.document;
  if (doc === undefined) return challenge;
  const v = rec.v;
  const protocol = rec.protocol;
  const looksLikeEvidenceEnvelope =
    v === PURCHASE_EVIDENCE_VERSION &&
    (protocol === "x402" || protocol === "mpp" || typeof rec.httpStatus === "number" || typeof rec.source === "string");
  if (!looksLikeEvidenceEnvelope) return challenge;
  return doc ?? {};
}

const BODY_INCOMPLETE_REASONS = new Set(["body_over_cap", "body_timeout", "body_read_error"]);

function metaString(meta: Record<string, unknown>, key: string): string | null {
  const v = meta[key];
  return typeof v === "string" ? v : null;
}

function metaNumber(meta: Record<string, unknown>, key: string): number | null {
  const v = meta[key];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

function requestQueryOf(meta: Record<string, unknown>): StoredAnswer["requestQuery"] {
  const v = meta.requestQuery;
  if (v === "declared" || v === "empty" || v === "refused") return v;
  return null;
}

function requestBodyOf(meta: Record<string, unknown>): StoredAnswer["requestBody"] {
  const v = meta.requestBody;
  if (v === "declared" || v === "empty" || v === "none") return v;
  return null;
}

function bodyIncompleteOf(meta: Record<string, unknown>): boolean | null {
  if (meta.bodyTruncated === true) return true;
  const l2 = meta.l2;
  if (typeof l2 === "object" && l2 !== null) {
    const reason = (l2 as Record<string, unknown>).reason;
    if (typeof reason === "string" && BODY_INCOMPLETE_REASONS.has(reason)) return true;
  }
  if (meta.bodyError !== undefined && meta.bodyError !== null) return true;
  return null;
}

/** DB の購入行 + エンドポイント宣言から StoredAnswer を組む（ネットワーク無し）。 */
export function storedAnswerFromPurchaseRow(input: {
  purchaseId: string;
  endpointKey: string;
  attemptedAt: string;
  status: string;
  httpStatusPaid: number | null;
  l2Schema: string | null;
  rawResponseMeta: unknown;
  challengeDocument: unknown;
  catalogDeclaredSchema: unknown;
  resourceUrl?: string | null;
}): StoredAnswer {
  const meta =
    typeof input.rawResponseMeta === "object" && input.rawResponseMeta !== null && !Array.isArray(input.rawResponseMeta)
      ? (input.rawResponseMeta as Record<string, unknown>)
      : {};
  const l2Detail = typeof meta.l2 === "object" && meta.l2 !== null ? meta.l2 : null;
  const l2Reading = l2ReadingOf(
    {
      l2Schema: input.l2Schema,
      l2Detail,
      bodyHead: metaString(meta, "bodyHead"),
      contentType: metaString(meta, "contentType"),
    },
    input.catalogDeclaredSchema,
    { answerCheck: meta.answerCheck, challengeDocument: input.challengeDocument },
  );
  return {
    purchaseId: input.purchaseId,
    endpointKey: input.endpointKey,
    attemptedAt: input.attemptedAt,
    status: input.status,
    httpStatus: input.httpStatusPaid,
    contentType: metaString(meta, "contentType"),
    bodyHead: metaString(meta, "bodyHead") ?? "",
    bodyBytes: metaNumber(meta, "bodyBytes"),
    resourceUrl: input.resourceUrl ?? null,
    challengeDocument: sellerDocumentFromChallenge402(input.challengeDocument),
    requestQuery: requestQueryOf(meta),
    requestQuerySha256: metaString(meta, "requestQuerySha256"),
    requestBody: requestBodyOf(meta),
    requestBodySha256: metaString(meta, "requestBodySha256"),
    catalogDeclaredSchema: input.catalogDeclaredSchema,
    l2Reading,
    bodyIncomplete: bodyIncompleteOf(meta),
  };
}