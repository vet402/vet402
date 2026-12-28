// ============================================================
// POST /api/v1/check/presign — 署名前スキャン（2026-11-27 F7）。
//
// エージェントが売り手から受け取った 402（PAYMENT-REQUIRED の challenge）を、署名する前にそのまま渡す口。
// 判定は GET /api/v1/check と同じ読み手（getCheckSellerCached・60 秒）から取る。新しい判定の規則は無い:
//   - recommendation / reason_codes / rules_version は check の値をそのまま返す（書き換えない）
//   - accept ごとの照合は SDK の payOrRefuse が署名の前に使う matchDeclaredPayTerms（packages/sdk/src/terms-match.ts）
//     を当てる。網の名前は CAIP-2 へ、額は台帳の 6 桁へ、照合の前に揃える（terms-in-ledger-units.ts）。語も SDK の語（payee_mismatch・price_above_declared など）
// verified_terms が無い掲載だけ、SDK と同じく facts.payees で照合する（check と同じ 1 回の読みから取る。取れなければ resolve と decide を読む）。
// 鍵なし。回数制限は GET /api/v1/check と同じ IP の枠（"resolve" の桶）を分け合う。応答は signedJson で署名する。
// 保存するのは client_usage_daily の件数だけ（route = rest:presign）。402 の本文・URL は保存しない（IP は GET /api/v1/check と同じく回数制限の桶のキーにだけ使う）。
// ============================================================
import { normalizeAccept, type TermsAccept, type TermsDecision, type TermsMismatchReason } from "../../../packages/sdk/src/terms-match";
import { matchTermsInLedgerUnits } from "@/lib/api/terms-in-ledger-units";
import { withCanonicalNetwork } from "@/lib/api/accept-network";
import { parseListingNetworkQuery } from "@/lib/answer/network-query";
import { getCheckSellerCached, type CheckSellerCacheTiming } from "@/lib/api/check-seller-cache";
import { formatPresignCheckTiming } from "@/lib/api/check-seller-miss-timing";
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import { withNoindex } from "@/lib/api/public-read-robots";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { ABSOLUTE_URL_ERROR } from "@/lib/mcp/text";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import type { Recommendation } from "@/lib/decision/rules";
import type { CheckSellerOutput, NextActionV1Out } from "@/lib/mcp/schemas";
import { rankNearListings, readNearListings } from "@/lib/resolve/related-listings";
import { otherInputText } from "@/lib/answer-summary/before-pay";
import { PRESIGN_CALL_HOW, presignCall } from "@/lib/answer-summary/presign-call";
import { signedJson } from "@/lib/signing/response-signature";
import { logServerErrorSafe } from "@/lib/util/log-safe";

export const PRESIGN_DOCS = "https://vet402.com/docs/api#endpoints";
/** 受け取る本文の上限（バイト）。GET /api/v1/diagnose が読む 402 の上限と同じ 64 KB。 */
export const PRESIGN_MAX_BODY_BYTES = 64 * 1024;
/** 1 つの 402 で照合する accept の上限。 */
export const PRESIGN_MAX_ACCEPTS = 32;
const WRAPPER_KEYS = ["challenge", "url", "method", "selected_network"] as const;

/** 食い違いがはっきりしたときだけ presign の next_action を書き換える（照合語と同じセット）。 */
const PRESIGN_CLEAR_TERMS_MISMATCH_CODES = new Set<string>([
  "payee_mismatch",
  "price_above_declared",
  "chain_or_asset_mismatch",
]);

export const PRESIGN_TERMS_MISMATCH_NEXT_ACTION_STRING =
  "Do not pay on the terms in this 402. None of its accepts match the terms vet402 recorded for this URL, and at least one names a different recipient, asset or scheme, or a higher price. Tell your user. Read accepts[].reason_codes.";

/** 一致が無く、はっきりした食い違いの語も無い時（その網の受取先を vet402 が知らない・読めない・比べる記録が無い）。 */
export const PRESIGN_NOT_CONFIRMED_NEXT_ACTION_STRING =
  "Do not pay on the terms in this 402. None of its accepts match a purchase vet402 has on record for this URL. Ask your user before you pay any of them. Read accepts[].reason_codes.";

export const PRESIGN_PRICE_UNVERIFIED_NEXT_ACTION_STRING =
  "Do not pay on this answer alone. vet402 could not compare the price in this 402 with its record. Show your user the amount and ask first. Read accepts[].reason_codes.";

const PRESIGN_TERMS_MISMATCH_STRUCTURED_NEXT_ACTION: NextActionV1Out = {
  action_kind: "abort",
  mcp_tool: null,
  mcp_args: null,
  sdk_call: null,
  protect_recommended: false,
  reason_code: "terms_mismatch",
};

/** 同じ URL の、別の method の掲載とその判定。答えた method の掲載が無い時だけ答えに入る。 */
export type OtherMethodVerdict = { method: string; recommendation: Recommendation | null; check_url: string };
const OTHER_METHODS_MAX = 3;

/**
 * 記録が別の method だけにある時の、その判定。check と同じ読み手で読むので、呼び手の名簿も同じに当たる。
 * related_listings は BLOCK の掲載を出さないので、それだけを見ると BLOCK の売り手が「記録が無い」と読める。
 * 読めなければ空にして、主の答えは落とさない。
 */
async function otherMethodVerdicts(deps: CheckSellerDeps, url: string, method: string | null, network: string | undefined): Promise<OtherMethodVerdict[]> {
  try {
    const near = rankNearListings(url, method ?? undefined, await (deps.nearListings ?? readNearListings)(url));
    const methods = [...new Set(near.filter((n) => n.relation === "other_method").map((n) => n.row.method.toUpperCase()))].slice(0, OTHER_METHODS_MAX);
    const rows = await Promise.all(
      methods.map(async (m) => {
        const out = await getCheckSellerCached(deps, { url, method: m, ...(network ? { network } : {}) });
        return out.not_in_catalog && out.recommendation === null ? [] : [{ method: m, recommendation: out.recommendation, check_url: checkUrlOf(url, m, network) }];
      }),
    );
    return rows.flat();
  } catch (error) {
    logServerErrorSafe("presign_other_methods", error);
    return [];
  }
}

const checkUrlOf = (url: string, method: string | null, network: string | undefined): string =>
  `https://vet402.com/api/v1/check?url=${encodeURIComponent(url)}${method ? `&method=${method}` : ""}${network ? `&network=${encodeURIComponent(network)}` : ""}`;

const verdictWord = (r: Recommendation | null): string => r ?? "no verdict";

/** 別の method の記録がある時の最初の 1 文。BLOCK があれば、払わないと言う。 */
function otherMethodSummary(others: readonly OtherMethodVerdict[]): string {
  const list = others.map((o) => `${o.method} (${verdictWord(o.recommendation)})`).join(", ");
  const blocked = others.some((o) => o.recommendation === "BLOCK");
  return (
    (blocked ? "Do not pay before your user decides. " : "") +
    `vet402 has a record of this URL with another method: ${list}. It has none for the method you asked about, so it compared nothing. ` +
    (blocked ? "Tell your user about the BLOCK." : "Check the method you will call, and ask your user before you pay without a record.")
  );
}

/** 別の method の判定が BLOCK の時の次の一手。記録が無い時の文（利用者が許せば払ってよい）だけを返さない。 */
function otherMethodBlockNext(others: readonly OtherMethodVerdict[], next: string | NextActionV1Out | null): string | null {
  const row = others.find((o) => o.recommendation === "BLOCK");
  if (!row || checkNextActionIsStructured(next)) return null;
  return `Do not pay before your user decides. vet402 answers BLOCK for this URL with ${row.method}: ${row.check_url}`;
}

/** 答えの最初の 1 文。どの offer が記録と一致したか。一致が無ければ、払わないと言う。 */
export function presignSummary(accepts: readonly PresignAcceptResult[], recommendation: Recommendation | null, otherInput = "", others: readonly OtherMethodVerdict[] = []): string {
  if (accepts.some((a) => a.terms_match === null)) return others.length > 0 ? otherMethodSummary(others) : "vet402 has no listing for this URL, so it compared nothing. Ask your user before you pay a seller without a record.";
  const hit = accepts.filter((a) => a.terms_match === true);
  const miss = accepts.filter((a) => a.terms_match !== true);
  const list = (rows: readonly PresignAcceptResult[]) => rows.map((a) => `accepts[${a.index}]`).join(", ");
  const blocked = recommendation === "BLOCK" ? "Do not pay. vet402 answers BLOCK for this URL. " : "";
  if (hit.length === 0) {
    const none = accepts.length === 1 ? "The offer in this 402 does not match the record." : `None of the ${accepts.length} offers in this 402 matches the record.`;
    return `${none} Do not pay${recommendation === "BLOCK" ? ". vet402 also answers BLOCK for this URL." : " before your user decides. accepts[].reason_codes says what differs."}${otherInput}`;
  }
  const rest = miss.length > 0 ? `, and ${list(miss)} ${miss.length > 1 ? "do" : "does"} not` : "";
  const next =
    recommendation === "ALLOW"
      ? "vet402 answers ALLOW for this URL. Your own spending limit is not checked here."
      : recommendation === "WARN"
        ? "vet402 answers WARN for this URL, so hold the payment until your user decides."
        : recommendation === null
          ? "vet402 gives no verdict for this URL, so ask your user before you pay."
          : "";
  return `${blocked}${list(hit)} ${hit.length > 1 ? "match" : "matches"} the record${rest}. ${next}${otherInput}`.trim();
}

function acceptHasClearTermsMismatch(accept: PresignAcceptResult): boolean {
  return (
    accept.terms_match === false &&
    accept.reason_codes.some((code) => PRESIGN_CLEAR_TERMS_MISMATCH_CODES.has(code))
  );
}

function checkNextActionIsStructured(next: string | NextActionV1Out | null): next is NextActionV1Out {
  return typeof next === "object" && next !== null && "action_kind" in next;
}

/** check の文のうち、支払いを止める物の言い方（verdictNextStep）。 */
const STOPS = /Do not pay|Hold the payment until a person decides/;

/**
 * accepts の照合だけを読んで、GET /api/v1/check の next_action を上書きするか決める（規則は 1 か所）。
 * recommendation・BLOCK・合う accept は check の値のまま。一致が 1 つも無ければ、必ず払わないと言う。
 * terms_match が null（掲載が無い）の時は何も比べていないので、check の「記録が無い」の文のまま。
 */
export function presignNextActionAfterTermsCheck(
  accepts: readonly PresignAcceptResult[],
  checkNextAction: string | NextActionV1Out | null,
  recommendation: Recommendation | null,
): string | NextActionV1Out | null {
  if (recommendation === "BLOCK") return checkNextAction;
  if (accepts.some((a) => a.terms_match === true)) return checkNextAction;
  const structured = checkNextActionIsStructured(checkNextAction);
  if (accepts.some(acceptHasClearTermsMismatch)) {
    return structured ? { ...PRESIGN_TERMS_MISMATCH_STRUCTURED_NEXT_ACTION } : PRESIGN_TERMS_MISMATCH_NEXT_ACTION_STRING;
  }
  // check がもう「払わない」か「人が決めるまで止める」と言っている時は、その文のまま（弱い文に置き換えない）。
  const alreadyStops = structured ? checkNextAction.action_kind === "abort" : checkNextAction !== null && STOPS.test(checkNextAction);
  if (alreadyStops || !accepts.some((a) => a.terms_match === false)) return checkNextAction;
  if (accepts.some((a) => a.reason_codes.includes("price_unverified"))) {
    return structured
      ? { ...PRESIGN_TERMS_MISMATCH_STRUCTURED_NEXT_ACTION, reason_code: "price_unverified" }
      : PRESIGN_PRICE_UNVERIFIED_NEXT_ACTION_STRING;
  }
  return structured ? { ...PRESIGN_TERMS_MISMATCH_STRUCTURED_NEXT_ACTION } : PRESIGN_NOT_CONFIRMED_NEXT_ACTION_STRING;
}

export const PRESIGN_TERMS_NOTE =
  "terms_match compares each accept in the 402 with the terms vet402 paid and saw delivered (verified_terms, verified_pay_to_by_network), or with the listed recipients when there is no such purchase. " +
  "It puts the amount of the 402 in the 6-decimal unit of that record. An amount it cannot compare is price_unverified. It does not change recommendation. " +
  "It does not apply your own limits such as a per-transaction ceiling. " +
  "An accept with no readable amount, payTo, scheme or asset is evidence_unavailable.";

export type PresignAcceptResult = {
  index: number;
  readable: boolean;
  scheme: string | null;
  network: string | null;
  asset: string | null;
  amount: string | null;
  pay_to: string | null;
  /** true: SDK の照合を通る。false: 通らない（reason_codes に理由）。null: 照合する判定が無い（カタログに無い）。 */
  terms_match: boolean | null;
  reason_codes: string[];
};

type Parsed =
  | { ok: true; challenge: Record<string, unknown>; url: string | null; method: string | null }
  | { ok: false; status: number; body: Record<string, unknown> };

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 400 にも、そのまま打てる 1 本を付ける。url と method が読めていれば、それを入れる。 */
function bad(error: string, message: string, extra: Record<string, unknown> = {}, call: { url?: string; method?: string } = {}): Parsed {
  return { ok: false, status: 400, body: { error, message, ...extra, example: presignCall(call), how: PRESIGN_CALL_HOW, documentation: PRESIGN_DOCS } };
}

/** PAYMENT-REQUIRED ヘッダの値（base64 の JSON）を読む。読めなければ null。 */
function decodeHeaderChallenge(raw: string): Record<string, unknown> | null {
  const s = raw.trim();
  if (s.length === 0 || s.length > PRESIGN_MAX_BODY_BYTES * 2 || !/^[A-Za-z0-9+/_=-]+$/.test(s)) return null;
  try {
    const v = JSON.parse(Buffer.from(s, "base64").toString("utf8")) as unknown;
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

/** 本文を読む。形は 2 つ: 402 の本文そのもの（accepts を持つ）か、{ challenge, url?, method? }。 */
export function parsePresignBody(text: string): Parsed {
  if (Buffer.byteLength(text, "utf8") > PRESIGN_MAX_BODY_BYTES) {
    return { ok: false, status: 413, body: { error: "body_too_large", message: "The body is larger than 64 KB.", documentation: PRESIGN_DOCS } };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return bad("invalid_body", "The body must be JSON: the 402 body itself, or { \"challenge\": <402 body or PAYMENT-REQUIRED header value>, \"url\"?: string, \"method\"?: string }.");
  }
  if (!isObj(json)) return bad("invalid_body", "The body must be a JSON object.");

  let challenge: Record<string, unknown> | null;
  let url: unknown = null;
  let method: unknown = null;
  if (Array.isArray(json.accepts)) {
    challenge = json;
  } else if ("challenge" in json) {
    const unknownKeys = Object.keys(json).filter((k) => !(WRAPPER_KEYS as readonly string[]).includes(k));
    if (unknownKeys.length > 0) {
      return bad("invalid_body", "Unknown keys in the body.", { allowed: [...WRAPPER_KEYS] });
    }
    challenge = typeof json.challenge === "string" ? decodeHeaderChallenge(json.challenge) : isObj(json.challenge) ? json.challenge : null;
    url = json.url ?? null;
    method = json.method ?? null;
  } else {
    return bad("invalid_body", "Send the 402 body (with accepts) or { \"challenge\": ... }.", { allowed: [...WRAPPER_KEYS] });
  }
  if (!challenge || !Array.isArray(challenge.accepts)) {
    return bad("invalid_challenge", "challenge must be the 402 JSON body or the base64 PAYMENT-REQUIRED header value, with an accepts array.", {}, {
      ...(typeof url === "string" ? { url } : {}),
      ...(typeof method === "string" ? { method: method.toUpperCase() } : {}),
    });
  }
  if (challenge.accepts.length === 0 || challenge.accepts.length > PRESIGN_MAX_ACCEPTS) {
    return bad("invalid_challenge", `accepts must have 1 to ${PRESIGN_MAX_ACCEPTS} entries.`);
  }
  if (url !== null && (typeof url !== "string" || !isHttpsAbsoluteUrl(url))) {
    return bad("invalid_url", ABSOLUTE_URL_ERROR);
  }
  if (method !== null && (typeof method !== "string" || !/^[A-Za-z]{1,10}$/.test(method))) {
    return bad("invalid_method", "method must be an HTTP method name such as GET or POST.", { expected: "method" });
  }
  return { ok: true, challenge, url: url as string | null, method: method === null ? null : (method as string).toUpperCase() };
}

/** 照合する URL。呼び手の url → v2 の resource.url → v1 の accepts[].resource の順。 */
export function resourceUrlOf(challenge: Record<string, unknown>, callerUrl: string | null): { url: string | null; source: "body" | "challenge" | null } {
  if (callerUrl) return { url: callerUrl, source: "body" };
  const r = challenge.resource;
  if (isObj(r) && typeof r.url === "string" && isHttpsAbsoluteUrl(r.url)) return { url: r.url, source: "challenge" };
  if (typeof r === "string" && isHttpsAbsoluteUrl(r)) return { url: r, source: "challenge" };
  for (const a of challenge.accepts as unknown[]) {
    if (isObj(a) && typeof a.resource === "string" && isHttpsAbsoluteUrl(a.resource)) return { url: a.resource, source: "challenge" };
  }
  return { url: null, source: null };
}

function acceptRow(index: number, accept: TermsAccept | null): Omit<PresignAcceptResult, "terms_match" | "reason_codes"> {
  return {
    index,
    readable: accept !== null,
    scheme: accept?.scheme ?? null,
    network: accept?.network ? accept.network : null,
    asset: accept?.asset ?? null,
    amount: accept?.amount ?? null,
    pay_to: accept?.payTo ?? null,
  };
}

/** accept ごとに SDK と同じ照合をかける。decision が null（カタログに無い）なら照合しない。 */
export function compareAccepts(rawAccepts: readonly unknown[], decision: TermsDecision | null): PresignAcceptResult[] {
  return rawAccepts.map((raw, index) => {
    const accept = normalizeAccept(withCanonicalNetwork(raw));
    const row = acceptRow(index, accept);
    // 額が 10 進の整数でない accept は読めない扱い（SDK は照合の前に evaluateMoneyGate で同じ確かめをする。BigInt を投げさせない）。
    if (accept === null || !/^[0-9]+$/.test(accept.amount)) {
      return { ...row, readable: false, terms_match: false, reason_codes: ["evidence_unavailable"] };
    }
    if (decision === null) return { ...row, terms_match: null, reason_codes: ["resource_uncatalogued"] };
    const mismatch: TermsMismatchReason[] | null = matchTermsInLedgerUnits(decision, accept);
    return { ...row, terms_match: mismatch === null, reason_codes: mismatch ?? [] };
  });
}

/** verified_terms が無いときだけ facts.payees を読む（SDK はそのとき facts.payees で照合する）。 */
async function payeesFor(deps: CheckSellerDeps, url: string, method: string | null, network: string | undefined): Promise<string[]> {
  const opts = { ...(method ? { method } : {}), ...(network ? { network } : {}) };
  const resolved = deps.resolveForRoute
    ? (await deps.resolveForRoute(url, opts)).result
    : await deps.resolve(url, opts);
  if (!resolved.resource) return [];
  const decision = await deps.decide({
    role: "payer",
    observatoryId: resolved.resource.observatory_id,
    operatorBlacklist: false,
    callerMaterial: null,
    skipScore: true,
  });
  const facts = decision?.facts as { payees?: unknown } | undefined;
  return Array.isArray(facts?.payees) ? facts.payees.filter((p): p is string => typeof p === "string") : [];
}

async function catalogPayeesForTerms(
  deps: CheckSellerDeps,
  url: string,
  method: string | null,
  cacheTiming: CheckSellerCacheTiming,
  network: string | undefined,
): Promise<string[]> {
  if (cacheTiming.catalogPayees) return cacheTiming.catalogPayees;
  const t0 = performance.now();
  const payees = await payeesFor(deps, url, method, network);
  const miss = (cacheTiming.miss ??= {});
  miss.terms_payees = performance.now() - t0;
  return payees;
}

/** GET /api/v1/check の本文と同じ欄から、matchDeclaredPayTerms が読む decision を作る（batch と presign で共有）。 */
export async function termsDecisionForCheckOutput(
  deps: CheckSellerDeps,
  url: string,
  method: string | null,
  out: CheckSellerOutput,
  cacheTiming: CheckSellerCacheTiming = {},
  network?: string,
): Promise<TermsDecision | null> {
  if (out.not_in_catalog) return null;
  const payees = out.verified_terms ? [] : await catalogPayeesForTerms(deps, url, method, cacheTiming, network);
  return {
    verified_terms: out.verified_terms,
    verified_pay_to_by_network: out.verified_pay_to_by_network,
    facts: { payees },
  };
}

function respond(
  request: Request,
  status: number,
  body: Record<string, unknown>,
  signStart: number,
  innerTiming: string,
): Response {
  const res = signedJson(request, body, { status, headers: withNoindex({ "Cache-Control": "private, no-store" }) });
  const sign = `sign;dur=${(performance.now() - signStart).toFixed(1)}`;
  res.headers.set("Server-Timing", innerTiming ? `${innerTiming}, ${sign}` : sign);
  return res;
}

export async function handlePresign(request: Request, deps: CheckSellerDeps): Promise<Response> {
  const query = new URL(request.url).searchParams;
  const badQuery = rejectUnknownQuery(query, ["network"], {}, { path: null });
  if (badQuery) {
    const signStart = performance.now();
    return respond(request, 400, { ...(await badQuery.json()), documentation: PRESIGN_DOCS }, signStart, "");
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > PRESIGN_MAX_BODY_BYTES) {
    const signStart = performance.now();
    return respond(request, 413, { error: "body_too_large", message: "The body is larger than 64 KB.", documentation: PRESIGN_DOCS }, signStart, "");
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    const signStart = performance.now();
    return respond(request, 400, { error: "invalid_body", message: "The body could not be read.", documentation: PRESIGN_DOCS }, signStart, "");
  }
  const parsed = parsePresignBody(text);
  if (!parsed.ok) {
    const signStart = performance.now();
    return respond(request, parsed.status, parsed.body, signStart, "");
  }

  const { url, source } = resourceUrlOf(parsed.challenge, parsed.url);
  if (!url) {
    const signStart = performance.now();
    return respond(request, 400, {
      error: "invalid_url",
      message: "The 402 has no https resource URL. Pass the URL you called as url.",
      example: presignCall({ method: parsed.method }),
      how: PRESIGN_CALL_HOW,
      documentation: PRESIGN_DOCS,
    }, signStart, "");
  }

  const networkRaw = query.get("network");
  const networkParsed = parseListingNetworkQuery(networkRaw);
  if (!networkParsed.ok) {
    const signStart = performance.now();
    return respond(
      request,
      400,
      {
        error: "invalid_network",
        expected: "network",
        message: "network must be a CAIP-2 id or a published slug such as base or solana.",
        documentation: PRESIGN_DOCS,
      },
      signStart,
      "",
    );
  }

  try {
    const challengeAccepts = (parsed.challenge.accepts ?? []) as Array<{ pay_to?: unknown }>;
    const extraWallets: string[] = [];
    for (const accept of challengeAccepts) {
      const payTo = accept?.pay_to ?? (accept as { payTo?: unknown }).payTo;
      if (typeof payTo === "string") extraWallets.push(payTo);
    }
    const listDeps: CheckSellerDeps = {
      ...deps,
      extraManualListWallets: extraWallets,
    };
    const cacheTiming: CheckSellerCacheTiming = {};
    const tCache = performance.now();
    const out: CheckSellerOutput = await getCheckSellerCached(
      listDeps,
      {
        url,
        method: parsed.method ?? undefined,
        ...(networkParsed.pickOpts.network ? { network: networkParsed.pickOpts.network } : {}),
      },
      cacheTiming,
    );
    const cacheMs = performance.now() - tCache;
    const cachePath = cacheTiming.path ?? "";
    const tTerms = performance.now();
    const decision = await termsDecisionForCheckOutput(deps, url, parsed.method, out, cacheTiming, networkParsed.pickOpts.network);
    const accepts = compareAccepts(parsed.challenge.accepts as unknown[], decision);
    const termsMs = performance.now() - tTerms;
    const others = out.not_in_catalog && out.recommendation === null ? await otherMethodVerdicts(listDeps, url, parsed.method, networkParsed.pickOpts.network) : [];
    const innerTiming = formatPresignCheckTiming(cacheMs, cachePath, termsMs, cacheTiming.miss);
    const version = parsed.challenge.x402Version;
    const body: Record<string, unknown> = {
      summary: presignSummary(accepts, out.recommendation, otherInputText({ url, method: out.method ?? null, listed: out.canonical_url }), others),
      resource_url: url,
      resource_url_source: source,
      canonical_url: out.canonical_url,
      method: out.method,
      not_in_catalog: out.not_in_catalog,
      ...(out.network_unmatched === true ? { network_unmatched: true } : {}),
      ...(others.length > 0 ? { other_methods: others } : {}),
      recommendation: out.recommendation,
      reason_codes: out.reason_codes,
      ...(out.recommendation === "BLOCK" ? { reasons: out.reasons } : {}),
      truncated: out.truncated,
      next_action: otherMethodBlockNext(others, out.next_action) ?? presignNextActionAfterTermsCheck(accepts, out.next_action, out.recommendation),
      spending_halted: out.spending_halted,
      verified_terms: out.verified_terms,
      verified_pay_to_by_network: out.verified_pay_to_by_network,
      x402_version: version === 1 || version === 2 ? version : null,
      accepts,
      matching_accepts: accepts.filter((a) => a.terms_match === true).map((a) => a.index),
      terms_note: PRESIGN_TERMS_NOTE,
      evidence_age: out.evidence_age ?? null,
      record_url: out.record_url,
      diagnose_url: out.diagnose_url,
      check_url: checkUrlOf(url, parsed.method, networkParsed.pickOpts.network),
      rules_version: out.rules_version,
      as_of: out.as_of,
      alternatives: out.alternatives,
    };
    const signStart = performance.now();
    return respond(request, 200, body, signStart, innerTiming);
  } catch (error) {
    logServerErrorSafe("presign", error);
    const signStart = performance.now();
    return respond(request, 503, { error: "temporarily_unavailable" }, signStart, "");
  }
}
