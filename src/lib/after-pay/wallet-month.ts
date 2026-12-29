// 払う側の「後」その2（2026-12-08）: 財布ごとの月の受け取り記録と、1 件の払いの返金の根拠。
// 設計: docs/design/after-pay-wallet-month.md。after-pay（check.ts）の応答は変えない。
//
// 守ること:
//   - 1 件ごとの「届いたか」は、vet402 自身がその払いの応答を見たとき（自社購入の settled 行）だけ言う。
//     それ以外は undetermined（判定不能）。他人の財布の払いは必ず undetermined。
//   - 掲載への vet402 の購入の記録（listing_record）は別欄。その払いの判定に混ぜない。
//   - 月は UTC の暦月。時刻は coalesce(block_time, observed_at)（rollup・census と同じ）。
//   - 生行は RAW_RETENTION_DAYS 日、日次集約は DAILY_RETENTION_DAYS 日で消える。coverage に必ず書く。
import { isDelivered } from "@/lib/observatory/delivery";
import { deliveryOutcomeOf, type DeliveryReason } from "@/lib/observatory/delivery-values";
import { explorerTxUrl, toCaip2 } from "@/lib/observatory/chains";
import {
  AFTER_PAY_DOCS,
  buildAfterPay,
  caipOf,
  sameNetwork,
  type AfterPayDeliveryRecord,
  type AfterPayDeliveryQuery,
  type AfterPayDeps,
  type AfterPayGround,
  type AfterPayInput,
  type AfterPayResult,
} from "./check";

export const WALLET_MONTH_TYPE = "wallet_month.v1";
export const REFUND_BASIS_TYPE = "refund_basis.v1";
/** 1 回で読む生行の上限。越えたら truncated: true を返し、件数・内訳・合計はこの行数ぶんだけ（月の全件数は数えない）。 */
export const WALLET_MONTH_ROWS_MAX = 2_000;
export const WALLET_MONTH_LIMIT_DEFAULT = 100;
export const WALLET_MONTH_LIMIT_MAX = 500;
export const RECEIPTS_API = "https://vet402.com/api/v1/receipts";

/**
 * network を渡さない EVM の財布で読む網。settlements の索引（index-evm.ts の EVM_INDEX_CHAINS）と同じ網。
 * index-evm.ts を import すると RPC の組み立てまで route に入るので写す。ずれは試験が見張る。
 */
export const WALLET_MONTH_EVM_NETWORKS: readonly string[] = [
  "eip155:8453",
  "eip155:137",
  "eip155:5042",
  "eip155:42220",
  "eip155:42161",
  "eip155:43114",
  "eip155:56",
  "eip155:4217",
];

export type PaymentVerdict = "delivered" | "not_delivered" | "undetermined";
export type PaymentVerdictReason =
  /** vet402 自身の払いで、空でない 2xx を見た。 */
  | "vet402_paid_and_received_a_body"
  /** vet402 自身の払いで 202 Accepted が返り、後で結果の URL を取りに行って完了を確かめた（規則 2026-12-08.2）。 */
  | "vet402_paid_202_then_fetched_complete_result"
  /** vet402 自身の払いで、その時点で本文を見なかった（5xx か空の 2xx）。売り手が届けないという所見ではない。 */
  | "vet402_paid_and_saw_no_body"
  /** vet402 自身の払いだが、届いたかを言えない（202・3xx・決済後の 4xx・HTTP の記録なし）。 */
  | "vet402_paid_outcome_not_established"
  /** vet402 はこの払いの応答を見ていない（他人の財布の払いはすべてここ）。 */
  | "vet402_did_not_see_this_response";

/** vet402 自身の購入（x402_l1_purchases の公開してよい settled 行）。 */
export type OwnPurchase = {
  network: string | null;
  tx_hash: string;
  status: string;
  http_status_paid: number | null;
  payload_non_empty: boolean | null;
  /** 202 の後に結果の URL を取りに行き届いたと確かめた（delivery.ts asyncResultDeliveredPredicate）。 */
  async_result_delivered?: boolean | null;
  /** そのとき結果の URL を取りに行った時刻（raw_response_meta.asyncResult.fetchedAt）。 */
  async_result_fetched_at?: string | null;
  attempted_at: string | null;
};

export type PaymentVerdictOf = {
  verdict: PaymentVerdict;
  reason: PaymentVerdictReason;
  /** delivery-values の理由（http_5xx・empty_2xx・http_202 など）。自社購入のときだけ。 */
  detail: DeliveryReason | null;
  observed_by: "vet402_own_purchase" | null;
  observed_at: string | null;
  http_status: number | null;
  /** 202 の後に結果の URL を取りに行き完了を確かめた時刻。それ以外は null。 */
  result_fetched_at: string | null;
};

export function verdictOf(own: OwnPurchase | null): PaymentVerdictOf {
  // outcome は支払い付きの要求に返った HTTP の答えそのもの（202 の後の取得は下の isDelivered で別に見て、理由を分ける）。
  const outcome = own ? deliveryOutcomeOf({ status: own.status, httpStatusPaid: own.http_status_paid, payloadNonEmpty: own.payload_non_empty, asyncResultDelivered: false }) : null;
  if (!own || !outcome) {
    return { verdict: "undetermined", reason: "vet402_did_not_see_this_response", detail: null, observed_by: null, observed_at: null, http_status: null, result_fetched_at: null };
  }
  const base = { detail: outcome.reason, observed_by: "vet402_own_purchase" as const, observed_at: own.attempted_at, http_status: own.http_status_paid, result_fetched_at: null };
  // 202 の後に結果を取りに行って届いた行は届いたに数える（isDelivered・settledResultUnseenPredicate と同じ扱い）。
  const delivered = isDelivered({
    status: own.status,
    httpStatusPaid: own.http_status_paid,
    payloadNonEmpty: own.payload_non_empty,
    asyncResultDelivered: own.async_result_delivered === true,
  });
  if (delivered && outcome.delivery !== "delivered") {
    return { verdict: "delivered", reason: "vet402_paid_202_then_fetched_complete_result", ...base, detail: null, result_fetched_at: own.async_result_fetched_at ?? null };
  }
  if (outcome.delivery === "delivered") return { verdict: "delivered", reason: "vet402_paid_and_received_a_body", ...base };
  if (outcome.delivery === "no_body_observed") return { verdict: "not_delivered", reason: "vet402_paid_and_saw_no_body", ...base };
  return { verdict: "undetermined", reason: "vet402_paid_outcome_not_established", ...base };
}

// ---------------------------------------------------------------- 月と保存期間

export type MonthRange = { month: string; from: Date; to: Date };

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

/** YYYY-MM を UTC の暦月 [from, to) に。null なら今月。未来の月は "future"。 */
export function parseMonth(raw: string | null, now: Date): MonthRange | "invalid" | "future" {
  let y: number;
  let m: number;
  if (raw === null || raw === "") {
    y = now.getUTCFullYear();
    m = now.getUTCMonth() + 1;
  } else {
    const hit = MONTH_RE.exec(raw);
    if (!hit) return "invalid";
    y = Number(hit[1]);
    m = Number(hit[2]);
  }
  const from = new Date(Date.UTC(y, m - 1, 1));
  const to = new Date(Date.UTC(y, m, 1));
  if (from.getTime() > now.getTime()) return "future";
  return { month: `${y}-${String(m).padStart(2, "0")}`, from, to };
}

function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * 86_400_000);
}

export type WalletMonthCoverage = {
  /** tx つきの行がある最初の UTC 日（今日 − 生行の保存日数 + 1）。 */
  tx_rows_from: string;
  /** 件数だけ残る（tx が消えた）UTC 日の範囲。 */
  counts_only_from: string;
  counts_only_to: string;
  /** これより前の UTC 日は vet402 にもう残っていない。 */
  not_kept_before: string;
  /** complete = この月は全部 tx つき / partial = 一部の日は件数だけか残っていない / not_kept = この月は残っていない */
  status: "complete" | "partial" | "not_kept";
  /** 索引に入る払い: 掲載が宣言した payTo への送金・vet402 自身の購入・所有証明された申告。財布の全部の払いではない。 */
  indexed_payments_only: true;
  note: string;
};

/** rollup.ts と同じ境界: 生行は SETTLEMENT_DAY > 今日 − raw、集約は day >= 今日 − daily。 */
export function coverageOf(range: MonthRange, now: Date, rawDays: number, dailyDays: number): WalletMonthCoverage {
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const txFrom = addDays(today, -(rawDays - 1));
  const countsFrom = addDays(today, -dailyDays);
  const countsTo = addDays(today, -rawDays);
  const status: WalletMonthCoverage["status"] =
    range.from.getTime() >= txFrom.getTime() ? "complete" : range.to.getTime() <= countsFrom.getTime() ? "not_kept" : "partial";
  const note =
    status === "complete"
      ? "Every day of this month is inside the window where vet402 keeps each payment with its transaction."
      : status === "partial"
        ? `vet402 keeps each payment with its transaction only from ${utcDay(txFrom)}. From ${utcDay(countsFrom)} to ${utcDay(countsTo)} it keeps counts without transactions, and nothing before ${utcDay(countsFrom)}. Save this report each month if you need a full ledger.`
        : `vet402 keeps nothing before ${utcDay(countsFrom)}, so this month is not in its records.`;
  return {
    tx_rows_from: utcDay(txFrom),
    counts_only_from: utcDay(countsFrom),
    counts_only_to: utcDay(countsTo),
    not_kept_before: utcDay(countsFrom),
    status,
    indexed_payments_only: true,
    note: `${note} vet402 indexes payments to payTo addresses its catalog lists, its own purchases and payments registered with proof of wallet ownership. Other payments from this wallet are not here.`,
  };
}

// ---------------------------------------------------------------- 月の一覧

/** settlements の 1 行（盲検中の財布は読み手で外してある）。 */
export type WalletSettlementRow = {
  purchase_id: string;
  chain: string;
  tx_hash: string;
  payee: string | null;
  payee_id: string | null;
  asset: string | null;
  amount: string | null;
  at: string;
  attribution: string;
  source: string;
  url: string | null;
  method: string | null;
};

export type WalletMonthQuery = { payerIds: string[]; from: Date; to: Date; max: number };

export type WalletMonthDeps = {
  /** その月の行（新しい順）。max + 1 行まで読む（月の全件数は数えない・払いの多い財布で遅いため）。 */
  settlements: (q: WalletMonthQuery) => Promise<{ rows: WalletSettlementRow[] }>;
  /** その月の畳まれた日の件数（tx なし）。表が無ければ null。 */
  countsOnly: (q: Omit<WalletMonthQuery, "max">) => Promise<{ payments: number; days: number } | null>;
  /** vet402 自身の購入（公開してよい settled 行）を tx で引く。 */
  ownPurchases: (txs: { network: string; tx: string }[]) => Promise<OwnPurchase[]>;
  /** 掲載への vet402 の購入の記録（直近 30 日）。 */
  listingRecord: (q: AfterPayDeliveryQuery) => Promise<AfterPayDeliveryRecord | null>;
  retention: { rawDays: number; dailyDays: number };
  now?: () => Date;
};

export type ListingRecordStatus = AfterPayResult["delivery"]["status"];

export type WalletMonthPayment = {
  network: string;
  tx: string;
  at: string;
  paid_to: string | null;
  asset: string | null;
  amount: string | null;
  url: string | null;
  method: string | null;
  /** settlements の帰属（confirmed | probable | unmatched）。source（どの経路で索引に入ったか）は出さない: /resolve も出さず、payments_api は vet402 の鍵の客だと分かる。 */
  attribution: string;
  verdict: PaymentVerdict;
  verdict_reason: PaymentVerdictReason;
  verdict_detail: DeliveryReason | null;
  /** 掲載への vet402 の購入の記録（今から直近 30 日）。この払いの判定ではない。 */
  listing_record: ListingRecordStatus;
  evidence: { explorer: string | null; listing_record_url: string | null; receipt_url: string | null };
};

export type WalletMonthResult = {
  type: typeof WALLET_MONTH_TYPE;
  wallet: string;
  networks: string[];
  month: string;
  period: { from: string; to: string };
  coverage: WalletMonthCoverage;
  totals: {
    /** 読んだ tx つきの行数（最大 WALLET_MONTH_ROWS_MAX）。内訳と合計はこの行だけ。 */
    payments: number;
    rows_read: number;
    /** その月に WALLET_MONTH_ROWS_MAX を越える行がある（全件ではない）。 */
    truncated: boolean;
    delivered: number;
    not_delivered: number;
    undetermined: number;
    /** 網・資産ごとの合計（base units・読んだ行だけ）。 */
    amount_by_asset: { network: string; asset: string | null; amount: string }[];
    /** 畳まれた日の件数（tx なし・判定不能）。表が無ければ null。 */
    counts_only_payments: number | null;
    counts_only_days: number | null;
  };
  payments: WalletMonthPayment[];
  note: string;
  as_of: string;
  documentation: string;
};

export type WalletMonthInput = { wallet: string; networks: string[]; payerIds: string[]; range: MonthRange; limit: number };

function listingRecordStatus(rec: AfterPayDeliveryRecord | null): ListingRecordStatus {
  if (!rec) return "no_record_in_active_listings";
  const d = rec.field.delivered30d;
  const m = rec.field.settledNotDelivered30d;
  if (d > 0 && m > 0) return "mixed";
  if (d > 0) return "delivered";
  if (m > 0) return "not_delivered";
  return "no_settled_record";
}

function txKey(network: string, tx: string): string {
  const n = caipOf(network).toLowerCase();
  return `${n}|${n.startsWith("eip155:") ? tx.toLowerCase() : tx}`;
}

export async function buildWalletMonth(input: WalletMonthInput, deps: WalletMonthDeps): Promise<WalletMonthResult> {
  const now = (deps.now ?? (() => new Date()))();
  const { range } = input;
  const q = { payerIds: input.payerIds, from: range.from, to: range.to };
  const [read, counts] = await Promise.all([deps.settlements({ ...q, max: WALLET_MONTH_ROWS_MAX }), deps.countsOnly(q)]);
  const truncated = read.rows.length > WALLET_MONTH_ROWS_MAX;
  const rows = read.rows.slice(0, WALLET_MONTH_ROWS_MAX);

  const ownWanted = rows.filter((r) => r.source === "l1_purchase").map((r) => ({ network: r.chain, tx: r.tx_hash }));
  const own = ownWanted.length > 0 ? await deps.ownPurchases(ownWanted) : [];
  const ownByTx = new Map<string, OwnPurchase>();
  for (const p of own) {
    const match = ownWanted.find((w) => (p.network === null || sameNetwork(p.network, w.network)) && txKey(w.network, w.tx) === txKey(w.network, p.tx_hash));
    if (match) ownByTx.set(txKey(match.network, match.tx), p);
  }

  const recordCache = new Map<string, Promise<AfterPayDeliveryRecord | null>>();
  const recordOf = (r: WalletSettlementRow) => {
    if (!r.url) return Promise.resolve(null);
    const method = r.method ?? "GET";
    const key = `${caipOf(r.chain)} ${method} ${r.url}`;
    let p = recordCache.get(key);
    if (!p) {
      p = deps.listingRecord({ url: r.url, method, network: caipOf(r.chain), endpointId: null });
      recordCache.set(key, p);
    }
    return p;
  };

  const counted = { delivered: 0, not_delivered: 0, undetermined: 0 };
  const sums = new Map<string, { network: string; asset: string | null; amount: bigint }>();
  const payments: WalletMonthPayment[] = [];
  for (const r of rows) {
    const network = caipOf(r.chain);
    const ownRow = ownByTx.get(txKey(network, r.tx_hash)) ?? null;
    const v = verdictOf(ownRow);
    counted[v.verdict]++;
    if (r.amount && /^\d+$/.test(r.amount)) {
      const k = `${network}|${r.asset ?? ""}`;
      const s = sums.get(k) ?? { network, asset: r.asset, amount: 0n };
      s.amount += BigInt(r.amount);
      sums.set(k, s);
    }
    // 一覧に載せるのは先頭 limit 行。掲載の記録はその行だけ読む（内訳には使わない）。
    if (payments.length >= input.limit) continue;
    const rec = await recordOf(r);
    payments.push({
      network,
      tx: r.tx_hash,
      at: r.at,
      paid_to: r.payee,
      asset: r.asset,
      amount: r.amount,
      url: r.url,
      method: r.method,
      attribution: r.attribution,
      verdict: v.verdict,
      verdict_reason: v.reason,
      verdict_detail: v.detail,
      listing_record: r.url ? listingRecordStatus(rec) : "not_checked",
      evidence: {
        explorer: explorerTxUrl(network, r.tx_hash),
        listing_record_url: rec?.field.recordUrl ?? null,
        receipt_url: ownRow ? `${RECEIPTS_API}/${encodeURIComponent(r.purchase_id)}` : null,
      },
    });
  }

  const coverage = coverageOf(range, now, deps.retention.rawDays, deps.retention.dailyDays);
  return {
    type: WALLET_MONTH_TYPE,
    wallet: input.wallet,
    networks: input.networks,
    month: range.month,
    period: { from: range.from.toISOString(), to: range.to.toISOString() },
    coverage,
    totals: {
      payments: rows.length,
      rows_read: rows.length,
      truncated,
      delivered: counted.delivered,
      not_delivered: counted.not_delivered,
      undetermined: counted.undetermined,
      amount_by_asset: [...sums.values()].map((s) => ({ network: s.network, asset: s.asset, amount: s.amount.toString() })),
      counts_only_payments: counts?.payments ?? null,
      counts_only_days: counts?.days ?? null,
    },
    payments,
    note:
      "verdict says whether this payment was delivered only when vet402 made the payment itself and saw the response. " +
      "For any other payment vet402 did not see the response, so the verdict is undetermined. " +
      "listing_record is vet402's own paid requests to that listing in the last 30 days and is not a verdict on this payment." +
      (truncated
        ? ` This month has more than ${WALLET_MONTH_ROWS_MAX} payments from this wallet. Only the latest ${WALLET_MONTH_ROWS_MAX} are read, and the counts and amounts cover those alone.`
        : ""),
    as_of: now.toISOString(),
    documentation: AFTER_PAY_DOCS,
  };
}

// ---------------------------------------------------------------- 1 件の返金の根拠

export type RefundBasisDeps = AfterPayDeps & { ownPurchases: WalletMonthDeps["ownPurchases"] };

export type RefundBasisGround = AfterPayGround | "vet402_saw_no_body_for_this_payment";

export type RefundBasisResult = {
  type: typeof REFUND_BASIS_TYPE;
  payment: {
    status: AfterPayResult["payment"]["status"];
    network: string;
    tx: string;
    block: string | null;
    payer: string | null;
    paid_to: string | null;
    asset: string | null;
    amount: string | null;
    assets_read: string[];
    ambiguous: boolean;
    payer_found: boolean | null;
  };
  listing: { url: string | null; method: string | null; payee_status: AfterPayResult["payee"]["status"]; declared_pay_to: string | null };
  this_payment: PaymentVerdictOf;
  listing_record: {
    status: ListingRecordStatus;
    window_days: number;
    counts_scope: AfterPayResult["delivery"]["counts_scope"];
    paid_attempts_30d: number | null;
    delivered_30d: number | null;
    settled_not_delivered_30d: number | null;
    note: string | null;
  };
  grounds: RefundBasisGround[];
  evidence: { kind: "chain_transaction" | "listing_delivery_record" | "vet402_purchase_receipt"; url: string }[];
  /** 売り手へそのまま送れる英語。判定不能なら「届かなかった」と書かない。 */
  statement: string;
  as_of: string;
  documentation: string;
};

const CHECKED_LINE_RE = /^Checked by vet402 at /;

export async function buildRefundBasis(input: AfterPayInput, deps: RefundBasisDeps): Promise<RefundBasisResult> {
  const ap = await buildAfterPay(input, { ...deps, ownSummaryToo: true });
  const p = ap.payment;
  let own: OwnPurchase | null = null;
  if (p.status === "confirmed") {
    const hits = await deps.ownPurchases([{ network: p.network, tx: p.tx }]);
    own = hits.find((h) => (h.network === null || sameNetwork(h.network, p.network)) && txKey(p.network, h.tx_hash) === txKey(p.network, p.tx)) ?? null;
  }
  const v = verdictOf(own);
  const grounds: RefundBasisGround[] = [...ap.refund_basis.grounds];
  if (v.verdict === "not_delivered") grounds.push("vet402_saw_no_body_for_this_payment");

  const evidence: RefundBasisResult["evidence"] = [];
  if (p.explorer) evidence.push({ kind: "chain_transaction", url: p.explorer });
  if (ap.delivery.record_url) evidence.push({ kind: "listing_delivery_record", url: ap.delivery.record_url });
  if (own) {
    const net = toCaip2(p.network) ?? p.network;
    const pid = `${net}:${net.startsWith("eip155:") ? p.tx.toLowerCase() : p.tx}`;
    evidence.push({ kind: "vet402_purchase_receipt", url: `${RECEIPTS_API}/${encodeURIComponent(pid)}` });
  }

  const statement = refundStatement(ap, v);
  return {
    type: REFUND_BASIS_TYPE,
    payment: {
      status: p.status,
      network: p.network,
      tx: p.tx,
      block: p.block,
      payer: p.from,
      paid_to: p.to,
      asset: p.asset,
      amount: p.amount,
      assets_read: p.assets_read ?? [],
      ambiguous: p.ambiguous ?? false,
      payer_found: p.payer_found ?? null,
    },
    listing: {
      url: ap.payee.listing?.url ?? input.url,
      method: ap.payee.listing?.method ?? input.method,
      payee_status: ap.payee.status,
      declared_pay_to: ap.payee.listing?.declared_pay_to ?? null,
    },
    this_payment: v,
    listing_record: {
      status: ap.delivery.status,
      window_days: ap.delivery.window_days,
      counts_scope: ap.delivery.counts_scope,
      paid_attempts_30d: ap.delivery.paid_attempts_30d,
      delivered_30d: ap.delivery.delivered_30d,
      settled_not_delivered_30d: ap.delivery.settled_not_delivered_30d,
      note: ap.delivery.note,
    },
    grounds,
    evidence,
    statement,
    as_of: ap.as_of,
    documentation: AFTER_PAY_DOCS,
  };
}

/** after-pay の英語の要約に、この払いの判定の 1 行を先に置く。判定不能の行で「届かなかった」と書かない。 */
export function refundStatement(ap: AfterPayResult, v: PaymentVerdictOf): string {
  const body = (ap.refund_basis.summary ?? "").split("\n").filter((l) => !CHECKED_LINE_RE.test(l));
  const head: string[] = [];
  const tail: string[] = [];
  if (ap.payment.status !== "confirmed") {
    tail.push(`Checked by vet402 at ${ap.as_of}. vet402 read the chain only.`);
  } else if (v.verdict === "delivered" && v.reason === "vet402_paid_202_then_fetched_complete_result") {
    head.push(
      `This payment: vet402 made this payment itself. The paid request answered 202 Accepted at ${v.observed_at ?? "an unrecorded time"}, and vet402 later fetched the result URL and found the job complete with a result beyond status words at ${v.result_fetched_at ?? "an unrecorded time"}.`,
    );
    tail.push(`Checked by vet402 at ${ap.as_of}. vet402 read the chain and its own record of this purchase.`);
  } else if (v.verdict === "delivered") {
    head.push(`This payment: vet402 made this payment itself and received a non-empty 2xx response at ${v.observed_at ?? "an unrecorded time"}.`);
    tail.push(`Checked by vet402 at ${ap.as_of}. vet402 read the chain and its own record of this purchase.`);
  } else if (v.verdict === "not_delivered") {
    head.push(
      `This payment: vet402 made this payment itself. At ${v.observed_at ?? "an unrecorded time"} the paid request returned ${v.detail === "empty_2xx" ? "a 2xx with an empty body" : `HTTP ${v.http_status ?? "unknown"}`}. That is what vet402 observed at that time.`,
    );
    head.push("Request: vet402's paid request in this transaction came back without a usable response. Please refund this payment.");
    tail.push(`Checked by vet402 at ${ap.as_of}. vet402 read the chain and its own record of this purchase.`);
  } else if (v.reason === "vet402_paid_outcome_not_established") {
    head.push(
      `This payment: vet402 made this payment itself, but its record (${v.detail ?? "no detail"}) does not establish whether the response was delivered, so vet402 makes no claim either way.`,
    );
    tail.push(`Checked by vet402 at ${ap.as_of}. vet402 read the chain and its own record of this purchase.`);
  } else {
    head.push(
      "This payment: vet402 cannot say whether it was delivered, because vet402 did not see the response the payer received. Any delivery record below counts vet402's own paid requests to this listing, not this payment.",
    );
    tail.push(`Checked by vet402 at ${ap.as_of}. vet402 read the chain and its own purchase records. It did not see the response this payer received.`);
  }
  return [...head, ...body, ...tail].join("\n");
}
