// 402 を検査して ALLOW / WARN / BLOCK のどれか一つを返す。新しい判定語は作らない。
import {
  assetRelation,
  atomicAmountOk,
  canonicalNetwork,
  isKnownMainnet,
  isKnownTestnet,
  isSolanaNetwork,
  needsAccountReadiness,
  payToOk,
  pinnedAssetFor,
  quoteAtomic,
  READABLE_SCHEMES,
  RLUSD_ISSUER,
  solanaFeePayerOk,
  usdAtomic,
  type PinnedAsset,
} from "./assets";
import { amountText, offerAmountOf } from "@/lib/answer-summary/amount";
import { shownSellerUrl } from "@/lib/short-url/seller-url";
import { publicChainLabel } from "@/lib/observatory/chains";
import { howToFix, retestFor } from "./fix-steps";
import {
  CHECK_IDS,
  checkLabel,
  DIAGNOSE_WHAT_THIS_CHECKED,
  diagnosePaymentRecordText,
  fixFor,
  not402Text,
  RESOURCE_QUERY_FIX,
  RESOURCE_QUERY_STEP,
  INPUT_DECLARATION_ID,
  SKIP_CATALOG,
  SKIP_INPUT_DECLARATION,
  SKIP_NOT_402,
  SKIP_READINESS,
  SKIP_READINESS_UNREAD,
  SKIP_SIGNING,
  SKIP_SOLANA,
  SKIP_UNREADABLE,
  type CheckId,
  type CheckStatus,
  type Verdict,
} from "./copy";
import { bodyOffersInHeader, bodyOffersUnclear, decodeHeader, parseChallengeText, resourceGap, resourceUrls, sameResource, type ParsedAccept, type ParsedChallenge, type ResourceGap } from "./parse";
import { frontPageHost } from "@/lib/resolve/front-page";
import type { Readiness } from "./readiness";
import { lacksSigningParams, offerLabel, signingWarnText, signsEip3009 } from "./signing";

export type RecommendedAccept = {
  scheme: string;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  /** USDC 系の 6 桁ドル原子。JPYC の accept には付けない。 */
  usd_atomic: string;
};

export type QuotedAccept = {
  scheme: string;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  quote_atomic: string;
  asset_kind: PinnedAsset["kind"];
};

export type DiagnoseCheck = {
  id: CheckId;
  /** Human label for the check. The id asset_usdc still means pinned settlement asset (USDC or JPYC). */
  label: string;
  status: CheckStatus;
  fix: string;
  how_to_fix: string | null;
};
export type NotChecked = { id: string; reason: string };

export type DiagnoseCatalog = { listed: boolean; check_url: string | null };

export type DiagnoseBody = {
  /** この答えが調べた物（402 の書式だけ）。verdict より先に置く。 */
  what_this_checked: string;
  /** 購入の記録は読んでいないことと、その読み先。 */
  payment_record: string;
  verdict: Verdict;
  /** verdict と同じ結果を、check の判定と違う語で。why は通らなかった検査と、402 のどの提示か。 */
  format: { result: "PASS" | "FIX"; why: string[] };
  recommended_accept: RecommendedAccept | null;
  /** 固定資産として読めた最安の accept（購入不可でも表示する）。 */
  quoted_accept: QuotedAccept | null;
  /** network を送られず、推奨の検査を通る提示が 2 つ以上の網にある時だけ。網ごとの最安の額。 */
  offers_by_network?: Record<string, string>;
  /** recommended_accept と quoted_accept の違いの説明。どちらも無ければ null。 */
  accept_note: string | null;
  /** 読めたが vet402 がまだ買わない資産・チェーンのときの公開英文。 */
  purchase_note: string | null;
  /** WARN when vet402 read a pinned accept it does not purchase yet (for example unsupported_asset). */
  reason_codes: string[];
  checks: DiagnoseCheck[];
  checked: CheckId[];
  not_checked: NotChecked[];
  as_of: string;
  catalog: DiagnoseCatalog | null;
  http_status: number | null;
  retest: { rerun_url: string; request_url: string; how: string } | null;
};

export type JudgeInput = {
  requestedUrl: string;
  method: "GET" | "POST";
  httpStatus: number | null;
  headers: Headers;
  bodyText: string;
  now: Date;
  catalog: DiagnoseCatalog | null;
  readiness?: Record<string, Readiness>;
  /** 本文が読む上限を超えて、途中までしか読めていない。 */
  bodyCut?: boolean;
  /** 呼び手が払う網（CAIP-2）。2 つの提示の欄だけをその網に絞る。判定と検査は 402 の全部のまま。 */
  network?: string;
};

const CAIP_RE = /^[a-z0-9]{3,8}:[^\s:]{1,128}$/;

function feePayerOf(accept: ParsedAccept): string | null {
  const value = accept.extra?.feePayer;
  return typeof value === "string" ? value : null;
}

function issuerOf(accept: ParsedAccept): string | null {
  const value = accept.extra?.issuer;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function worst(statuses: CheckStatus[]): CheckStatus {
  if (statuses.includes("fail")) return "fail";
  if (statuses.includes("warn")) return "warn";
  if (statuses.includes("info")) return "info";
  return "pass";
}

function networkStatus(accept: ParsedAccept): CheckStatus {
  if (!accept.network) return "fail";
  const caip = canonicalNetwork(accept.network);
  if (!isKnownMainnet(accept.network) && !isKnownTestnet(accept.network)) return "fail";
  if (caip !== accept.network || !CAIP_RE.test(accept.network)) return "warn";
  return "pass";
}

function assetStatus(accept: ParsedAccept): CheckStatus {
  const relation = assetRelation(accept.network, accept.asset);
  if (relation === "mixup") return "fail";
  if (relation === "unknown") return "warn";
  if (canonicalNetwork(accept.network) === "xrpl:0") {
    const issuer = issuerOf(accept);
    if (!issuer) return "warn";
    if (issuer !== RLUSD_ISSUER) return "fail";
  }
  return "pass";
}

function schemeStatus(accept: ParsedAccept): CheckStatus {
  if (!accept.scheme) return "fail";
  if (READABLE_SCHEMES.has(accept.scheme.toLowerCase())) return "pass";
  return "info";
}

function solanaStatus(accept: ParsedAccept): CheckStatus {
  return solanaFeePayerOk(accept.payTo, feePayerOf(accept)) ? "pass" : "fail";
}

function testnetStatus(accepts: ParsedAccept[]): CheckStatus {
  const testnets = accepts.filter((accept) => isKnownTestnet(accept.network)).length;
  if (testnets === 0) return "pass";
  if (testnets === accepts.length) return "fail";
  return "warn";
}

export function headerChallenge(headers: Headers): { present: boolean; parsed: ParsedChallenge | null } {
  const raw = headers.get("payment-required");
  if (raw === null || raw.trim() === "") return { present: false, parsed: null };
  const text = decodeHeader(raw);
  return { present: true, parsed: text ? parseChallengeText(text) : null };
}

/** 本文がヘッダの提示の一部だけなら通す。本文にしか無い提示があれば断る。診断の行と支払いの道が同じ基準を使う。 */
function headerBodyStatus(
  bodyText: string,
  body: ParsedChallenge | null,
  header: { present: boolean; parsed: ParsedChallenge | null },
  agree: (body: ParsedChallenge, header: ParsedChallenge) => boolean,
): CheckStatus {
  if (!header.present) return "pass";
  if (!header.parsed?.versionOk) return "fail";
  if (bodyText.trim() === "") return "pass";
  // A body with no accepts (for example {"error":"..."}) is not a second challenge to compare.
  if (!body || body.accepts.length === 0) return "pass";
  if (!body.versionOk) return "fail";
  return agree(body, header.parsed) ? "pass" : "fail";
}

function resourceStatus(challenge: ParsedChallenge, requestedUrl: string): CheckStatus {
  const urls = resourceUrls(challenge);
  if (urls.length === 0) return "warn";
  return urls.every((url) => sameResource(url, requestedUrl)) ? "pass" : "fail";
}

const sameButQueryGap = (gap: ResourceGap) => gap === "none" || gap === "query";
const sameButQueryResource = (a: string, b: string) => sameButQueryGap(resourceGap(a, b));

function resourceBlocksPay(challenge: ParsedChallenge, requestedUrl: string): boolean {
  const urls = resourceUrls(challenge);
  return urls.some((url) => !sameButQueryResource(url, requestedUrl));
}

type PayChallengeSlice = Pick<JudgeInput, "httpStatus" | "headers" | "bodyText" | "requestedUrl">;

function payChallengeChosen(input: PayChallengeSlice): ParsedChallenge | null {
  if (input.httpStatus !== 402) return null;
  const body = parseChallengeText(input.bodyText);
  const header = headerChallenge(input.headers);
  const compared =
    header.present && bodyOffersUnclear(body) ? "fail" : headerBodyStatus(input.bodyText, body, header, bodyOffersInHeader);
  const headerAgrees = compared === "pass" && header.parsed?.versionOk === true && (header.parsed.accepts.length ?? 0) > 0;
  if (headerAgrees && header.parsed) return header.parsed;
  if (compared === "fail") return null;
  if (body?.versionOk) return body;
  return header.parsed?.versionOk ? header.parsed : null;
}

/** 承認払いが live 402 から提示を選べない理由（402 以外は null）。 */
export type ApprovalPayBlock = "unreadable" | "header_body" | "resource";

export function approvalPayBlock(input: PayChallengeSlice): ApprovalPayBlock | null {
  if (input.httpStatus !== 402) return null;
  const body = parseChallengeText(input.bodyText);
  const header = headerChallenge(input.headers);
  const compared =
    header.present && bodyOffersUnclear(body) ? "fail" : headerBodyStatus(input.bodyText, body, header, bodyOffersInHeader);
  if (compared === "fail") return "header_body";
  const chosen = payChallengeChosen(input);
  if (!chosen) return "unreadable";
  if (resourceBlocksPay(chosen, input.requestedUrl)) return "resource";
  return null;
}

/** この答えの行だけの読み: クエリだけの違いは warn。支払いの道は host・path・protocol の違いだけを断る。 */
function resourceRow(challenge: ParsedChallenge, requestedUrl: string): DiagnoseCheck {
  const urls = resourceUrls(challenge);
  const gaps = urls.map((url) => ({ url, gap: resourceGap(url, requestedUrl) }));
  const bad = gaps.find((g) => g.gap !== "none" && g.gap !== "query");
  if (bad) {
    const base = row("resource_url", "fail");
    return { ...base, fix: base.fix.replace("points somewhere else.", `points somewhere else. ${gapText(bad.gap, bad.url)}`) };
  }
  if (gaps.some((g) => g.gap === "query")) return { ...row("resource_url", "warn"), fix: RESOURCE_QUERY_FIX, how_to_fix: RESOURCE_QUERY_STEP };
  return row("resource_url", urls.length === 0 ? "warn" : "pass");
}

/** 違いの 1 文。ホストの名前は売り手の文字なので、住所の関門を通った物だけを書く。 */
function gapText(gap: ResourceGap, url: string): string {
  if (gap === "protocol") return `It names ${new URL(url).protocol === "http:" ? "http in place of https" : "another protocol"}.`;
  if (gap === "path") return "It names another path on the same host.";
  if (gap === "unreadable") return "It is not a full URL.";
  const host = new URL(url).host;
  return host && shownSellerUrl(`https://${host}/`) ? `It names the host ${host}.` : "It names another host.";
}

function payable(
  accept: ParsedAccept,
  requestedUrl: string,
  readiness: Record<string, Readiness> | undefined,
  sameUrl: (resource: string, requested: string) => boolean = sameResource,
): boolean {
  if (!READABLE_SCHEMES.has(accept.scheme.toLowerCase())) return false;
  if (!atomicAmountOk(accept.amount)) return false;
  if (!isKnownMainnet(accept.network)) return false;
  if (assetStatus(accept) !== "pass") return false;
  const pin = pinnedAssetFor(accept.network, accept.asset);
  if (!pin?.purchasable) return false;
  if (!payToOk(accept.network, accept.payTo)) return false;
  if (isSolanaNetwork(accept.network) && !solanaFeePayerOk(accept.payTo, feePayerOf(accept))) return false;
  if (accept.resource && !sameUrl(accept.resource, requestedUrl)) return false;
  if (needsAccountReadiness(accept.network)) {
    const value = readiness?.[accept.payTo];
    if (value === "inactive" || value === "no_trustline") return false;
  }
  return true;
}

function quoteRank(accept: ParsedAccept, pin: PinnedAsset): bigint | null {
  const quote = quoteAtomic(accept.amount, pin);
  return quote === null ? null : BigInt(quote);
}

function pickPinnedAccept(accepts: ParsedAccept[], purchasableOnly: boolean): { accept: ParsedAccept; pin: PinnedAsset; rank: bigint } | null {
  let best: { accept: ParsedAccept; pin: PinnedAsset; rank: bigint } | null = null;
  for (const accept of accepts) {
    const pin = pinnedAssetFor(accept.network, accept.asset);
    if (!pin) continue;
    if (purchasableOnly && !pin.purchasable) continue;
    const rank = quoteRank(accept, pin);
    if (rank === null) continue;
    if (!best || rank < best.rank || (rank === best.rank && accept.index < best.accept.index)) {
      best = { accept, pin, rank };
    }
  }
  return best;
}

const PICK_NETWORK_NOTE = " It may be on a chain you do not pay on. offers_by_network has the cheapest one on each chain. Send network to see one chain.";

/** 推奨の検査を通る提示の、網ごとの最安の額。 */
function cheapestByNetwork(accepts: ParsedAccept[]): Record<string, string> {
  const networks = [...new Set(accepts.map((a) => canonicalNetwork(a.network)))];
  return Object.fromEntries(
    networks.flatMap((network) => {
      const best = recommend(accepts.filter((a) => canonicalNetwork(a.network) === network));
      const amount = best && offerAmountOf(best.network, best.asset, best.amount);
      return amount ? [[network, amountText(amount)]] : [];
    }),
  );
}

function recommend(accepts: ParsedAccept[]): RecommendedAccept | null {
  const best = pickPinnedAccept(accepts, true);
  if (!best || best.pin.kind !== "usdc") return null;
  const usd = usdAtomic(best.accept.amount, best.pin.decimals);
  if (usd === null) return null;
  return {
    scheme: best.accept.scheme,
    network: best.accept.network,
    asset: best.accept.asset,
    amount: best.accept.amount,
    payTo: best.accept.payTo,
    usd_atomic: usd,
  };
}

function quote(accepts: ParsedAccept[]): QuotedAccept | null {
  const readOnly = accepts.filter((accept) => {
    const pin = pinnedAssetFor(accept.network, accept.asset);
    return pin && !pin.purchasable;
  });
  const pool = readOnly.length > 0 ? readOnly : accepts;
  const purchasableOnly = readOnly.length === 0;
  let best: { accept: ParsedAccept; pin: PinnedAsset; rank: bigint } | null = null;
  for (const accept of pool) {
    const pin = pinnedAssetFor(accept.network, accept.asset);
    if (!pin) continue;
    if (purchasableOnly && !pin.purchasable) continue;
    const rank = quoteRank(accept, pin);
    if (rank === null) continue;
    if (!best) {
      best = { accept, pin, rank };
      continue;
    }
    if (best.pin.kind !== pin.kind) {
      if (accept.index < best.accept.index) best = { accept, pin, rank };
      continue;
    }
    if (rank < best.rank || (rank === best.rank && accept.index < best.accept.index)) {
      best = { accept, pin, rank };
    }
  }
  if (!best) return null;
  const quote_atomic = quoteAtomic(best.accept.amount, best.pin)!;
  return {
    scheme: best.accept.scheme,
    network: best.accept.network,
    asset: best.accept.asset,
    amount: best.accept.amount,
    payTo: best.accept.payTo,
    quote_atomic,
    asset_kind: best.pin.kind,
  };
}

export const PURCHASE_NOTE_JPYC = "vet402 does not purchase with JPYC yet.";
export const PURCHASE_NOTE_POLYGON = "vet402 does not purchase on Polygon yet.";
/** Diagnose-only: pinned asset read pass but vet402 does not purchase on this rail yet. */
export const UNSUPPORTED_ASSET_REASON = "unsupported_asset";

function offerText(accept: RecommendedAccept | QuotedAccept): string {
  const amount = offerAmountOf(accept.network, accept.asset, accept.amount);
  return `${amount ? amountText(amount) : "an amount"} on ${publicChainLabel(accept.network)}`;
}

/** 2 つの欄は別の網の提示を指すことがある。quoted_accept をそのまま払うと、その網で払うことになる。 */
function acceptNoteOf(quoted: QuotedAccept | null, recommended: RecommendedAccept | null, checks: readonly DiagnoseCheck[], where = ""): string | null {
  const failed = (id: CheckId) => checks.some((c) => c.id === id && c.status === "fail");
  if (!quoted && !recommended) {
    if (failed("returns_402") || failed("x402_shape")) return null;
    if (failed("resource_url")) return "recommended_accept is null because the resource URL in this 402 points somewhere else, so vet402 did not pick an offer.";
    if (failed("header_body")) return "recommended_accept is null because the header and the body disagree, so vet402 cannot tell which offer counts.";
    return `recommended_accept is null because no offer${where} passed the checks a recommendation needs.`;
  }
  if (!quoted) return recommended ? `recommended_accept is the cheapest offer here that passes these checks: ${offerText(recommended)}.` : null;
  if (!recommended) {
    return `quoted_accept shows an offer this 402 makes: ${offerText(quoted)}. Do not build a payment from it. recommended_accept is null because no offer${where} passed the checks a recommendation needs.`;
  }
  const same = (["scheme", "network", "asset", "amount", "payTo"] as const).every((k) => quoted[k] === recommended[k]);
  if (same) return `recommended_accept and quoted_accept are the same offer: ${offerText(recommended)}.`;
  const why = pinnedAssetFor(quoted.network, quoted.asset)?.purchasable
    ? "It did not pass the checks a recommendation needs."
    : "vet402 reads that offer and does not purchase it.";
  return (
    `These are two different offers. Build a payment from recommended_accept alone. recommended_accept is the cheapest one here that passes these checks: ${offerText(recommended)}. ` +
    `quoted_accept shows a price vet402 can read: ${offerText(quoted)}. ${why} Paying quoted_accept pays on ${publicChainLabel(quoted.network)}.`
  );
}

/** network を送られた時の説明。その網の提示が無い時は無いと言う。 */
function networkNoteOf(network: string, view: OffersShown, checks: readonly DiagnoseCheck[]): string {
  const label = publicChainLabel(network);
  const scope = `verdict and checks are about the whole 402, and format.why names the offer of each check that did not pass.${view.recommended ? "" : ` An ALLOW there is about an offer on another chain, so it says nothing for ${label}.`}`;
  const note = view.recommended || view.quoted ? acceptNoteOf(view.quoted, view.recommended, checks, ` on ${label}`) : `vet402 found no offer on ${label} in this 402 that it can read a price from and that passes these checks.`;
  return `You sent network, so the two offers here are the ones on ${label}. ${note} ${scope}`;
}

function purchaseNoteOf(quoted: QuotedAccept | null, recommended: RecommendedAccept | null): string | null {
  if (!quoted || recommended !== null) return null;
  if (quoted.asset_kind === "jpyc") return PURCHASE_NOTE_JPYC;
  if (canonicalNetwork(quoted.network) === "eip155:137") return PURCHASE_NOTE_POLYGON;
  return "vet402 does not purchase with this pinned asset yet.";
}

function row(id: CheckId, status: CheckStatus): DiagnoseCheck {
  return { id, label: checkLabel(id), status, fix: fixFor(id, status), how_to_fix: howToFix(id, status) };
}

function skipped(ids: readonly CheckId[], reason: string): NotChecked[] {
  return ids.map((id) => ({ id, reason }));
}

function catalogRow(catalog: DiagnoseCatalog | null): NotChecked[] {
  return catalog === null ? [{ id: "catalog", reason: SKIP_CATALOG }] : [];
}

/** 検査ごとの、通らなかった提示（402 の accepts の番号と網）。 */
type Offers = Partial<Record<CheckId, string[]>>;

function offersFailing(accepts: ParsedAccept[], status: (a: ParsedAccept) => CheckStatus): string[] {
  return accepts.flatMap((a) => (status(a) === "pass" ? [] : [offerLabel(a)]));
}

function formatWhy(checks: DiagnoseCheck[], notChecked: NotChecked[], offers: Offers, purchaseNote: string | null): string[] {
  return [
    ...checks
      .filter((c) => c.status !== "pass")
      .map((c) => {
        const list = offers[c.id] ?? [];
        return `${c.label}: ${c.id}${list.length > 0 ? `, ${list.slice(0, 5).join(", ")}${list.length > 5 ? ` and ${list.length - 5} more` : ""}` : ""}`;
      }),
    ...notChecked.filter((n) => n.id === "account_readiness" && n.reason === SKIP_READINESS_UNREAD).map((n) => n.reason),
    ...(purchaseNote ? [purchaseNote] : []),
  ];
}

/** unsigned: 見せる推奨の提示に、署名の欄の不足がある（signing_params）。 */
type OffersShown = { recommended: RecommendedAccept | null; quoted: QuotedAccept | null; unsigned?: boolean; byNetwork?: Record<string, string> };

const UNSIGNED_NOTE = " signing_params found missing or unusable signing fields on the recommended_accept offer, so read that check before you build a payment from it.";

function bodyOf(
  input: JudgeInput,
  checks: DiagnoseCheck[],
  notChecked: NotChecked[],
  recommended: RecommendedAccept | null,
  quoted: QuotedAccept | null,
  offers: Offers = {},
  shown: OffersShown = { recommended, quoted },
): DiagnoseBody {
  const purchase_note = purchaseNoteOf(quoted, recommended);
  const unread = notChecked.some((item) => item.id === "account_readiness" && item.reason === SKIP_READINESS_UNREAD);
  const dirty = checks.some((check) => check.status !== "pass") || unread;
  // signing_params は知らせるだけで BLOCK の理由にしない。買わない資産の提示（WARN）でも同じ。
  const dirtyForReadOnly = checks.some((check) => check.status !== "pass" && check.id !== "signing_params") || unread;
  const readOnlyPinned =
    recommended === null && quoted !== null && purchase_note !== null && !dirtyForReadOnly;
  const verdict: Verdict =
    recommended !== null ? (dirty ? "WARN" : "ALLOW") : readOnlyPinned ? "WARN" : "BLOCK";
  const note = input.network ? networkNoteOf(input.network, shown, checks) : acceptNoteOf(quoted, recommended, checks);
  const byNetwork = !input.network && recommended ? shown.byNetwork ?? {} : {};
  const many = Object.keys(byNetwork).length > 1;
  const retest =
    verdict === "ALLOW" ? null : retestFor(input.requestedUrl, input.method);
  return {
    what_this_checked: DIAGNOSE_WHAT_THIS_CHECKED,
    payment_record: diagnosePaymentRecordText(input.catalog),
    verdict,
    format: { result: verdict === "ALLOW" ? "PASS" : "FIX", why: formatWhy(checks, notChecked, offers, purchase_note) },
    accept_note: note ? `${note}${many ? PICK_NETWORK_NOTE : ""}${shown.unsigned ? UNSIGNED_NOTE : ""}` : note,
    ...(many ? { offers_by_network: byNetwork } : {}),
    recommended_accept: shown.recommended,
    quoted_accept: shown.quoted,
    purchase_note,
    reason_codes: readOnlyPinned ? [UNSUPPORTED_ASSET_REASON] : [],
    checks,
    checked: checks.map((check) => check.id),
    not_checked: [...notChecked, { id: INPUT_DECLARATION_ID, reason: SKIP_INPUT_DECLARATION }],
    as_of: input.now.toISOString(),
    catalog: input.catalog,
    http_status: input.httpStatus,
    retest,
  };
}

const AFTER_402: CheckId[] = CHECK_IDS.filter((id) => id !== "returns_402");
const AFTER_SHAPE: CheckId[] = CHECK_IDS.filter((id) => id !== "returns_402" && id !== "x402_shape");

export function judgeChallenge(input: JudgeInput): DiagnoseBody {
  if (input.httpStatus !== 402) {
    return bodyOf(
      input,
      [{ ...row("returns_402", "fail"), ...not402Text(input.httpStatus, input.method, input.catalog?.listed === false ? frontPageHost(input.requestedUrl) : null) }],
      [...skipped(AFTER_402, SKIP_NOT_402), ...catalogRow(input.catalog)],
      null,
      null,
    );
  }

  const body = parseChallengeText(input.bodyText);
  const header = headerChallenge(input.headers);
  const compared =
    header.present && bodyOffersUnclear(body) ? "fail" : headerBodyStatus(input.bodyText, body, header, bodyOffersInHeader);
  // 途中までしか読めていない本文は、比べたことにしない。
  const headerStatus = compared === "pass" && header.present && input.bodyCut ? "warn" : compared;
  // When the PAYMENT-REQUIRED header agrees with the body, judge the header: a seller serving both versions
  // spells the body in v1 (network "base") and the header in v2 (CAIP-2), and a v2 client pays from the header.
  const headerAgrees = headerStatus === "pass" && header.parsed?.versionOk === true && (header.parsed.accepts.length ?? 0) > 0;
  const chosen = headerAgrees ? header.parsed : body?.versionOk ? body : header.parsed?.versionOk ? header.parsed : null;
  if (!chosen) {
    return bodyOf(
      input,
      [row("returns_402", "pass"), row("x402_shape", "fail")],
      [...skipped(AFTER_SHAPE, SKIP_UNREADABLE), ...catalogRow(input.catalog)],
      null,
      null,
    );
  }

  const accepts = chosen.accepts;
  const solana = accepts.filter((accept) => isSolanaNetwork(accept.network));
  const readinessTargets = accepts.filter((accept) => needsAccountReadiness(accept.network));
  let readinessKind: "na" | "unread" | "pass" | "fail" = "na";
  if (readinessTargets.length > 0) {
    let fail = false;
    let unread = false;
    for (const accept of readinessTargets) {
      const value = input.readiness?.[accept.payTo];
      if (value === "inactive" || value === "no_trustline") fail = true;
      else if (value !== "ready") unread = true;
    }
    readinessKind = fail ? "fail" : unread ? "unread" : "pass";
  }

  const resource = resourceRow(chosen, input.requestedUrl);
  const conflict = headerStatus === "fail" || resource.status === "fail";
  const sameButQuery = (a: string, b: string) => ["none", "query"].includes(resourceGap(a, b));
  const candidates = conflict ? [] : accepts.filter((accept) => payable(accept, input.requestedUrl, input.readiness, sameButQuery));
  const recommended = recommend(candidates);
  const quotedAccepts = conflict ? [] : accepts.filter((accept) => assetStatus(accept) === "pass");
  const quoted = quote(quotedAccepts);
  const onNetwork = (accept: ParsedAccept) => !input.network || canonicalNetwork(accept.network) === input.network;
  const shownCandidates = candidates.filter(onNetwork);
  const picked = pickPinnedAccept(shownCandidates, true);
  const shown: OffersShown = {
    recommended: recommend(shownCandidates),
    quoted: quote(quotedAccepts.filter(onNetwork)),
    unsigned: picked !== null && lacksSigningParams(picked.accept),
    byNetwork: cheapestByNetwork(candidates),
  };
  const signing = accepts.filter(signsEip3009);

  const checks: DiagnoseCheck[] = [
    row("returns_402", "pass"),
    row("x402_shape", "pass"),
    row("header_body", headerStatus),
    resource,
    row("amount_atomic", worst(accepts.map((accept) => (atomicAmountOk(accept.amount) ? "pass" : "fail")))),
    row("network_caip2", worst(accepts.map(networkStatus))),
    row("asset_usdc", worst(accepts.map(assetStatus))),
    row("payto", worst(accepts.map((accept) => (payToOk(accept.network, accept.payTo) ? "pass" : "fail")))),
    row("testnet_only", testnetStatus(accepts)),
    row("scheme", worst(accepts.map(schemeStatus))),
  ];
  const notChecked: NotChecked[] = [];
  if (solana.length === 0) notChecked.push({ id: "solana_fee_payer", reason: SKIP_SOLANA });
  else checks.push(row("solana_fee_payer", worst(solana.map(solanaStatus))));
  if (signing.length === 0) notChecked.push({ id: "signing_params", reason: SKIP_SIGNING });
  else if (!signing.some(lacksSigningParams)) checks.push(row("signing_params", "pass"));
  else checks.push({ ...row("signing_params", "warn"), fix: signingWarnText(signing, candidates) });
  if (readinessKind === "na") notChecked.push({ id: "account_readiness", reason: SKIP_READINESS });
  else if (readinessKind === "unread") notChecked.push({ id: "account_readiness", reason: SKIP_READINESS_UNREAD });
  else checks.push(row("account_readiness", readinessKind));
  notChecked.push(...catalogRow(input.catalog));

  const passed = (ok: boolean): CheckStatus => (ok ? "pass" : "fail");
  return bodyOf(input, checks, notChecked, recommended, quoted, {
    amount_atomic: offersFailing(accepts, (a) => passed(atomicAmountOk(a.amount))),
    network_caip2: offersFailing(accepts, networkStatus),
    asset_usdc: offersFailing(accepts, assetStatus),
    payto: offersFailing(accepts, (a) => passed(payToOk(a.network, a.payTo))),
    testnet_only: offersFailing(accepts, (a) => passed(!isKnownTestnet(a.network))),
    scheme: offersFailing(accepts, schemeStatus),
    solana_fee_payer: offersFailing(solana, solanaStatus),
    signing_params: offersFailing(signing, (a) => (lacksSigningParams(a) ? "warn" : "pass")),
    account_readiness: offersFailing(readinessTargets, (a) => passed(!["inactive", "no_trustline"].includes(input.readiness?.[a.payTo] ?? ""))),
  }, shown);
}

/** Every accept from the 402 challenge diagnose chose (before payable filters). */
export function challengeAccepts(input: PayChallengeSlice): ParsedAccept[] {
  return payChallengeChosen(input)?.accepts ?? [];
}

/** Payable accepts from the same 402 challenge judge uses (for approval Base pick, not cheapest rail). */
export function challengeAcceptsForPay(
  input: Pick<JudgeInput, "httpStatus" | "headers" | "bodyText" | "requestedUrl" | "readiness">,
): ParsedAccept[] {
  if (approvalPayBlock(input)) return [];
  const chosen = payChallengeChosen(input);
  if (!chosen) return [];
  return chosen.accepts.filter((accept) => payable(accept, input.requestedUrl, input.readiness, sameButQueryResource));
}
