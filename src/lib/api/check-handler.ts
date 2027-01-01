// ============================================================
// GET /api/v1/check — MCP check_x402_seller と同じ答えを鍵なし REST で返す（2026-11-08）。
// ============================================================
import { doubleEncodedUrlCheck } from "@/lib/api/check-double-encoded-url";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { correctCall, looksLikeHttpsUrl, type QueryRoute } from "@/lib/api/query-fault";
import { DECISION_EXAMPLE_URL } from "@/lib/front-door/entry";
import { checkParamHint } from "@/lib/front-door/param-hint";
import { withNoindex } from "@/lib/api/public-read-robots";
import { httpsUrlValidationError } from "@/lib/mcp/schemas";
import { ALREADY_PAID_LINE } from "@/lib/answer-summary/already-paid";
import { beforePaySummary } from "@/lib/answer-summary/before-pay";
import { withNetworkUnmatchedNext } from "@/lib/answer-summary/network-unmatched";
import { otherMethodVerdicts, withOtherMethods } from "@/lib/answer-summary/other-methods";
import { withReadableTerms } from "@/lib/answer-summary/check-terms";
import { notCheckedSummary } from "@/lib/answer-summary/not-checked";
import { ABSOLUTE_URL_ERROR, ERROR_TEXT } from "@/lib/mcp/text";
import { completeHttpsUrl } from "@/lib/ids/url-text";
import { withoutOthers, withPaidShape, withShortNotes } from "@/lib/api/check-answer-notes";
import { getCheckSellerCached } from "@/lib/api/check-seller-cache";
import { CheckEndpointMismatchError, type CheckSellerDeps } from "@/lib/mcp/tools";
import { UUID_RE } from "@/lib/validation/uuid";
import { attachProtectTermsToCheck, protectCheckAttachInputOf } from "@/lib/protect-terms/attach";
import { attachVerdictReceipt, checkCanonicalInput, receiptVerdictOf } from "@/lib/receipts/verdict-receipt";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { signedJson } from "@/lib/signing/response-signature";
import { BILLING_PLANS } from "@/lib/billing/plans";

/**
 * 2026-12-04（グラント戦略の依頼）: 鍵なしの GET /api/v1/check の 200 だけに、無料の鍵への道を 1 か所足す。
 * 署名の前に本文へ入れる（後から足すと vet402-signature が合わなくなる）。既存のキーは変えない。
 */
export const CHECK_API_KEY_HINT = {
  get: "https://vet402.com/signup",
  adds: `This seller check needs no key. A free key adds payee and wallet scores (${BILLING_PLANS.free.monthlyLimit.toLocaleString("en-US")} lookups a month), a watchlist and webhooks.`,
} as const;

/**
 * 2026-12-08 監査 r2 B: /check は鍵の要らない読みなので、照合して拒んだ Bearer 鍵でも答えは返す（401 にしない理由は
 * keyless-check-route.ts）。ただし黙らない。200 の本文に、鍵が使われなかったことと次の一手を 1 か所足す。
 * 鍵なしのヒント（CHECK_API_KEY_HINT）と同じ `api_key` 欄に入れ、`status` で見分ける。署名の前に入れる。
 */
export const CHECK_INVALID_KEY_NOTICE = {
  status: "invalid",
  used: false,
  message:
    "The Bearer key sent with this request is not a valid vet402 key, so it was ignored. This seller check needs no key and the answer is the same without one. Keyed routes such as GET /api/v1/decision answer 401 invalid_api_key for this key.",
  manage: "https://vet402.com/dashboard/keys",
  get: "https://vet402.com/signup",
} as const;

export type CheckHandlerOptions = {
  keyHint?: boolean;
  /** Resolves true when the request carried a Bearer key the server checked and refused. Awaited before signing. */
  invalidKey?: Promise<boolean>;
  /**
   * 2026-12-10 再監査 N4: 鍵なしの読みの道 GET /api/v1/check（keyless-check-route.ts の rest:check）だけが `endpoint`（出品の id・uuid）
   * を受ける。記録ページのカードがブラウザから読み直すとき、同じ URL の別の出品の判定を描かないため。/check は鍵の有無で答えも枠も
   * 変わらない読みなので、Authorization 付きの /check も同じく受ける。decision?url=・presign・有料の check は受けない
   * （今までどおり未知のクエリとして 400）。
   */
  allowEndpointPin?: boolean;
  /**
   * 無料の check と decision?url= の印。答えの先頭に summary と already_paid を足すのも、この口だけ。
   * api.exa.ai/search を https://api.exa.ai/search として読む（無料の check と decision?url= だけ）。
   * 有料の check は渡さない。払う前に見える 400 と 402 の結び付きを変えないため。
   */
  completeUrl?: boolean;
};

const ALLOWED_QUERY = ["url", "method", "network"] as const;
const ENDPOINT_QUERY = "endpoint";
const CHECK_DOCS = "https://vet402.com/docs/api#endpoints";
const CHECK_LICENSE = "CC-BY-4.0";
const CHECK_LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/";
const CACHE_OK = "public, s-maxage=60, stale-while-revalidate=300";
const CACHE_ERR = "no-store";


/**
 * check と decision?url= は上限を読まない（読むのは resources/{resource_id}/decision）。
 * そこへの URL は、値段と resource_id が要るので組んで渡さず、呼ぶ順番を文で言う。
 */
export const CHECK_LIMIT_NOTE =
  "It does not apply a spending limit, so compare the price in the 402 with your limit before you pay. " +
  "To have vet402 compare them, take resource_id from GET /api/v1/resolve?q=<percent-encoded url>&method=<method>, then call " +
  "GET /api/v1/resources/<resource_id>/decision?role=payer&amount_usd=<price in the 402>&max_per_tx_usd=<your limit>. " +
  "If resolve returns no resource_id, vet402 has no listing for that URL and cannot compare them.";

const ENDPOINT_IS_AN_ID =
  "endpoint is the id of one vet402 listing, the uuid in its record_url (https://vet402.com/observatory/e/<id>). Put the seller URL in url.";

const METHOD_RE = /^[A-Za-z]{1,10}$/;

function json(
  request: Request,
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string>,
): Response {
  const h = withNoindex({
    ...headers,
    "Cache-Control": status === 200 ? CACHE_OK : CACHE_ERR,
  });
  return signedJson(request, body, { status, headers: h });
}

function successHeaders(retrievedAt: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...extra,
    "Cache-Control": CACHE_OK,
    "x-vet402-retrieved-at": retrievedAt,
    "x-vet402-license": CHECK_LICENSE,
    Link: [`<${CHECK_LICENSE_URL}>; rel="license"`, `<https://vet402.com/docs/mcp>; rel="describedby"`].join(", "),
  };
}

export async function handleCheck(request: Request, deps: CheckSellerDeps, options: CheckHandlerOptions = {}): Promise<Response> {
  const t0 = performance.now();
  const url = new URL(request.url);
  const baseHeaders: Record<string, string> = {};

  // 名前の間違い（endpoint= や link= だけを送った）には、正しい名前を足して返す。無料の check と decision だけ。
  const hint = options.completeUrl ? checkParamHint(url.searchParams, url.pathname.endsWith("/decision") ? DECISION_EXAMPLE_URL : undefined) : null;
  const allowedQuery: string[] = options.allowEndpointPin ? [...ALLOWED_QUERY, ENDPOINT_QUERY] : [...ALLOWED_QUERY];
  const { parseListingNetworkQuery } = await import("@/lib/answer/network-query");
  // 答えの説明を足すのは無料の口だけ（completeUrl は無料の check と decision?url= だけが渡す）。
  const route: QueryRoute | undefined = options.completeUrl
    ? {
        path: options.allowEndpointPin ? "/api/v1/check" : "/api/v1/decision",
        limitNote: CHECK_LIMIT_NOTE,
        form: `Send ${options.allowEndpointPin ? "/api/v1/check" : "/api/v1/decision"}?url=<percent-encoded url>, plus method and network when you know them.`,
        accepts: (q) =>
          httpsUrlValidationError(q.get("url") ?? "") === null &&
          (!q.has("method") || METHOD_RE.test(q.get("method")!)) &&
          parseListingNetworkQuery(q.get("network")).ok &&
          (!q.has(ENDPOINT_QUERY) || UUID_RE.test(q.get(ENDPOINT_QUERY)!)),
      }
    : undefined;
  const refused = (status: number, body: Record<string, unknown>): Response =>
    json(request, status, route ? { summary: notCheckedSummary(status === 503 ? "unavailable" : "bad_request"), ...body } : body, baseHeaders);
  const badQuery = rejectUnknownQuery(url.searchParams, allowedQuery, baseHeaders, route);
  if (badQuery) {
    const body = await badQuery.json();
    return refused(400, { ...body, ...hint, documentation: CHECK_DOCS });
  }

  const urlSent = url.searchParams.get("url");
  const endpointRaw = options.allowEndpointPin ? url.searchParams.get(ENDPOINT_QUERY) : null;
  // endpoint に売り手の URL を入れた呼び出し。error の語はそのまま、文と正しい呼び出しだけ変える。
  const endpointUrl = endpointRaw !== null && looksLikeHttpsUrl(endpointRaw) ? endpointRaw : null;
  const endpointFix = (): { message: string; call?: string } => {
    const fixed = new URLSearchParams(url.searchParams);
    fixed.delete(ENDPOINT_QUERY);
    if (!urlSent) fixed.set("url", endpointUrl!);
    // url と endpoint が別の URL なら、どちらの売り手か決められないので call を出さない。
    const agree = !urlSent || completeHttpsUrl(urlSent) === completeHttpsUrl(endpointUrl!.trim());
    const call = route && agree ? correctCall(fixed, allowedQuery, route) : null;
    return { message: ENDPOINT_IS_AN_ID, ...(call ? { call } : {}) };
  };
  const methodRaw = url.searchParams.get("method");
  const urlRaw = urlSent && options.completeUrl ? completeHttpsUrl(urlSent) : urlSent;
  const urlFault = urlRaw ? httpsUrlValidationError(urlRaw) : ABSOLUTE_URL_ERROR;
  const urlErr = urlFault === ABSOLUTE_URL_ERROR && options.completeUrl ? ERROR_TEXT.invalid_url : urlFault;
  if (!urlRaw || urlErr) {
    const twice =
      urlSent && options.completeUrl
        ? doubleEncodedUrlCheck(urlSent, methodRaw && METHOD_RE.test(methodRaw) ? methodRaw : null)
        : null;
    if (twice) {
      return refused(400, {
        error: "invalid_url",
        message: "url is encoded twice",
        corrected_check_url: twice.checkUrl,
        summary: {
          answer: "url is encoded twice",
          do: "do_not_pay",
          next: `Send the url parameter once encoded, or open ${twice.checkUrl}.`,
          record: { last_price: null, last_paid_to: null, last_delivered_at: null, tests: "vet402 did not read its purchases for this answer" },
        },
        ...hint,
        documentation: CHECK_DOCS,
      });
    }
    return refused(
      400,
      {
        error: "invalid_url",
        message: urlErr,
        ...(!urlSent && endpointUrl !== null ? endpointFix() : {}),
        ...hint,
        documentation: CHECK_DOCS,
      },
    );
  }
  if (methodRaw !== null && !METHOD_RE.test(methodRaw)) {
    return refused(
      400,
      {
        error: "invalid_method",
        expected: "method",
        message: "method must be an HTTP method name such as GET or POST.",
        documentation: CHECK_DOCS,
      },
    );
  }

  const networkRaw = url.searchParams.get("network");
  const networkParsed = parseListingNetworkQuery(networkRaw);
  if (!networkParsed.ok) {
    return refused(
      400,
      {
        error: "invalid_network",
        expected: "network",
        message: "network must be a CAIP-2 id or a published slug such as base or solana.",
        documentation: CHECK_DOCS,
      },
    );
  }

  if (endpointRaw !== null && !UUID_RE.test(endpointRaw)) {
    return refused(
      400,
      {
        error: "invalid_endpoint",
        expected: ENDPOINT_QUERY,
        message: "endpoint must be the id of one vet402 listing, the uuid in its record_url (https://vet402.com/observatory/e/<id>).",
        ...(endpointUrl !== null ? endpointFix() : {}),
        documentation: CHECK_DOCS,
      },
    );
  }
  const endpoint = endpointRaw === null ? null : endpointRaw.toLowerCase();

  try {
    const method = methodRaw ? methodRaw.toUpperCase() : null;
    const out = await getCheckSellerCached(deps, {
      url: urlRaw,
      method: method ?? undefined,
      ...(endpoint ? { observatoryId: endpoint } : {}),
      ...(networkParsed.pickOpts.network ? { network: networkParsed.pickOpts.network } : {}),
    });
    const verdict = receiptVerdictOf(out.recommendation);
    const withReceipt = await attachVerdictReceipt(
      out,
      verdict ? { canonicalInput: checkCanonicalInput(urlRaw, method, endpoint), verdict, asOf: out.as_of } : null,
    );
    const invalidKey = options.invalidKey ? await options.invalidKey.catch(() => false) : false;
    // 要約は MCP check_x402_seller と同じ関数。402 の受取先・資産・額はこの口に来ないので、渡せるのは網だけ。
    // 有料の check は通らない（route は無料の check と decision?url= だけ）。
    const otherMethods = route
      ? await otherMethodVerdicts(out, deps, { url: urlRaw, method, network: networkParsed.pickOpts.network }, (input) => getCheckSellerCached({ ...deps, captureUsageNetwork: undefined }, input))
      : [];
    const lead = route
      ? { summary: beforePaySummary(out, { otherMethods, sent: { network: networkRaw?.trim() || undefined }, mouth: "rest", asked: { url: urlRaw, method: out.method ?? method, listed: out.canonical_url } }), already_paid: ALREADY_PAID_LINE }
      : {};
    const answer = route ? { ...lead, ...withNetworkUnmatchedNext(withOtherMethods(withShortNotes(withReadableTerms(withoutOthers(withReceipt), urlRaw)), otherMethods), networkRaw?.trim()) } : withPaidShape(withReceipt);
    let body = invalidKey
      ? { ...answer, api_key: CHECK_INVALID_KEY_NOTICE }
      : options.keyHint
        ? { ...answer, api_key: CHECK_API_KEY_HINT }
        : answer;
    if (route) {
      body = await attachProtectTermsToCheck(
        body,
        protectCheckAttachInputOf(withReceipt, networkParsed.pickOpts.network),
      );
    }
    const retrievedAt = out.as_of;
    const res = signedJson(request, body, {
      headers: withNoindex(successHeaders(retrievedAt, baseHeaders)),
    });
    res.headers.set("Server-Timing", `check;dur=${(performance.now() - t0).toFixed(1)}`);
    return res;
  } catch (error) {
    if (error instanceof CheckEndpointMismatchError) {
      return refused(
        400,
        {
          error: "endpoint_mismatch",
          expected: ENDPOINT_QUERY,
          message:
            "endpoint is not the id of a vet402 listing for this url and method. vet402 does not fall back to another listing of the url. Drop endpoint to check the url.",
          documentation: CHECK_DOCS,
        },
      );
    }
    logServerErrorSafe("check", error);
    const res = refused(503, { error: "temporarily_unavailable" });
    res.headers.set("Server-Timing", `check;dur=${(performance.now() - t0).toFixed(1)}`);
    return res;
  }
}
