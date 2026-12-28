// ============================================================
// 誤りの答えの共通の形: error（決まった語）・message（何が違うか、正しい形、例）・documentation。
// 入口: errorBody、RATE_LIMITED_MESSAGE、RECORDS_UNREADABLE_MESSAGE、ENDPOINT_ID_MESSAGE、PURCHASE_ID_MESSAGE。
// error の語は呼び手がリテラルで書く（tests/openapi-error-enum.test.ts が `error: "…"` を拾って enum と照合する）。
// 呼び手から来た文字を message に写すときは、決まった字だけの物（echoName）か、読み取って正規の形にした物だけにする。
// 全部の route がこの形かは tests/rest-error-shape.test.ts が見る。
// ============================================================
import { API_DOCS_URL } from "./method-not-allowed";

export function errorBody<T extends { error: string; message: string; documentation?: string }>(
  body: T,
): T & { documentation: string } {
  return { ...body, documentation: body.documentation ?? API_DOCS_URL };
}

export const RATE_LIMITED_MESSAGE =
  "Too many requests from this IP address. Wait for the seconds in the Retry-After header, then send the same request.";

export const RECORDS_UNREADABLE_MESSAGE =
  "vet402 could not read its records. This says nothing about the seller. Send the same request again in 30 seconds.";

export const ENDPOINT_ID_MESSAGE =
  "id must be an observatory_id (uuid) or an endpoint_id (64 lowercase hex characters). GET https://vet402.com/api/v1/resolve?q=https%3A%2F%2Fapi.exa.ai%2Fsearch returns both for that URL.";

export const PURCHASE_ID_MESSAGE =
  "purchase_id must be the uuid from GET /api/v1/receipts?url=<https URL>, or the <network>:<transaction> form that GET /api/v1/check returns. Example: eip155:8453:0x followed by 64 hex characters.";
