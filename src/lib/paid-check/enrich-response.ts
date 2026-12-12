// ============================================================
// PAID_CHECK_HISTORY_READ_TIMEOUT_MS、PaidCheckEnrichDeps、enrichPaidCheckResponse を export する。
// 入口: PAID_CHECK_HISTORY_READ_TIMEOUT_MS、PaidCheckEnrichDeps、enrichPaidCheckResponse。
// ============================================================
import { NextResponse, type NextRequest } from "next/server";
import { sellerHostOfCanonicalUrl } from "@/lib/decision/seller-refunds";
import { readPaidCheckSellerVerdictHistory } from "@/lib/paid-check/seller-verdict-history";
import { signedJson } from "@/lib/signing/response-signature";

/** History reads must not outlive a settled paid answer. Past this, the original 200 is returned. */
export const PAID_CHECK_HISTORY_READ_TIMEOUT_MS = 1500;

export type PaidCheckEnrichDeps = {
  readHistory?: typeof readPaidCheckSellerVerdictHistory;
  now?: () => Date;
  historyReadTimeoutMs?: number;
};

function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("paid_check_history_timeout")), ms);
  });
  // If the deadline wins, a later rejection from the read must not become an unhandled rejection.
  work.then(
    () => {},
    () => {},
  );
  return Promise.race([work, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** Re-signs the body that will be sent. With no key, signedJson leaves the signature off. */
function withHistoryBody(response: NextResponse, request: NextRequest, body: unknown): NextResponse {
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("vet402-signature");
  return signedJson(request, body, { status: response.status, headers });
}

/** Adds seller verdict history to a settled paid /check 200. Does not touch payment headers or the check fields. */
export async function enrichPaidCheckResponse(
  response: NextResponse,
  request: NextRequest,
  deps: PaidCheckEnrichDeps = {},
): Promise<NextResponse> {
  if (response.status !== 200) return response;
  const ct = response.headers.get("content-type") ?? "";
  if (!ct.includes("application/json")) return response;

  let body: unknown;
  try {
    body = await response.clone().json();
  } catch {
    return response;
  }
  if (typeof body !== "object" || body === null) return response;
  if ((body as { not_in_catalog?: unknown }).not_in_catalog === true) return response;

  const urlParam = request.nextUrl.searchParams.get("url");
  const host =
    (typeof (body as { canonical_url?: unknown }).canonical_url === "string"
      ? sellerHostOfCanonicalUrl((body as { canonical_url: string }).canonical_url)
      : null) ??
    (urlParam
      ? (() => {
          try {
            return sellerHostOfCanonicalUrl(urlParam);
          } catch {
            return null;
          }
        })()
      : null);
  if (!host) return response;

  const readHistory = deps.readHistory ?? readPaidCheckSellerVerdictHistory;
  let history: Awaited<ReturnType<typeof readHistory>>;
  try {
    history = await withDeadline(
      readHistory(host, (deps.now ?? (() => new Date()))()),
      deps.historyReadTimeoutMs ?? PAID_CHECK_HISTORY_READ_TIMEOUT_MS,
    );
  } catch {
    return response;
  }

  return withHistoryBody(response, request, { ...body, history });
}
