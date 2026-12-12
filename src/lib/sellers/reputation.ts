// ============================================================
// 評判ページ（/x402/sellers/[host]）用: 届いた記録だけを索引する 50 ホスト。
// 選定は純関数 selectReputationHosts。一覧は getSellerBoardCached から作る。
// ============================================================
import { unstable_cache } from "next/cache";
import { PUBLIC_READ_REVALIDATE } from "@/lib/observatory/public-read-revalidate";
import { isDelivered } from "@/lib/observatory/delivery";
import { paymentChainLabel } from "@/lib/observatory/chains";
import { L1_FRESH_DAYS } from "@/lib/decision/rules";
import { EVIDENCE_FRESH_WITHIN_DAYS, formatDaysForText } from "@/lib/decision/reason-explain";
import type { SellerBoard, SellerDetail, SellerListing, SellerSummary } from "./board";
import { getSellerBoardCached } from "./cached";
import { getDb } from "@/lib/db/client";
import { parseSellerHostParam } from "./host";
import { readSellerDetailsBatch } from "./reader";
import {
  daysSinceDelivery,
  deliveredListings,
  listingDeliveryStale,
  newestDeliveredPurchase,
  purchasedListings,
  reputationHostEvidence,
} from "./reputation-evidence";
export {
  daysSinceDelivery,
  deliveredListings,
  latestDeliveredRecordId,
  listingDeliveryStale,
  newestDeliveredPurchase,
  purchasedListings,
  reputationHostEvidence,
  reputationListingAges,
  type ReputationListingAge,
} from "./reputation-evidence";

export function listingPathFromResourceKey(resourceKey: string, host: string): string {
  const prefix = `${host}/`;
  if (resourceKey.startsWith(prefix)) {
    const tail = resourceKey.slice(host.length);
    return tail.startsWith("/") ? tail : `/${tail}`;
  }
  const slash = resourceKey.indexOf("/");
  return slash >= 0 ? resourceKey.slice(slash) : "/";
}

export function reputationSummarySentence(detail: SellerDetail): string {
  const n = deliveredListings(detail).length;
  const evidence = reputationHostEvidence(detail);
  const days = evidence.days_since_last_delivery;
  const daysPhrase = days === null ? "" : ` ${formatDaysForText(days)} days ago`;
  return `vet402 bought from ${detail.host} with real x402 payments. At each of the ${n} listings vet402 bought, the latest purchase delivered a response${daysPhrase}.`;
}

export function reputationHeadline(host: string, detail: SellerDetail): string {
  const evidence = reputationHostEvidence(detail);
  if (evidence.allListingsStale) {
    const days = evidence.stale_after_days ?? L1_FRESH_DAYS;
    return `Does ${host} still deliver? Latest delivery is older than ${days} days`;
  }
  return `Does ${host} deliver?`;
}

export const REPUTATION_HOST_LIMIT = 50;
export const REPUTATION_DETAIL_READ_LIMIT = 150;

export function reputationSellerPath(host: string): string {
  return `/x402/sellers/${encodeURIComponent(host)}`;
}

/**
 * 2026-12-08 SEO P1-4: canonical path for /x402/sellers/{host}. When /sellers/{host} renders for the host
 * (sellerPageExists), the canonical is that page; otherwise the reputation page keeps its own path.
 */
export function reputationCanonicalPath(host: string, sellerPageExists: boolean): string {
  return sellerPageExists ? `/sellers/${encodeURIComponent(host)}` : reputationSellerPath(host);
}

/** 届いた出品だけが 2 件以上で、失敗系カウントがすべて 0 のホストを delivered 降順→host 昇順で limit 件。 */
export function selectReputationHosts(sellers: SellerSummary[], limit = 50): string[] {
  const eligible = sellers.filter(
    (s) =>
      s.delivered >= 2 &&
      s.seller === 0 &&
      s.vet402 === 0 &&
      s.unsorted === 0 &&
      s.notPaid === 0 &&
      s.pending === 0 &&
      parseSellerHostParam(s.host) === s.host,
  );
  eligible.sort((a, b) => b.delivered - a.delivered || a.host.localeCompare(b.host));
  return eligible.slice(0, limit).map((s) => s.host);
}

function otherChainBlocksReputation(l: SellerListing): boolean {
  const other = l.otherChain;
  const base = l.latest;
  if (!other || !base) return false;
  if (other.attemptedAt <= base.facts.attemptedAt) return false;
  return !isDelivered(other);
}

/** 1 出品が評判表に載る前の条件（Base 最新が delivered、より新しい他チェーンが delivered に分類できないときは不可）。 */
export function reputationListingEligible(l: SellerListing): boolean {
  if (!l.latest || l.latest.bucket !== "delivered") return false;
  if (otherChainBlocksReputation(l)) return false;
  return true;
}

/** 評判頁に載せる前の詳細適格（禁止語・withdrawn は reputationPageEligible）。 */
export function reputationDetailEligible(detail: SellerDetail): boolean {
  const s = detail.summary;
  if (
    s.delivered < 2 ||
    s.seller !== 0 ||
    s.vet402 !== 0 ||
    s.unsorted !== 0 ||
    s.notPaid !== 0 ||
    s.pending !== 0
  ) {
    return false;
  }
  if (parseSellerHostParam(detail.host) !== detail.host) return false;
  if ((detail.withdrawnRoutes ?? []).length > 0) return false;
  if (detail.cacheView?.reputation) {
    const delivered = detail.cacheView.reputation.deliveredListings;
    if (delivered.length < 2) return false;
    return delivered.every(reputationListingEligible);
  }
  const bought = purchasedListings(detail);
  if (bought.length < 2) return false;
  return bought.every(reputationListingEligible);
}

/** 評判頁の本文相当（禁止語検査用・小文字化）。描画と同じ語彙（host・path・鎖名・JSON-LD の名前）。 */
export function reputationBodyLowercase(detail: SellerDetail): string {
  const host = detail.host;
  const listings = deliveredListings(detail);
  const path = reputationSellerPath(host);
  const evidence = reputationHostEvidence(detail);
  const headline = reputationHeadline(host, detail);
  const parts = [
    headline,
    reputationSummarySentence(detail),
    `as of ${detail.fetchedAt.slice(0, 10)}`,
    evidence.max_recommendation,
    EVIDENCE_FRESH_WITHIN_DAYS.toString(),
    L1_FRESH_DAYS.toString(),
    "Records are measurements, not a guarantee.",
    host,
    path,
    "home",
    "x402",
  ];
  for (const l of listings) {
    parts.push(listingPathFromResourceKey(l.resourceKey, host));
    const newest = newestDeliveredPurchase(l);
    const days = daysSinceDelivery(newest?.attemptedAt ?? l.latest!.facts.attemptedAt, detail.fetchedAt);
    if (days !== null) parts.push(`last delivered ${formatDaysForText(days)} days ago`);
    if (listingDeliveryStale(days)) parts.push("stale");
    if (newest?.network) parts.push(newest.attemptedAt, paymentChainLabel(newest.network));
  }
  return parts.join(" ").toLowerCase();
}

export function reputationForbiddenInBody(detail: SellerDetail): boolean {
  const body = reputationBodyLowercase(detail);
  return REPUTATION_FORBIDDEN_WORDS.some((w) => body.includes(w));
}

export function reputationPageEligible(detail: SellerDetail): boolean {
  return reputationDetailEligible(detail) && !reputationForbiddenInBody(detail);
}

export const REPUTATION_FORBIDDEN_WORDS = [
  "fail",
  "failed",
  "failure",
  "not delivered",
  "undelivered",
  "refund",
  "dispute",
  "scam",
  "error",
  "unsorted",
  "under review",
  "seller's side",
  "vet402's side",
  "problem",
  "broken",
  "unreliable",
  "warning",
  "risk",
  "did not",
  "\u2014",
  "\u2013",
  ";",
] as const;

/** Same walk order as collectReputationHostsReference; details come from a map (batch read or test fixtures). */
export function pickReputationHosts(
  candidates: readonly string[],
  detailOf: (host: string) => SellerDetail | null | undefined,
): string[] {
  return pickReputationHostsFromEligibility(candidates, (host) => {
    const detail = detailOf(host);
    return detail !== null && detail !== undefined && reputationPageEligible(detail);
  });
}

/** Batch reputation prefix index: only eligible hosts (sparse). JSON-safe for unstable_cache. */
export type ReputationPrefixEligibility = Readonly<Record<string, true>>;

export function reputationPrefixEligibilityFromDetails(
  details: ReadonlyMap<string, SellerDetail | null>,
): ReputationPrefixEligibility {
  const out: Record<string, true> = {};
  for (const [host, detail] of details) {
    if (detail && reputationPageEligible(detail)) out[host] = true;
  }
  return out;
}

/** Same walk as pickReputationHosts when eligibility is already known (cached prefix batch). */
export function pickReputationHostsFromEligibility(
  candidates: readonly string[],
  isEligible: (host: string) => boolean,
): string[] {
  const hosts: string[] = [];
  let reads = 0;
  for (const host of candidates) {
    if (hosts.length >= REPUTATION_HOST_LIMIT) break;
    if (reads >= REPUTATION_DETAIL_READ_LIMIT) break;
    reads++;
    if (isEligible(host)) hosts.push(host);
  }
  return hosts;
}

/** Pre-2026-11-29 per-host read loop; kept for equivalence tests against the batch path. */
export async function collectReputationHostsReference(
  board: SellerBoard,
  readDetail: (host: string) => Promise<SellerDetail | null>,
): Promise<string[]> {
  const candidates = selectReputationHosts(board.sellers, board.sellers.length);
  const hosts: string[] = [];
  let reads = 0;
  for (const host of candidates) {
    if (hosts.length >= REPUTATION_HOST_LIMIT) break;
    if (reads >= REPUTATION_DETAIL_READ_LIMIT) break;
    reads++;
    const detail = await readDetail(host).catch(() => null);
    if (detail && reputationPageEligible(detail)) hosts.push(host);
  }
  return hosts;
}

/** /sellers/{host} cross-link using a JSON-safe cached prefix eligibility index. */
export function sellerReputationCrossLinkHrefWithPrefix(
  detail: SellerDetail,
  board: SellerBoard,
  prefixEligible: ReputationPrefixEligibility,
): string | null {
  if (!reputationPageEligible(detail)) return null;
  const candidates = selectReputationHosts(board.sellers, board.sellers.length);
  // Same gate as /x402/sellers/[host]: the host must be in the cached index (getReputationHostsCached).
  const hosts = pickReputationHostsFromEligibility(candidates, (h) => prefixEligible[h] === true);
  return hosts.includes(detail.host) ? reputationSellerPath(detail.host) : null;
}

/** /sellers/{host} cross-link: indexed reputation page exists and detail still passes the page gate. */
export function sellerReputationCrossLinkHref(
  detail: SellerDetail,
  board: SellerBoard,
  prefixDetails: ReadonlyMap<string, SellerDetail | null>,
): string | null {
  return sellerReputationCrossLinkHrefWithPrefix(detail, board, reputationPrefixEligibilityFromDetails(prefixDetails));
}

async function loadReputationPrefixEligibility(): Promise<ReputationPrefixEligibility> {
  const db = getDb();
  if (!db) return {};
  const board = await getSellerBoardCached();
  const candidates = selectReputationHosts(board.sellers, board.sellers.length);
  const prefix = candidates.slice(0, REPUTATION_DETAIL_READ_LIMIT);
  const details = await readSellerDetailsBatch(db, prefix);
  return reputationPrefixEligibilityFromDetails(details);
}

const getReputationPrefixEligibilityCached: () => Promise<ReputationPrefixEligibility> = unstable_cache(
  loadReputationPrefixEligibility,
  ["sellers:reputation-prefix-details:v2"],
  { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
);

async function collectReputationHosts(): Promise<string[]> {
  const board = await getSellerBoardCached();
  const candidates = selectReputationHosts(board.sellers, board.sellers.length);
  const prefixEligible = await getReputationPrefixEligibilityCached();
  return pickReputationHostsFromEligibility(candidates, (h) => prefixEligible[h] === true);
}

export const getReputationHostsCached: () => Promise<string[]> = unstable_cache(
  collectReputationHosts,
  ["sellers:reputation-hosts:v3"],
  { revalidate: PUBLIC_READ_REVALIDATE, tags: ["observatory"] },
);

/** Data for the /sellers/{host} cross-link (one cached batch per revalidate window, not the full host list per request). */
export async function loadSellerPageReputationCrossLink(
  detail: SellerDetail,
): Promise<string | null> {
  const board = await getSellerBoardCached().catch(() => null);
  if (!board) return null;
  const prefixEligible = await getReputationPrefixEligibilityCached().catch(() => ({} as ReputationPrefixEligibility));
  return sellerReputationCrossLinkHrefWithPrefix(detail, board, prefixEligible);
}