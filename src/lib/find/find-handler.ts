// ============================================================
// FindDeps、FIND_RULE、handleFind を export する。
// 入口: FindDeps、FIND_RULE、handleFind。
// ============================================================
import { rejectUnknownQuery } from "@/lib/api/export-guard";
import type { QueryRoute } from "@/lib/api/query-fault";
import { withNoindex } from "@/lib/api/public-read-robots";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { listingPriceUsd, payWithPriceUsd } from "@/lib/find/price-usd";
import { fitInputFirst, inputNote, priceNote } from "@/lib/find/input-fit";
import { findPriceUsdNote, lastDeliveredPaidFields } from "@/lib/find/last-delivered-paid";
import { listingFit } from "@/lib/find/fit";
import type { FoundListing } from "@/lib/mcp/reads";
import { sellerDescription } from "@/lib/find/seller-text";
import { ABSOLUTE_URL_ERROR, ERROR_TEXT, recordUrlOf } from "@/lib/mcp/text";
import { canonicalNetworkId } from "@/lib/observatory/chains";
import { withNetworkAlias } from "./network-alias";
import { completeHttpsUrl } from "@/lib/ids/url-text";
import { CapabilityTagsTableMissingError, type FindAlternativesReadContext, type FindListing } from "@/lib/find/reads";
import { pct1 } from "@/lib/util/pct";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { signedJson } from "@/lib/signing/response-signature";
import {
  FIND_FALLBACK_WINDOW_DAYS,
  FIND_LIMIT_MAX,
  FIND_MAX_ALTERNATIVES,
  FIND_WINDOW_DAYS,
  FIND_WINDOW_NOTE_90,
  findJudgedAttempts,
  wilsonLower,
  WILSON_MEANING,
} from "./rank";
import { findMayUseFallbackWindow, runFindRankPass, triedOnlyBefore30Days } from "@/lib/find/find-rank-pass";
import { deliveredOnOtherNetworks } from "@/lib/find/pay-network-hint";
import { pathTemplateField, untestedByFit } from "@/lib/find/untested";
import {
  parseCallFilter,
  payAssetForMaxUsd,
  emptyLeftOut,
  type CallFilterActive,
} from "./call-filter";
import { deliveredOn, listingDetailsOrEmpty, readListingDetails, type DeclaredSchemaReader, type ListingDetailReader } from "./declared-schema-read";
import { paidShownCheck, shownCheck, shownOthers, checkFindRows, FIND_CHECK_UNREADABLE, FindCheckUnreadableError, type FindRowsChecker } from "./find-checks";
import { fewerThanLimit, filteredOut, FIND_HOW_TO_USE, FIND_HOW_TO_USE_PAY, findQueryForm, guessedFindName, noMatchOf, PAY_FILTER_MESSAGE } from "./find-help";
import { payFilterMessage } from "./pay-filter-help";
import {
  parsePayWith,
  payWithPublicFields,
  payWithSummary,
  type PayWith,
  type PayWithReader,
} from "./pay-with";
import { publicRulesVersion } from "@/lib/decision/rules-version-public";
import { FIND_RATE_FORMULA } from "@/lib/delivery/delivery-rate";
import { callWithFor, callWithUnreadable, namedUnmarked, withoutChoiceTotals } from "./call-with";
import { fxPairOf } from "@/lib/find/fx-pair";
import { listingsForLikes, readPlanOfJob } from "./pool";
import { KNOWN_JOBS, USE_TOPICS } from "@/lib/find/topics";
import {
  NEUTRAL,
  closestJobsOf,
  jobOf,
  jobOfPath,
  matchNote,
  queryTermsNote,
  rowGaps,
  matchWordsOf,
  moreSellers,
  phraseJobOf,
  redactFindInput,
  searchedAs,
  unreadWordsOf,
  wordsNotInFirst,
  WORDS_NOT_USED_NOTE,
  type ParsedJob,
} from "./terms";

import {
  allowedFindQueryKeys,
  freeFindQueryKeys,
  FIND_CAPABILITY_TAGS_DOCS,
  parseFindDiscoveryOptions,
} from "./find-discovery-query";
import { capabilityTagsPublicFields, listingMatchesCapabilityTags } from "@/lib/discovery/infer-capability-tags";
import { buildFindProtectRankMeta, protectFindRankingFromMeta } from "@/lib/protect/find-ranking-meta";
import { protectRankingBlendEnabled } from "@/lib/protect/config";
import {
  protectSupportedFromListingRegistration,
  resolveFindListingRegistration,
} from "@/lib/protect/seller-registration";
import { loadSellerProtectRegistration } from "@/lib/protect/seller-registration";
import { protectUnavailableBody } from "@/lib/protect/protect-unavailable";
import { protectTermsDisplayEnabled } from "@/lib/protect-terms/config";
import {
  BEFORE_VERDICT,
  protectPreviewsForRows,
  filterFindListingsByProtectTerms,
  findListingVerdict,
  ProtectTermsFindUnavailableError,
  protectTermsFindNoMatchBody,
  protectTermsFindUnavailableBody,
} from "@/lib/protect-terms/find-filter";
import type { RegistryLoadResult } from "@/lib/protect/registry-snapshot";
import type { Db } from "@/lib/find/reads";
import { getDb } from "@/lib/db/client";
const FIND_DOCS = "https://vet402.com/docs/api#endpoints";
const FIND_LICENSE = "CC-BY-4.0";
const FIND_LICENSE_URL = "https://creativecommons.org/licenses/by/4.0/";
const FIND_METHOD_URL = "https://vet402.com/observatory/methodology#find-ranking";
const CACHE_OK = "public, s-maxage=60, stale-while-revalidate=300";
const CACHE_ERR = "no-store";

export type FindDeps = {
  findAlternatives: (
    like: string,
    limit: number,
    ctx?: FindAlternativesReadContext,
  ) => Promise<{ fetchedAt: string; listings: FindListing[] }>;
  /** Override for tests; production uses getDb() from the route. */
  db?: Db | null;
  /** Override for tests; production uses loadSellerProtectRegistration(). */
  protectRegistrationForRequest?: () => Promise<import("@/lib/protect/seller-registration").SellerProtectRegistration>;
  /** pay_network と pay_asset の読み手。省略時は db（無ければ getDb()）で readPayWithRecords。 */
  payWithRecords?: PayWithReader;
  /** call=plain_get の declared_schema 読み手。省略時は db で readDeclaredSchemas。 */
  declaredSchemas?: DeclaredSchemaReader;
  /** 答えに載せる出品の宣言と、網ごとの配達。省略時は db で readListingDetails。読めなければ付けずに答える。 */
  listingDetails?: ListingDetailReader;
  /** check と同じ判定。省略時は db がある時だけ checkFindRows（本番は必ず通る）。 */
  checkRows?: FindRowsChecker;
  /** 公開の有料試験が見えない掲載の読み手。無料の口だけが渡す。無ければ untested を載せない。 */
  findUntested?: (like: string, ctx?: FindAlternativesReadContext) => Promise<FoundListing[]>;
  /** 判定の読みの上限（試験だけが変える）。 */
  checkDeadlineMs?: number;
};



export const FIND_USES_RULE =
  `A job can also name one of these uses: ${Object.keys(USE_TOPICS).sort((a, b) => a.localeCompare(b)).join(", ")}. Company financials, liquidity pool and smart money are used only when the job names nothing else from these lists. Market brief is used in the same way, and also for a job that says crypto or cryptocurrency, as in crypto market summary. The word right before market can be crypto or cryptocurrency, or one of these: ${[...NEUTRAL].join(", ")}. Small words such as the and best are skipped, and the word before them is read the same way. After any other word the job is not read as a market brief, as in job market summary, energy market brief or energy the market brief. A market brief job that says crypto or cryptocurrency matches only listings whose URL path or description has crypto, cryptocurrency, cryptocurrencies, bitcoin, btc, ethereum, eth or defi as a whole word. A job that was read as company and that names financials, a balance sheet, a cash flow, an income statement, fundamental, a 10-K or a 10-Q is read as company financials only. A listing matches a use only when its URL path names it and its description does too, except for the currency pairs below. When a job asks to send, book, buy, order, create or update something, also as sending or booking, the uses are left out unless the action is the use itself, as in create a qr code or convert currency. A verb right after a use is read as a noun, as in reddit post. A use right after not, no, without, except, never or non is left out. With two uses, the main one must match: the last one named before the first preposition, the last one named when none is before it, or summarize when it comes first. The others only raise the order. Summarize is different beside news, stock price, crypto price, bitcoin price, ethereum price, sec filing, company, reddit, tweet, sentiment or the word weather: that word must match in any word order, and summarize only raises the order, unless the job also names pdf, markdown, youtube, transcription or screenshot. A use with to in its name, such as text to speech, is left out when the job names it the other way round. A job of two to five words that names no use matches listings whose URL path or description holds those words together. Within one fit, a listing comes first when a URL path segment is made of words from the job, as /weather is for weather forecast. In GET /api/v1/find and MCP find_x402_sellers, a listing whose URL query names the currency pair of an exchange rate job comes before that, and USD and its stablecoins stand in for each other after the exact pair. In both, a listing whose URL or description holds more of the currency or ticker symbols of the job comes next, then one whose URL path, URL query, description or use tags hold more of the words that no use was read from, except address and addresses, and an exchange rate job also matches a listing whose URL query names a currency pair, as in from=USDT&to=NGN.`;

const FIND_RULE_COUNT = "At most three are returned.";

export const FIND_RULE =
  "A pasted URL and a job in plain words use the same match. Use words come from the job, or from the path of the pasted URL. query_terms lists those words in the order they appear. A query of one word is read the same way. A job names an action, an object, or both. Actions are search, convert, translate, scrape, draw and generate. draw and generate are the same action. Objects are image, weather, and the phrase token price. article and text count only when the job also names an action. png, webp, jpg, jpeg, gif, svg and avif count as image. searching counts as search. converting and converter count as convert. translating, translator and translated count as translate. scraping and scraper count as scrape. drawing counts as draw. generating and generator count as generate. articles count as article. texts count as text. Other words are left out unless they name a listed use. A listing matches an action when that word is a path segment, or when the description uses it as a verb or names that action. A past participle placed before a noun, such as scraped pages, does not count. Words inside double quotes do not count. A listing matches an object when that word is a path segment, or when the description uses it as a noun. When the job names an action and an object, a listing must match both. A listing that matches only one is left out. When the job names only an action or only an object, a listing must match that one. " +
  FIND_USES_RULE +
  " Order is that fit, then the 95% Wilson lower bound on the delivered share, then deliveries, then the latest paid test. " +
  WILSON_MEANING +
  " A path match ranks above a description-only match. Each needs at least one vet402 paid test in the last 30 days and a delivered rate of at least 80%. The delivered rate is delivered_30d over paid_attempts_30d minus result_unseen_30d (settled paid requests that answered 202 Accepted or gave no HTTP answer, so vet402 did not see the result). paid_attempts_30d counts payments vet402 signed, including ones with no confirmed payment and results it could not judge or caused itself. The pasted URL is left out. A listing that GET /api/v1/check answers BLOCK for is left out and counted in excluded_block. Listings with WARN come after the ones with ALLOW. check holds that answer for each row. vet402 checks the first candidates up to the limit, three more when one of them is not ALLOW, and reads up to two more times when a BLOCK leaves the top. Candidates that were checked and not shown are counted in checked_not_shown. " +
  FIND_RULE_COUNT +
  " rank is that order, starting at 1. next is the rank to call when the one before it does not deliver, and is null on the last. call_with names the HTTP method and URL, and an example query or body when one is recorded.";

/** The rule of one answer. With limit it names the number that was applied. */
function findRuleFor(limit: number | null): string {
  if (limit === null) return FIND_RULE;
  return FIND_RULE.replace(FIND_RULE_COUNT, `This request set limit to ${limit}, so at most ${limit} ${limit === 1 ? "is" : "are"} returned.`);
}

/** 毎回の答えに載せる 1 文。全文は explain=1 で返す（2026-12-28。全文は約 1,000 トークンあり、毎回同じ）。 */
export function findRuleSummary(limit: number, days: number = FIND_WINDOW_DAYS): string {
  return `Sellers that fit the job and delivered at least 80% of their paid tests in the last ${days} days, ordered by fit, currency pair and URL path, then by your symbols, then other words, they hold, then the 95% Wilson lower bound on the delivered share, then deliveries, then the latest paid test, and at most ${limit} ${limit === 1 ? "is" : "are"} returned.`;
}

/** GET /api/v1/find だけが、3 つとも渡す。有料の検索（/api/v1/paid/find）は渡さず、受ける入力も答えも今までどおり。 */
export type FindHandlerOptions = {
  /** limit（1 から FIND_LIMIT_MAX）を受ける。 */
  allowLimit?: boolean;
  /** api.exa.ai/search を https://api.exa.ai/search として読む。 */
  completeUrl?: boolean;
  /** rule を 1 文にして rule_url を足し、全文は explain=1 の時だけ返す。 */
  shortRule?: boolean;
  /** 30 日に 1 件も無い時に 90 日を読む。window_note を出せる GET /api/v1/find だけが渡す。 */
  lookBack?: boolean;
};

const FIND_LIMIT_ERROR = `limit must be sent once, as a whole number from 1 to ${FIND_LIMIT_MAX}, for example limit=5. Leave it out to get up to ${FIND_MAX_ALTERNATIVES} sellers.`;

const FIND_EXPLAIN_ERROR = "explain takes the value 1, for example explain=1. It returns the full ranking rule in rule. Leave it out to get one sentence.";

/** null: 送られていない。"invalid": 範囲外・小数・空・重複。 */
function parseFindLimit(searchParams: URLSearchParams): number | null | "invalid" {
  const sent = searchParams.getAll("limit");
  if (sent.length === 0) return null;
  if (sent.length > 1 || !/^[1-9]\d?$/.test(sent[0]!)) return "invalid";
  const n = Number(sent[0]);
  return n <= FIND_LIMIT_MAX ? n : "invalid";
}

/** 組み直した呼び出しが、この口の検査を通るか（400 の call に使う）。 */
function acceptsFindQuery(sent: URLSearchParams): boolean {
  // network は本体と同じに pay_network へ直してから見る。見ないと、断られる network を call に入れて返す。
  const alias = withNetworkAlias(sent);
  if ("conflict" in alias) return false;
  const query = alias.params;
  const url = query.get("url");
  const q = query.get("q");
  if ((url === null) === (q === null)) return false;
  if (url !== null ? !isHttpsAbsoluteUrl(url) : q!.trim().length < 3 || q!.trim().length > 80) return false;
  const pay = parsePayWith(query.get("pay_network"), payAssetForMaxUsd(query));
  return pay.ok && parseCallFilter(query, pay).ok && parseFindDiscoveryOptions(query).ok && parseFindLimit(query) !== "invalid" && (query.get("explain") ?? "1") === "1";
}

/** 400 の案内（queryFault）に渡す、無料の find の決まり。 */
export const findQueryRoute = (params: URLSearchParams): QueryRoute => ({
  path: "/api/v1/find",
  accepts: acceptsFindQuery,
  guess: guessedFindName,
  form: findQueryForm(params.keys()),
});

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
    "x-vet402-license": FIND_LICENSE,
    Link: [`<${FIND_LICENSE_URL}>; rel="license"`, `<${FIND_DOCS}>; rel="describedby"`].join(", "),
  };
}

function originAndPath(raw: string): string {
  const u = new URL(raw);
  u.username = "";
  u.password = "";
  return `${u.protocol}//${u.host}${u.pathname}`;
}

async function prepareFindListings(
  listings: FindListing[],
  discovery: ReturnType<typeof parseFindDiscoveryOptions> & { ok: true },
  db: Db | null,
  registry: RegistryLoadResult | null,
  termsOn: boolean,
): Promise<{
  listings: FindListing[];
  protectMeta?: Awaited<ReturnType<typeof buildFindProtectRankMeta>>;
}> {
  const { options } = discovery;
  if (!options.filterActive) return { listings };

  if (!registry) return { listings };
  let pool = listings;
  if (options.capabilityTags.length > 0) {
    pool = pool.filter((s) => listingMatchesCapabilityTags(s, options.capabilityTags));
  }
  if (options.protectSupportedFilter && !termsOn) {
    pool = pool.filter((s) => protectSupportedFromListingRegistration(resolveFindListingRegistration(registry, s)));
  }
  const beforeTerms = pool.slice();
  const protectMeta =
    protectRankingBlendEnabled() && registry
      ? await buildFindProtectRankMeta(db, beforeTerms, registry)
      : undefined;
  return { listings: pool, protectMeta };
}

/** 公開の有料試験が見えない掲載。MCP の untested と同じ読み方で、候補が頼んだ数に足りない時だけ（249・257）。読めなくても検索の答えは返す。 */
async function untestedOf(
  deps: FindDeps,
  checker: FindRowsChecker | null,
  input: string,
  job: ParsedJob,
  likes: string[],
  pathRegex: string | undefined,
  fxPairInUrl: true | undefined,
  pay: { payWith: PayWith; maxUsd: string | null } | null,
  listingMaxUsd: string | null,
): Promise<Record<string, unknown>> {
  if (!deps.findUntested) return {};
  try {
    const lists = await Promise.all(likes.map((like) => deps.findUntested!(like, pathRegex ? { pathRegex, ...(fxPairInUrl ? { fxPairInUrl } : {}) } : undefined)));
    const seen = new Set<string>();
    const fit = lists
      .flat()
      .filter(
        (s) =>
          !seen.has(s.url) &&
          seen.add(s.url) &&
          listingFit(s, job).kind === "full" &&
          (pay === null
            ? listingMaxUsd === null ||
              (() => {
                const price = listingPriceUsd(s.priceAmount, s.priceAsset, s.network);
                return price !== null && price <= Number(listingMaxUsd);
              })()
            : listedWithin(s, pay)),
      );
    const rows = untestedByFit(input, fit, job).slice(0, UNTESTED_SHOWN);
    const checks = checker && rows.length > 0 ? await checker(rows.map((s) => ({ observatoryId: s.observatoryId, url: s.url, method: null, network: s.network }))) : null;
    const shown = rows.filter((s) => checks?.get(s.observatoryId)?.recommendation !== "BLOCK");
    if (shown.length === 0) return {};
    return {
      untested: shown.map((s) => ({ url: s.url, seller_description: freeDescription(s.description), text_source: "seller" as const, price_usd: listingPriceUsd(s.priceAmount, s.priceAsset, s.network), network: s.network, record_url: recordUrlOf(s.observatoryId), ...pathTemplateField(s.url) })),
      untested_note: `${pathRegex && fit.length > shown.length ? `${fit.length} listings fit these words and show no paid test now. untested shows ${shown.length}. This answer cannot say whether they deliver.` : "vet402 shows no paid test of these listings now, so this answer cannot say whether they deliver."}${pay ? " The network and price are from the listing." : listingMaxUsd ? " The price is from the listing." : ""} Check one before you pay it.`,
    };
  } catch (error) {
    logServerErrorSafe("find_untested", error);
    return {};
  }
}
const UNTESTED_SHOWN = 3;
/** 無料の答えに載せる売り手の説明の長さ。既定の件数の答えを 2,000 トークン以下に収める。並び・注・判定は元の説明の全部を読む。 */
export const FREE_DESCRIPTION_CHARS = 240;
/** 失敗しても請求する・見本を返す、という売り手の注意。これがある説明は短くしない（払う前に読む物なので）。 */
const CHARGE_WARNING = /\b(?:still|also) (?:be )?(?:charged|billed)\b|\b(?:billed|charged) per attempt\b|\b(?:charged|billed|settles?)\b[^.;]{0,60}\beven (?:if|when)\b|\band is charged\b|\b(?:no refunds?|non-refundable|not refunded)\b|\breturns the demo\b/i;
const freeDescription = (d: string | null) => sellerDescription(d, CHARGE_WARNING.test(d ?? "") ? undefined : FREE_DESCRIPTION_CHARS);

/** 掲載に書いてある網・資産・値段が、送られた条件に入るか。402 とは照合していない（untested_note が言う）。 */
function listedWithin(s: FoundListing, { payWith, maxUsd }: { payWith: PayWith; maxUsd: string | null }): boolean {
  const asset = payWith.network.startsWith("eip155:") ? s.priceAsset?.toLowerCase() : s.priceAsset;
  if (!s.network || !asset || canonicalNetworkId(s.network) !== payWith.network || !payWith.assets.includes(asset)) return false;
  const price = listingPriceUsd(s.priceAmount, s.priceAsset, s.network);
  return maxUsd === null || (price !== null && price <= Number(maxUsd));
}

/** 頼んだ語の無い行の注と、頼んだ入力を取ると読めない行の注。欄は 1 つ。 */
function rowMatchNote(q: string, s: FindListing, match: readonly string[], terms: readonly string[]): { match_note?: string } {
  const said = [matchNote(match, terms).match_note, inputNote(q, s)].filter((t): t is string => typeof t === "string");
  return said.length > 0 ? { match_note: said.join(" ") } : {};
}

/** 使わなかった語がある時は、候補があっても近い用途の名を出す（270）。 */
function closestOf(q: string, unread: readonly string[], terms: readonly string[]): { closest_jobs?: string[] } {
  const near = unread.length > 0 ? closestJobsOf(q, terms) : [];
  return near.length > 0 ? { closest_jobs: near } : {};
}

export async function handleFind(request: Request, deps: FindDeps, options: FindHandlerOptions = {}): Promise<Response> {
  const url = new URL(request.url);
  const baseHeaders: Record<string, string> = {};
  if (options.completeUrl) {
    const alias = withNetworkAlias(url.searchParams);
    if ("conflict" in alias) return json(request, 400, { error: "invalid_query", expected: "network", message: alias.conflict, allowed: freeFindQueryKeys(new URL(request.url).searchParams), documentation: FIND_DOCS }, baseHeaders);
    url.search = alias.params.toString();
  }

  const limit = options.allowLimit ? parseFindLimit(url.searchParams) : null;
  if (limit === "invalid") {
    return json(
      request,
      400,
      { error: "invalid_query", expected: "limit", message: FIND_LIMIT_ERROR, documentation: FIND_DOCS },
      baseHeaders,
    );
  }
  // 送られた時だけ答えに載せる。省略した答えは欄も文も変えない。
  const limitField = limit === null ? {} : { limit };
  const cap = limit ?? FIND_MAX_ALTERNATIVES;
  const explain = url.searchParams.get("explain");
  const ruleFields = (days: number = FIND_WINDOW_DAYS) => !options.shortRule
    ? { rule: findRuleFor(limit) }
    : { rule: explain !== "1" ? findRuleSummary(cap, days) : `${findRuleFor(limit)}${days === FIND_WINDOW_DAYS ? "" : ` This answer uses the last ${days} days and the _${days}d counts.`}`, rule_url: FIND_METHOD_URL };

  // 戻る条件は無料の find だけが読む。有料の find の答えは、旗が入でも変えない。
  const termsOn = options.completeUrl === true && protectTermsDisplayEnabled();
  const allowedQuery = options.completeUrl ? freeFindQueryKeys(url.searchParams) : [...allowedFindQueryKeys(url.searchParams, termsOn)];
  // completeUrl は無料の find だけが渡す。有料の find の 400 は変えない。
  const badQuery = rejectUnknownQuery(url.searchParams, allowedQuery, baseHeaders, options.completeUrl ? findQueryRoute(url.searchParams) : undefined);
  if (badQuery) {
    const body = await badQuery.json();
    return json(request, 400, { ...body, documentation: FIND_DOCS }, baseHeaders);
  }

  if (options.shortRule && explain !== null && explain !== "1") {
    return json(request, 400, { error: "invalid_query", expected: "explain", message: FIND_EXPLAIN_ERROR, documentation: FIND_DOCS }, baseHeaders);
  }

  const discoveryParse = parseFindDiscoveryOptions(url.searchParams, termsOn);
  if (!discoveryParse.ok) {
    if (discoveryParse.error === "invalid_capability_tag") {
      return json(
        request,
        400,
        {
          error: "invalid_capability_tag",
          unknown: discoveryParse.unknown,
          unknown_count: discoveryParse.unknown_count,
          allowlist_url: FIND_CAPABILITY_TAGS_DOCS,
          documentation: FIND_DOCS,
        },
        baseHeaders,
      );
    }
    if (discoveryParse.error === "discovery_filter_unavailable") {
      return json(
        request,
        400,
        {
          error: "invalid_query",
          reason_code: discoveryParse.reason_code,
          message: ERROR_TEXT.protect_ranking_blend_disabled,
          allowed: [...allowedQuery],
          documentation: FIND_DOCS,
        },
        baseHeaders,
      );
    }
    return json(
      request,
      400,
      { error: "invalid_query", allowed: [...allowedQuery], documentation: FIND_DOCS },
      baseHeaders,
    );
  }
  const discovery = discoveryParse;

  const payParse = parsePayWith(url.searchParams.get("pay_network"), payAssetForMaxUsd(url.searchParams, options.shortRule));
  const callParse = parseCallFilter(url.searchParams, payParse, options.shortRule);
  for (const parsed of [callParse, payParse]) {
    if (parsed.ok) continue;
    return json(
      request,
      400,
      { error: parsed.error, reason: parsed.reason, message: options.shortRule ? payFilterMessage({ reason: parsed.reason, pay_network: url.searchParams.get("pay_network"), max_usd: url.searchParams.get("max_usd") }) : PAY_FILTER_MESSAGE, documentation: FIND_DOCS },
      baseHeaders,
    );
  }
  if (!payParse.ok || !callParse.ok) throw new Error("find: unreachable");
  const payWith = payParse.value;
  const callFilter: CallFilterActive | null = callParse.value;
  const emptyCallFilter: Record<string, unknown> = callFilter
    ? { ...(callFilter.call ? { call: callFilter.call } : {}), max_usd: callFilter.maxUsd, left_out: emptyLeftOut(), ...(options.shortRule ? { kept: 0 } : {}) }
    : {};
  const emptyPayWith = payWith ? { pay_with: payWithSummary(payWith, 0, 0) } : {};

  const urlSent = url.searchParams.get("url");
  const urlRaw = urlSent !== null && options.completeUrl ? completeHttpsUrl(urlSent) : urlSent;
  const qRaw = url.searchParams.get("q");
  const hasUrl = urlRaw !== null;
  const hasQ = qRaw !== null;
  if ((hasUrl && hasQ) || (!hasUrl && !hasQ)) {
    return json(
      request,
      400,
      { error: "invalid_query", allowed: [...allowedQuery], documentation: FIND_DOCS },
      baseHeaders,
    );
  }

  let basis: "url" | "q";
  let input: string;
  let job: ParsedJob;
  let excludeUrl: string | null = null;

  if (hasUrl) {
    if (!urlRaw || !isHttpsAbsoluteUrl(urlRaw)) {
      return json(
        request,
        400,
        { error: "invalid_url", message: options.completeUrl ? ERROR_TEXT.invalid_url : ABSOLUTE_URL_ERROR, documentation: FIND_DOCS },
        baseHeaders,
      );
    }
    basis = "url";
    // 共有キャッシュに載る本文へ、貼った URL のクエリ・userinfo・hash を写さない（鍵やメールが入りうる）。
    input = originAndPath(urlRaw);
    excludeUrl = urlRaw;
    job = jobOfPath(urlRaw);
  } else {
    const q = (qRaw ?? "").trim();
    if (q.length < 3 || q.length > 80) {
      return json(
        request,
        400,
        { error: "invalid_query", allowed: [...allowedQuery], documentation: FIND_DOCS },
        baseHeaders,
      );
    }
    basis = "q";
    input = redactFindInput(q);
    job = jobOf(q);
    // 記号の順番と、URL の query の通貨の組は、無料の答えだけ。有料の答えの候補と並びは変えない。
    if (!options.shortRule) {
      delete job.symbols;
      job.pathOnly = true;
    }
  }
  // 用途が 1 つも読めない文は、句そのもの（speech to text）を持つ掲載だけを探す。無ければ「読めなかった」と答える。
  const phraseJob = basis === "q" && job.terms.length === 0 ? phraseJobOf(input) : null;
  const unread = basis === "q" ? unreadWordsOf(input, phraseJob ? { ...job, terms: [] } : job) : [];
  const readJob = job;
  if (phraseJob) job = phraseJob;
  else if (options.shortRule && unread.length > 0) job = { ...job, leftover: unread };
  const queryTerms = job.terms;

  const emptyAnswer = (asOf: string): Response =>
    signedJson(
      request,
      {
        basis,
        input,
        query_terms: readJob.terms,
        ...(unread.length > 0 ? { words_not_used: unread } : {}),
        ...(readJob.terms.length === 0 ? { known_jobs: [...KNOWN_JOBS] } : {}),
        alternatives: [],
        no_match: noMatchOf({
          again: options.shortRule === true,
          q: basis === "q" ? input : null,
          terms: readJob.terms,
          filtered: payWith !== null || callFilter?.listingPriceOnly === true || discovery.options.filterActive,
        }),
        ...ruleFields(),
        method_url: FIND_METHOD_URL,
        window_days: FIND_WINDOW_DAYS,
        rate_formula: FIND_RATE_FORMULA,
        rules_version: publicRulesVersion(new Date(asOf)),
        as_of: asOf,
        license: FIND_LICENSE,
        ...limitField,
        ...emptyPayWith,
        ...emptyCallFilter,
      },
      { headers: withNoindex(successHeaders(asOf, baseHeaders)) },
    );

  if (queryTerms.length === 0) return emptyAnswer(new Date().toISOString());

  try {
    const plan = readPlanOfJob(job);
    const { likes, pathRegex } = plan;
    // 通貨の組の読みと残った語の順番は無料の答えだけ。有料の答えの候補と並びは変えない。
    const fxPairInUrl = options.shortRule ? plan.fxPairInUrl : undefined;
    if (likes.length === 0) return emptyAnswer(new Date().toISOString());

    const widePool =
      discovery.options.extended ||
      (termsOn && discovery.options.protectSupportedFilter);
    const baseReadCtx: FindAlternativesReadContext | undefined = widePool
      ? {
          requireCapabilityTagsTable:
            discovery.options.filterActive && discovery.options.capabilityTags.length > 0,
          includeCapabilityTags: discovery.options.extended,
          discoveryFilterActive: discovery.options.filterActive,
          termsFilterActive: termsOn && discovery.options.protectSupportedFilter,
        }
      : undefined;
    // 払える出品に絞るときは、用途の語ごとに PAY_WITH_POOL_SIZE 件まで読む（pool.ts）。
    const readCtx: FindAlternativesReadContext | undefined =
      payWith || pathRegex
        ? { ...baseReadCtx, ...(payWith ? { payWithActive: true } : {}), ...(pathRegex ? { pathRegex } : {}), ...(fxPairInUrl ? { fxPairInUrl } : {}) }
        : baseReadCtx;
    const found = await listingsForLikes(likes, deps.findAlternatives, readCtx);
    const asOf = found.fetchedAt;
    const db = deps.db !== undefined ? deps.db : getDb();
    const registryLoad = discovery.options.extended
      ? await (deps.protectRegistrationForRequest ?? loadSellerProtectRegistration)()
      : null;
    const registry = registryLoad?.registry ?? null;
    if (discovery.options.protectSupportedFilter && !termsOn && registry?.ok === false) {
      return json(
        request,
        503,
        { ...protectUnavailableBody("bridge_unavailable"), documentation: FIND_DOCS },
        baseHeaders,
      );
    }
    const { listings: poolBeforeTerms, protectMeta: filterMeta } = await prepareFindListings(
      found.listings,
      discovery,
      db,
      registry,
      termsOn,
    );
    const protectMeta =
      discovery.options.extended && registry
        ? filterMeta ?? (await buildFindProtectRankMeta(db, poolBeforeTerms, registry))
        : filterMeta;
    const { protectFindRankingForListings } = await import("@/lib/protect/request-evidence");
    const protectRanking = !discovery.options.extended
      ? null
      : protectMeta
        ? protectFindRankingFromMeta(protectMeta)
        : await protectFindRankingForListings(poolBeforeTerms);
    const checker: FindRowsChecker | null = deps.checkRows ?? (db ? checkFindRows : null);
    // 戻る条件の絞り込みは、上位だけでなく読んだ全部にかける。上位だけで見て「1つも無い」と答えないため。
    const termsFilterActive = termsOn && discovery.options.protectSupportedFilter;
    const askedNetwork = payWith?.network ?? null;
    const askedFor = options.shortRule && basis === "q" ? input : null;

    const poolAfterTerms = async (listings: FindListing[]): Promise<FindListing[]> => {
      if (!termsFilterActive) return listings;
      const kept = await filterFindListingsByProtectTerms(listings, Date.now(), () => BEFORE_VERDICT, askedNetwork);
      if (!kept.ok && kept.kind === "unavailable") throw new ProtectTermsFindUnavailableError();
      return kept.ok ? kept.listings : [];
    };

    let deliveryWindowDays = FIND_WINDOW_DAYS;
    let listingsPool = await poolAfterTerms(poolBeforeTerms);
    let pass = await runFindRankPass({
      pool: listingsPool,
      asOf,
      excludeUrl,
      job,
      cap,
      payWith,
      callFilter,
      protectRanking,
      termsFilterActive,
      checker,
      askedFor,
      optionsShortRule: options.shortRule === true,
      emptyCallFilter,
      db,
      depsPayWithRecords: deps.payWithRecords,
      depsDeclaredSchemas: deps.declaredSchemas,
      depsListingDetails: deps.listingDetails ?? (db ? (ids, days = FIND_WINDOW_DAYS) => readListingDetails(db, ids, days) : undefined),
      depsCheckDeadlineMs: deps.checkDeadlineMs,
      payWindowDays: deliveryWindowDays,
    });

    const tryFallback =
      findMayUseFallbackWindow(
        options.shortRule === true && options.lookBack === true,
        basis,
        payWith,
        callFilter,
        discovery.options.filterActive,
        pass.picked?.excludedBlock,
        phraseJob !== null,
        pass.rankedList.length,
      );
    if (tryFallback) {
      deliveryWindowDays = FIND_FALLBACK_WINDOW_DAYS;
      const winCtx: FindAlternativesReadContext | undefined = readCtx
        ? { ...readCtx, windowDays: deliveryWindowDays }
        : { windowDays: deliveryWindowDays };
      const found90 = await listingsForLikes(likes, deps.findAlternatives, winCtx);
      const prep90 = await prepareFindListings(found90.listings, discovery, db, registry, termsOn);
      listingsPool = await poolAfterTerms(triedOnlyBefore30Days(prep90.listings, found90.fetchedAt));
      const pass90 = await runFindRankPass({
        pool: listingsPool,
        asOf: found90.fetchedAt,
        excludeUrl,
        job,
        cap,
        payWith,
        callFilter,
        protectRanking,
        termsFilterActive,
        checker,
        askedFor,
        optionsShortRule: options.shortRule === true,
        emptyCallFilter,
        db,
        depsPayWithRecords: deps.payWithRecords,
        depsDeclaredSchemas: deps.declaredSchemas,
        depsListingDetails: deps.listingDetails ?? (db ? (ids, days = FIND_WINDOW_DAYS) => readListingDetails(db, ids, days) : undefined),
        depsCheckDeadlineMs: deps.checkDeadlineMs,
        payWindowDays: deliveryWindowDays,
      });
      // 90 日でも 0 件なら、30 日の答えを丸ごと返す（90 日側の BLOCK の数や理由を混ぜない）。
      if (pass90.rankedList.length > 0) pass = pass90;
      else deliveryWindowDays = FIND_WINDOW_DAYS;
    }

    const { rankedList, picked, payRecords, payWithTop, callFilterTop, fitCount, left, protectFilterEmpty } = pass;
    let protectPreviews = pass.protectPreviews;
    const responseAsOf = deliveryWindowDays === FIND_FALLBACK_WINDOW_DAYS ? pass.asOf : asOf;
    const protectTermsNoMatch = protectFilterEmpty ? protectTermsFindNoMatchBody().no_match : null;
    if (termsOn && !termsFilterActive && picked) {
      protectPreviews = await protectPreviewsForRows(rankedList, Date.now(), (s) => findListingVerdict(picked.checks.get(s.observatoryId) ?? null), askedNetwork);
    }
    const protectById = protectPreviews;
    const excludedBlock = picked ? { excluded_block: picked.excludedBlock, checked_not_shown: picked.notShown } : {};
    if (phraseJob && rankedList.length === 0 && !picked?.excludedBlock && !protectFilterEmpty) return emptyAnswer(responseAsOf);
    const detailReader: ListingDetailReader | null =
      deps.listingDetails
        ? (ids) => deps.listingDetails!(ids, deliveryWindowDays)
        : db ? (ids) => readListingDetails(db, ids, deliveryWindowDays) : null;
    const details = await listingDetailsOrEmpty(detailReader, rankedList.map((s) => s.observatoryId));

    const untested =
      options.shortRule && basis === "q" && !callFilter?.call && !phraseJob && !discovery.options.filterActive && rankedList.length < cap
        ? await untestedOf(
            deps,
            checker,
            input,
            job,
            likes,
            pathRegex,
            fxPairInUrl,
            payWith ? { payWith, maxUsd: callFilter?.maxUsd ?? null } : null,
            callFilter?.listingPriceOnly ? callFilter.maxUsd : null,
          )
        : {};
    const elsewhere =
      options.shortRule && basis === "q" && payWith && rankedList.length === 0 && !discovery.options.filterActive
        ? await deliveredOnOtherNetworks({ asked: payWith.network, pool: poolBeforeTerms, job, details: detailReader, checker })
        : {};
    const rowMatches = options.shortRule && basis === "q" ? rankedList.map((s) => matchWordsOf(input, s)) : [];
    const unused = wordsNotInFirst(unread, rowMatches);
    const payWithObj = payWithTop && "pay_with" in payWithTop ? (payWithTop.pay_with as { price_note?: string }) : undefined;
    const payWithPriceNote = options.shortRule && typeof payWithObj?.price_note === "string" ? payWithObj.price_note : undefined;

    const alternatives = rankedList.map((s, i) => {
          const judged = findJudgedAttempts(s);
          const wilson = wilsonLower(s.delivered30d, judged);
          const meta = protectMeta?.get(s.resourceKey.toLowerCase());
          const detail = details?.get(s.observatoryId);
          const base = {
            url: s.url,
            seller_description: options.shortRule ? freeDescription(s.description) : sellerDescription(s.description),
            text_source: "seller" as const,
            // 払う網を名指しした時は、その網の 402 の額（掲載の先頭の網の額と違うことがある）。
            price_usd: options.shortRule && payRecords && payWith ? payWithPriceUsd(payRecords.get(s.observatoryId)!, payWith) : listingPriceUsd(s.priceAmount, s.priceAsset, s.network),
            ...(options.shortRule ? priceNote(s) : {}),
            network: s.network,
            // 払う網を名指しした時は、全部の網の合計より先に、その網の数。
            ...(options.shortRule && payWith && detail ? { delivered_on_pay_network_30d: deliveredOn(detail.deliveredByNetwork, payWith.network) } : {}),
            ...(deliveryWindowDays === FIND_FALLBACK_WINDOW_DAYS
              ? {
                  delivered_30d: 0,
                  paid_attempts_30d: 0,
                  result_unseen_30d: 0,
                  delivered_90d: s.delivered30d,
                  paid_attempts_90d: s.paidAttempts30d,
                  result_unseen_90d: s.resultUnseen30d ?? 0,
                  delivered_rate: `${s.delivered30d} of ${judged} in 90 days`,
                  delivered_rate_pct: pct1(s.delivered30d, judged),
                  ...(detail ? { delivered_by_network_90d: detail.deliveredByNetwork } : {}),
                }
              : {
                  delivered_30d: s.delivered30d,
                  paid_attempts_30d: s.paidAttempts30d,
                  result_unseen_30d: s.resultUnseen30d ?? 0,
                  ...(options.shortRule ? { delivered_rate: `${s.delivered30d} of ${judged}` } : {}),
                  delivered_rate_pct: pct1(s.delivered30d, judged),
                  ...(detail ? { delivered_by_network: detail.deliveredByNetwork } : {}),
                }),
            ...(detail?.lastDeliveredAt ? { last_delivered_at: detail.lastDeliveredAt } : {}),
            last_paid_test_at: s.lastAttemptAt,
            ...(options.shortRule && detail?.lastDeliveredNetwork ? { last_delivered_network: detail.lastDeliveredNetwork } : {}),
            ...(options.shortRule ? lastDeliveredPaidFields(detail) : {}),
            record_url: recordUrlOf(s.observatoryId),
            ...(picked ? { check: (options.shortRule ? shownCheck : paidShownCheck)(picked.checks.get(s.observatoryId)!) } : {}),
            ...(options.shortRule ? shownOthers(picked?.checks.get(s.observatoryId)) : {}),
            ...(options.shortRule && basis === "q" ? { match: rowMatches[i]!, ...rowMatchNote(input, s, rowMatches[i]!, queryTerms), ...rowGaps(input, unread, rowMatches[i]!, queryTerms, s.url) } : {}),
            ...(options.shortRule && queryTerms.includes("exchange rate") && fxPairOf(s.url) ? { pair: fxPairOf(s.url)! } : {}),
            rank: i + 1,
            next: i + 1 < rankedList.length ? i + 2 : null,
            call_with: details === null ? callWithUnreadable(s) : options.shortRule ? namedUnmarked(callWithFor(s, detail?.declared)) : withoutChoiceTotals(callWithFor(s, detail?.declared)),
          };
          const payFields = payRecords ? payWithPublicFields(payRecords.get(s.observatoryId)!) : {};
          const protectFields = protectById.get(s.observatoryId);
          if (!discovery.options.extended) return { ...base, ...payFields, ...(protectFields ? { protect_terms: protectFields } : {}) };
          return {
            ...base,
            ...payFields,
            wilson_lower_bound: wilson,
            protect_adjusted_lower_bound: meta?.protect_adjusted_lower_bound ?? wilson,
            protect_supported: meta?.protect_supported ?? false,
            ...capabilityTagsPublicFields(s),
            ...(protectFields ? { protect_terms: protectFields } : {}),
          };
        });

    return signedJson(
      request,
      {
        basis,
        input,
        query_terms: queryTerms,
        ...(options.shortRule && basis === "q" ? searchedAs(input, queryTerms, rankedList.length > 0) : {}),
        ...(unused.length > 0 && !phraseJob ? { words_not_used: unused, ...(options.shortRule && rankedList.length > 0 ? { words_not_used_note: WORDS_NOT_USED_NOTE } : {}) } : {}),
        ...(options.shortRule && basis === "q" && !phraseJob && rankedList.length > 0 ? { ...queryTermsNote(queryTerms, unread, unused), ...closestOf(input, unread, queryTerms) } : {}),
        ...findPriceUsdNote(alternatives, payWithPriceNote),
        alternatives,
        ...(rankedList.length > 0
          ? { how_to_use: payWith ? FIND_HOW_TO_USE_PAY : FIND_HOW_TO_USE }
          : {
              no_match:
                protectTermsNoMatch ??
                noMatchOf({
                  again: options.shortRule === true,
                  q: basis === "q" ? input : null,
                  terms: queryTerms,
                  filtered: options.shortRule
                    ? filteredOut({
                        payWith: payWith !== null,
                        listingMaxUsd: callFilter?.listingPriceOnly === true,
                        fit: fitCount,
                        otherFilters: discovery.options.filterActive,
                      })
                    : payWith !== null || discovery.options.filterActive,
                  blocked: picked?.excludedBlock,
                }),
            }),
        ...untested,
        ...excludedBlock,
        ...(options.shortRule && picked && rankedList.length > 0 ? moreSellers(picked.more, picked.next) : {}),
        ...(options.shortRule && picked ? fewerThanLimit({ shown: rankedList.length, limit: cap, blocked: picked.excludedBlock, more: picked.more, days: deliveryWindowDays, ...left }) : {}),
        ...ruleFields(deliveryWindowDays),
        method_url: FIND_METHOD_URL,
        window_days: deliveryWindowDays,
        ...(deliveryWindowDays === FIND_FALLBACK_WINDOW_DAYS ? { window_note: FIND_WINDOW_NOTE_90 } : {}),
        rate_formula: FIND_RATE_FORMULA,
        rules_version: publicRulesVersion(new Date(responseAsOf)),
        as_of: responseAsOf,
        license: FIND_LICENSE,
        ...limitField,
        ...payWithTop,
        ...callFilterTop,
        ...elsewhere,
      },
      { headers: withNoindex(successHeaders(responseAsOf, baseHeaders)) },
    );
  } catch (error) {
    if (error instanceof CapabilityTagsTableMissingError) {
      return json(
        request,
        503,
        { error: "temporarily_unavailable", reason: error.code, documentation: FIND_DOCS },
        baseHeaders,
      );
    }
    if (error instanceof FindCheckUnreadableError) return json(request, 503, { ...FIND_CHECK_UNREADABLE, documentation: FIND_DOCS }, baseHeaders);
    if (error instanceof ProtectTermsFindUnavailableError) {
      return json(request, 503, { ...protectTermsFindUnavailableBody(), documentation: FIND_DOCS }, baseHeaders);
    }
    logServerErrorSafe("find", error);
    return json(request, 503, { error: "temporarily_unavailable" }, baseHeaders);
  }
}