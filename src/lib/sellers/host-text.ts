// ============================================================
// /sellers/<host> を道具で読んだ時の短い文字。人の頁（HTML）と同じ読み取り（resolveSellerPage）から、数と新しい掲載だけを出す。
// 売り手の住所は shownSellerUrl を通った物だけを写す。失敗は頁と同じ題・同じ直し方の文で書き、誰のせいかを足さない。
// 入口: sellerHostText、SELLER_TEXT_LISTINGS。
// ============================================================
import { paymentChainLabel } from "@/lib/observatory/chains";
import { purchaseShownAsWithdrawn, WITHDRAWN_FROM_CATALOG } from "@/lib/observatory/l0-verdict";
import { SITE_URL } from "@/lib/site-url";
import { shownSellerUrl } from "@/lib/short-url/seller-url";
import { ATTRIBUTION_UNDER_REVIEW } from "./fix-modes";
import type { OtherChainListing, SellerListing, SellerPageData, ShownRow } from "./board";

export const SELLER_TEXT_LISTINGS = 5;

const day = (iso: string) => iso.slice(0, 10);

function resultText(row: ShownRow | null): string {
  if (!row) return "not tried yet";
  const on = `on ${day(row.facts.attemptedAt)}${row.facts.network ? `, ${paymentChainLabel(row.facts.network)}` : ""}`;
  if (row.bucket === "delivered") return `delivered ${on}`;
  // 頁と同じ: 照合を待つ行は、届いたとも失敗とも言わない。
  if (row.bucket === "pending") return `payment still being checked on the chain, so neither delivered nor failed yet (${on})`;
  if (!row.mode) return `not delivered ${on}`;
  return `${row.mode.title} (${on}). ${row.mode.fix}`;
}

function listingLine(url: string, method: string | null, endpointId: string, row: ShownRow | null, withdrawn = false): string {
  const shown = shownSellerUrl(url);
  const name = shown ? `${method ? `${method.toUpperCase()} ` : ""}${shown}` : "A listing whose URL is not shown here";
  return `- ${name}: ${withdrawn ? WITHDRAWN_FROM_CATALOG : resultText(row)}\n  Record: ${SITE_URL}/observatory/e/${endpointId}`;
}

const GROUPS = [
  ["delivered", "delivered"],
  ["seller", `failed on the seller's side (${ATTRIBUTION_UNDER_REVIEW})`],
  ["vet402", "failed on vet402's side"],
  ["unsorted", "failed, side not sorted"],
  ["pending", "waiting for the chain"],
  ["notPaid", "vet402 did not pay"],
  ["notTried", "not tried yet"],
] as const;

export function sellerHostText(host: string, data: Exclude<SellerPageData, { kind: "none" }>): string {
  const named = shownSellerUrl(`https://${host}/`) ? host : "this host";
  const base = data.kind === "base" ? data.detail : null;
  const fetchedAt = base ? base.fetchedAt : (data as { other: { fetchedAt: string } }).other.fetchedAt;
  const total = base ? base.summary.listings : (data as { other: { listings: OtherChainListing[] } }).other.listings.length;
  const lines = base
    ? base.listings.slice(0, SELLER_TEXT_LISTINGS).map((l: SellerListing) => listingLine(l.resourceUrl, l.method, l.endpointId, l.latest))
    : (data as { other: { listings: OtherChainListing[] } }).other.listings
        .slice(0, SELLER_TEXT_LISTINGS)
        .map((l) => listingLine(`https://${l.resourceKey}`, l.latest.facts.method, l.endpointId, l.latest, purchaseShownAsWithdrawn(l.catalogStatus, l.latest.facts.status)));
  const counts = base
    ? `Latest attempt of each Base listing: ${GROUPS.filter(([key]) => base.summary[key] > 0).map(([key, label]) => `${base.summary[key]} ${label}`).join(", ")}.\n`
    : "vet402 bought from these listings on chains other than Base.\n";
  return `# ${named}: what vet402 saw when it paid

Read at ${fetchedAt}. ${total} ${total === 1 ? "listing" : "listings"}${total > lines.length ? `, the ${lines.length} most recent below` : ""}.
${counts}
${lines.join("\n")}

This is a record of past purchases and no verdict. For the verdict on one URL: GET ${SITE_URL}/api/v1/check?url=<encoded URL>
If you run this host, how to test your 402, ask for a re-measure or dispute a record: ${SITE_URL}/docs/sellers.md
The full page opens in a browser at the same address.
`;
}
