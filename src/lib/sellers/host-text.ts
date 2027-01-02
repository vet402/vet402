// ============================================================
// /sellers/<host> を道具で読んだ時の短い文字。人の頁（HTML）と同じ読み取り（resolveSellerPage）から、数と新しい掲載だけを出す。
// 売り手の住所は shownSellerUrl を通った物だけを写す。失敗は頁と同じ題・同じ直し方の文で書き、誰のせいかを足さない。
// 判定（verdicts）は呼び手が /api/v1/check と同じ読みで渡す。BLOCK の掲載は、理由と直し方を件数や日付より先に書く。
// 入口: sellerHostText、textListingsOf、SELLER_TEXT_LISTINGS。
// ============================================================
import { paymentChainLabel } from "@/lib/observatory/chains";
import { purchaseShownAsWithdrawn, WITHDRAWN_FROM_CATALOG } from "@/lib/observatory/l0-verdict";
import { SITE_URL } from "@/lib/site-url";
import { shownSellerUrl } from "@/lib/short-url/seller-url";
import { L1_WINDOW_DAYS } from "@/lib/decision/rules";
import { isDelivered } from "@/lib/observatory/delivery";
import { requestBodyKindOf } from "@/lib/observatory/request-body";
import { blockFixMarkdown, type BlockFix } from "./block-fix";
import { ATTRIBUTION_UNDER_REVIEW, BASE_USDC_ADDRESS, usdcUnitsToString, type SellerRowFacts } from "./fix-modes";
import type { OtherChainAttempt, OtherChainListing, SellerListing, SellerPageData, ShownRow } from "./board";

export const SELLER_TEXT_LISTINGS = 5;

/** 記録の無いホストの 404。似た名前のホストは推測して出さない。 */
export const SELLER_HOST_NOT_FOUND_TEXT = `404. vet402 has no listing or purchase for this host. A record is kept under the exact host that answers the paid URL, so if your API runs on another host, ask for that one. To look up one URL: GET ${SITE_URL}/api/v1/check?url=<encoded URL>\nFor sellers: ${SITE_URL}/docs/sellers.md\n`;

const day = (iso: string) => iso.slice(0, 10);

/** 掲載 1 件の判定。word が null は、いま読めなかった時（NOT CHECKED）。 */
export type ListingVerdict = { word: string | null; fixes: readonly BlockFix[] };

const DIGITS = /^\d{1,40}$/;
const price = (units: string, asset: string | null | undefined) =>
  `${units} base units${(asset ?? "").toLowerCase() === BASE_USDC_ADDRESS.toLowerCase() ? ` (${usdcUnitsToString(units)} USDC)` : ""}`;

/** 題だけでは分からない事を、行に記録した値から足す。比べた値段と、支払い付きの要求だけが運んだ物。 */
function detailText(f: SellerRowFacts, mode: string): string {
  if (mode === "price_mismatch") {
    const asked = (f.challenge ?? []).filter((a) => a.amount !== null && DIGITS.test(a.amount)).map((a) => price(a.amount!, a.asset));
    if (!f.declaredAmount || !DIGITS.test(f.declaredAmount) || asked.length === 0) return "";
    return ` The listing declared ${f.declaredAmount} base units. The 402 asked for ${asked.join(", or ")}.`;
  }
  if (mode === "refused_changed_request") {
    const parts = [...(requestBodyKindOf(f.meta) === "declared" ? ["body"] : []), ...(f.meta?.requestQuery === "declared" ? ["query"] : [])];
    if (parts.length === 0) return "";
    return ` The paid request carried the ${parts.join(" and the ")} that the listing declares, and the first unpaid request did not.`;
  }
  return "";
}

function otherChainText(o: OtherChainAttempt): string {
  const on = `on ${day(o.attemptedAt)}, ${paymentChainLabel(o.network)}`;
  // 照合を待つ行と届かなかった行は、ここでは分けない。記録の頁が行ごとに言う。
  return isDelivered(o) ? `delivered ${on}` : `tried ${on}, with no delivery confirmed on this page`;
}

function resultText(row: ShownRow | null, other: OtherChainAttempt | null = null): string {
  const elsewhere = other ? otherChainText(other) : null;
  if (!row) return elsewhere ? `${elsewhere}. No paid try on Base on record` : "no paid try on record, on Base or another chain";
  const base = baseResultText(row);
  return elsewhere ? `${base}${base.endsWith(".") ? "" : "."} Other chains: ${elsewhere}.` : base;
}

function baseResultText(row: ShownRow): string {
  const on = `on ${day(row.facts.attemptedAt)}${row.facts.network ? `, ${paymentChainLabel(row.facts.network)}` : ""}`;
  if (row.bucket === "delivered") return `delivered ${on}`;
  // 頁と同じ: 照合を待つ行は、届いたとも失敗とも言わない。
  if (row.bucket === "pending") return `payment still being checked on the chain, so neither delivered nor failed yet (${on})`;
  if (!row.mode) return `not delivered ${on}`;
  return `${row.mode.title} (${on}).${detailText(row.facts, row.mode.key)} ${row.mode.fix}`;
}

type Line = { url: string; method: string | null; endpointId: string; row: ShownRow | null; other?: OtherChainAttempt | null; withdrawn?: boolean };

function listingLine({ url, method, endpointId, row, other = null, withdrawn = false }: Line, verdict: ListingVerdict | null): string {
  const shown = shownSellerUrl(url);
  const name = shown ? `${method ? `${method.toUpperCase()} ` : ""}${shown}` : "A listing whose URL is not shown here";
  const result = withdrawn ? WITHDRAWN_FROM_CATALOG : resultText(row, other);
  const record = `  Record: ${SITE_URL}/observatory/e/${endpointId}`;
  if (!verdict) return `- ${name}: ${result}\n${record}`;
  const word = verdict.word ?? "NOT CHECKED";
  if (verdict.fixes.length === 0) return `- ${name}: ${word}. Latest paid try: ${result}\n${record}`;
  return `- ${name}: ${word}\n${blockFixMarkdown(verdict.fixes, "  ")}\n  - Latest paid try: ${result}\n${record}`;
}

type PageData = Exclude<SellerPageData, { kind: "none" }>;

/** 文字に載せる掲載。判定を読む呼び手も、この並びを使う。 */
export function textListingsOf(data: PageData): Line[] {
  if (data.kind === "base") {
    return data.detail.listings.slice(0, SELLER_TEXT_LISTINGS).map((l: SellerListing) => ({ url: l.resourceUrl, method: l.method, endpointId: l.endpointId, row: l.latest, other: l.otherChain ?? null }));
  }
  return (data as { other: { listings: OtherChainListing[] } }).other.listings.slice(0, SELLER_TEXT_LISTINGS).map((l) => ({
    url: `https://${l.resourceKey}`,
    method: l.latest.facts.method,
    endpointId: l.endpointId,
    row: l.latest,
    withdrawn: purchaseShownAsWithdrawn(l.catalogStatus, l.latest.facts.status),
  }));
}

/**
 * 上の並びに入らなかった Base の掲載のうち、最新の購入が届かなかった物。新しい順に SELLER_TEXT_LISTINGS 件まで、同じ題と直し方でまとめる。
 * 読み取りの控えには新しい順の一部しか無い事があるので、ここでは総数を言わない（数は上の集計の行にある）。
 */
function moreUndelivered(data: PageData): string {
  if (data.kind !== "base") return "";
  const groups = new Map<string, string[]>();
  for (const l of data.detail.listings
    .slice(SELLER_TEXT_LISTINGS)
    .filter((x: SellerListing) => x.latest?.bucket === "seller" || x.latest?.bucket === "unsorted")
    .slice(0, SELLER_TEXT_LISTINGS)) {
    const { mode, facts } = l.latest!;
    const head = mode ? `${mode.title}. ${mode.fix}` : "Not delivered.";
    const shown = shownSellerUrl(l.resourceUrl);
    const name = shown ? `${l.method ? `${l.method.toUpperCase()} ` : ""}${shown}` : "A listing whose URL is not shown here";
    groups.set(head, [...(groups.get(head) ?? []), `  - ${name} on ${day(facts.attemptedAt)}. Record: ${SITE_URL}/observatory/e/${l.endpointId}`]);
  }
  if (groups.size === 0) return "";
  return `
More listings whose latest paid try on Base did not deliver, newest first, ${SELLER_TEXT_LISTINGS} at most:

${[...groups].map(([head, rows]) => `- ${head}\n${rows.join("\n")}`).join("\n")}
`;
}

const GROUPS = [
  ["delivered", "delivered"],
  ["seller", `failed on the seller's side (${ATTRIBUTION_UNDER_REVIEW})`],
  ["vet402", "failed on vet402's side"],
  ["unsorted", "failed, side not sorted"],
  ["pending", "waiting for the chain"],
  ["notPaid", "vet402 did not pay"],
  ["notTried", "with no paid try on Base on record"],
] as const;

export function sellerHostText(host: string, data: PageData, verdicts: ReadonlyMap<string, ListingVerdict> | null = null): string {
  const named = shownSellerUrl(`https://${host}/`) ? host : "this host";
  const base = data.kind === "base" ? data.detail : null;
  const fetchedAt = base ? base.fetchedAt : (data as { other: { fetchedAt: string } }).other.fetchedAt;
  const total = base ? base.summary.listings : (data as { other: { listings: OtherChainListing[] } }).other.listings.length;
  const lines = textListingsOf(data).map((l) => listingLine(l, verdicts?.get(l.endpointId) ?? null));
  const blocked = verdicts ? textListingsOf(data).filter((l) => verdicts.get(l.endpointId)?.word === "BLOCK").length : 0;
  const more = moreUndelivered(data);
  const counts = base
    ? `Latest attempt of each Base listing: ${GROUPS.filter(([key]) => base.summary[key] > 0).map(([key, label]) => `${base.summary[key]} ${label}`).join(", ")}.\n`
    : "vet402 bought from these listings on chains other than Base.\n";
  return `# ${named}: what vet402 saw when it paid

Read at ${fetchedAt}. ${total} ${total === 1 ? "listing" : "listings"}${total > lines.length ? `, the ${lines.length} most recent below` : ""}.${blocked > 0 ? ` BLOCK on ${blocked} of the listings below, with the reason and the fix.` : ""}
${counts}Dates cover the full record. A verdict counts deliveries of the last ${L1_WINDOW_DAYS} days, so a delivery below can be too old for it.

${lines.join("\n")}
${more}
${verdicts ? `The word after each URL${more ? " in the first list" : ""} is its verdict now. The other listings are not checked here.` : "This is a record of past purchases and no verdict."} For the verdict on one URL: GET ${SITE_URL}/api/v1/check?url=<encoded URL>
If you run this host, how to test your 402, ask for a re-measure or dispute a record: ${SITE_URL}/docs/sellers.md
The full page opens in a browser at the same address.
`;
}
