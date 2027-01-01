// ============================================================
// §7.3 逆引き（DB）。必須の4本:
//   payee → endpoints[]   endpoint → payees[]   domain → endpoints[]   tx → settlement + resource?
// 公開 ID は §5 の sha / chain:address。既存の uuid（/observatory/e/{uuid}）も受ける。
// ============================================================
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { publicPurchaseVisible, settlementPayerPublic } from "@/lib/observatory/blind";
import { canonicalNetworkId } from "@/lib/observatory/chains";
import { timedDbExecute } from "@/lib/db/miss-timing";
import { canonicalUrl, payeeId as toPartyId, resourceId as toResourceId, SHA256_HEX_RE } from "@/lib/ids/canonical";
import { SOLANA_MAINNET_CAIP2 } from "@/lib/observatory/sol402-payer";
import { RAW_RETENTION_DAYS } from "@/lib/settlements/rollup";
import { rowsOf } from "@/lib/settlements/upsert";
import { escapeLike } from "@/lib/util/like";
import { usageChainOf } from "@/lib/api/decision-usage";
import { classifyQuery, type QueryKind } from "./classify";
import { UUID_RE } from "@/lib/validation/uuid";
import { canonicalIdForAlias } from "./aliases";
import { normalizeResourceKey } from "@/lib/observatory/catalog-source";
import {
  ENDPOINT_PICK_ORDER,
  FIRST_SEEN_KEY_SQL,
  compareEndpointRowsForResourcePick,
  compareRowsForPrimaryPick,
  type EndpointPickKey,
  pickPrimaryListing,
  type PrimaryPickOpts,
} from "@/lib/answer/pick";
import { identifyUrlRow, pickPrimaryAmongSiblings } from "@/lib/answer/identify";
import { LISTING_SOURCES, NOT_LISTED_DOC_URL, type ListingSource } from "@/lib/observatory/listing-sources";
import { perListingSettlementReadable, readSharedListingPayee } from "@/lib/decision/shared-listing-payee";

/** この Node プロセスで resolve の計測が初めて走った要求か（1 なら cold）。 */
let resolveModuleCold = true;

export function takeResolveModuleCold(): 0 | 1 {
  if (!resolveModuleCold) return 0;
  resolveModuleCold = false;
  return 1;
}

/** node:test 用。 */
export function __resetResolveModuleColdForTests(): void {
  resolveModuleCold = true;
}

export type EndpointRef = {
  endpoint_id: string;
  resource_id: string | null;
  observatory_id: string;
  canonical_url: string;
  method: string;
  payee_id: string | null;
  catalog_status: "listed" | "delisted" | "unknown";
  first_seen: string | null;
  last_seen: string | null;
};

export type SettlementRef = {
  purchase_id: string;
  chain: string;
  tx_hash: string;
  payer_id: string | null;
  payee_id: string | null;
  amount: string | null;
  asset: string | null;
  block_time: string | null;
  /**
   * block_time の時計。chain は照合時に残した台帳時刻か、その照合が書いた observed_purchases の時刻。
   * attempted_at は台帳時刻が無いときの試行時刻。
   * verified_at は、古い行が照合の完了時刻を block_time に入れていた印（attempted_at とは書かない）。
   * null は、raw がこの 3 つのどれも名乗っていないとき。
   */
  block_time_source: "chain" | "attempted_at" | "verified_at" | null;
  attribution: string;
  wash_flag: string;
  resource_id: string | null;
  endpoint_id: string | null;
};

/** settlements.raw.blockTimeSource を公開の block_time_source にする。未知の値は null。 */
export function blockTimeSourceFromRaw(raw: unknown): SettlementRef["block_time_source"] {
  let value: unknown = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = (value as { blockTimeSource?: unknown }).blockTimeSource;
  if (source === "chain" || source === "attempted_at") return source;
  if (source === "settlement_verified_at") return "verified_at";
  return null;
}

export type ResolveResult = {
  query: { kind: QueryKind; value: string };
  resource?: EndpointRef;
  endpoints?: EndpointRef[];
  payees?: { payee_id: string; endpoints: number }[];
  settlement?: SettlementRef;
  /**
   * 2026-09-04 W15: tx 逆引きが空だったときだけ載る。生行は直近
   * RAW_RETENTION_DAYS 日しか持たないので、「索引していない取引」と
   * 「持っていたが窓の外に出た取引」を空の応答で同じに見せない
   *（呼び手が「無い＝存在しない」と読むと誤る）。
   */
  settlement_not_found?: { reason: "not_in_raw_window"; raw_window_days: number; note: string };
  /**
   * 2026-09-29 再監査（DX）: カタログに無い URL・domain・address・payee_id は、鍵の無い
   * ほぼ空の本文だけが返り、「無い」のか「壊れている」のか読めなかった。何も見つからなかった
   * ときだけ載せ、endpoints は空配列で必ず返す。
   */
  not_found?: NotInCatalog;
  /**
   * 2026-12-16: GET /api/v1/resolve?method=X だけが載せる（route が methodFallback を渡したときだけ）。X の行が無く、
   * 同じ正規化 URL に別の method の行があるとき、その行をここに入れる。トップレベルの resource は無いまま
   * （SDK の payOrRefuse と MCP の pay_if_trusted は resource.resource_id を払う method の id として判定に使うので、
   * 別の method の行をそこへ出すと、その判定で払ってしまう）。check・presign・diagnose は載せない。
   */
  method_fallback?: MethodFallback;
  /** 名指しの網の掲載が無く、resource が別の網の掲載の時だけ載る（GET /api/v1/resolve だけ）。 */
  network_unmatched?: true;
  /** URL の問いで、その URL の掲載が無く、同じホストの別の掲載（endpoints）だけがある時に載る。 */
  exact_match?: false;
  note?: string;
  disclaimer: string;
};

export type MethodFallback = {
  /** 目録に載っている method（行の method）。 */
  matched_method: string;
  /** 問いの method（大文字）。 */
  requested_method: string;
  resource: EndpointRef;
};

/**
 * 2026-10-21: 売り手（CedarProof）が not_in_catalog を受け取り、vet402 がどこから掲載を読むのか・どうすれば
 * 載るのかが応答のどこにも無い、と問い合わせてきた。reason / note / next は従来どおり（型も同じ）。
 * listing_sources（出どころと同期時刻）と documentation（/faq の節）を足した。値は listing-sources.ts が正典。
 */
export type NotInCatalog = {
  reason: "not_in_catalog";
  note: string;
  next: string;
  listing_sources: ListingSource[];
  documentation: string;
};

const NOT_FOUND_NEXT = "https://vet402.com/docs/api#endpoints";

/**
 * url / domain / address / payee_id で何も引けなかった結果に、空の endpoints と not_found を足す。
 * tx は settlement_not_found が既に同じ役目を持つので触らない。純関数（DB を見ない）。
 */
export function withNotFound(out: ResolveResult): ResolveResult {
  const kind = out.query.kind;
  if (kind !== "url" && kind !== "domain" && kind !== "address" && kind !== "payee_id") return out;
  const found = Boolean(out.resource) || (out.endpoints?.length ?? 0) > 0;
  if (found) return kind === "url" && !out.resource ? { ...out, exact_match: false, note: NO_EXACT_MATCH } : out;
  const what =
    kind === "url"
      ? "this URL or anywhere else on its host"
      : kind === "domain"
        ? "this domain"
        : "an endpoint that declares this address as its payee";
  // 公開の英文: we/our/us・セミコロン・ダッシュを使わない。
  const note =
    `vet402 has no x402 endpoint on record for ${what}. vet402 reads listings from the sources in listing_sources, ` +
    `with syncs that start at the times shown there. There is no application or fee. An endpoint that is not in those sources has not been measured, ` +
    `and this is not a finding about it. The documentation link explains how a listing gets into the CDP Bazaar and the Circle x402 discovery.`;
  return {
    ...out,
    endpoints: out.endpoints ?? [],
    not_found: {
      reason: "not_in_catalog",
      note,
      next: NOT_FOUND_NEXT,
      listing_sources: LISTING_SOURCES.map((s) => ({ ...s, sync_times_utc: [...s.sync_times_utc] })),
      documentation: NOT_LISTED_DOC_URL,
    },
  };
}

export const NO_EXACT_MATCH = "vet402 has no listing of this URL for the method and network you asked about. endpoints lists other listings on the same host.";

const DISCLAIMER =
  "Scores are opinions; L0–L2 are measurement records. This is not credit assessment, KYC, sanctions screening, or certification.";

const ENDPOINT_SELECT = sql`
  SELECT id::text AS observatory_id, endpoint_hash, resource_id, coalesce(canonical_url, resource_url) AS canonical_url,
         coalesce(method, 'GET') AS method, payee_id, status, first_seen_at::text AS first_seen, last_seen_at::text AS last_seen,
         network, ${FIRST_SEEN_KEY_SQL} AS first_seen_key
  FROM x402_endpoints`;

type EndpointRow = {
  observatory_id: string;
  endpoint_hash: string | null;
  resource_id: string | null;
  canonical_url: string;
  method: string;
  payee_id: string | null;
  status: string;
  first_seen: string | null;
  last_seen: string | null;
  /** 集計用。toRef は公開の EndpointRef に載せない。 */
  network: string | null;
  /**
   * 同じ resource_id の出品を選ぶ鍵（compareEndpointRowsForResourcePick）。first_seen_at を UTC の固定幅の文字列にしたもの
   * （文字列の順＝時刻の順。接続の TimeZone に左右されない）。公開の EndpointRef には載せない。
   */
  first_seen_key?: string | null;
};

function toRef(r: EndpointRow): EndpointRef {
  return {
    endpoint_id: r.endpoint_hash ?? r.observatory_id,
    resource_id: r.resource_id,
    observatory_id: r.observatory_id,
    canonical_url: r.canonical_url,
    method: r.method,
    payee_id: r.payee_id,
    catalog_status: r.status === "active" ? "listed" : r.status === "delisted" ? "delisted" : "unknown",
    first_seen: r.first_seen,
    last_seen: r.last_seen,
  };
}

/** endpoint_hash（64hex）または uuid のどちらでも引ける。 */
function endpointWhere(ref: string) {
  if (UUID_RE.test(ref)) return sql`id = ${ref}::uuid`;
  if (SHA256_HEX_RE.test(ref)) return sql`endpoint_hash = ${ref}`;
  return null;
}

export async function getEndpoint(ref: string): Promise<EndpointRef | null> {
  const row = await endpointRow(ref);
  return row ? toRef(row) : null;
}

/**
 * 出品の id（uuid）で 1 行と主ネットワーク（記録ページの判定・GET /api/v1/check?endpoint=）。uuid でなければ null
 * （endpoint_hash は同じ origin とパスの出品をまとめた id なので、1 つの出品を名指しする鍵には使わない）。
 */
export async function getEndpointWithNetwork(observatoryId: string): Promise<{ ref: EndpointRef; network: string | null } | null> {
  if (!UUID_RE.test(observatoryId)) return null;
  const row = await endpointRow(observatoryId);
  return row ? rowToResourceHit(row) : null;
}

async function endpointRow(ref: string): Promise<EndpointRow | null> {
  const db = getDb();
  if (!db) return null;
  const where = endpointWhere(ref);
  if (!where) return null;
  // 2026-12-10 再監査 ②: endpoint_hash は同じ origin とパスの出品をまとめた id で、行が複数ありうる。代表の 1 行は check と
  // 同じ決め手（pick-order.ts）で決める。同期のたびに書き換わる last_seen_at で決めると、GET /api/v1/endpoints/{hash} と
  // /api/v1/observatory/endpoints/{hash}/facts の答えの出品が同期のたびに入れ替わる。uuid は 1 行なので並びは効かない。
  const rows = rowsOf<EndpointRow>(
    await timedDbExecute(() => db.execute(sql`${ENDPOINT_SELECT} WHERE ${where} ORDER BY ${ENDPOINT_PICK_ORDER} LIMIT 1`)),
  );
  return rows[0] ?? null;
}

function usageNetworkOfEndpoint(network: string | null | undefined): string | undefined {
  const chain = usageChainOf(network);
  return chain === "" ? undefined : chain;
}

function rowToResourceHit(row: EndpointRow): { ref: EndpointRef; network: string | null } {
  return { ref: toRef(row), network: row.network };
}

/**
 * getEndpointWithNetwork と同じ答えを、ENDPOINT_SELECT と同じ式で読んだ行から組む（2026-12-22 費用の第2段 P2）。
 * 記録頁は本体で同じ出品の行を読んでいるので、判定カードの endpointById はこれを使い、同じ行の読みを 1 本省く。
 */
export function endpointHitFromLookupRow(row: EndpointRow): { ref: EndpointRef; network: string | null } {
  return rowToResourceHit(row);
}

// 同じ resource_id の出品の決め手は pick-order.ts（find も同じものを読む）。
export { ENDPOINT_PICK_ORDER, compareEndpointRowsForResourcePick, type EndpointPickKey } from "@/lib/answer/pick";

export function pickBestEndpointRow<R extends EndpointPickKey>(rows: readonly R[]): R | null {
  if (rows.length === 0) return null;
  return [...rows].sort(compareEndpointRowsForResourcePick)[0] ?? null;
}

export function bestRowForResourceId<R extends EndpointPickKey & { resource_id: string | null }>(
  rows: readonly R[],
  resourceIdHex: string,
): R | null {
  return pickBestEndpointRow(rows.filter((r) => r.resource_id === resourceIdHex));
}

/**
 * URL を 1 行に決める純関数（試験と同じ規則の写し）。method があればその method の resource_id だけ。
 * 無ければ GET を先に引き、GET の行が 1 つも無いときだけ POST（§6.1・MCP の公開文「GET is looked up first and then POST」）。
 * 同じ method の中は compareEndpointRowsForResourcePick。別名の表とクエリ付きの規則 2 は DB の読み（resourceHit*）が足す。
 */
export function pickEndpointRowForUrlMethods<R extends EndpointPickKey & { resource_id: string | null }>(
  rows: readonly R[],
  url: string,
  method: string | null,
): R | null {
  const methods = method ? [method.toUpperCase()] : ["GET", "POST"];
  for (const m of methods) {
    const row = bestRowForResourceId(rows, toResourceId(m, url));
    if (row) return row;
  }
  return null;
}

// ---- クエリ付きの URL を出品に結び付ける（2026-12-07）----
// SDK の pay()・payChecked()・safePay() は実際に払う URL（`?address=0x…` など）で /resolve を引く。出品の
// resource_id はクエリ込みの正規形から作るので、目録にクエリなしで載った出品には完全一致が当たらず、
// クエリ付きの問いが全部「記録なし」になっていた（safePay の代わりの売り手も出ない）。
// 規則はここ 1 か所。resolve・check・decision?url=・presign は全部 resolveRaw を通るので同じに結び付く:
//   1. クエリ込みの正規形の resource_id で完全一致（今までどおり。クエリ込みで登録された出品はここで当たる）。
//   2. 外れて、問いの正規形にクエリがあるときだけ、同じ resource_key（host+path・catalog-source の
//      normalizeResourceKey）の出品のうち、出品の正規形のクエリが**全部そのままの値で**問いに含まれるものを選ぶ。
//      複数あれば、クエリの名前が多い（＝より狭い）出品を先に使う。クエリなしの出品は空の集合なので常に候補になる。
//   値の違うクエリ（`?type=b` と `?type=a`）や、出品にあって問いに無い名前があれば結び付けない。
//   別の出品のクエリと取り違えない。可変のクエリ（sig 等）は canonicalUrl が先に外す。
// 返す EndpointRef の canonical_url は結び付いた出品のもの（問いの URL ではない）。

type QueryPairs = [string, string][];

export function canonicalParts(rawUrl: string): { base: string; pairs: QueryPairs } | null {
  const c = canonicalUrl(rawUrl);
  if (!c) return null;
  const u = new URL(c.url);
  return { base: `${u.origin}${u.pathname === "/" ? "" : u.pathname}`, pairs: [...u.searchParams] };
}

/** 出品のクエリ（name=value の組）が全部、問いのクエリに含まれるか。同じ名前が複数あれば数も見る。 */
export function queryPairsContained(listing: QueryPairs, request: QueryPairs): boolean {
  const left = new Map<string, number>();
  for (const [k, v] of request) left.set(`${k}\u0000${v}`, (left.get(`${k}\u0000${v}`) ?? 0) + 1);
  for (const [k, v] of listing) {
    const key = `${k}\u0000${v}`;
    const n = left.get(key) ?? 0;
    if (n === 0) return false;
    left.set(key, n - 1);
  }
  return true;
}

/**
 * 規則 2 の選び方（純関数・試験あり）。`rows` は問いと同じ resource_key の出品。`method` が null なら GET と POST だけを見て、
 * 同じ狭さなら GET を先に使う（§6.1 の既定）。そのあとは完全一致と同じ決め手（compareEndpointRowsForResourcePick:
 * 掲載中 → 最初に載った時刻 → id。2026-12-10 再監査: 以前は最後に見た日で、同点は配列の順＝ORDER BY の無い読みの順だった）。
 * 当たりが無ければ null。
 */
export function pickListingForQueryUrl<
  R extends EndpointPickKey & { canonical_url: string; method: string; resource_id: string | null; network: string | null },
>(
  requestUrl: string,
  method: string | null,
  rows: readonly R[],
  pickOpts: PrimaryPickOpts = {},
): R | null {
  const req = canonicalParts(requestUrl);
  if (!req || req.pairs.length === 0) return null;
  const methods = method ? [method.toUpperCase()] : ["GET", "POST"];
  let best: { row: R; size: number; methodRank: number } | null = null;
  for (const row of rows) {
    // 名指しの網に掲載中の行だけ（クエリの無い問いと同じ）。別の網の掲載の判定を、聞かれた網の答えにしない。
    if (pickOpts.network && !pickPrimaryListing([row], pickOpts)) continue;
    if (!row.resource_id || !SHA256_HEX_RE.test(row.resource_id)) continue;
    const methodRank = methods.indexOf(row.method.toUpperCase());
    if (methodRank < 0) continue;
    const listing = canonicalParts(row.canonical_url);
    if (!listing || listing.base !== req.base) continue;
    if (!queryPairsContained(listing.pairs, req.pairs)) continue;
    const size = listing.pairs.length;
    const better =
      best === null ||
      size > best.size ||
      (size === best.size && methodRank < best.methodRank) ||
      (size === best.size && methodRank === best.methodRank && compareRowsForPrimaryPick(row, best.row, pickOpts) < 0);
    if (better) best = { row, size, methodRank };
  }
  return best?.row ?? null;
}

/**
 * method_fallback の選び方（純関数・試験あり）。`rows` は問いと同じ resource_key の出品。問いの method 以外で、
 * 行の resource_id が「行の method ＋ 問いの正規化 URL」の id と一致するもの（＝同じ正規化 URL の別 method）だけ。
 * method は 掲載中 → 最初に載った時刻（古い方）→ id の順の先頭の行で決め、その method の行から主を
 * pickPrimaryListing（無ければ同じ順の先頭）で 1 行選ぶ。当たりが無ければ null。
 */
export function pickMethodFallbackRow<
  R extends EndpointPickKey & { method: string; resource_id: string | null; network: string | null },
>(rows: readonly R[], canonical: string, requestedMethod: string, pickOpts: PrimaryPickOpts = {}): R | null {
  const requested = requestedMethod.toUpperCase();
  const candidates = rows.filter((r) => {
    const m = r.method.toUpperCase();
    return m !== requested && r.resource_id !== null && r.resource_id === toResourceId(m, canonical);
  });
  const first = pickBestEndpointRow(candidates);
  if (!first) return null;
  const sameResource = candidates.filter((r) => r.resource_id === first.resource_id);
  return pickPrimaryListing(sameResource, pickOpts) ?? pickBestEndpointRow(sameResource);
}

async function methodFallbackFor(canonical: string, requestedMethod: string, pickOpts: PrimaryPickOpts): Promise<MethodFallback | null> {
  const db = getDb();
  if (!db) return null;
  const parts = canonicalParts(canonical);
  if (!parts) return null;
  const key = normalizeResourceKey(parts.base);
  const requested = requestedMethod.toUpperCase();
  const rows = rowsOf<EndpointRow>(
    await timedDbExecute(() =>
      db.execute(
        sql`${ENDPOINT_SELECT} WHERE resource_key = ${key} AND upper(coalesce(method, 'GET')) <> ${requested} ORDER BY ${ENDPOINT_PICK_ORDER} LIMIT 200`,
      ),
    ),
  );
  const row = pickMethodFallbackRow(rows, canonical, requested, pickOpts);
  return row ? { matched_method: row.method.toUpperCase(), requested_method: requested, resource: toRef(row) } : null;
}

/** 規則 2 の DB 読み。問いにクエリが無いときは読まない（完全一致の外れはそのまま外れ）。 */
async function listingRowForQueryUrl(url: string, method: string | null, pickOpts: PrimaryPickOpts = {}): Promise<EndpointRow | null> {
  const req = canonicalParts(url);
  if (!req || req.pairs.length === 0) return null;
  const db = getDb();
  if (!db) return null;
  const key = normalizeResourceKey(req.base);
  // ORDER BY は 50 行の切り方を毎回同じにするため（2026-12-10 再監査: 以前は並びの無い LIMIT で、読むたびに候補が変わりえた）。
  const rows = rowsOf<EndpointRow>(
    await timedDbExecute(() => db.execute(sql`${ENDPOINT_SELECT} WHERE resource_key = ${key} ORDER BY ${ENDPOINT_PICK_ORDER} LIMIT 50`)),
  );
  return pickListingForQueryUrl(url, method, rows, pickOpts);
}

function endpointRowFromIdentify(c: Awaited<ReturnType<typeof identifyUrlRow>> & object): EndpointRow {
  const x = c as {
    observatory_id: string;
    resource_id: string | null;
    canonical_url: string;
    method: string;
    status: string;
    first_seen_key?: string | null;
    network: string | null;
  };
  return {
    observatory_id: x.observatory_id,
    endpoint_hash: null,
    resource_id: x.resource_id,
    canonical_url: x.canonical_url,
    method: x.method,
    payee_id: null,
    status: x.status,
    first_seen: null,
    last_seen: null,
    network: x.network,
    first_seen_key: x.first_seen_key ?? null,
  };
}

async function endpointRowForIdentify(c: NonNullable<Awaited<ReturnType<typeof identifyUrlRow>>>): Promise<EndpointRow> {
  if (UUID_RE.test(c.observatory_id)) {
    const row = await endpointRow(c.observatory_id);
    if (row) return row;
  }
  return endpointRowFromIdentify(c);
}

async function resourceHit(
  method: string,
  url: string,
  pickOpts: PrimaryPickOpts = {},
): Promise<{ ref: EndpointRef; network: string | null } | null> {
  const cand = await identifyUrlRow(url, method, pickOpts);
  if (cand) return rowToResourceHit(await endpointRowForIdentify(cand));
  const row = await listingRowForQueryUrl(url, method, pickOpts);
  return row ? rowToResourceHit(row) : null;
}

/** URL 逆引きの method 既定: GET を POST より優先（§6.1）。 */
export function preferGetResourceHit(
  getHit: { ref: EndpointRef; network: string | null } | null,
  postHit: { ref: EndpointRef; network: string | null } | null,
): { ref: EndpointRef; network: string | null } | null {
  return getHit ?? postHit;
}

/** 正規形の URL を method 無しで逆引きする。完全一致（GET → POST）が外れたら規則 2（クエリ付きの問いだけ）。 */
export async function resourceHitDefaultMethods(
  url: string,
  pickOpts: PrimaryPickOpts = {},
): Promise<{ ref: EndpointRef; network: string | null } | null> {
  const exact = await resourceHitDefaultMethodsExact(url, pickOpts);
  if (exact) return exact;
  const row = await listingRowForQueryUrl(url, null, pickOpts);
  return row ? rowToResourceHit(row) : null;
}

/**
 * 1 つの URL での method 無しの逆引き。GET と POST を 1 本で読み、見つかった行だけ分ける（2026-11-28 依頼 Z）。
 * GET が完全一致で当たれば問い合わせは 1 本（2026-12-10 再監査 N9 で元に戻した）。GET の行は別名で当たったものも
 * POST の完全一致より先（直列の GET → POST と同じ）。同じ method の中は compareEndpointRowsForResourcePick。
 */
async function resourceHitDefaultMethodsExact(
  url: string,
  pickOpts: PrimaryPickOpts = {},
): Promise<{ ref: EndpointRef; network: string | null } | null> {
  const cand = await identifyUrlRow(url, null, pickOpts);
  if (!cand) return null;
  return rowToResourceHit(await endpointRowForIdentify(cand));
}

/**
 * resource_id で 1 件引く。完全一致が無ければ別名の表（x402_resource_aliases）で正規の id に直して引き直す
 * （2026-09-29 監査 7 周目・高: 生の URL から id を作る SDK の表記の揺れを、正しい出品へ届ける）。
 * 返る resource_id は常に正規のもの。同じ resource_id に出品が複数あれば ENDPOINT_PICK_ORDER の先頭
 * （2026-12-10 再監査 N5: 以前は掲載中かどうかだけで、掲載中どうしの順は決まっていなかった）。
 */
async function resourceRow(resourceIdHex: string, pickOpts: PrimaryPickOpts = {}): Promise<EndpointRow | null> {
  const db = getDb();
  if (!db || !SHA256_HEX_RE.test(resourceIdHex)) return null;
  const byId = async (id: string) => {
    const rows = rowsOf<EndpointRow>(
      await timedDbExecute(() => db.execute(sql`${ENDPOINT_SELECT} WHERE resource_id = ${id} ORDER BY ${ENDPOINT_PICK_ORDER} LIMIT 50`)),
    );
    return pickPrimaryAmongSiblings(rows, pickOpts);
  };
  const exact = await byId(resourceIdHex);
  if (exact) return exact;
  const canonicalId = await canonicalIdForAlias(db, resourceIdHex);
  if (!canonicalId || canonicalId === resourceIdHex) return null;
  return (await byId(canonicalId)) ?? null;
}

/**
 * 同じ resource_id の他の出品（主行を除く）。ENDPOINT_PICK_ORDER の順。主行と同じ正規の resource_id で読む
 * （別名は主行を引くときに正規の id に直してある）。
 */
export async function alternateEndpointRowsForResourceId(
  resourceIdHex: string,
  primaryObservatoryId: string,
): Promise<{ ref: EndpointRef; network: string | null }[]> {
  const db = getDb();
  if (!db || !SHA256_HEX_RE.test(resourceIdHex)) return [];
  const rows = rowsOf<EndpointRow>(
    await timedDbExecute(() =>
      db.execute(
        sql`${ENDPOINT_SELECT} WHERE resource_id = ${resourceIdHex} AND id::text <> ${primaryObservatoryId} ORDER BY ${ENDPOINT_PICK_ORDER} LIMIT 20`,
      ),
    ),
  );
  return rows.map(rowToResourceHit);
}

export async function getResource(resourceIdHex: string): Promise<EndpointRef | null> {
  const row = await resourceRow(resourceIdHex);
  return row ? toRef(row) : null;
}

/**
 * 判定の集計が読む主ネットワーク。公開の resolve JSON（getResource → toRef）には network を足さない。
 * 問い合わせは getResource と同じ 1 本。
 */
export async function getResourceWithNetwork(
  resourceIdHex: string,
  pickOpts: PrimaryPickOpts = {},
): Promise<{ ref: EndpointRef; network: string | null } | null> {
  const row = await resourceRow(resourceIdHex, pickOpts);
  if (!row) return null;
  return { ref: toRef(row), network: row.network ?? null };
}

/**
 * この URL のホスト（正規形の host。既定でないポートを含む・サブドメインは含めない）に**掲載中（active）**の
 * 出品があるか、あれば受取人（payee_id）が何人か。取り下げ済みの出品だけのホストは known: false。
 * 正規形にならない URL は null（分からない）。/decision の 404 の `host_known` / `host_sellers` が使う
 * （2026-09-29 独立レビュー: 取り下げ済みだけのホスト・共有ホストの未掲載の売り手を止めすぎない）。
 */
export async function hostListingSummary(rawUrl: string): Promise<{ known: boolean; sellers: number } | null> {
  const c = canonicalUrl(rawUrl);
  if (!c) return null;
  const db = getDb();
  if (!db) return null;
  const host = new URL(c.url).host;
  const rows = rowsOf<{ n: number; sellers: number }>(
    await timedDbExecute(() =>
      db.execute(sql`
      SELECT count(*)::int AS n, count(DISTINCT payee_id)::int AS sellers FROM x402_endpoints
      WHERE status = 'active' AND (resource_key = ${host} OR resource_key LIKE ${`${escapeLike(host)}/%`})`),
    ),
  );
  const n = Number(rows[0]?.n ?? 0);
  return { known: n > 0, sellers: n > 0 ? Number(rows[0]?.sellers ?? 0) : 0 };
}

export async function endpointsByPayee(payeeIdStr: string, limit = 200): Promise<EndpointRef[]> {
  const db = getDb();
  if (!db) return [];
  const rows = rowsOf<EndpointRow>(
    await timedDbExecute(() =>
      db.execute(sql`${ENDPOINT_SELECT} WHERE payee_id = ${payeeIdStr} ORDER BY status = 'active' DESC, last_seen_at DESC NULLS LAST, id ASC LIMIT ${Math.min(Math.max(limit, 1), 500)}`),
    ),
  );
  return rows.map(toRef);
}

/**
 * vet402 がこの住所へ実際に払った掲載（公開してよい購入だけ）。402 の 2 番目より後の受取先は payee_id に無いので、住所だけでは引けなかった（2026-12-30）。
 * raw_accepts の全部は探さない: 索引が無く、本番で 3.5 秒かかる（2026-12-30 の実測。購入の表は 0.01 秒）。
 */
export async function endpointsPaidAt(address: string, limit = 200): Promise<{ ref: EndpointRef; payee_id: string }[]> {
  const db = getDb();
  if (!db) return [];
  const evm = address.startsWith("0x");
  const paid = rowsOf<{ endpoint_id: string; network: string }>(
    await timedDbExecute(() =>
      db.execute(sql`
        SELECT DISTINCT p.endpoint_id::text AS endpoint_id, p.network FROM x402_l1_purchases p
        WHERE ${evm ? sql`lower(p.pay_to) = ${address.toLowerCase()}` : sql`p.pay_to = ${address}`}
          AND p.status = 'settled' AND p.network IS NOT NULL AND ${sql.raw(publicPurchaseVisible("p"))}
        LIMIT ${limit}`),
    ),
  );
  if (paid.length === 0) return [];
  const ids = sql.join([...new Set(paid.map((p) => p.endpoint_id))].map((id) => sql`${id}::uuid`), sql`, `);
  const rows = rowsOf<EndpointRow>(await timedDbExecute(() => db.execute(sql`${ENDPOINT_SELECT} WHERE id IN (${ids}) ORDER BY status = 'active' DESC, last_seen_at DESC NULLS LAST, id ASC`)));
  const refs = rows.map(toRef);
  return refs.flatMap((ref) => paid.filter((p) => p.endpoint_id === ref.observatory_id).map((p) => ({ ref, payee_id: toPartyId(canonicalNetworkId(p.network), address) })));
}

/**
 * resource_key（host+path、小文字）に対する LIKE パターン: 同ホスト配下のパス・
 * サブドメイン配下のパス・サブドメインそのもの。host 内の `_` `%` `\` はリテラル
 * （2026-09-02 監査: 未エスケープで `a_b.example` が `axb.example` に一致していた）。
 */
export function domainLikePatterns(domain: string): [string, string, string] {
  const host = escapeLike(domain.toLowerCase());
  return [`${host}/%`, `%.${host}/%`, `%.${host}`];
}

export async function endpointsByDomain(domain: string, limit = 200): Promise<EndpointRef[]> {
  const db = getDb();
  if (!db) return [];
  const host = domain.toLowerCase();
  const [underHost, underSub, subOnly] = domainLikePatterns(domain);
  const rows = rowsOf<EndpointRow>(
    await timedDbExecute(() =>
      db.execute(sql`${ENDPOINT_SELECT} WHERE resource_key = ${host} OR resource_key LIKE ${underHost} OR resource_key LIKE ${underSub} OR resource_key LIKE ${subOnly}
      ORDER BY status = 'active' DESC, last_seen_at DESC NULLS LAST, id ASC LIMIT ${Math.min(Math.max(limit, 1), 500)}`),
    ),
  );
  return rows.map(toRef);
}

/** endpoint（sha か uuid）に紐づく payee。同じ endpoint_hash 配下の全 resource の payee_id を集める。 */
export async function payeesByEndpoint(ref: string): Promise<{ payee_id: string; endpoints: number }[]> {
  const db = getDb();
  if (!db) return [];
  const where = endpointWhere(ref);
  if (!where) return [];
  const rows = rowsOf<{ payee_id: string; n: number }>(
    await timedDbExecute(() =>
      db.execute(sql`
      SELECT payee_id, count(*)::int AS n FROM x402_endpoints
      WHERE payee_id IS NOT NULL AND (
        ${where} OR endpoint_hash = (SELECT endpoint_hash FROM x402_endpoints WHERE ${where} LIMIT 1)
      )
      GROUP BY payee_id ORDER BY n DESC, payee_id ASC LIMIT 100
    `),
    ),
  );
  return rows.map((r) => ({ payee_id: r.payee_id, endpoints: Number(r.n) }));
}

/**
 * 索引に入っている書き方の全部。EVM と Stellar は小文字、XRPL は大文字、Solana は打たれたまま（2026-12-28 に本番の行で確かめた）。
 * lower(tx_hash) では引かない: settlements_tx_hash_idx が効かず、600 万行を毎回読む（本番で 30 秒を超えて切れた）。
 */
export function txHashSpellings(txHash: string) {
  const all = /^(?:0x)?[0-9a-f]{64}$/i.test(txHash) ? [txHash, txHash.toLowerCase(), txHash.toUpperCase()] : [txHash];
  return sql.join([...new Set(all)].map((t) => sql`${t}`), sql`, `);
}

/** 共有の掲載への送金で、URL を出さない理由（SHARED_LISTING_OTHERS_MESSAGE と同じ事実を、送金1件の言い方で）。 */
export const SHARED_LISTING_TX_NOTE =
  "This transfer cannot be tied to one URL, because the seller lists more than one URL with the same payTo and price.";

/** 共有かどうかを読み切れなかった時。売り手が重ねて掲載しているとは言わない。 */
export const SHARED_LISTING_TX_UNKNOWN_NOTE =
  "This transfer is not tied to a URL here, because vet402 could not check whether the seller lists another URL with the same payTo and price.";

/** 公開の tx 逆引きで、索引が URL を言い切れないとき settlement から URL 由来の欄を外す。 */
export function settlementWithoutUrlAttribution(s: SettlementRef): SettlementRef {
  return { ...s, resource_id: null, endpoint_id: null };
}

/** vet402 自身の購入（公開してよい行だけ）なら、買った掲載が分かる。索引の付けた掲載と同じ時だけ true。 */
async function vet402BoughtListingWithTx(db: NonNullable<ReturnType<typeof getDb>>, txHash: string, endpointId: string): Promise<boolean> {
  const rows = rowsOf<{ one: number }>(
    await timedDbExecute(() =>
      db.execute(sql`
        SELECT 1 AS one FROM x402_l1_purchases p
        WHERE p.tx_hash IN (${txHashSpellings(txHash)})
          AND p.endpoint_id = ${endpointId}::uuid
          AND ${sql.raw(publicPurchaseVisible("p"))}
        LIMIT 1`),
    ),
  );
  return rows.length > 0;
}

export async function settlementByTx(txHash: string): Promise<SettlementRef | null> {
  const db = getDb();
  if (!db) return null;
  const rows = rowsOf<SettlementRef & { endpoint_id: string | null; raw: unknown }>(
    await timedDbExecute(() =>
      db.execute(sql`
      SELECT purchase_id, chain, tx_hash, payer_id, payee_id, amount, asset, block_time::text AS block_time,
             attribution, wash_flag, resource_id, endpoint_id::text AS endpoint_id, raw
      FROM settlements
      WHERE tx_hash IN (${txHashSpellings(txHash)})
        AND ${sql.raw(settlementPayerPublic("payer_id"))}
      LIMIT 1
    `),
    ),
  );
  const row = rows[0];
  if (!row) return null;
  const { raw, ...settlement } = row;
  return { ...settlement, block_time_source: blockTimeSourceFromRaw(raw) };
}

/**
 * `method`（任意・大文字）: URL の問いを 1 つの method に絞る（2026-09-29 監査 7 周目）。無ければ従来どおり
 * GET → POST の順。支払う側（MCP の pay_if_trusted）は払う method の正規の resource_id を要る。
 */
export type ResolveOpts = {
  method?: string;
  /**
   * checkSeller（GET /api/v1/check・presign・MCP）だけが使う。URL で resource が当たったら
   * 同ホストの endpoints（endpointsByDomain）を読まない。当たらなかったときだけ読む。
   */
  skipDomainEndpointsOnResourceHit?: boolean;
  /** usageChainOf 済み CAIP-2。組の主の選び（§8）に使う。 */
  network?: string;
  /**
   * GET /api/v1/resolve の route だけが true を渡す（2026-12-16）。method があって resource が当たらないとき、
   * 同じ正規化 URL の別 method の行を method_fallback に載せる。トップレベルの resource は変えない。
   */
  methodFallback?: boolean;
};

export async function resolve(q: string, opts: ResolveOpts = {}): Promise<ResolveResult> {
  return withNotFound((await resolveRaw(q, opts)).out);
}

/** resolve と同じ 1 本の読み取りで、鍵なし利用集計用の network（CAIP-2）も返す。公開 JSON には載せない。 */
export async function resolveForRoute(
  q: string,
  opts: ResolveOpts = {},
): Promise<{ result: ResolveResult; usageNetwork?: string }> {
  const raw = await resolveRaw(q, opts);
  return { result: withNotFound(raw.out), usageNetwork: raw.usageNetwork };
}

/**
 * GET /api/v1/resolve だけが使う（2026-12-30）。名指しの網に掲載が無い URL でも、別の網の掲載があればその resource_id を返す。
 * 返さないと、公開済みの SDK（vet402BeforePay など）は「載っていない URL」と読み、断らずに払う。返せば、続けて聞く
 * decision?network= が network_unmatched と答え、onLookupError: "refuse" の SDK は止まる。
 */
export async function resolveForRouteAnyNetwork(
  q: string,
  opts: ResolveOpts = {},
): Promise<{ result: ResolveResult; usageNetwork?: string }> {
  const first = await resolveForRoute(q, opts);
  if (!opts.network || first.result.query.kind !== "url" || first.result.resource) return first;
  const { network: _network, ...anyNetwork } = opts;
  const second = await resolveForRoute(q, anyNetwork);
  return second.result.resource ? { ...second, result: { ...second.result, network_unmatched: true } } : first;
}

type ResolveRaw = { out: ResolveResult; usageNetwork?: string };

async function resolveRaw(q: string, opts: ResolveOpts): Promise<ResolveRaw> {
  const query = classifyQuery(q);
  const out: ResolveResult = { query, disclaimer: DISCLAIMER };
  let usageNetwork: string | undefined;
  const pickOpts: PrimaryPickOpts = opts.network ? { network: opts.network } : {};
  switch (query.kind) {
    case "url": {
      const c = canonicalUrl(query.value);
      if (!c) return { out };
      // method が無ければ GET → POST の順に引く（§6.1 の既定に合わせる）。あればその method だけ。
      const host = new URL(c.url).hostname;
      const readHit = () =>
        opts.method ? resourceHit(opts.method, c.url, pickOpts) : resourceHitDefaultMethods(c.url, pickOpts);
      if (opts.skipDomainEndpointsOnResourceHit) {
        const hit = await readHit();
        if (hit) {
          out.resource = hit.ref;
          usageNetwork = usageNetworkOfEndpoint(hit.network);
          return { out, usageNetwork };
        }
        out.endpoints = await endpointsByDomain(host, 50);
        return { out, usageNetwork };
      }
      // 同じホストの掲載（endpoints）は当たっても外れても返す。互いに依存しないので並列に読む（2026-11-28 依頼 V）。
      const [hit, endpoints] = await Promise.all([readHit(), endpointsByDomain(host, 50)]);
      if (hit) {
        out.resource = hit.ref;
        usageNetwork = usageNetworkOfEndpoint(hit.network);
      } else if (opts.method && opts.methodFallback) {
        const fallback = await methodFallbackFor(c.url, opts.method, pickOpts);
        if (fallback) out.method_fallback = fallback;
      }
      out.endpoints = endpoints;
      return { out, usageNetwork };
    }
    case "domain": {
      out.endpoints = await endpointsByDomain(query.value);
      return { out };
    }
    case "address": {
      const ids = query.value.startsWith("0x")
        ? [toPartyId("eip155:8453", query.value), toPartyId("eip155:137", query.value)]
        : [toPartyId(SOLANA_MAINNET_CAIP2, query.value)];
      const [paid, ...lists] = await Promise.all([endpointsPaidAt(query.value), ...ids.map((id) => endpointsByPayee(id))]);
      // 目録の先頭の受取先で当たった物を先に、vet402 が払って分かった物を後に。同じ掲載は 1 回だけ。
      const found = new Map<string, Set<string>>();
      const refs = new Map<string, EndpointRef>();
      const add = (payee: string, ref: EndpointRef) => {
        found.set(payee, (found.get(payee) ?? new Set()).add(ref.observatory_id));
        if (!refs.has(ref.observatory_id)) refs.set(ref.observatory_id, ref);
      };
      ids.forEach((id, i) => lists[i]!.forEach((ref) => add(id, ref)));
      paid.forEach((p) => add(p.payee_id, p.ref));
      out.endpoints = [...refs.values()];
      out.payees = [...found].map(([payee_id, of]) => ({ payee_id, endpoints: of.size }));
      return { out };
    }
    case "payee_id": {
      out.endpoints = await endpointsByPayee(query.value);
      out.payees = [{ payee_id: query.value, endpoints: out.endpoints.length }];
      return { out };
    }
    case "tx": {
      const s = await settlementByTx(query.value);
      if (s) {
        const db = getDb();
        let settlement: SettlementRef = s;
        let showResource = false;
        if (s.endpoint_id && db) {
          if (await vet402BoughtListingWithTx(db, query.value, s.endpoint_id)) {
            showResource = true;
          } else {
            const shared = await readSharedListingPayee(db, s.endpoint_id);
            if (perListingSettlementReadable(shared)) {
              showResource = true;
            } else {
              settlement = settlementWithoutUrlAttribution(s);
              out.note = shared === true ? SHARED_LISTING_TX_NOTE : SHARED_LISTING_TX_UNKNOWN_NOTE;
            }
          }
        } else if (s.endpoint_id) {
          showResource = true;
        }
        out.settlement = settlement;
        if (showResource && s.endpoint_id) {
          const row = await endpointRow(s.endpoint_id);
          if (row) {
            out.resource = toRef(row);
            usageNetwork = usageNetworkOfEndpoint(row.network);
          }
        }
      } else {
        out.settlement_not_found = {
          reason: "not_in_raw_window",
          raw_window_days: RAW_RETENTION_DAYS,
          note: `No indexed settlement for this transaction. Per-transaction receipts are served only for the ${RAW_RETENTION_DAYS}-day raw window; a settlement older than the ${RAW_RETENTION_DAYS}-day raw window is counted in /api/v1/census/summary but its individual receipt is no longer stored.`,
        };
      }
      return { out, usageNetwork };
    }
    default:
      return { out };
  }
}
