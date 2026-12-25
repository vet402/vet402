// ============================================================
// 売り手が頼んだ測り直しの購入で、vet402 が実際に送った有料の要求の記録（2026-12-09）。
//
// 約束（2026-12-08 x402 Slack）: 売り手が頼んだ測り直しでは、その購入で vet402 が送ったクエリ込みの URL と、
// 支払い以外のリクエストヘッダーを記録し、その売り手に渡せるようにする。
//
// 記録する行: candidate.sellerRequest があり、売り手の申し込み（省略または "seller"）だけ。
// "vet402" と "exchange" は記録しない。
//   送った User-Agent の種類が "vet402" の行だけ。盲検（blind）と標本のブラウザ風 UA（browser_like）の行は記録しない
//   （売り手に渡せば盲検の要求の見分けに使える。request-as-sent.ts の断る行と同じ考え方）。
// 置場: x402_l1_purchases.raw_response_meta.sellerRequestAsSent（既存の jsonb・DDL なし）。
// 中身: method・送った URL（fetch に渡した文字列そのまま）・vet402 が付けたヘッダー（送った順・名前は送った綴り）・
//   外したヘッダーの名前だけ。支払い・認可の値は入れない。
//
// **公開面に出さない。** export・bundle・API・頁はこのキーを読まない（tests/seller-request-as-sent.test.ts が固定）。
// 売り手へ渡す形に出すのは scripts/seller-request-as-sent.ts だけ（送信はしない）。
// ============================================================

/** raw_response_meta のキー名。 */
export const SELLER_REQUEST_AS_SENT_KEY = "sellerRequestAsSent" as const;
export const SELLER_REQUEST_AS_SENT_VERSION = 1 as const;

/** 記録に入れる長さの上限（行を太らせない・売り手の 1 つの要求で足りる長さ）。 */
export const AS_SENT_URL_MAX = 8_192;
export const AS_SENT_HEADER_VALUE_MAX = 2_048;
export const AS_SENT_HEADERS_MAX = 32;

/**
 * 名前だけで外すヘッダー（大文字小文字は問わない）。x402 v1/v2 の支払い（X-PAYMENT / PAYMENT-SIGNATURE）、
 * MPP の認可（Authorization: Payment）、それらの応答側・別名、一般の認可・秘密の載るヘッダー。
 */
const PAYMENT_OR_SECRET_HEADER_NAMES = new Set([
  "x-payment",
  "payment-signature",
  "payment",
  "payment-authorization",
  "x-payment-signature",
  "x-payment-authorization",
  "payment-response",
  "x-payment-response",
  "payment-required",
  "payment-receipt",
  "authorization",
  "proxy-authorization",
  "cookie",
  "cookie2",
  "x-api-key",
  "api-key",
]);

/** 名前の一部で外す（別名・売り手が challenge で名指した名前の取りこぼしを防ぐ）。 */
const PAYMENT_OR_SECRET_NAME_PARTS = /payment|authoriz|signature|credential|secret|token|api[-_]?key|cookie|session|private/i;

/** 名前に payment を含むが値は支払いでない、残すヘッダー（MPP の壁に challenge を出させる Accept-Payment: tempo/charge）。 */
const NON_SECRET_PAYMENT_NAMES = new Set(["accept-payment"]);

export function isPaymentOrSecretHeaderName(name: string, paymentHeaderName?: string | null): boolean {
  const n = name.trim().toLowerCase();
  if (paymentHeaderName && n === paymentHeaderName.trim().toLowerCase()) return true;
  if (PAYMENT_OR_SECRET_HEADER_NAMES.has(n)) return true;
  if (NON_SECRET_PAYMENT_NAMES.has(n)) return false;
  return PAYMENT_OR_SECRET_NAME_PARTS.test(n);
}

export type SellerRequestAsSentHeader = { name: string; value: string };

export type SellerRequestAsSentRecord = {
  v: typeof SELLER_REQUEST_AS_SENT_VERSION;
  method: string;
  url: string;
  /** vet402 が fetch に渡したヘッダー（支払い・認可を除く）。送った順。 */
  headers: SellerRequestAsSentHeader[];
  /** 外したヘッダーの名前（小文字）。値は持たない。 */
  omittedHeaderNames: string[];
  /** 長さの上限で切った印（無ければ鍵ごと無い）。 */
  truncated?: true;
};

export type SellerRequestAsSentInput = {
  /** candidate.sellerRequest（無ければ記録しない）。 */
  sellerRequest: { requestedBy?: "seller" | "vet402" | "exchange" } | null | undefined;
  /** 送った User-Agent の種類（request-user-agent-kind.ts）。"vet402" 以外は記録しない。 */
  userAgentKind: string;
  method: string;
  /** fetch に渡した URL の文字列そのまま。 */
  url: string;
  /** fetch に渡したヘッダー（object の挿入順）。 */
  headers: Record<string, string>;
  /** 支払いを載せたヘッダーの名前（encodePaymentHeader / MPP の headerName）。 */
  paymentHeaderName: string | null;
  /** 支払いを載せたヘッダーの値（記録に紛れ込んでいないかの照合だけに使う。保存しない）。 */
  paymentHeaderValue: string | null;
};

/** 売り手が頼んだ測り直しの行か（requestedBy の省略は売り手の申し込み・seller-retest-requests.ts）。 */
export function isSellerAskedRequest(sellerRequest: SellerRequestAsSentInput["sellerRequest"]): boolean {
  return (
    sellerRequest != null &&
    sellerRequest.requestedBy !== "vet402" &&
    sellerRequest.requestedBy !== "exchange"
  );
}

/**
 * raw_response_meta に足す断片を返す。記録しない行は空の object（キーごと無い）。
 * 支払いの値が URL か残すヘッダーの値に含まれていたら、その値を残さない（名前で外し損ねた別名も落とす）。
 */
export function sellerRequestAsSentMeta(input: SellerRequestAsSentInput): { sellerRequestAsSent?: SellerRequestAsSentRecord } {
  if (!isSellerAskedRequest(input.sellerRequest)) return {};
  if (input.userAgentKind !== "vet402") return {};
  const payVal = input.paymentHeaderValue && input.paymentHeaderValue.length >= 8 ? input.paymentHeaderValue : null;
  const containsPayment = (v: string) => payVal !== null && v.includes(payVal);
  let truncated = false;
  const headers: SellerRequestAsSentHeader[] = [];
  const omitted: string[] = [];
  for (const [name, rawValue] of Object.entries(input.headers)) {
    const value = String(rawValue);
    if (isPaymentOrSecretHeaderName(name, input.paymentHeaderName) || containsPayment(value)) {
      const lower = name.toLowerCase();
      if (!omitted.includes(lower)) omitted.push(lower);
      continue;
    }
    if (headers.length >= AS_SENT_HEADERS_MAX) {
      truncated = true;
      continue;
    }
    if (value.length > AS_SENT_HEADER_VALUE_MAX) truncated = true;
    headers.push({ name, value: value.slice(0, AS_SENT_HEADER_VALUE_MAX) });
  }
  // URL に支払いの値が載ることは無いが、載っていたら URL ごと残さない（記録が無い方が漏れるより良い）。
  if (containsPayment(input.url)) return {};
  if (input.url.length > AS_SENT_URL_MAX) truncated = true;
  const record: SellerRequestAsSentRecord = {
    v: SELLER_REQUEST_AS_SENT_VERSION,
    method: input.method.toUpperCase(),
    url: input.url.slice(0, AS_SENT_URL_MAX),
    headers,
    omittedHeaderNames: omitted,
    ...(truncated ? { truncated: true as const } : {}),
  };
  return { sellerRequestAsSent: record };
}

/** 行の記録を読む。形が違えば null。 */
export function sellerRequestAsSentOf(value: unknown): SellerRequestAsSentRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.v !== SELLER_REQUEST_AS_SENT_VERSION || typeof v.method !== "string" || typeof v.url !== "string") return null;
  if (!Array.isArray(v.headers) || !Array.isArray(v.omittedHeaderNames)) return null;
  const headers: SellerRequestAsSentHeader[] = [];
  for (const h of v.headers) {
    if (typeof h !== "object" || h === null) return null;
    const { name, value: hv } = h as Record<string, unknown>;
    if (typeof name !== "string" || typeof hv !== "string") return null;
    // 読む側でも二重に外す（古い版や手で書いた行が紛れても出さない）。
    if (isPaymentOrSecretHeaderName(name)) continue;
    headers.push({ name, value: hv });
  }
  return {
    v: SELLER_REQUEST_AS_SENT_VERSION,
    method: v.method,
    url: v.url,
    headers,
    omittedHeaderNames: v.omittedHeaderNames.filter((n): n is string => typeof n === "string"),
    ...(v.truncated === true ? { truncated: true as const } : {}),
  };
}

// ------------------------------------------------------------ 売り手へ渡す形（scripts/seller-request-as-sent.ts）

export type SellerRequestAsSentReportRow = {
  purchaseId: string;
  attemptedAt: Date;
  status: string;
  network: string | null;
  txHash: string | null;
  blind: boolean;
  sellerRequestId: string | null;
  userAgentKind: string | null;
  record: unknown;
};

export type SellerRequestAsSentListing = {
  /** 依頼表の行（無ければ null）。 */
  request: { id: string; sellerDomain: string; url: string; method: string; body?: string; network: string; payTo: string; amountUnits?: string; requestedBy?: "seller" | "vet402" | "exchange" } | null;
  /** 依頼の URL のプレースホルダを置き換えた URL（依頼が無ければ x402_endpoints.resource_url）。 */
  listedUrl: string;
  listedMethod: string | null;
};

export type SellerRequestAsSentReport =
  | { ok: true; text: string }
  | { ok: false; reason: string; detail: string };

function queryPairs(u: URL): [string, string][] {
  return [...u.searchParams.entries()];
}

/** クエリの対を名前ごとに並べる（掲載の値・送った値・同じか）。 */
export function sideBySideQuery(listedUrl: string, sentUrl: string): { name: string; listed: string | null; sent: string | null; same: boolean }[] {
  let listed: URL | null = null;
  let sent: URL | null = null;
  try {
    listed = new URL(listedUrl);
  } catch {
    listed = null;
  }
  try {
    sent = new URL(sentUrl);
  } catch {
    sent = null;
  }
  const lp = listed ? queryPairs(listed) : [];
  const sp = sent ? queryPairs(sent) : [];
  const names: string[] = [];
  for (const [k] of [...lp, ...sp]) if (!names.includes(k)) names.push(k);
  return names.map((name) => {
    const l = lp.filter(([k]) => k === name).map(([, v]) => v);
    const s = sp.filter(([k]) => k === name).map(([, v]) => v);
    const lv = l.length ? l.join(", ") : null;
    const sv = s.length ? s.join(", ") : null;
    return { name, listed: lv, sent: sv, same: lv === sv };
  });
}

/**
 * 売り手へそのまま貼れる英語の文（主語は vet402）。送信はしない。
 * 断る行: 記録が無い・盲検・売り手の申し込みでない。
 */
export function formatSellerRequestAsSent(
  row: SellerRequestAsSentReportRow,
  listing: SellerRequestAsSentListing,
  clientHeaders: (url: URL, body: string | null) => { name: string; value: string }[],
): SellerRequestAsSentReport {
  if (row.blind) return { ok: false, reason: "blind_purchase", detail: "This row is a blind purchase. Its request is not handed to the seller." };
  if (listing.request != null && !isSellerAskedRequest(listing.request)) {
    const by = listing.request.requestedBy ?? "seller";
    const kind = by === "vet402" ? "vet402's own" : "an exchange offer";
    return {
      ok: false,
      reason: "not_seller_asked",
      detail: `The request list marks this re-measure as ${kind} (requestedBy: ${by}), not one a seller asked for.`,
    };
  }
  const rec = sellerRequestAsSentOf(row.record);
  if (!rec) {
    const why =
      row.sellerRequestId === null
        ? "the row is not linked to a seller re-measure request"
        : row.userAgentKind !== null && row.userAgentKind !== "vet402"
          ? `the paid request was sent with the ${row.userAgentKind} User-Agent, which is not recorded`
          : "the row has no record of the paid request (rows before 2026-12-09, or no paid request was sent)";
    return { ok: false, reason: "not_recorded", detail: `No request record: ${why}.` };
  }
  let sentUrl: URL | null = null;
  try {
    sentUrl = new URL(rec.url);
  } catch {
    sentUrl = null;
  }
  const lines: string[] = [];
  lines.push(`Paid request vet402 sent for the re-measure you asked for`);
  lines.push(``);
  lines.push(`Purchase id:  ${row.purchaseId}`);
  lines.push(`Attempted at: ${row.attemptedAt.toISOString()} (UTC)`);
  lines.push(`Network:      ${row.network ?? "(none)"}`);
  lines.push(`Transaction:  ${row.txHash ?? "(none recorded)"}`);
  lines.push(`Row status:   ${row.status}`);
  if (row.sellerRequestId) lines.push(`Request id:   ${row.sellerRequestId}`);
  lines.push(``);
  lines.push(`Request line`);
  lines.push(`  ${rec.method} ${rec.url}`);
  lines.push(``);
  lines.push(`Headers vet402 set on the paid request (the payment header is left out)`);
  for (const h of rec.headers) lines.push(`  ${h.name}: ${h.value}`);
  if (rec.omittedHeaderNames.length > 0) {
    lines.push(`  Left out: ${rec.omittedHeaderNames.join(", ")} (it carried the signed payment; its value is not recorded)`);
  }
  if (sentUrl) {
    const sentBody = listing.request?.body ?? null;
    const extra = clientHeaders(sentUrl, rec.method === "POST" ? sentBody : null).filter(
      (c) => !rec.headers.some((h) => h.name.toLowerCase() === c.name),
    );
    if (extra.length > 0) {
      lines.push(``);
      lines.push(`Headers the HTTP client (Node.js fetch) adds by its own rules, not recorded per request`);
      for (const c of extra) lines.push(`  ${c.name}: ${c.value}`);
      lines.push(`  Over HTTP/2 the host goes as :authority and connection is not sent.`);
    }
  }
  lines.push(``);
  lines.push(`Next to the listing`);
  lines.push(`  Listed:  ${(listing.listedMethod ?? listing.request?.method ?? "?").toUpperCase()} ${listing.listedUrl}`);
  lines.push(`  Sent:    ${rec.method} ${rec.url}`);
  let sameOriginPath: boolean | null = null;
  try {
    const l = new URL(listing.listedUrl);
    sameOriginPath = sentUrl !== null && l.origin === sentUrl.origin && l.pathname === sentUrl.pathname;
  } catch {
    sameOriginPath = null;
  }
  lines.push(`  Origin and path: ${sameOriginPath === null ? "could not compare" : sameOriginPath ? "same" : "different"}`);
  const q = sideBySideQuery(listing.listedUrl, rec.url);
  if (q.length === 0) {
    lines.push(`  Query: none on either side`);
  } else {
    lines.push(`  Query parameters (name | listed | sent | same):`);
    for (const p of q) lines.push(`    ${p.name} | ${p.listed ?? "(absent)"} | ${p.sent ?? "(absent)"} | ${p.same ? "yes" : "no"}`);
  }
  if (listing.request) {
    lines.push(`  Request list: network ${listing.request.network}, payTo ${listing.request.payTo}, amount ${listing.request.amountUnits ?? "5000"} (6-decimal units)`);
    if (rec.method === "POST" && listing.request.body !== undefined) lines.push(`  Body sent (from the request list): ${listing.request.body}`);
  }
  if (rec.truncated) lines.push(``, `Note: a value was longer than the record keeps and was cut.`);
  lines.push(``);
  lines.push(`This covers the first request only. If the seller redirected, the request to the redirect target is not included.`);
  return { ok: true, text: lines.join("\n") };
}
