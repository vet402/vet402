// 直近30日に vet402 が買おうとして完了しなかった行を、分析（lost_sales.md の SQL）と同じ排他順で分ける。
// 頁が元から読む列には raw_response_meta.detail / reason が無い。理由の語が無い no_eligible_accept を
// fee_payer_absent と一緒にすると、断定できない行を売り手の側として出す。ここは行の根拠だけを見る。
//
// 売り手側ではない行は集計に入れない。理由の語が無い 69 件と HTTP 308 は、vet402 の要求や待ちが原因だとは
// 行に書いていない。その原因を書くと、行より強い断定になる。
//
// exactTransfers が null は未読である。0 と置かない。delivered_no_receipt は本文が届いた事実であり、
// 着金の有無は行の売り手側の欄ではない。どの網でも受けそこねに数えず、本文がある行だけを
// 「数えない」側へ出す。宣言や accept の片側が空の price / payTo も、比べる値が行に無い行は売り手側にしない。
// 他の区分は、その文が主張する語・HTTP・受領が行にあるときだけ売り手側。

export const LOST_SALES_WINDOW_DAYS = 30;

export const SELLER_LOST_KINDS = [
  "cdp_settle_rejected",
  "paid_5xx",
  "fee_payer_absent",
  "hedera_asset_unsupported",
  "price_mismatch",
  "payto_mismatch",
  "free_tier_exhausted",
  "worker_subrequest_limit",
  "request_failed_not_settled",
  "receipt_success_no_tx",
] as const;

export type SellerLostKind = (typeof SELLER_LOST_KINDS)[number];

export const LOST_SALE_LABEL: Record<SellerLostKind, string> = {
  cdp_settle_rejected: "CDP rejected settle",
  paid_5xx: "The paid request returned HTTP 5xx",
  fee_payer_absent: "tempo/charge challenge had no feePayer",
  hedera_asset_unsupported: "Hedera had no exact accept vet402 signs",
  price_mismatch: "The 402 amount differed from the declared amount",
  payto_mismatch: "The 402 payTo differed from the declared address",
  free_tier_exhausted: "The response named free_tier_exhausted",
  worker_subrequest_limit: "The response named the Worker subrequest limit",
  request_failed_not_settled: "The PAYMENT-RESPONSE named request_failed_not_settled",
  receipt_success_no_tx: "The PAYMENT-RESPONSE said success and named no transaction",
};

export const LOST_SALE_FIX: Record<SellerLostKind, string> = {
  cdp_settle_rejected: "Add a payment method to that CDP account, or switch to a facilitator that can settle.",
  paid_5xx: "Read the logs for the paid request.",
  fee_payer_absent: "Set feePayer to true on the tempo/charge challenge so the seller pays the fee.",
  hedera_asset_unsupported: "On Hedera, offer an exact scheme vet402 signs: HBAR, with Blocky402 as the fee payer.",
  price_mismatch: "Make the 402 amount the same as the amount declared on the listing.",
  payto_mismatch: "Make the 402 payTo the same as the address declared for that network.",
  free_tier_exhausted: "Do not place a paid route behind the shared free tier.",
  worker_subrequest_limit: "Raise the Worker subrequest limit.",
  request_failed_not_settled: "Return the settlement transaction in the PAYMENT-RESPONSE.",
  receipt_success_no_tx: "Return the settlement transaction in the PAYMENT-RESPONSE.",
};

export interface LostSaleEvidence {
  status: string;
  httpStatusPaid: number | null;
  errorReason: string | null;
  receiptSuccess: boolean;
  hasNonce: boolean;
  spentUnits: string;
  /** lateChainRead.exactTransfers。null は未読（無い・数字でない）。0 は読んだ結果が 0。 */
  exactTransfers: number | null;
  /** coalesce(detail, reason, note)。選択拒否の語。raw_settlement.errorReason ではない。 */
  refusal: string | null;
  protocol: string | null;
  catalogNetwork: string | null;
  network: string | null;
  declaredAmount: string | null;
  declaredPayTo: string | null;
  accepts: { amount: string | null; payTo: string | null }[];
  payloadNonEmpty: boolean | null;
  hasTx: boolean;
}

/** 本文が届き、受領証が無い。売り手の受けそこねには数えない。直し方は付けない。 */
export const DELIVERED_RECEIPT_NOTE =
  "Delivered; the receipt was missing, so vet402 checks the chain before counting it";

export type LostSaleClass =
  | { side: "seller"; kind: SellerLostKind }
  | { side: "not_counted"; kind: "delivered_no_receipt" }
  | { side: "not_seller"; kind: string };

function asNotCounted(): LostSaleClass {
  return { side: "not_counted", kind: "delivered_no_receipt" };
}

/** HTTP 200 で本文があり、tx が無い。status 名だけでは本文到達とは言わない。 */
function deliveredBody(row: LostSaleEvidence): boolean {
  return row.status === "delivered_no_receipt" && row.httpStatusPaid === 200 && row.payloadNonEmpty === true && !row.hasTx;
}

const HTTP_4XX_NOT_402 = new Set([400, 422, 404, 401, 403, 409, 415]);
const CDP_PREFIX = "Facilitator settle failed";
const CDP_MESSAGE = "A valid payment method is required";
const CDP_HOST = "docs.cdp.coinbase.com";
const TEMPO = "eip155:4217";
const HEDERA = "hedera:mainnet";

function asSeller(kind: SellerLostKind): LostSaleClass {
  return { side: "seller", kind };
}

function asNotSeller(kind: string): LostSaleClass {
  return { side: "not_seller", kind };
}

/** 両方の文字列が行にあり、違うときだけ。片側が null か空なら、違ったとは言わない。 */
function recordedMismatch(left: string | null, right: string | null): boolean {
  if (left === null || right === null || left === "" || right === "") return false;
  return left !== right;
}

function onTempo(row: LostSaleEvidence): boolean {
  return row.catalogNetwork === TEMPO || row.network === TEMPO;
}

function onHedera(row: LostSaleEvidence): boolean {
  return row.catalogNetwork === HEDERA || row.network === HEDERA;
}

export function classifyLostSale(row: LostSaleEvidence): LostSaleClass {
  if (row.status === "settle_failed") {
    if (typeof row.exactTransfers === "number" && row.exactTransfers > 0) return asNotSeller("late_transfer_unlinked");
    const reason = row.errorReason ?? "";
    if (reason.startsWith(CDP_PREFIX)) {
      if (reason.includes(CDP_MESSAGE) || reason.toLowerCase().includes(CDP_HOST)) return asSeller("cdp_settle_rejected");
      return asNotSeller("facilitator_text_not_cdp");
    }
    if (reason.startsWith("free_tier_exhausted")) return asSeller("free_tier_exhausted");
    if (reason.startsWith("Too many subrequests")) return asSeller("worker_subrequest_limit");
    if (reason === "request_failed_not_settled") return asSeller("request_failed_not_settled");
    if (row.receiptSuccess) {
      if (!row.hasTx) return asSeller("receipt_success_no_tx");
      return asNotSeller("success_with_tx");
    }
    if (!row.hasNonce && row.spentUnits === "0") return asNotSeller("unsigned");
    const http = row.httpStatusPaid;
    if (typeof http === "number" && http >= 500 && http <= 599) return asSeller("paid_5xx");
    if (http === null) return asNotSeller("no_response");
    if (http === 402) return asNotSeller("http_402_no_facilitator_text");
    if (HTTP_4XX_NOT_402.has(http)) return asNotSeller("http_4xx");
    return asNotSeller("other_http");
  }
  if (row.status === "no_eligible_accept") {
    const word = row.refusal ?? "";
    if (word === "fee_payer_absent" && row.protocol === "mpp" && onTempo(row)) return asSeller("fee_payer_absent");
    if (word === "asset_unsupported" && onHedera(row)) return asSeller("hedera_asset_unsupported");
    if (word === "") return asNotSeller("no_eligible_no_reason");
    return asNotSeller("no_eligible_other");
  }
  if (row.status === "price_mismatch") {
    const hit = row.accepts.some((a) => recordedMismatch(a.amount, row.declaredAmount));
    return hit ? asSeller("price_mismatch") : asNotSeller("price_evidence_missing");
  }
  if (row.status === "payto_mismatch") {
    const declared = row.declaredPayTo === null || row.declaredPayTo === "" ? null : row.declaredPayTo.toLowerCase();
    const hit = row.accepts.some((a) => {
      const payTo = a.payTo === null || a.payTo === "" ? null : a.payTo.toLowerCase();
      return recordedMismatch(payTo, declared);
    });
    return hit ? asSeller("payto_mismatch") : asNotSeller("payto_evidence_missing");
  }
  if (row.status === "delivered_no_receipt") {
    return deliveredBody(row) ? asNotCounted() : asNotSeller("delivered_evidence_missing");
  }
  return asNotSeller("out_of_scope");
}

export interface LostSaleAttempt {
  endpointId: string;
  resourceKey: string;
  resourceUrl: string;
  attemptedAt: string;
  evidence: LostSaleEvidence;
}

export interface LostSaleListing {
  endpointId: string;
  resourceKey: string;
  resourceUrl: string;
  count: number;
}

export interface LostSaleLatest {
  endpointId: string;
  resourceKey: string;
  resourceUrl: string;
  attemptedAt: string;
}

export interface LostSaleCategory {
  kind: SellerLostKind;
  count: number;
  label: string;
  fix: string;
  listings: LostSaleListing[];
  latest: LostSaleLatest;
}

/** 受けそこねに数えない。fix は持たない。 */
export interface LostSaleNotCounted {
  kind: "delivered_no_receipt";
  count: number;
  note: typeof DELIVERED_RECEIPT_NOTE;
  listings: LostSaleListing[];
  latest: LostSaleLatest;
}

export interface SellerLostSales {
  ok: true;
  windowDays: typeof LOST_SALES_WINDOW_DAYS;
  fetchedAt: string;
  categories: LostSaleCategory[];
  notCounted: LostSaleNotCounted[];
}

/** capped は上限を超えた読み。件数を途中まで出さない。 */
export type SellerLostSalesRead = SellerLostSales | { ok: false; reason: "capped" };

function bundle(list: readonly LostSaleAttempt[]): { listings: LostSaleListing[]; latest: LostSaleLatest } | null {
  const byEndpoint = new Map<string, LostSaleListing>();
  let latest = list[0];
  if (!latest) return null;
  for (const row of list) {
    const cur = byEndpoint.get(row.endpointId) ?? {
      endpointId: row.endpointId,
      resourceKey: row.resourceKey,
      resourceUrl: row.resourceUrl,
      count: 0,
    };
    cur.count += 1;
    byEndpoint.set(row.endpointId, cur);
    if (row.attemptedAt > latest.attemptedAt || (row.attemptedAt === latest.attemptedAt && row.endpointId < latest.endpointId)) {
      latest = row;
    }
  }
  const listings = [...byEndpoint.values()].sort((a, b) => b.count - a.count || a.resourceKey.localeCompare(b.resourceKey));
  return {
    listings,
    latest: {
      endpointId: latest.endpointId,
      resourceKey: latest.resourceKey,
      resourceUrl: latest.resourceUrl,
      attemptedAt: latest.attemptedAt,
    },
  };
}

export function summarizeLostSales(rows: readonly LostSaleAttempt[], fetchedAt: string): SellerLostSales {
  const groups = new Map<SellerLostKind, LostSaleAttempt[]>();
  const aside: LostSaleAttempt[] = [];
  for (const row of rows) {
    const got = classifyLostSale(row.evidence);
    if (got.side === "not_counted") {
      aside.push(row);
      continue;
    }
    if (got.side !== "seller") continue;
    const list = groups.get(got.kind) ?? [];
    list.push(row);
    groups.set(got.kind, list);
  }
  const categories: LostSaleCategory[] = [];
  for (const [kind, list] of groups) {
    const packed = bundle(list);
    if (!packed) continue;
    categories.push({
      kind,
      count: list.length,
      label: LOST_SALE_LABEL[kind],
      fix: LOST_SALE_FIX[kind],
      listings: packed.listings,
      latest: packed.latest,
    });
  }
  categories.sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
  const packedAside = bundle(aside);
  const notCounted: LostSaleNotCounted[] = packedAside
    ? [{ kind: "delivered_no_receipt", count: aside.length, note: DELIVERED_RECEIPT_NOTE, listings: packedAside.listings, latest: packedAside.latest }]
    : [];
  return { ok: true, windowDays: LOST_SALES_WINDOW_DAYS, fetchedAt, categories, notCounted };
}

function strOrNull(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function intOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isInteger(n) ? n : null;
}

function isTrue(v: unknown): boolean {
  return v === true || v === "t" || v === "true" || v === 1;
}

function triBool(v: unknown): boolean | null {
  if (v === null || v === undefined) return null;
  if (isTrue(v)) return true;
  if (v === false || v === "f" || v === "false" || v === 0) return false;
  return null;
}

function jsonValue(v: unknown): unknown {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}

function acceptsOf(v: unknown): { amount: string | null; payTo: string | null }[] {
  const parsed = jsonValue(v);
  if (!Array.isArray(parsed)) return [];
  const out: { amount: string | null; payTo: string | null }[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
    const o = item as Record<string, unknown>;
    out.push({ amount: strOrNull(o.amount) ?? strOrNull(o.maxAmountRequired), payTo: strOrNull(o.payTo) });
  }
  return out;
}

/** 読み取りが返す列名。SQL は detail・reason・note を refusal に畳む。 */
export function evidenceFromDbRow(row: Record<string, unknown>): LostSaleEvidence {
  const exact = intOrNull(row.exact_transfers);
  return {
    status: typeof row.status === "string" ? row.status : "",
    httpStatusPaid: intOrNull(row.http_status_paid),
    errorReason: strOrNull(row.error_reason),
    receiptSuccess: isTrue(row.receipt_success),
    hasNonce: isTrue(row.has_nonce),
    spentUnits: strOrNull(row.spent_units) ?? "0",
    exactTransfers: exact === null || exact < 0 ? null : exact,
    refusal: strOrNull(row.refusal),
    protocol: strOrNull(row.protocol),
    catalogNetwork: strOrNull(row.catalog_network),
    network: strOrNull(row.network),
    declaredAmount: strOrNull(row.declared_amount),
    declaredPayTo: strOrNull(row.declared_pay_to),
    accepts: acceptsOf(row.accepts),
    payloadNonEmpty: triBool(row.payload_non_empty),
    hasTx: isTrue(row.has_tx),
  };
}

const PURCHASE_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** 記録頁。最新の例は ?purchase= でその行の時刻を渡す（異議リンクと同じ形）。 */
export function lostSaleRecordPath(endpointId: string, attemptedAt?: string): string {
  const base = `/observatory/e/${endpointId}`;
  if (!attemptedAt || !PURCHASE_AT.test(attemptedAt)) return base;
  return `${base}?purchase=${encodeURIComponent(attemptedAt)}`;
}

export interface LostSalesMcpListing {
  url: string;
  count: number;
  record_url: string;
}

export interface LostSalesMcpCategory {
  kind: SellerLostKind;
  count: number;
  label: string;
  fix: string;
  listings: LostSalesMcpListing[];
  latest_example: { at: string; url: string; record_url: string };
}

export interface LostSalesMcpNotCounted {
  kind: "delivered_no_receipt";
  count: number;
  note: typeof DELIVERED_RECEIPT_NOTE;
  listings: LostSalesMcpListing[];
  latest_example: { at: string; url: string; record_url: string };
}

export interface LostSalesMcp {
  window_days: typeof LOST_SALES_WINDOW_DAYS;
  categories: LostSalesMcpCategory[];
  not_counted_against_you: LostSalesMcpNotCounted[];
}

function publicListingUrl(raw: string, fallback: string): string {
  try {
    const u = new URL(raw);
    if (u.protocol === "https:" || u.protocol === "http:") return u.toString();
  } catch {
    return fallback;
  }
  return fallback;
}

function mcpListings(listings: readonly LostSaleListing[], absoluteRecord: (path: string) => string): LostSalesMcpListing[] {
  return listings.map((l) => {
    const record = absoluteRecord(lostSaleRecordPath(l.endpointId));
    return { url: publicListingUrl(l.resourceUrl, record), count: l.count, record_url: record };
  });
}

export function lostSalesMcpPayload(report: SellerLostSales, absoluteRecord: (path: string) => string): LostSalesMcp {
  return {
    window_days: report.windowDays,
    categories: report.categories.map((c) => {
      const latestRecord = absoluteRecord(lostSaleRecordPath(c.latest.endpointId, c.latest.attemptedAt));
      return {
        kind: c.kind,
        count: c.count,
        label: c.label,
        fix: c.fix,
        listings: mcpListings(c.listings, absoluteRecord),
        latest_example: {
          at: c.latest.attemptedAt,
          url: publicListingUrl(c.latest.resourceUrl, latestRecord),
          record_url: latestRecord,
        },
      };
    }),
    not_counted_against_you: report.notCounted.map((c) => {
      const latestRecord = absoluteRecord(lostSaleRecordPath(c.latest.endpointId, c.latest.attemptedAt));
      return {
        kind: c.kind,
        count: c.count,
        note: c.note,
        listings: mcpListings(c.listings, absoluteRecord),
        latest_example: {
          at: c.latest.attemptedAt,
          url: publicListingUrl(c.latest.resourceUrl, latestRecord),
          record_url: latestRecord,
        },
      };
    }),
  };
}
