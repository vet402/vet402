// ============================================================
// /sellers の集計（純関数・DB 無し）。reader.ts が DB から事実を引き、ここで数える。
//
// 1 出品は「最新の購入行」1 つで数える（Base の行と、network の無い行＝支払い前に止まった行）。
// 数字は頁に書かない。毎回ここを通して DB の行から出す。
// ============================================================
import { isUnwatchedPaidAnswer } from "@/lib/observatory/delivery";
import { explorerTxUrl, paymentChainLabel } from "@/lib/observatory/chains";
import {
  classifySellerRow,
  exportReasonLine,
  FIX_MODES,
  NOT_IN_EXPORT_STATUSES,
  observed402Line,
  paidEvidenceLines,
  rowNote,
  sellerCandidateDay,
  SIGNED_ROW_STATUSES,
  type Bucket,
  type FixMode,
  type MoneyMoved,
  type SellerRowFacts,
} from "./fix-modes";
import type { EvidenceAge } from "@/lib/decision/reason-explain";
import type { DeliveryCalendar } from "./delivery-calendar";
import { nextBuyOf, type NextBuy, type NextBuyFacts } from "./next-buy";

/**
 * 出品（endpoint id）→ seller の側の候補になった失敗の UTC の日付（2026-09-29 第4巡・reader.ts の
 * readSellerFailureDays）。無い出品は、手元の行だけで数える。
 */
export type FailureDays = ReadonlyMap<string, ReadonlySet<string>>;

/** 手元の行から、出品ごとの候補の日付を集める（reader が読まなかった出品・テスト用）。 */
export function failureDaysOf(
  rows: readonly SellerRowFacts[],
  into: Map<string, Set<string>> = new Map(),
  now: number = Date.now(),
): Map<string, Set<string>> {
  for (const r of rows) {
    const day = sellerCandidateDay(r, now);
    if (day === null) continue;
    const set = into.get(r.endpointId) ?? new Set<string>();
    set.add(day);
    into.set(r.endpointId, set);
  }
  return into;
}

/** reader の読んだ日付と手元の行の日付を合わせる（どちらかにあれば数える）。 */
function mergeDays(rows: readonly SellerRowFacts[], days: FailureDays | undefined, now: number): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  if (days) for (const [k, v] of days) out.set(k, new Set(v));
  return failureDaysOf(rows, out, now);
}

/** 読んだ時刻（fetchedAt）をミリ秒へ。読めなければ今（遅延回収の待ちの基準・classifySellerRow の ctx.now）。 */
export function nowOf(fetchedAt: string | null | undefined): number {
  const t = fetchedAt ? Date.parse(fetchedAt) : Number.NaN;
  return Number.isFinite(t) ? t : Date.now();
}

export interface OutcomeCounts {
  delivered: number;
  /** 照合待ち（settle_claimed）。失敗にも delivered にも数えない。 */
  pending: number;
  seller: number;
  vet402: number;
  unsorted: number;
  /**
   * 2026-12-08.1: unsorted のうち、最新の行が settled で 202 Accepted か HTTP なし（vet402 が結果を見届けていない・
   * settledResultUnseenPredicate と同じ形）の出品。unsorted に含む（内訳）。/sellers/fix-first の「did not deliver」と
   * 「N of M」から外し、別の節（RESULT_UNSEEN_GROUP）に出す。古いキャッシュ・試験の値には無い（0 とみなす）。
   */
  resultUnseen?: number;
  /** 試したが vet402 が署名しなかった（L1 の結果ではない・2026-09-29 第2巡）。 */
  notPaid: number;
  /** まだ試していない出品（購入行が無い）。 */
  notTried: number;
}

export interface SellerSummary extends OutcomeCounts {
  host: string;
  listings: number;
  /** その売り手の最新の購入（ISO）。無ければ null。 */
  lastAttemptAt: string | null;
  /**
   * 買い直しの予定がある: 旗が on で、retest の SQL（RETEST_SELLERS_SQL）がこの売り手を選び、しかも選んだ行
   * （endpoint_id）がこの頁の見ている最新の行と同じで、その行がこちらの側の失敗。1 つでも欠けたら false
   * （頁は Base の掲載中の出品しか見ず、retest は全チェーンの最新行を見るので、食い違う売り手には書かない）。
   */
  rebuyEligible: boolean;
  /** rebuyEligible のとき、retest が買い直す行の出品（endpoint id）。 */
  rebuyEndpointId: string | null;
}

export interface FixGroupSeller {
  host: string;
  listings: number;
}

export interface FixGroup extends FixMode {
  /** この種類で最新の購入が終わっている出品の数。 */
  listings: number;
  /** その出品を持つ売り手の数。 */
  hosts: number;
  /** 台帳の status ごとの件数（何から振り分けたかを見せる）。 */
  statuses: Record<string, number>;
  sellers: FixGroupSeller[];
}

export interface SellerBoard {
  /** DB を読んだ時刻（ISO）。頁はこの時刻を出す。 */
  fetchedAt: string;
  sellers: SellerSummary[];
  /**
   * listings は頁の行と export の行の数（売り手の依頼で開いた記録を含む）。sellerRequestListings はそのうち依頼で開いた記録の数で、
   * 見出しは listings から引いた値を active と言う。/api/v1/observatory/state の active（Base）は同じくこの記録を除き、運営者の出品も除く。
   */
  totals: OutcomeCounts & { sellers: number; listings: number; sellerRequestListings: number; sellersTried: number };
  groups: FixGroup[];
}

/** DB から来る、Base の出品 1 つの最新の購入行（ホスト名付き）。 */
export interface LatestRow extends SellerRowFacts {
  host: string;
}

/** retest が買い直しの理由にする種類（(a) 残高切れ・(b) 本文・(c) クエリ）。 */
export const RETEST_MODE_KEYS: ReadonlySet<string> = new Set(["payer_unfunded", "body_not_sent", "query_not_sent"]);

/**
 * retest の SQL（RETEST_SELLERS_SQL）の結果: ホスト → その売り手の最新の行の endpoint_id と理由
 * （"unfunded" | "body"。(c) が入れば "query"）。null＝旗が off か読めなかった。
 */
export type RetestPick = { endpointId: string; reason: string };
export type RetestQueue = ReadonlyMap<string, RetestPick>;

/** retest の理由 → この頁の種類。理由と種類が食い違う売り手（retest は全チェーンの最新行を見る）には rebuyEligible と書かない。 */
const RETEST_REASON_MODE: Readonly<Record<string, string>> = { unfunded: "payer_unfunded", body: "body_not_sent", query: "query_not_sent" };

function zero(): OutcomeCounts {
  return { delivered: 0, pending: 0, seller: 0, vet402: 0, unsorted: 0, resultUnseen: 0, notPaid: 0, notTried: 0 };
}

const SIDE_ORDER = { seller: 0, vet402: 1, unsorted: 2, not_bought: 3 } as const;

/**
 * 2026-12-08.1: 最新の行が「結果を見届けていない」（settled・202 か HTTP なし・売り手の側（確定）でない）出品の群。
 * 分類表（fix-modes.ts）の accepted_not_delivered（空の 2xx も含む）・stopped_waiting から、この形の行だけを抜き出す。
 */
export const RESULT_UNSEEN_GROUP: FixMode = {
  key: "result_unseen",
  title: "Paid, and vet402 has not seen the result yet",
  what: "The payment settled on-chain, and the paid request answered 202 Accepted (vet402 has not fetched the result URL in its body and found the job complete with a result beyond status words) or gave no HTTP answer before vet402 stopped waiting. vet402 did not see whether the seller delivered.",
  fix: "Not counted as a failed delivery and not counted against the seller. If the result can be ready at once, return it with a 200 to the paid request.",
  side: "unsorted",
  effort: 2,
  sideLabel: "result not seen",
};

/** 分類が unsorted で、行が settled の 202・HTTP なし（結果を見届けていない）か。 */
export function isBoardResultUnseen(bucket: Bucket, r: Pick<SellerRowFacts, "status" | "httpStatusPaid">): boolean {
  return bucket === "unsorted" && r.status === "settled" && isUnwatchedPaidAnswer(r.httpStatusPaid);
}
const MODE_ORDER = new Map(FIX_MODES.map((m, i) => [m.key, i]));

function bucketKey(b: Bucket): keyof OutcomeCounts {
  return b === "not_bought" ? "notPaid" : b;
}

/** 売り手の一覧の並び: 買った売り手を新しい順、まだの売り手はホスト名順。 */
export function compareSellers(a: SellerSummary, b: SellerSummary): number {
  if (a.lastAttemptAt && b.lastAttemptAt) return b.lastAttemptAt.localeCompare(a.lastAttemptAt) || a.host.localeCompare(b.host);
  if (a.lastAttemptAt) return -1;
  if (b.lastAttemptAt) return 1;
  return a.host.localeCompare(b.host);
}

/**
 * hostListings: Base の出品数（ホストごと・active）。latest: 購入のある出品の最新行（出品ごとに 1 行）。
 * latest にあって hostListings に無いホストは数えない（カタログから外れた・Base でなくなった出品）。
 */
export function buildSellerBoard(
  hostListings: readonly { host: string; listings: number; sellerRequestListings?: number }[],
  latest: readonly LatestRow[],
  fetchedAt: string,
  retest: RetestQueue | null = null,
  days?: FailureDays,
): SellerBoard {
  const now = nowOf(fetchedAt);
  const allDays = mergeDays(latest, days, now);
  const byHost = new Map<string, SellerSummary>();
  for (const h of hostListings) {
    byHost.set(h.host, { host: h.host, listings: h.listings, ...zero(), lastAttemptAt: null, rebuyEligible: false, rebuyEndpointId: null });
  }
  const acc = new Map<string, { mode: FixMode; hosts: Map<string, number>; statuses: Record<string, number>; listings: number }>();
  const newest = new Map<string, LatestRow & { modeKey: string | null }>();
  for (const r of latest) {
    const s = byHost.get(r.host);
    if (!s) continue;
    const c0 = classifySellerRow(r, { sellerFailureDays: allDays.get(r.endpointId), now });
    const unseen = isBoardResultUnseen(c0.bucket, r);
    const c = unseen ? { ...c0, mode: RESULT_UNSEEN_GROUP } : c0;
    s[bucketKey(c.bucket)]++;
    if (unseen) s.resultUnseen = (s.resultUnseen ?? 0) + 1;
    if (!s.lastAttemptAt || r.attemptedAt > s.lastAttemptAt) s.lastAttemptAt = r.attemptedAt;
    const prev = newest.get(r.host);
    if (!prev || r.attemptedAt > prev.attemptedAt) newest.set(r.host, { ...r, modeKey: c.mode?.key ?? null });
    if (c.mode) {
      let a = acc.get(c.mode.key);
      if (!a) acc.set(c.mode.key, (a = { mode: c.mode, hosts: new Map(), statuses: {}, listings: 0 }));
      a.listings++;
      a.hosts.set(r.host, (a.hosts.get(r.host) ?? 0) + 1);
      a.statuses[r.status] = (a.statuses[r.status] ?? 0) + 1;
    }
  }
  const sellers = [...byHost.values()];
  const totals = {
    ...zero(),
    sellers: sellers.length,
    listings: 0,
    sellerRequestListings: hostListings.reduce((sum, h) => sum + (h.sellerRequestListings ?? 0), 0),
    sellersTried: 0,
  };
  for (const s of sellers) {
    const tried = s.delivered + s.pending + s.seller + s.vet402 + s.unsorted + s.notPaid;
    s.notTried = Math.max(0, s.listings - tried);
    const last = newest.get(s.host);
    const pick = retest?.get(s.host);
    s.rebuyEligible =
      !!last &&
      pick !== undefined &&
      pick.endpointId === last.endpointId &&
      RETEST_MODE_KEYS.has(last.modeKey ?? "") &&
      RETEST_REASON_MODE[pick.reason] === last.modeKey;
    s.rebuyEndpointId = s.rebuyEligible ? pick!.endpointId : null;
    totals.listings += s.listings;
    totals.delivered += s.delivered;
    totals.seller += s.seller;
    totals.vet402 += s.vet402;
    totals.unsorted += s.unsorted;
    totals.resultUnseen = (totals.resultUnseen ?? 0) + (s.resultUnseen ?? 0);
    totals.pending += s.pending;
    totals.notPaid += s.notPaid;
    totals.notTried += s.notTried;
    if (s.lastAttemptAt) totals.sellersTried++;
  }
  sellers.sort(compareSellers);

  const groups: FixGroup[] = [...acc.values()].map((a) => {
    const mode = a.mode;
    const groupSellers = [...a.hosts.entries()]
      .sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))
      .map(([host, listings]) => ({ host, listings }));
    return { ...mode, listings: a.listings, hosts: a.hosts.size, statuses: a.statuses, sellers: groupSellers };
  });
  groups.sort(
    (a, b) =>
      SIDE_ORDER[a.side] - SIDE_ORDER[b.side] ||
      b.hosts - a.hosts ||
      a.effort - b.effort ||
      b.listings - a.listings ||
      (MODE_ORDER.get(a.key) ?? 0) - (MODE_ORDER.get(b.key) ?? 0),
  );
  return { fetchedAt, sellers, totals, groups };
}

/**
 * 一覧の「いつの結果か」（2026-09-29 第2巡: /sellers と fix-first の表題に日付を入れる）。
 * 最新の試行（どの売り手でも）の UTC の日付。試行が無ければ null。
 */
export function boardAsOfDay(board: Pick<SellerBoard, "fetchedAt"> & Partial<Pick<SellerBoard, "sellers">>): string | null {
  let latest: string | null = null;
  if (board.sellers) {
    for (const s of board.sellers) if (s.lastAttemptAt && (!latest || s.lastAttemptAt > latest)) latest = s.lastAttemptAt;
  }
  if (latest && /^\d{4}-\d{2}-\d{2}/.test(latest)) return latest.slice(0, 10);
  const fetchedAt = "fetchedAt" in board ? board.fetchedAt : null;
  return fetchedAt && /^\d{4}-\d{2}-\d{2}/.test(fetchedAt) ? fetchedAt.slice(0, 10) : null;
}

/**
 * /sellers の区分の絞り込み（GET ?side=・2026-09-29 第6巡）。各出品の最新の試行で数えた区分の件数が 1 以上の売り手だけ。
 * 値の語は頁の列の見出しと同じ区分（seller's side・vet402's side・not sorted・delivered）。
 */
export const SELLER_SIDE_FILTERS = ["seller", "vet402", "unsorted", "delivered"] as const;
export type SellerSideFilter = (typeof SELLER_SIDE_FILTERS)[number];

export function parseSellerSideFilter(v: unknown): SellerSideFilter | null {
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === "string" && (SELLER_SIDE_FILTERS as readonly string[]).includes(x) ? (x as SellerSideFilter) : null;
}

export function filterSellersBySide(sellers: readonly SellerSummary[], side: SellerSideFilter | null): SellerSummary[] {
  return side ? sellers.filter((s) => s[side] > 0) : [...sellers];
}

/** 検索語からホスト名（小文字・scheme と path と末尾のポートを落とす）。 */
export function sellerSearchNeedle(q: string): string {
  return q.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0].replace(/:[0-9]+$/, "");
}

/** 検索: ホスト名の完全一致を先頭に、部分一致を続ける（最大 limit 件）。 */
export function searchSellers(sellers: readonly SellerSummary[], q: string, limit = 50): { exact: SellerSummary | null; matches: SellerSummary[] } {
  const needle = sellerSearchNeedle(q);
  if (!needle) return { exact: null, matches: [] };
  const exact = sellers.find((s) => s.host === needle) ?? null;
  const matches = sellers.filter((s) => s.host !== needle && s.host.includes(needle)).slice(0, limit);
  return { exact, matches };
}

/**
 * 完全一致のホストを記録頁へ送る。Base の一覧にいるホストに加え、購入行のあるホスト
 * （Base の出品が無くても）も送る。部分一致が 1 件でもあれば送らない（一覧に残す）。
 */
export function sellerExactRedirectHost(
  sellers: readonly { host: string }[],
  q: string,
  purchasedHosts: readonly string[],
): string | null {
  const needle = sellerSearchNeedle(q);
  if (!needle) return null;
  if (sellers.some((s) => s.host !== needle && s.host.includes(needle))) return null;
  const exact = sellers.find((s) => s.host === needle);
  if (exact) return exact.host;
  return purchasedHosts.includes(needle) ? needle : null;
}

/**
 * 検索の転送。購入ホストの読み取り失敗は空配列と分ける（空なら一致が無い。失敗は頁が障害と書く）。
 */
export function sellerSearchRedirect(
  sellers: readonly { host: string }[],
  q: string,
  purchased: { ok: true; hosts: readonly string[] } | { ok: false },
): { host: string | null; failed: boolean } {
  if (!purchased.ok) return { host: null, failed: true };
  return { host: sellerExactRedirectHost(sellers, q, purchased.hosts), failed: false };
}

// ------------------------------------------------------------
// 1 売り手の頁
// ------------------------------------------------------------

export interface SellerEndpointFacts {
  endpointId: string;
  /** 判定 API の resource id（x402_endpoints.resource_id・sha256 の 16 進）。無ければ null（2026-09-29 第5巡）。 */
  resourceId?: string | null;
  resourceKey: string;
  resourceUrl: string;
  method: string | null;
  priceAmount: string | null;
  /** 次に買う目安の材料（reader.ts・2026-09-29 第6巡）。無ければ目安を書かない。 */
  nextBuyFacts?: NextBuyFacts | null;
}

export interface ShownRow {
  facts: SellerRowFacts;
  bucket: Bucket;
  /** お金が動いたか（classifySellerRow・2026-09-29 監査 7 周目）。判定（seller-facts.ts）もこの値を読む。 */
  money: MoneyMoved;
  mode: FixMode | null;
  held: string | null;
  txUrl: string | null;
  /** export.csv にこの行が載るか（vet402 の側の状態は載らない）。 */
  inExport: boolean;
  /** 行ごとの注記（fix-modes.ts の rowNote）。 */
  note: string | null;
  /** vet402 が署名した行か（L1 の支払い付き購入か）。署名していない行を「L1 paid purchase」と書かない。 */
  signed: boolean;
  /** そのとき vet402 が見た 402 の要点（記録済みの範囲・fix-modes.ts の observed402Line）。 */
  seen402: string | null;
  /** seller の側（確定・別の日に 2 回以上・2026-09-29 第4巡）。頁はこの行に印を付ける。 */
  confirmedSeller: boolean;
  /** 署名した支払いの要点と、支払い付き要求への応答の要点（fix-modes.ts の paidEvidenceLines）。 */
  evidence: { signed: string; answer: string } | null;
  /** export.csv の held_reason と頁の原因が違うときの説明（fix-modes.ts の exportReasonLine）。 */
  exportReason: string | null;
}

export interface SellerListing extends SellerEndpointFacts {
  latest: ShownRow | null;
  /** 最新より前の行（新しい順・最大 EARLIER_ROWS_SHOWN 件）。 */
  earlier: ShownRow[];
  /** 最新の行が届いていて、その前に届かなかった行がある（「直った」とは書かない。事実だけを出す）。 */
  deliveredAfterFailure: boolean;
  /**
   * 売り手について何かを言う最新の行（delivered か seller の側（確定））。最新の行が vet402 の側・not sorted・
   * not bought・照合待ちのとき、頁は「最新は 0 delivered」ではなくこちらを添える（2026-09-29 第4巡）。
   */
  lastSellerSignal: { at: string; bucket: "delivered" | "seller" } | null;
  /** 次に vet402 がこの出品を買う目安（next-buy.ts・計算できなければ null・2026-09-29 第6巡）。 */
  nextBuy: NextBuy | null;
  /**
   * 出品の、Base 以外の最新の署名済み購入。Base より古くても付ける。
   * 先頭の件数とカードの Result・Whose side には入れない。頁は別の欄に出す。
   */
  otherChain: OtherChainAttempt | null;
}

/** 出品の、Base 以外の最新の購入（reader が 1 出品 1 行で渡す）。 */
export interface OtherChainAttempt {
  endpointId: string;
  network: string;
  status: string;
  attemptedAt: string;
  httpStatusPaid: number | null;
  /** 決済 tx。無い行はリンクを出さない。 */
  txHash?: string | null;
  /** 支払い付き要求の本文が空でなかったか。未記録は null。Base の件数には使わない。 */
  payloadNonEmpty?: boolean | null;
  /** 202 の後に結果を取りに行って届いた（rules 2026-12-08.2）。未取得は false か undefined。 */
  asyncResultDelivered?: boolean | null;
}

/** Precomputed from the full host read when listings are trimmed for Data Cache. */
export type SellerDetailCacheView = {
  listingsTotal: number;
  headline: { at: string | null; chain: string | null };
  otherChainSummary: string | null;
  deliveryCalendar: DeliveryCalendar | null;
  /** 2026-12-08: newest settled purchase over the full read (sellerLastBoughtAt). Missing on older cache entries. */
  lastBoughtAt?: string | null;
  /** Settled purchase that lastBoughtAt names (payment chain label). Missing on older cache entries. */
  lastBoughtChain?: string | null;
  reputation?: {
    hostEvidence: EvidenceAge & { allListingsStale: boolean };
    deliveredListings: SellerListing[];
    latestRecordId: string | null;
  };
};

export interface SellerDetail {
  fetchedAt: string;
  host: string;
  summary: SellerSummary;
  listings: SellerListing[];
  /** Set when listings[] is shorter than summary.listings for cache size. */
  cacheView?: SellerDetailCacheView;
  /** 表示した行の中で census / retest で選ばれた行の数。 */
  selectedBy: { census: number; retest: number };
  /** 表示した行に seller の側（確定）がある（頁の冒頭の「見直し中」の帯はこの時だけ）。 */
  hasConfirmedSeller: boolean;
  /**
   * 出品ごとに、売り手について何かを言う最新の行で数えた数（lastSellerSignal）。none は試したが
   * delivered も seller の側も無い出品（vet402 の側・not sorted・not bought・照合待ちだけ）。
   */
  sellerView: { delivered: number; seller: number; none: number };
  /**
   * Catalog status delisted, and the public L0 word is withdrawn or a
   * non-settled paid attempt exists. Not in summary counts.
   */
  withdrawnRoutes?: { endpointId: string; resourceKey: string }[];
}

export const EARLIER_ROWS_SHOWN = 4;

export function showRow(r: SellerRowFacts, days?: Iterable<string>, now: number = Date.now()): ShownRow {
  const c = classifySellerRow(r, { sellerFailureDays: days, now });
  return {
    facts: r,
    bucket: c.bucket,
    money: c.money,
    mode: c.mode,
    held: c.held,
    txUrl: explorerTxUrl(r.network, r.txHash),
    inExport: !NOT_IN_EXPORT_STATUSES.has(r.status),
    note: rowNote(r, c.mode?.key ?? null),
    signed: SIGNED_ROW_STATUSES.has(r.status),
    seen402: observed402Line(r),
    confirmedSeller: c.confirmedSeller,
    evidence: paidEvidenceLines(r),
    exportReason: exportReasonLine(c.held, c.mode),
  };
}

/** 並びと題に使う時刻。Base の最新行と、それより新しい otherChain の新しい方。 */
function listingSortAt(l: SellerListing): string | null {
  const base = l.latest?.facts.attemptedAt ?? null;
  const other = l.otherChain?.attemptedAt ?? null;
  if (base && other) return base > other ? base : other;
  return base ?? other;
}

/**
 * 題と dateModified の時刻。Base の lastAttemptAt と otherChain.attemptedAt の新しい方。
 * 新しい方が Base 以外なら、その鎖の公開名。
 */
export function sellerHeadline(detail: Pick<SellerDetail, "summary" | "listings" | "cacheView">): {
  at: string | null;
  chain: string | null;
} {
  if (detail.cacheView) return detail.cacheView.headline;
  let at = detail.summary.lastAttemptAt;
  let chain: string | null = null;
  for (const l of detail.listings) {
    const o = l.otherChain;
    if (!o) continue;
    if (!at || o.attemptedAt > at) {
      at = o.attemptedAt;
      chain = paymentChainLabel(o.network);
    }
  }
  return { at, chain };
}

/**
 * 2026-12-08 SEO: the newest vet402 purchase on this host whose payment settled on-chain (status 'settled'),
 * from the rows the detail holds (Base latest and earlier rows, and the newest other-chain row). null when
 * none of them settled. A trimmed detail (cacheView) uses the value computed from the full read.
 */
export function sellerLastBoughtAt(detail: Pick<SellerDetail, "listings" | "cacheView">): string | null {
  if (detail.cacheView) return detail.cacheView.lastBoughtAt ?? null;
  let at: string | null = null;
  const consider = (status: string, attemptedAt: string) => {
    if (status === "settled" && (!at || attemptedAt > at)) at = attemptedAt;
  };
  for (const l of detail.listings) {
    if (l.latest) consider(l.latest.facts.status, l.latest.facts.attemptedAt);
    for (const e of l.earlier) consider(e.facts.status, e.facts.attemptedAt);
    if (l.otherChain) consider(l.otherChain.status, l.otherChain.attemptedAt);
  }
  return at;
}

/** 出品の並び: 購入のある出品を新しい順、まだの出品は resource_key 順。時刻は Base と otherChain の新しい方。 */
function compareListings(a: SellerListing, b: SellerListing): number {
  const at = listingSortAt(a);
  const bt = listingSortAt(b);
  if (at && bt) return bt.localeCompare(at) || a.resourceKey.localeCompare(b.resourceKey);
  if (at) return -1;
  if (bt) return 1;
  return a.resourceKey.localeCompare(b.resourceKey);
}

/**
 * endpoints: その売り手の Base の出品（active）。rows: それらの購入行（新しい順でなくてよい）。
 */
export function buildSellerDetail(
  host: string,
  endpoints: readonly SellerEndpointFacts[],
  rows: readonly SellerRowFacts[],
  fetchedAt: string,
  days?: FailureDays,
  otherAttempts: readonly OtherChainAttempt[] = [],
  withdrawnRoutes: SellerDetail["withdrawnRoutes"] = [],
): SellerDetail {
  const now = nowOf(fetchedAt);
  const allDays = mergeDays(rows, days, now);
  const byEndpoint = new Map<string, SellerRowFacts[]>();
  for (const r of rows) {
    const list = byEndpoint.get(r.endpointId) ?? [];
    list.push(r);
    byEndpoint.set(r.endpointId, list);
  }
  const selectedBy = { census: 0, retest: 0 };
  const otherByEndpoint = new Map<string, OtherChainAttempt>();
  for (const a of otherAttempts) otherByEndpoint.set(a.endpointId, a);
  const listings: SellerListing[] = endpoints.map((e) => {
    const own = (byEndpoint.get(e.endpointId) ?? []).slice().sort((a, b) => b.attemptedAt.localeCompare(a.attemptedAt));
    const shown = own.slice(0, 1 + EARLIER_ROWS_SHOWN).map((r) => showRow(r, allDays.get(e.endpointId), now));
    for (const s of shown) {
      if (s.facts.selection === "census") selectedBy.census++;
      if (s.facts.selection === "retest") selectedBy.retest++;
    }
    const latest = shown[0] ?? null;
    const otherChain = otherByEndpoint.get(e.endpointId) ?? null;
    const earlier = shown.slice(1);
    const deliveredAfterFailure = latest?.bucket === "delivered" && shown.slice(1).some((r) => r.bucket !== "delivered");
    const signal = shown.find((r) => r.bucket === "delivered" || r.bucket === "seller");
    const lastSellerSignal = signal ? { at: signal.facts.attemptedAt, bucket: signal.bucket as "delivered" | "seller" } : null;
    return {
      ...e,
      latest,
      earlier,
      deliveredAfterFailure,
      lastSellerSignal,
      nextBuy: nextBuyOf(e, e.nextBuyFacts, Date.parse(fetchedAt)),
      otherChain,
    };
  });
  listings.sort(compareListings);
  const latestRows: LatestRow[] = listings.filter((l) => l.latest).map((l) => ({ ...l.latest!.facts, host }));
  const board = buildSellerBoard([{ host, listings: endpoints.length }], latestRows, fetchedAt, null, allDays);
  const summary = board.sellers[0] ?? { host, listings: 0, ...zero(), lastAttemptAt: null, rebuyEligible: false, rebuyEndpointId: null };
  const hasConfirmedSeller = listings.some((l) => [l.latest, ...l.earlier].some((r) => r?.confirmedSeller));
  // 先頭の 4 数は Base の行だけ。他チェーンの購入はここへ入れない（origin/main と同じループ）。
  const sellerView = { delivered: 0, seller: 0, none: 0 };
  for (const l of listings) {
    if (!l.latest) continue;
    if (l.lastSellerSignal) sellerView[l.lastSellerSignal.bucket]++;
    else sellerView.none++;
  }
  return { fetchedAt, host, summary, listings, selectedBy, hasConfirmedSeller, sellerView, withdrawnRoutes };
}

/**
 * 1 売り手の頁に、一覧（board）が持つ retest の判定を移す。board と頁の読み取りは別の時刻なので、
 * 頁の最新の行が board の選んだ行と同じで、なおかつこちらの側の失敗であるときだけ rebuyEligible にする。
 */
export function markRebuyEligible(d: SellerDetail, fromBoard: SellerSummary | undefined): SellerDetail {
  const newest = d.listings[0]?.latest ? d.listings[0] : undefined;
  const rebuyEligible =
    !!fromBoard?.rebuyEligible &&
    !!newest &&
    fromBoard.rebuyEndpointId === newest.endpointId &&
    RETEST_MODE_KEYS.has(newest.latest?.mode?.key ?? "");
  return { ...d, summary: { ...d.summary, rebuyEligible, rebuyEndpointId: rebuyEligible ? newest!.endpointId : null } };
}

/** export.csv の ?days= で、その行が窓に入る最小の日数（1..366）。366 を超えるなら null。 */
export function exportDaysFor(attemptedAt: string, now: number): number | null {
  const ageMs = now - Date.parse(attemptedAt);
  if (!Number.isFinite(ageMs)) return null;
  const days = Math.max(1, Math.ceil(ageMs / 86_400_000) + 1);
  return days > 366 ? null : days;
}

// ------------------------------------------------------------
// Base の出品が無い売り手（2026-09-29 監査 第2巡）。
//
// /sellers/[host] は Base の出品（active）がある host だけを扱っていたので、Arc や Solana で
// 買った実績がある host（例: edge.goldsky.com）は 404 だった。売り手が自分のドメインで
// 探して何も無いのは「測っていない」と読まれる。Base の頁と同じ数え方はせず（Base の一覧と
// 重複・行の少ない頁になるので noindex）、出品ごとの記録頁へ案内するだけの簡易版を出す。
// ------------------------------------------------------------

export interface OtherChainListing {
  endpointId: string;
  resourceKey: string;
  /** 最新の購入行の network（支払い前に止まった行は無いので、カタログの代表 network）の表示名。 */
  chain: string;
  /** x402_endpoints.status. Absent means the row was not read as delisted. */
  catalogStatus?: string | null;
  /** x402_endpoints.network（カタログの代表 network）。Base の頁に足す出品を選ぶのに使う。 */
  catalogNetwork?: string | null;
  latest: ShownRow;
}

export interface SellerOtherChains {
  fetchedAt: string;
  host: string;
  listings: OtherChainListing[];
}

/**
 * rows: その host の出品ごとの最新の購入行（1 出品 1 行）。catalogNetwork はカタログ上の代表 network。
 * 行が無ければ null（＝頁は従来どおり 404）。並びは最新の購入が新しい順。
 */
export function buildSellerOtherChains(
  host: string,
  rows: ReadonlyArray<{
    resourceKey: string;
    catalogNetwork: string | null;
    catalogStatus?: string | null;
    facts: SellerRowFacts;
  }>,
  fetchedAt: string,
): SellerOtherChains | null {
  if (rows.length === 0) return null;
  const listings = rows
    .map((r) => ({
      endpointId: r.facts.endpointId,
      resourceKey: r.resourceKey,
      chain: paymentChainLabel(r.facts.network ?? r.catalogNetwork ?? ""),
      catalogStatus: r.catalogStatus ?? null,
      catalogNetwork: r.catalogNetwork,
      latest: showRow(r.facts, undefined, nowOf(fetchedAt)),
    }))
    .sort(
      (a, b) =>
        b.latest.facts.attemptedAt.localeCompare(a.latest.facts.attemptedAt) || a.resourceKey.localeCompare(b.resourceKey),
    );
  return { fetchedAt, host, listings };
}

const BASE_NETWORK_IDS: readonly string[] = ["eip155:8453", "base"];
const isBaseNetworkId = (n: string | null | undefined) => !!n && BASE_NETWORK_IDS.includes(n.toLowerCase());

/**
 * Base の頁に足す、Base 以外の出品（2026-12-12）。Base の出品が 1 本でもある host の頁は Base の出品だけを出していて、
 * 別のチェーンにだけある出品（例: Solana の出品を毎日買って届いていない）が頁のどこにも出なかった。
 * カタログの network も最新の購入行の network も Base でない出品だけを返す（Base の出品の別チェーンの購入は
 * 既に otherChain として Base の行に出ているので重ねない）。
 */
export function sellerNonBaseListings(other: SellerOtherChains | null): OtherChainListing[] {
  if (!other) return [];
  // Base の頁が出すのはカタログが Base の出品だけ。カタログが Base 以外なら、Base で払った行でもここに出す。
  // カタログの network が分からない出品だけ、購入行の network で決める。
  // 節の「Chain」はカタログの network（Base で払った行でも、出品のチェーンを書く）。
  return other.listings
    .filter((l) =>
      l.catalogNetwork ? !isBaseNetworkId(l.catalogNetwork) : !!l.latest.facts.network && !isBaseNetworkId(l.latest.facts.network),
    )
    .map((l) => (l.catalogNetwork ? { ...l, chain: paymentChainLabel(l.catalogNetwork) } : l));
}

/** 題の「last bought」: Base の頁の値と、足した Base 以外の出品の最新の settled の新しい方。 */
export function sellerLastBoughtAtWithOtherChains(baseLastBoughtAt: string | null, extra: readonly OtherChainListing[]): string | null {
  return sellerLastBoughtHeadlineFromAt(baseLastBoughtAt, "Base", extra).at;
}

function settledNewest(
  at: string | null,
  chain: string | null,
  attemptedAt: string,
  nextChain: string | null,
): { at: string | null; chain: string | null } {
  if (!at || attemptedAt > at) return { at: attemptedAt, chain: nextChain };
  return { at, chain };
}

function sellerLastBoughtHeadlineFromListings(
  detail: Pick<SellerDetail, "listings">,
  extra: readonly OtherChainListing[],
): { at: string | null; chain: string | null } {
  let head = { at: null as string | null, chain: null as string | null };
  const consider = (status: string, attemptedAt: string, nextChain: string | null) => {
    if (status !== "settled") return;
    head = settledNewest(head.at, head.chain, attemptedAt, nextChain);
  };
  for (const l of detail.listings) {
    if (l.latest) consider(l.latest.facts.status, l.latest.facts.attemptedAt, "Base");
    for (const e of l.earlier) consider(e.facts.status, e.facts.attemptedAt, "Base");
    if (l.otherChain) consider(l.otherChain.status, l.otherChain.attemptedAt, paymentChainLabel(l.otherChain.network));
  }
  for (const l of extra) {
    if (l.latest.facts.status === "settled") {
      head = settledNewest(head.at, head.chain, l.latest.facts.attemptedAt, l.chain);
    }
  }
  return head;
}

/** <title> と h1 を揃える settled の最新と、その鎖の表示名。 */
export function sellerLastBoughtHeadline(
  detail: Pick<SellerDetail, "listings" | "cacheView">,
  extra: readonly OtherChainListing[] = [],
): { at: string | null; chain: string | null } {
  const fromListings = sellerLastBoughtHeadlineFromListings(detail, extra);
  const cacheAt = detail.cacheView?.lastBoughtAt ?? null;
  if (!cacheAt) return fromListings;
  let cacheChain = detail.cacheView?.lastBoughtChain ?? null;
  if (!cacheChain) {
    const fromBaseSlice = sellerLastBoughtHeadlineFromListings(detail, []);
    cacheChain = fromBaseSlice.at === cacheAt && fromBaseSlice.chain ? fromBaseSlice.chain : "Base";
  }
  const fromCache = sellerLastBoughtHeadlineFromAt(cacheAt, cacheChain, extra);
  if (!fromListings.at) return fromCache;
  return settledNewest(fromCache.at, fromCache.chain, fromListings.at, fromListings.chain);
}

function sellerLastBoughtHeadlineFromAt(
  baseLastBoughtAt: string | null,
  baseChain: string | null,
  extra: readonly OtherChainListing[],
): { at: string | null; chain: string | null } {
  let head = { at: baseLastBoughtAt, chain: baseLastBoughtAt ? (baseChain ?? "Base") : null };
  for (const l of extra) {
    if (l.latest.facts.status === "settled") {
      head = settledNewest(head.at, head.chain, l.latest.facts.attemptedAt, l.chain);
    }
  }
  return head;
}

export type SellerPageData =
  | { kind: "base"; detail: SellerDetail }
  | { kind: "other_chains"; other: SellerOtherChains }
  | { kind: "none" };

/**
 * /sellers/[host] が何を出すか（頁から DB を外した判定・tests/sellers-other-chains.test.ts が 3 通りを固定）。
 *   1. 一覧（Base の出品がある host）に居る → Base の頁
 *   2. 居ないが、購入行のある host の集合に居る → 他チェーンの簡易頁
 *   3. どちらでもない → 404
 * 2 の集合はキャッシュ済みの 1 本（cached.ts）なので、でたらめな host は従来どおり host ごとの問い合わせを走らせない。
 */
/** /sellers/[host] と host バッジの共通関門（Base 一覧か、購入行のある host）。 */
export function sellerHostIsListed(host: string, board: SellerBoard, purchasedHosts: readonly string[]): boolean {
  if (board.sellers.some((s) => s.host === host)) return true;
  return purchasedHosts.includes(host);
}

export async function resolveSellerPage(
  host: string,
  load: {
    board: () => Promise<SellerBoard>;
    detail: (host: string) => Promise<SellerDetail | null>;
    purchasedHosts: () => Promise<readonly string[]>;
    otherChains: (host: string) => Promise<SellerOtherChains | null>;
  },
): Promise<SellerPageData> {
  const board = await load.board();
  const fromBoard = board.sellers.find((s) => s.host === host);
  if (fromBoard) {
    const read = await load.detail(host);
    return read ? { kind: "base", detail: markRebuyEligible(read, fromBoard) } : { kind: "none" };
  }
  if (!(await load.purchasedHosts()).includes(host)) return { kind: "none" };
  const other = await load.otherChains(host);
  return other ? { kind: "other_chains", other } : { kind: "none" };
}

// ------------------------------------------------------------
// 記録頁（/observatory/e/[id]）とそのバッジ（2026-09-29 第4巡）。
//
// 記録頁の L1 表の各行に、売り手頁と同じ語で「どちらの側か」を書く。バッジは vet402 の側の失敗を分母から外し、
// 「vet402 side N」と書き分ける（thevaultreport.com 型: 以前は資金切れの 402 を inconclusive として分母に入れ
// 「2/3 settled · 1 inconclusive」と配っていた）。
// ------------------------------------------------------------

export interface RecordSides {
  /** 行の鍵（recordRowKey）→ 分類。新しい順。 */
  rows: ReadonlyMap<string, ShownRow>;
  /** 署名した行のうち vet402 の側。 */
  vet402Side: number;
  /** そのうち settled（分母の settled から外す分）。 */
  vet402SideSettled: number;
  /** そのうち held_reason のある行（inconclusive から外す分）。 */
  vet402SideHeld: number;
  /** そのうち held_reason が settled_4xx の行（inconclusiveSettled から外す分）。 */
  vet402SideHeldSettled: number;
  /** seller の側（確定）の L1 の行の数。 */
  confirmedSeller: number;
  /**
   * 届かなかった購入行の数（delivered 以外の全部: vet402 の側・not sorted・保留・課金なし・照合待ち・not bought を含む）。
   * 1 つでもあれば記録頁は noindex で、sitemap-observatory.xml にも載せない（2026-09-29 第5巡・売り手頁の noindex を
   * 外すまで）。L0 のプローブだけの頁と、全部 delivered の頁は従来どおり。
   */
  undelivered: number;
  /**
   * 2026-12-08.1: delivered でない行のうち、settled で 202 Accepted か HTTP なし（vet402 が結果を見届けていない・
   * delivery.ts settledResultUnseenPredicate と同じ形）の行。undelivered に数えない（この行だけでは noindex にしない）。
   * 古いキャッシュには無い。
   */
  resultUnseen?: number;
  /**
   * 2026-12-08 監査 r2 C: 届いた購入行のうち一番新しい attempted_at（epoch ms）。無ければ null。
   * 記録頁はこれが RECORD_INDEX_DELIVERED_WITHIN_DAYS 日より古いと noindex（recordPageNoindex）。
   */
  lastDeliveredAtMs?: number | null;
}

/**
 * 2026-12-08 監査 r2 C（量産頁 約7,400件の表示 0）: 記録頁を検索に出すのは、vet402 の購入が直近 30 日に届いた出品だけ。
 * 判定カードの delivery.window_days・売り手頁の SELLER_INDEX_DELIVERY_WINDOW_DAYS と同じ 30 日。
 * 本番（2026-12-08 読み取り専用で実測）: 最新の L0 が pass で届かなかった行が無い出品のうち、30 日以内に届いたのは 1,964 件
 * （前は L0 だけの頁を含め 108,796 件が index・sitemap は 6,065 件）。sitemap-observatory.xml も同じ条件。
 */
export const RECORD_INDEX_DELIVERED_WITHIN_DAYS = 30;

/** 2026-12-08 監査 r2 C: 記録頁の H1。resource_key は {host}{path}（例 api.example.com/v1/search）。 */
export function recordPageHeading(resourceKey: string): string {
  return `Does ${resourceKey} deliver when paid?`;
}

/** 記録頁の行（reader.ts の getEndpointDetail の行）と、ここで分類した行を突き合わせる鍵。 */
export function recordRowKey(attemptedAt: string | Date | null, status: string, txHash: string | null): string {
  const iso = attemptedAt instanceof Date ? attemptedAt.toISOString() : (attemptedAt ?? "");
  return `${iso.slice(0, 19)}|${status}|${(txHash ?? "").toLowerCase()}`;
}

/**
 * 記録頁（/observatory/e/[id]）を noindex にするか（2026-09-29 第6巡・弁護士の条件 2）。
 *   1. 行の分類が読めない（sides が null）
 *   2. 届かなかった L1 の購入行が 1 つでもある（第5巡）
 *   3. 最新の公開 L0 判定が pass でない（fail・unverified・プローブ無し）: 個人名入りのホストの fail の頁を検索に出さない
 * sitemap-observatory.xml は 2 と 3 を SQL で同じく外す（getSitemapEndpoints は最新のプローブが pass の出品だけ）。
 */
export function recordPageNoindex(
  publishedVerdict: string | null | undefined,
  sides: (Pick<RecordSides, "undelivered"> & Partial<Pick<RecordSides, "lastDeliveredAtMs">>) | null,
  now: number = Date.now(),
): boolean {
  if (sides === null || sides.undelivered > 0 || publishedVerdict !== "pass") return true;
  // 2026-12-08 監査 r2 C: 直近 30 日に届いた購入が無い頁（L0 のプローブだけの頁を含む）は noindex。
  const last = sides.lastDeliveredAtMs ?? null;
  return last === null || now - last > RECORD_INDEX_DELIVERED_WITHIN_DAYS * 86_400_000;
}

export function buildRecordSides(
  rows: readonly SellerRowFacts[],
  now: number = Date.now(),
  externalFailureDays?: FailureDays,
): RecordSides {
  const days = externalFailureDays ? mergeDays(rows, externalFailureDays, now) : failureDaysOf(rows, new Map(), now);
  const out: RecordSides = {
    rows: new Map(),
    vet402Side: 0,
    vet402SideSettled: 0,
    vet402SideHeld: 0,
    vet402SideHeldSettled: 0,
    confirmedSeller: 0,
    undelivered: 0,
    resultUnseen: 0,
    lastDeliveredAtMs: null,
  };
  const map = out.rows as Map<string, ShownRow>;
  for (const r of rows) {
    const shown = showRow(r, days.get(r.endpointId), now);
    const key = recordRowKey(r.attemptedAt, r.status, r.txHash);
    if (!map.has(key)) map.set(key, shown);
    if (shown.bucket !== "delivered") {
      // 2026-12-08.1: 結果を見届けていない settled の行（202・HTTP なし）は「届かなかった」に数えない（reader.ts の
      // readEndpointsWithUndeliveredL1 と同じ: NOT delivered AND NOT settledResultUnseen）。
      if (r.status === "settled" && isUnwatchedPaidAnswer(r.httpStatusPaid)) out.resultUnseen = (out.resultUnseen ?? 0) + 1;
      else out.undelivered++;
    } else {
      const at = Date.parse(String(r.attemptedAt));
      if (Number.isFinite(at) && (out.lastDeliveredAtMs === null || at > (out.lastDeliveredAtMs ?? 0))) out.lastDeliveredAtMs = at;
    }
    if (!SIGNED_ROW_STATUSES.has(r.status)) continue;
    if (shown.confirmedSeller) out.confirmedSeller++;
    if (shown.bucket !== "vet402") continue;
    out.vet402Side++;
    if (r.status === "settled") out.vet402SideSettled++;
    if (shown.held) out.vet402SideHeld++;
    if (shown.held === "settled_4xx") out.vet402SideHeldSettled++;
  }
  return out;
}
