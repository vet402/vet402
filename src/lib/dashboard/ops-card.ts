// ============================================================
// P3 運用画面のカード形（買い手・売り手の集計ラベルと率の並べ方）。
// ============================================================
import { deliveredRates } from "@/lib/observatory/delivered-rates";
import { pct1 } from "@/lib/util/pct";
import { formatUsdcUnits } from "@/lib/util/usd";

export type OpsSectionState = "empty" | "has_data";

/**
 * 運用画面の L1 の件数。settledResultUnseen（settled の 202 Accepted・HTTP なし・vet402 が結果を見届けていない）は必須
 * （2026-12-08.1）。率の分母と「届かなかった」から外し、別の行で数を見せる。
 */
export type OpsL1Counts = {
  attempts: number;
  delivered: number;
  inconclusive: number;
  awaitingReread: number;
  settledResultUnseen: number;
};

export type OpsDeliveredRateRow = {
  deliveredOfAttemptsPct: number | null;
  notDeliveredOfAttemptsPct: number | null;
  deliveredOfNotHeldPct: number | null;
  notDeliveredOfNotHeldPct: number | null;
  deliveredOfFinalOutcomePct: number | null;
  notDeliveredOfFinalOutcomePct: number | null;
  /** 3 つの分母はどれも結果を見届けていない行（resultUnseen）を除いた数（2026-12-08.1）。 */
  denominators: { attempts: number; notHeld: number; finalOutcome: number; resultUnseen: number };
};

export type BuyerYourKeySection = {
  state: OpsSectionState;
  total: number;
  byChain: { chain: string; count: number }[];
  days: number;
  emptyMessage: string;
};

export type BuyerPaymentsSection = {
  state: OpsSectionState;
  paymentCount: number;
  verifiedUsdcTotal: string;
  verifiedUsdcTotalUnits: string;
  unverifiedOnChainCount: number;
  emptyMessage: string;
};

export type BuyerMeasurementSection = {
  state: OpsSectionState;
  attempts: number;
  delivered: number;
  failed: number;
  held: number;
  awaitingReread: number;
  /** settled で 202 Accepted か HTTP なし（結果を見届けていない）。failed にも率の分母にも入れない。 */
  resultUnseen: number;
  rates: OpsDeliveredRateRow;
  emptyMessage: string;
};

export type BuyerCard = {
  yourKey: BuyerYourKeySection;
  paymentsReported: BuyerPaymentsSection;
  vet402Measurement: BuyerMeasurementSection;
};

export type SellerRevenueSection = {
  state: OpsSectionState;
  measurementSettledCount: number;
  measurementSettledUsdc: string;
  reportedVerifiedCount: number;
  reportedVerifiedUsdc: string;
};

export type SellerDeliveredSection = {
  state: OpsSectionState;
  attempts: number;
  delivered: number;
  held: number;
  awaitingReread: number;
  /** settled で 202 Accepted か HTTP なし（結果を見届けていない）。率の分母に入れない。 */
  resultUnseen: number;
  rates: OpsDeliveredRateRow;
};

export type SellerDisputesSection = {
  state: OpsSectionState;
  purchaseIdsChecked: number;
  truncated: boolean;
  recordsPresent: number;
  disputeCount: number;
  p2Live: boolean;
  p2Unavailable: boolean;
  note: string | null;
  truncatedNote: string | null;
  checkedLine: string;
  noRecordsMessage: string | null;
};

export type SellerReputationSection = {
  state: OpsSectionState;
  pass: number;
  fail: number;
  withdrawn: number;
  unverified: number;
};

export type SellerCard = {
  wallet: string;
  revenue: SellerRevenueSection;
  delivered: SellerDeliveredSection;
  disputes: SellerDisputesSection;
  reputation: SellerReputationSection;
};

export type SellerCardUnverified = {
  ok: false;
  reason: string;
};

export type SellerCardResult = { ok: true; card: SellerCard } | SellerCardUnverified;

/** Buyer measurement lede and seller delivered section share the same rate footnote. */
export const OPS_VET402_L1_MEASUREMENT_LEDE =
  "Across all sellers vet402 measured. These counts are not limited to this API key or wallet.";

export const OPS_NOT_DELIVERED_RATE_NOTE =
  "Not delivered % is (denominator minus delivered) divided by denominator for each label above. Held rows stay in the attempts denominator. Rows awaiting a second read stay in the not held denominator. Paid rows whose result vet402 did not see (202 Accepted, or no HTTP answer before vet402 stopped waiting) are left out of every denominator and of not delivered, and are counted on their own line.";

export function opsDeliveredRateUnavailableMessage(attempts: number, denominator: number): string {
  if (attempts === 0) return "No purchases on record yet";
  if (denominator === 0) return "Denominator is 0 (all attempts are held or awaiting a second read)";
  return "Rate unavailable";
}

export function formatOpsRateTripletLine(
  label: string,
  attempts: number,
  denominator: number,
  delivered: number | null,
  notDelivered: number | null,
): string {
  if (delivered === null) return `${label}: ${opsDeliveredRateUnavailableMessage(attempts, denominator)}`;
  return `${label}: delivered ${delivered.toFixed(1)}%, not delivered ${notDelivered?.toFixed(1) ?? "n/a"}%`;
}

export function sellerDisputesCheckedLine(purchaseIdsChecked: number): string {
  return `Checked the latest ${purchaseIdsChecked} purchases for this wallet`;
}

export function sellerDisputesNoRecordsMessage(
  truncated: boolean,
  purchaseIdsChecked: number,
): string {
  if (truncated) {
    return `No trades with records signed by both sides among the latest ${purchaseIdsChecked} purchases`;
  }
  return "No trades with records signed by both sides";
}

export function sellerDisputesTruncatedNote(
  truncated: boolean,
  purchaseIdsChecked: number,
): string | null {
  if (!truncated) return null;
  return `Purchases older than the latest ${purchaseIdsChecked} for this wallet were not checked.`;
}

export function buildOpsDeliveredRates(l1: OpsL1Counts): OpsDeliveredRateRow {
  // 2026-12-08.1: 結果を見届けていない行は、3 つの分母のどれにも、「届かなかった」にも入れない（state の l1Rates v2 は
  // finalOutcome だけから外す。運用画面は自分の出品の画面なので 3 つとも外し、別の行で数を見せる）。
  const base = deliveredRates(l1);
  const unseen = base.denominators.resultUnseen;
  const attempts = Math.max(0, base.denominators.attempts - unseen);
  const notHeld = Math.max(0, base.denominators.notHeld - unseen);
  const finalOutcome = base.denominators.finalOutcome;
  return {
    deliveredOfAttemptsPct: pct1(l1.delivered, attempts),
    notDeliveredOfAttemptsPct: pct1(attempts - l1.delivered, attempts),
    deliveredOfNotHeldPct: pct1(l1.delivered, notHeld),
    notDeliveredOfNotHeldPct: pct1(notHeld - l1.delivered, notHeld),
    deliveredOfFinalOutcomePct: base.deliveredOfFinalOutcomePct,
    notDeliveredOfFinalOutcomePct: pct1(finalOutcome - l1.delivered, finalOutcome),
    denominators: { attempts, notHeld, finalOutcome, resultUnseen: unseen },
  };
}

function measurementFailedCount(l1: OpsL1Counts): number {
  const finalOutcome = Math.max(0, l1.attempts - l1.inconclusive - l1.awaitingReread - Math.max(0, l1.settledResultUnseen));
  return Math.max(0, finalOutcome - l1.delivered);
}

export function buildBuyerCard(input: {
  yourKey: { total: number; byChain: { chain: string; count: number }[]; days: number };
  payments: {
    paymentCount: number;
    verifiedUsdcUnitsSum: string;
    unverifiedOnChainCount: number;
  };
  measurementL1: OpsL1Counts;
}): BuyerCard {
  const yourKeyState: OpsSectionState = input.yourKey.total === 0 ? "empty" : "has_data";
  const paymentsState: OpsSectionState = input.payments.paymentCount === 0 ? "empty" : "has_data";
  const measurementState: OpsSectionState = input.measurementL1.attempts === 0 ? "empty" : "has_data";
  const rates = buildOpsDeliveredRates(input.measurementL1);
  return {
    yourKey: {
      state: yourKeyState,
      total: input.yourKey.total,
      byChain: input.yourKey.byChain,
      days: input.yourKey.days,
      emptyMessage: "No decision calls on record yet for this key.",
    },
    paymentsReported: {
      state: paymentsState,
      paymentCount: input.payments.paymentCount,
      verifiedUsdcTotal: formatUsdcUnits(input.payments.verifiedUsdcUnitsSum),
      verifiedUsdcTotalUnits: input.payments.verifiedUsdcUnitsSum,
      unverifiedOnChainCount: input.payments.unverifiedOnChainCount,
      emptyMessage: "No reported payments yet.",
    },
    vet402Measurement: {
      state: measurementState,
      attempts: input.measurementL1.attempts,
      delivered: input.measurementL1.delivered,
      failed: measurementFailedCount(input.measurementL1),
      held: input.measurementL1.inconclusive,
      awaitingReread: input.measurementL1.awaitingReread,
      resultUnseen: Math.max(0, input.measurementL1.settledResultUnseen),
      rates,
      emptyMessage: "No purchases on record yet.",
    },
  };
}

export function buildSellerCard(input: {
  wallet: string;
  revenue: {
    measurementSettledCount: number;
    measurementSettledUnitsSum: string;
    reportedVerifiedCount: number;
    reportedVerifiedUnitsSum: string;
  };
  l1: OpsL1Counts;
  disputes: {
    purchaseIdsChecked: number;
    truncated: boolean;
    recordsPresent: number;
    disputeCount: number;
    p2Live: boolean;
    p2Unavailable?: boolean;
  };
  reputation: { pass: number; fail: number; withdrawn: number; unverified: number };
}): SellerCard {
  const revenueEmpty =
    input.revenue.measurementSettledCount === 0 && input.revenue.reportedVerifiedCount === 0;
  const deliveredState: OpsSectionState = input.l1.attempts === 0 ? "empty" : "has_data";
  const disputesEmpty = input.disputes.disputeCount === 0;
  const reputationEmpty =
    input.reputation.pass === 0 &&
    input.reputation.fail === 0 &&
    input.reputation.withdrawn === 0 &&
    input.reputation.unverified === 0;
  const purchaseIdsChecked = input.disputes.purchaseIdsChecked;
  return {
    wallet: input.wallet,
    revenue: {
      state: revenueEmpty ? "empty" : "has_data",
      measurementSettledCount: input.revenue.measurementSettledCount,
      measurementSettledUsdc: formatUsdcUnits(input.revenue.measurementSettledUnitsSum),
      reportedVerifiedCount: input.revenue.reportedVerifiedCount,
      reportedVerifiedUsdc: formatUsdcUnits(input.revenue.reportedVerifiedUnitsSum),
    },
    delivered: {
      state: deliveredState,
      attempts: input.l1.attempts,
      delivered: input.l1.delivered,
      held: input.l1.inconclusive,
      awaitingReread: input.l1.awaitingReread,
      resultUnseen: Math.max(0, input.l1.settledResultUnseen),
      rates: buildOpsDeliveredRates(input.l1),
    },
    disputes: {
      state: disputesEmpty ? "empty" : "has_data",
      purchaseIdsChecked,
      truncated: input.disputes.truncated,
      recordsPresent: input.disputes.recordsPresent,
      disputeCount: input.disputes.disputeCount,
      p2Live: input.disputes.p2Live,
      p2Unavailable: input.disputes.p2Unavailable === true,
      note: input.disputes.p2Unavailable
        ? "vet402 cannot read trade dispute records right now."
        : input.disputes.p2Live
          ? null
          : "vet402 keeps trade dispute records in draft until the public dispute flow is live.",
      truncatedNote: sellerDisputesTruncatedNote(input.disputes.truncated, purchaseIdsChecked),
      checkedLine: sellerDisputesCheckedLine(purchaseIdsChecked),
      noRecordsMessage: disputesEmpty
        ? sellerDisputesNoRecordsMessage(input.disputes.truncated, purchaseIdsChecked)
        : null,
    },
    reputation: {
      state: reputationEmpty ? "empty" : "has_data",
      pass: input.reputation.pass,
      fail: input.reputation.fail,
      withdrawn: input.reputation.withdrawn,
      unverified: input.reputation.unverified,
    },
  };
}

/** Webhook とメール下書きに載せる買い手カード（鍵の値・メール無し）。 */
export function buyerCardWebhookPayload(card: BuyerCard): BuyerCard {
  return card;
}
