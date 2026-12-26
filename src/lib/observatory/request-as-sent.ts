// ============================================================
// 売り手に頼まれた測り直しで「vet402 が送った有料の要求」を組み立て直す（2026-12-08）。
//
// なぜ在るか。x402 の Slack で holistis に「売り手から頼まれた測り直しでは、vet402 が送ったクエリ全体と、
// 支払い以外のヘッダーの名前と値を記録し、その売り手に送る」と約束した。行はクエリと本文を **hash だけ**
// 残している（request-query.ts / request-body.ts）。値は、その購入で受け取った 402（購入ごとの 402 の証拠の列・
// purchase-evidence.ts）と、ランナーと同じ規則（declared-input-rules.ts の純粋関数）から組み立て直し、
// 記録の sha256 と一致したときだけ出す。決済の経路（l1-runner の購入・署名・cron）は読むだけで変えない。
//
// 落とし穴（2026-12-08 本番で実測）:
//   402 の証拠の列は jsonb で、jsonb はオブジェクトのキーの順番を保たない（短いキーから並べ直す）。
//   ランナーは受け取った 402 の **元の順番** で queryParams を足し、body を JSON.stringify した。だから
//   jsonb から読んだ文書をそのまま規則に通すと、キーが 2 つ以上ある宣言の約 4 割で hash が合わない
//   （直近 300 行: クエリ 101 一致 / 70 不一致、本文 78 / 54）。値は同じで順番だけが失われているので、
//   キーの並べ方を探して記録の sha256 と一致する並びを見つける。一致した並びが送った文字列そのもの
//   （sha256 が一致する別の文字列を偶然作ることはできない）。探す数には上限があり、超えたら verified: false。
//
// 出さないもの: 支払いヘッダーの値（名前と "[redacted]" だけ）・署名・財布の秘密・支払いペイロードの証拠の列。
// 断るもの:
//   - 盲検の行（blind_until / blind_salt がある）。User-Agent と財布を渡すと、盲検の財布が vet402 だと分かる。
//   - User-Agent を行から決められない行。Integrity 1.3 の発効（rules-version.ts）以降、ランナーは標本に当たった
//     購入の User-Agent を Base 以外のチェーンでもブラウザ風に変える（l1-runner の blindSampleHit）が、盲検の
//     財布は Base だけなので、その行は盲検の印を持たない。どちらの User-Agent で送ったかは行に残っていない。
//     2026-12-08 からの行は raw_response_meta.requestUserAgentKind を持つ（request-user-agent-kind.ts）。vet402 の行は
//     網と日付に依らず組み立て、blind・browser_like の行は断る（ブラウザ風の UA を売り手に渡さない）。キーの無い行は従来どおり。
//   - 有料の要求を出していない行（署名していない・presign の印のまま）。
//   - 本文の記録（requestBody）が無い行（2026-09-20 より前）。
//   - 売り手の申し込み（seller-retest-requests.ts の requestedBy が seller の依頼）に結び付かない行は、
//     呼び手が明示（any: true・スクリプトの --any）したときだけ組み立てる。
// ============================================================
import { createHash } from "node:crypto";
import { declaredRequestBodyFromDoc, declaredRequestUrlFromDoc, selectPaidRequestBody } from "./declared-input-rules";
import { requestUserAgentKindOf } from "./request-user-agent-kind";
import { resolveSellerRetestUrl, type SellerRetestRequest } from "./seller-retest-requests";

/** ランナーが有料の要求に自分で付けるヘッダーの値（l1-runner.ts の有料の fetch と同じ）。 */
export const PAID_REQUEST_ACCEPT = "application/json";
export const PAID_REQUEST_POST_CONTENT_TYPE = "application/json";

/** 支払いヘッダーの値の代わりに出す文字列。 */
export const REDACTED = "[redacted]";

/** キーの並べ方を探す数の既定の上限（1 行あたり・クエリと本文で別々）。 */
export const DEFAULT_MAX_KEY_ORDERS = 200_000;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SELLER_REQUEST_SELECTION = "seller_request";
const BASE_NETWORKS = new Set(["eip155:8453", "base"]);

export type RequestAsSentMeta = {
  requestQuery?: unknown;
  requestQuerySha256?: unknown;
  requestBody?: unknown;
  requestBodySha256?: unknown;
  selection?: unknown;
  sellerRequestId?: unknown;
  protocol?: unknown;
  /** 送った User-Agent の種類（2026-12-08 から・request-user-agent-kind.ts）。 */
  requestUserAgentKind?: unknown;
};

export type RequestAsSentRow = {
  id: string;
  attemptedAt: Date;
  status: string;
  network: string | null;
  /** 行の payer。依頼の URL のプレースホルダ（支払い元の住所）を埋め直すのに使う。 */
  payer: string | null;
  /** blind_until か blind_salt があれば true（値は読まない）。 */
  blind: boolean;
  /** auth_nonce が在るか、presign の印か（値は読まない）。 */
  authNonce: "none" | "presign" | "signed";
  meta: RequestAsSentMeta;
  /** 購入ごとの 402 の証拠の列（purchase-evidence.ts・jsonb から読んだ値）。 */
  challengeEvidence: unknown;
  /** 支払いペイロードの証拠の headerName だけ（値は読まない）。 */
  paymentHeaderName: string | null;
};

export type RequestAsSentEndpoint = {
  resourceUrl: string;
  method: string | null;
  source: string;
};

export type RequestAsSentOptions = {
  /** 売り手の申し込みに結び付かない行も組み立てる（明示の引数でだけ true にする）。 */
  any: boolean;
  sellerRequests: readonly SellerRetestRequest[];
  /** Integrity 1.3 の発効時刻（ミリ秒）。null は未発効。 */
  integrity13EffectiveMs: number | null;
  operatorExampleBody?: (resourceUrl: string) => string | null;
  paySkillsExampleBody?: (resourceUrl: string) => string | null;
  operatorSource?: string;
  paySkillsSource?: string;
  /** ランナーが User-Agent に使った固定値（blind-purchase.ts の VET402_L1_USER_AGENT）。 */
  vet402UserAgent: string;
  maxKeyOrders?: number;
};

export type HeaderPair = { name: string; value: string };

export type RequestAsSentCheck = { field: "method" | "query" | "body"; result: string; ok: boolean; keyOrdersTried?: number };

export type RequestAsSentRefusal = {
  purchaseId: string;
  refused: true;
  reason:
    | "blind_purchase"
    | "browser_like_user_agent"
    | "user_agent_not_recorded"
    | "no_paid_request"
    | "request_shape_not_recorded"
    | "not_linked_to_seller_request";
  detail: string;
};

export type RequestAsSentUnverified = {
  purchaseId: string;
  refused: false;
  verified: false;
  sellerRequestId: string | null;
  reasons: string[];
  checks: RequestAsSentCheck[];
};

export type RequestAsSentVerified = {
  purchaseId: string;
  refused: false;
  verified: true;
  sellerRequestId: string | null;
  attemptedAt: string;
  status: string;
  sellerHost: string;
  request: {
    method: string;
    url: string;
    path: string;
    /** 送った URL の全クエリ（掲載の URL に元からある対と、宣言から足した対の両方）。順番は送った順。 */
    query: [string, string][];
    /** ランナーが自分で付けた、支払い以外のヘッダー。 */
    headers: HeaderPair[];
    /** HTTP クライアント（undici の fetch）が自分で足すヘッダー。行ごとの記録ではなく、クライアントの規則から。 */
    clientHeaders: HeaderPair[];
    /** 支払いヘッダーは名前だけ。 */
    paymentHeader: { name: string; value: typeof REDACTED };
    body: string | null;
  };
  checks: RequestAsSentCheck[];
  notes: string[];
};

export type RequestAsSentResult = RequestAsSentRefusal | RequestAsSentUnverified | RequestAsSentVerified;

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function str(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

/** 配列の添字に見えるキー（JS のオブジェクトが先頭に昇順で並べるもの）。並べ方を探す対象から外す。 */
function isArrayIndexKey(k: string): boolean {
  return /^(?:0|[1-9][0-9]*)$/.test(k) && Number(k) < 2 ** 32 - 1;
}

// ------------------------------------------------------------ キーの並べ方の探索

function* permutations(items: readonly string[]): Generator<string[]> {
  // 辞書順の次の並び（入力の順番を基準にした添字で回す）。
  const n = items.length;
  const idx = Array.from({ length: n }, (_, i) => i);
  yield idx.map((i) => items[i]!);
  while (true) {
    let i = n - 2;
    while (i >= 0 && idx[i]! >= idx[i + 1]!) i--;
    if (i < 0) return;
    let j = n - 1;
    while (idx[j]! <= idx[i]!) j--;
    [idx[i], idx[j]] = [idx[j]!, idx[i]!];
    for (let a = i + 1, b = n - 1; a < b; a++, b--) [idx[a], idx[b]] = [idx[b]!, idx[a]!];
    yield idx.map((k) => items[k]!);
  }
}

/** 文書の中の「文字列だけの配列」（JSON Schema の required など）。jsonb は配列の順番を保つので、元の順番の手掛かりになる。 */
export function stringArraysIn(doc: unknown, out: string[][] = [], depth = 0): string[][] {
  if (depth > 32) return out;
  if (Array.isArray(doc)) {
    if (doc.length > 1 && doc.every((x) => typeof x === "string")) out.push(doc as string[]);
    for (const x of doc) stringArraysIn(x, out, depth + 1);
    return out;
  }
  const rec = asRecord(doc);
  if (rec) for (const v of Object.values(rec)) stringArraysIn(v, out, depth + 1);
  return out;
}

/** 試す順番: 手掛かりの並び（読んだ順・配列の順・辞書順）を先に、その後に残りの全部。 */
function* keyOrders(keys: readonly string[], hints: readonly string[][]): Generator<string[]> {
  const seen = new Set<string>();
  const firsts: string[][] = [[...keys], [...keys].sort()];
  for (const h of hints) {
    const inSet = h.filter((k, i) => keys.includes(k) && h.indexOf(k) === i);
    if (inSet.length === 0) continue;
    firsts.push([...inSet, ...keys.filter((k) => !inSet.includes(k))]);
  }
  for (const o of firsts) {
    const key = JSON.stringify(o);
    if (seen.has(key)) continue;
    seen.add(key);
    yield o;
  }
  for (const o of permutations(keys)) {
    if (seen.has(JSON.stringify(o))) continue;
    yield o;
  }
}

/** 値の全部の並べ方（入れ子のオブジェクトごとのキーの順番の組み合わせ）を、手掛かりの並びから順に返す。 */
export function* keyOrderings(value: unknown, hints: readonly string[][] = [], depth = 0): Generator<unknown> {
  if (depth > 32) {
    yield value;
    return;
  }
  if (Array.isArray(value)) {
    yield* productOf(value.map((v) => () => keyOrderings(v, hints, depth + 1)), (parts) => parts);
    return;
  }
  const rec = asRecord(value);
  if (!rec) {
    yield value;
    return;
  }
  const keys = Object.keys(rec);
  const intKeys = keys.filter(isArrayIndexKey);
  const otherKeys = keys.filter((k) => !isArrayIndexKey(k));
  for (const order of keyOrders(otherKeys, hints)) {
    const ordered = [...intKeys, ...order];
    yield* productOf(
      ordered.map((k) => () => keyOrderings(rec[k], hints, depth + 1)),
      (parts) => {
        const o: Record<string, unknown> = {};
        ordered.forEach((k, i) => {
          o[k] = parts[i];
        });
        return o;
      },
    );
  }
}

function* productOf<T>(gens: (() => Generator<unknown>)[], build: (parts: unknown[]) => T, i = 0, acc: unknown[] = []): Generator<T> {
  if (i === gens.length) {
    yield build([...acc]);
    return;
  }
  for (const part of gens[i]!()) {
    acc.push(part);
    yield* productOf(gens, build, i + 1, acc);
    acc.pop();
  }
}

/** 文書の extensions.bazaar.info.input の 1 つのキーだけを差し替えた浅い複製。 */
function withDeclaredInput(doc: Record<string, unknown>, key: "queryParams" | "body", value: unknown): Record<string, unknown> {
  const ext = asRecord(doc.extensions) ?? {};
  const bazaar = asRecord(ext.bazaar) ?? {};
  const info = asRecord(bazaar.info) ?? {};
  const input = asRecord(info.input) ?? {};
  return { ...doc, extensions: { ...ext, bazaar: { ...bazaar, info: { ...info, input: { ...input, [key]: value } } } } };
}

function declaredInputOf(doc: unknown): Record<string, unknown> | null {
  return asRecord(asRecord(asRecord(asRecord(asRecord(doc)?.extensions)?.bazaar)?.info)?.input);
}

type SearchResult<T> = { found: T | null; tried: number; exhausted: boolean };

/** 宣言のクエリの並べ方を探し、記録の sha256 と一致する URL を返す。 */
export function searchDeclaredQuery(input: { resourceUrl: string; document: unknown; sha256: string; max: number }): SearchResult<{ url: string; query: string }> {
  const doc = asRecord(input.document);
  const declared = declaredInputOf(doc)?.queryParams;
  if (!doc || asRecord(declared) === null) return { found: null, tried: 0, exhausted: false };
  const hints = stringArraysIn(doc);
  let tried = 0;
  for (const ordered of keyOrderings(declared, hints)) {
    if (tried >= input.max) return { found: null, tried, exhausted: true };
    tried++;
    const r = declaredRequestUrlFromDoc({ resourceUrl: input.resourceUrl, document: withDeclaredInput(doc, "queryParams", ordered) });
    if (r.source === "declared" && r.query !== null && sha256(r.query) === input.sha256) return { found: { url: r.url, query: r.query }, tried, exhausted: false };
  }
  return { found: null, tried, exhausted: false };
}

/** 宣言の本文の並べ方を探し、記録の sha256 と一致する本文を返す。 */
export function searchDeclaredBody(input: { document: unknown; sha256: string; max: number }): SearchResult<string> {
  const doc = asRecord(input.document);
  const declared = declaredInputOf(doc)?.body;
  if (!doc || typeof declared !== "object" || declared === null) return { found: null, tried: 0, exhausted: false };
  const hints = stringArraysIn(doc);
  let tried = 0;
  for (const ordered of keyOrderings(declared, hints)) {
    if (tried >= input.max) return { found: null, tried, exhausted: true };
    tried++;
    const r = declaredRequestBodyFromDoc(withDeclaredInput(doc, "body", ordered));
    if (r.source === "declared" && sha256(r.body) === input.sha256) return { found: r.body, tried, exhausted: false };
  }
  return { found: null, tried, exhausted: false };
}

// ------------------------------------------------------------ HTTP クライアントが足すヘッダー

/**
 * undici の fetch（package-lock の undici 8.10.0〜8.12.2・2026-08-15 以降）が、ランナーの付けなかった名前に足すヘッダー。
 * 規則の出どころは node_modules/undici/lib/web/fetch/index.js と util.js（tests/request-as-sent.test.ts が実物で固定）。
 * host と connection は HTTP/1.1 のとき。HTTP/2 で繋がったときは :authority になり connection は送らない。
 */
export function clientDefaultHeaders(url: URL, body: string | null): HeaderPair[] {
  const out: HeaderPair[] = [
    { name: "host", value: url.host },
    { name: "connection", value: "keep-alive" },
    { name: "accept-language", value: "*" },
    { name: "sec-fetch-mode", value: "cors" },
    { name: "accept-encoding", value: url.protocol === "https:" ? "br, gzip, deflate, zstd" : "gzip, deflate" },
  ];
  if (body !== null) out.push({ name: "content-length", value: String(Buffer.byteLength(body, "utf8")) });
  return out;
}

// ------------------------------------------------------------ 本体

function isBaseNetwork(network: string | null): boolean {
  return network !== null && BASE_NETWORKS.has(network);
}

export function buildRequestAsSent(row: RequestAsSentRow, endpoint: RequestAsSentEndpoint, opts: RequestAsSentOptions): RequestAsSentResult {
  const refuse = (reason: RequestAsSentRefusal["reason"], detail: string): RequestAsSentRefusal => ({ purchaseId: row.id, refused: true, reason, detail });
  const max = opts.maxKeyOrders ?? DEFAULT_MAX_KEY_ORDERS;

  // 1. 盲検の行は理由を問わず断る（引退した財布でも、ブラウザ風の User-Agent を渡すと今の盲検の要求が見分けられる）。
  if (row.blind) return refuse("blind_purchase", "This purchase was a blind purchase. Its User-Agent and wallet are not handed to the seller.");

  // 2. User-Agent。2026-12-08 からの行は送った種類を持つ（request-user-agent-kind.ts）。vet402 なら網と日付に依らず決まる。
  //    blind・browser_like はブラウザ風の UA を送った行。その文字列を売り手に渡すと、盲検の要求を見分ける手掛かりになる。
  const uaKind = requestUserAgentKindOf(row.meta.requestUserAgentKind);
  if (uaKind === "blind") return refuse("blind_purchase", "This purchase was a blind purchase. Its User-Agent and wallet are not handed to the seller.");
  if (uaKind === "browser_like") {
    return refuse("browser_like_user_agent", "This purchase was sent with the browser-like User-Agent used for blind purchases. That string is not handed to sellers.");
  }
  // キーが無い行（2026-12-08 より前）: 決められない行を断る。
  const attemptedMs = row.attemptedAt.getTime();
  if (uaKind === null && opts.integrity13EffectiveMs !== null && attemptedMs >= opts.integrity13EffectiveMs && !isBaseNetwork(row.network)) {
    return refuse(
      "user_agent_not_recorded",
      "On non-Base networks after the Integrity 1.3 release, a sampled purchase may carry a browser-like User-Agent without a blind wallet, and the row does not record which User-Agent was sent.",
    );
  }

  // 3. 有料の要求を出していない行。
  if (row.authNonce !== "signed") return refuse("no_paid_request", "No payment was signed for this row, so no paid request was sent.");

  // 4. 本文の記録が無い行（2026-09-20 より前）。メソッドも本文も決められない。
  const recordedBody = str(row.meta.requestBody);
  if (recordedBody === null) return refuse("request_shape_not_recorded", "The row has no requestBody record (rows before 2026-09-20), so the method and body cannot be checked.");

  // 5. 売り手の申し込みとの結び付き。
  const sellerRequestId = str(row.meta.sellerRequestId);
  const sellerRequest = row.meta.selection === SELLER_REQUEST_SELECTION && sellerRequestId
    ? (opts.sellerRequests.find((r) => r.id === sellerRequestId) ?? null)
    : null;
  const linked =
    sellerRequest !== null &&
    sellerRequest.requestedBy !== "vet402" &&
    sellerRequest.requestedBy !== "exchange";
  if (!linked && !opts.any) {
    return refuse(
      "not_linked_to_seller_request",
      `This row is not tied to a seller's retest request (selection=${String(row.meta.selection ?? "none")}, sellerRequestId=${sellerRequestId ?? "none"}${sellerRequest?.requestedBy === "vet402" ? ", requestedBy=vet402" : ""}). Pass --any to build it anyway.`,
    );
  }

  const checks: RequestAsSentCheck[] = [];
  const reasons: string[] = [];
  const notes: string[] = [];

  // 掲載の URL。依頼レーンの行は依頼の URL を行の payer で埋め直す（endpoint 行の resource_url は最新の payer で上書きされる）。
  let baseUrl = endpoint.resourceUrl;
  if (sellerRequest && row.payer) {
    baseUrl = resolveSellerRetestUrl(sellerRequest.url, row.payer);
    if (baseUrl !== endpoint.resourceUrl) notes.push("The listing URL was rebuilt from the seller request and this row's payer; the endpoint row now holds a different URL.");
  } else {
    notes.push("Origin, path and the listing's own query come from x402_endpoints.resource_url as read now. The row does not hash them.");
  }

  // メソッド（行はメソッドを持たない。requestBody の記録から POST かどうかが決まる）。
  const listedMethod = ((sellerRequest?.method ?? endpoint.method) || "GET").toUpperCase();
  const isPost = recordedBody !== "none";
  const methodOk = isPost ? listedMethod === "POST" : listedMethod !== "POST";
  checks.push({ field: "method", result: methodOk ? "consistent_with_request_body_record" : `listing_method_${listedMethod}_vs_request_body_${recordedBody}`, ok: methodOk });
  if (!methodOk) reasons.push("method_mismatch");
  const method = isPost ? "POST" : listedMethod;

  const doc = asRecord(row.challengeEvidence)?.document;
  const isMpp = row.meta.protocol === "mpp" || asRecord(row.challengeEvidence)?.protocol === "mpp";

  // クエリ。
  const recordedQuery = str(row.meta.requestQuery);
  let url = baseUrl;
  if (recordedQuery === "declared") {
    const want = str(row.meta.requestQuerySha256);
    if (!want || !SHA256_HEX_RE.test(want)) {
      checks.push({ field: "query", result: "hash_not_recorded", ok: false });
      reasons.push("query_hash_not_recorded");
    } else if (doc === undefined || doc === null) {
      checks.push({ field: "query", result: "challenge_not_recorded", ok: false });
      reasons.push("query_challenge_not_recorded");
    } else {
      const s = searchDeclaredQuery({ resourceUrl: baseUrl, document: doc, sha256: want, max });
      if (s.found) {
        url = s.found.url;
        checks.push({ field: "query", result: "sha256_match", ok: true, keyOrdersTried: s.tried });
      } else {
        checks.push({ field: "query", result: s.exhausted ? "key_order_search_limit" : "sha256_not_reproduced", ok: false, keyOrdersTried: s.tried });
        reasons.push(s.exhausted ? "query_key_order_search_limit" : "query_sha256_not_reproduced");
      }
    }
  } else if (recordedQuery === "empty" || recordedQuery === "refused") {
    // 足していない。文書があれば、規則に通して同じ分類になるかを確かめる（分類はキーの順番に依らない）。
    if (doc !== undefined && doc !== null && !isMpp) {
      const again = declaredRequestUrlFromDoc({ resourceUrl: baseUrl, document: doc }).source;
      // 2026-12-22: 依頼の欄 sendDeclaredQuery: false の行は、規則なら declared でもランナーが足さずに refused と書く
      // （l1-runner.ts）。その組み合わせだけを一致に数える。欄の無い行の refused と declared の食い違いは今までどおり不一致。
      const optedOut = recordedQuery === "refused" && again === "declared" && sellerRequest?.sendDeclaredQuery === false;
      const ok = again === recordedQuery || optedOut;
      checks.push({
        field: "query",
        result: optedOut ? "nothing_added_refused_seller_request_listed_url" : ok ? `nothing_added_${recordedQuery}` : `recorded_${recordedQuery}_vs_rebuilt_${again}`,
        ok,
      });
      if (!ok) reasons.push("query_record_mismatch");
    } else {
      checks.push({ field: "query", result: `nothing_added_${recordedQuery}`, ok: true });
    }
  } else if (recordedQuery === null) {
    checks.push({ field: "query", result: "nothing_added_not_enabled", ok: true });
  } else {
    checks.push({ field: "query", result: `unknown_record_${recordedQuery}`, ok: false });
    reasons.push("query_record_unknown");
  }

  // 本文（ランナーの selectPaidRequestBody と同じ順）。
  let body: string | null = null;
  if (isPost) {
    const sellerBody = sellerRequest && sellerRequest.method === "POST" && sellerRequest.body ? sellerRequest.body : null;
    const declared = isMpp ? ({ body: "{}", source: "empty" } as const) : declaredRequestBodyFromDoc(doc);
    const operatorExample = endpoint.source === (opts.operatorSource ?? "operator") ? (opts.operatorExampleBody?.(baseUrl) ?? null) : null;
    const paySkillsExample = endpoint.source === (opts.paySkillsSource ?? "pay_skills") ? (opts.paySkillsExampleBody?.(baseUrl) ?? null) : null;
    const expected = selectPaidRequestBody({ sellerRequestBody: sellerBody, declared, operatorExample, paySkillsExample });
    if (expected.source !== recordedBody) {
      checks.push({ field: "body", result: `recorded_${recordedBody}_vs_rebuilt_${expected.source}`, ok: false });
      reasons.push("body_record_mismatch");
    } else if (expected.source === "empty") {
      body = "{}";
      checks.push({ field: "body", result: "empty_object", ok: true });
    } else {
      const want = str(row.meta.requestBodySha256);
      if (!want || !SHA256_HEX_RE.test(want)) {
        checks.push({ field: "body", result: "hash_not_recorded", ok: false });
        reasons.push("body_hash_not_recorded");
      } else if (sha256(expected.body) === want) {
        body = expected.body;
        checks.push({ field: "body", result: "sha256_match", ok: true, keyOrdersTried: 1 });
      } else if (expected.source === "declared" && sellerBody === null) {
        const s = searchDeclaredBody({ document: doc, sha256: want, max });
        if (s.found !== null) {
          body = s.found;
          checks.push({ field: "body", result: "sha256_match", ok: true, keyOrdersTried: s.tried });
        } else {
          checks.push({ field: "body", result: s.exhausted ? "key_order_search_limit" : "sha256_not_reproduced", ok: false, keyOrdersTried: s.tried });
          reasons.push(s.exhausted ? "body_key_order_search_limit" : "body_sha256_not_reproduced");
        }
      } else {
        checks.push({ field: "body", result: "sha256_not_reproduced", ok: false, keyOrdersTried: 1 });
        reasons.push("body_sha256_not_reproduced");
      }
    }
  } else {
    checks.push({ field: "body", result: "no_body", ok: true });
  }

  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    reasons.push("url_unparseable");
  }

  if (reasons.length > 0 || parsed === null || !row.paymentHeaderName) {
    if (!row.paymentHeaderName) reasons.push("payment_header_name_not_recorded");
    return { purchaseId: row.id, refused: false, verified: false, sellerRequestId: linked ? sellerRequestId : null, reasons, checks };
  }

  notes.push("Only the first hop is rebuilt. The paid request followed redirects; headers and body sent to a redirect target are not shown.");
  notes.push("clientHeaders are added by the HTTP client (undici fetch) by rule, not recorded per row. Over HTTP/2 the host is sent as :authority and connection is not sent.");

  const headers: HeaderPair[] = [
    { name: "accept", value: PAID_REQUEST_ACCEPT },
    { name: "user-agent", value: opts.vet402UserAgent },
    ...(method === "POST" ? [{ name: "content-type", value: PAID_REQUEST_POST_CONTENT_TYPE }] : []),
  ];

  return {
    purchaseId: row.id,
    refused: false,
    verified: true,
    sellerRequestId: linked ? sellerRequestId : null,
    attemptedAt: row.attemptedAt.toISOString(),
    status: row.status,
    sellerHost: parsed.host,
    request: {
      method,
      url: parsed.href,
      path: `${parsed.pathname}${parsed.search}`,
      query: [...parsed.searchParams.entries()],
      headers,
      clientHeaders: clientDefaultHeaders(parsed, body),
      paymentHeader: { name: row.paymentHeaderName, value: REDACTED },
      body,
    },
    checks,
    notes,
  };
}
