// ============================================================
// 理由コードの効き目・根拠・配達の鮮度（純関数・DB なし・2026-11-15）。
// ============================================================
import { explorerTxUrl } from "@/lib/observatory/chains";
import { l2MismatchMissingKeysCount, reasonCodeDocOf } from "./reason-codes";
import { L2_CONFORM_BINARY_READING_TEXT, reasonTextOf } from "./reason-text";
import { withAsyncResultNote } from "./async-result-note";
import { l0FailCauseOf, l0FailTextOf } from "@/lib/answer/causes";
import { blockReasonCodes, L1_FRESH_DAYS, type L1Basis } from "./rules";
import type { SellerFacts, VerifiedTerms } from "./types";

export type ReasonEffectKind = "sets_block" | "caps_at_warn" | "none";
export type ReasonEvidenceRef = {
  kind: "purchase" | "tx" | "response_hash" | "declaration_hash" | "diff_hash" | "record";
  id: string | null;
  url: string | null;
};
export type ReasonExplanation = {
  code: string;
  text: string;
  effect: ReasonEffectKind;
  max_recommendation: "ALLOW" | "WARN" | "BLOCK";
  evidence_status: "linked" | "record" | "none";
  evidence: ReasonEvidenceRef[];
};
export type EvidenceAge = {
  last_delivered_at: string | null;
  days_since_last_delivery: number | null;
  last_paid_test_at: string | null;
  tier: "fresh" | "aging" | "stale" | "none";
  max_recommendation: "ALLOW" | "WARN";
  waived_by_caller: boolean;
  fresh_within_days: 7;
  stale_after_days: number;
  /** 窓の中の確認待ち（pending かつ 2xx で中身あり）の件数。0 のとき文もカードも従来どおり。 */
  awaiting_confirmation: number;
  /** そのうち last_delivered_at より新しい件数。0 のとき、文とカードの証拠の行に追記しない。 */
  awaiting_confirmation_since_last_delivery: number;
  /** 窓の中の確認待ちでいちばん新しい試行（ISO8601 UTC）。awaiting_confirmation が 0 なら null。 */
  newest_awaiting_confirmation_at: string | null;
  text: string;
};

export type EvidenceAgeAwaitingInput = {
  in_window: number;
  since_last_delivery: number;
  newest_at: string | null;
};

export const EVIDENCE_FRESH_WITHIN_DAYS = 7 as const;

const SITE = "https://vet402.com";
const MISSING_TEXT = "vet402 has no sentence for this reason code yet.";

function purchasesUrl(observatoryId: string): string {
  return `${SITE}/api/v1/observatory/endpoints/${observatoryId}/purchases`;
}

function recordUrl(observatoryId: string): string {
  return `${SITE}/observatory/e/${observatoryId}`;
}

function isoDate(iso: string | null): string | null {
  if (!iso) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(iso);
  return m ? m[1] : null;
}

function splitPurchaseId(purchaseId: string): { network: string; tx: string } | null {
  const i = purchaseId.lastIndexOf(":");
  if (i < 0) return null;
  const tx = purchaseId.slice(i + 1);
  const network = purchaseId.slice(0, i);
  if (!tx || !network) return null;
  return { network, tx };
}

function purchaseAndTxRefs(
  purchaseId: string | null | undefined,
  network: string | null | undefined,
  observatoryId: string,
): ReasonEvidenceRef[] {
  if (!purchaseId) return [];
  const out: ReasonEvidenceRef[] = [
    { kind: "purchase", id: purchaseId, url: purchasesUrl(observatoryId) },
  ];
  const parts = splitPurchaseId(purchaseId);
  const net = network ?? parts?.network ?? null;
  const tx = parts?.tx ?? null;
  if (net && tx) {
    const url = explorerTxUrl(net, tx);
    out.push({ kind: "tx", id: tx, url });
  }
  return out;
}

function evidenceStatusOf(refs: ReasonEvidenceRef[]): ReasonExplanation["evidence_status"] {
  if (refs.length === 0) return "none";
  if (refs.some((r) => r.kind !== "record")) return "linked";
  return "record";
}

function maxRecOf(effect: ReasonEffectKind): ReasonExplanation["max_recommendation"] {
  if (effect === "sets_block") return "BLOCK";
  if (effect === "caps_at_warn") return "WARN";
  return "ALLOW";
}

function effectForPayer(code: string, codes: readonly string[], basis: L1Basis | null): ReasonEffectKind {
  if (blockReasonCodes(codes, basis).includes(code)) return "sets_block";
  if (
    codes.includes("l1_waived_by_operator") &&
    (code === "l1_not_attempted" || code === "l1_stale" || code === "l1_inconclusive")
  ) {
    return "none";
  }
  const doc = reasonCodeDocOf(code);
  if (!doc) return "none";
  if (doc.effect === "WARN" || doc.effect === "WARN_OR_BLOCK") return "caps_at_warn";
  return "none";
}

function effectForPayee(code: string): ReasonEffectKind {
  const doc = reasonCodeDocOf(code);
  if (!doc) return "none";
  if (doc.effect === "BLOCK") return "sets_block";
  if (doc.effect === "WARN") return "caps_at_warn";
  return "none";
}

export function formatDaysForText(daysRaw: number): string {
  const oneDecimal = Math.round(daysRaw * 10) / 10;
  if (Number.isInteger(oneDecimal)) return String(oneDecimal);
  return oneDecimal.toFixed(1);
}

function evidenceAgeText(
  lastDeliveredAt: string | null,
  daysRaw: number | null,
  tier: EvidenceAge["tier"],
  maxRec: EvidenceAge["max_recommendation"],
  awaiting: EvidenceAgeAwaitingInput,
): string {
  if (tier === "none") {
    if (awaiting.in_window > 0) {
      const date = isoDate(awaiting.newest_at) ?? "unknown date";
      return `A paid test on ${date} returned content. Its payment is awaiting confirmation on chain, so it does not count as a delivery yet.`;
    }
    return "vet402 shows no paid test that returned content from this URL now.";
  }
  const date = isoDate(lastDeliveredAt) ?? "unknown date";
  const daysStr = daysRaw === null ? "0" : formatDaysForText(daysRaw);
  let body = `Content last came back on a paid test on ${date}, ${daysStr} days before this answer`;
  if (tier === "stale" && maxRec === "WARN") {
    body = `${body}, so the answer can be no better than WARN.`;
  } else {
    body = `${body}.`;
  }
  if (awaiting.since_last_delivery > 0) {
    const newer =
      awaiting.since_last_delivery === 1
        ? " A newer paid test returned content and is awaiting confirmation on chain."
        : ` ${awaiting.since_last_delivery} newer paid tests returned content and are awaiting confirmation on chain.`;
    return `${body}${newer}`;
  }
  return body;
}

export function evidenceAgeOf(
  basis: L1Basis,
  decision: { reason_codes: readonly string[] },
  awaiting: EvidenceAgeAwaitingInput = { in_window: 0, since_last_delivery: 0, newest_at: null },
): EvidenceAge {
  const daysRaw = basis.days_since_last_delivery;
  const codes = decision.reason_codes;
  const staleCode = codes.includes("l1_stale");
  let tier: EvidenceAge["tier"];
  if (staleCode) {
    tier = basis.last_delivered_at ? "stale" : "none";
  } else if (!basis.last_delivered_at) {
    tier = "none";
  } else if (daysRaw !== null && daysRaw <= EVIDENCE_FRESH_WITHIN_DAYS) {
    tier = "fresh";
  } else {
    tier = "aging";
  }
  const waived = codes.includes("l1_waived_by_operator") && (tier === "stale" || tier === "none");
  const maxRec: EvidenceAge["max_recommendation"] =
    tier === "fresh" || tier === "aging" ? "ALLOW" : waived ? "ALLOW" : "WARN";
  const inWindow = Math.max(0, awaiting.in_window);
  const sinceDelivery = Math.max(0, awaiting.since_last_delivery);
  return {
    last_delivered_at: basis.last_delivered_at,
    days_since_last_delivery: daysRaw,
    last_paid_test_at: basis.last_signed_attempt_at,
    tier,
    max_recommendation: maxRec,
    waived_by_caller: waived,
    fresh_within_days: EVIDENCE_FRESH_WITHIN_DAYS,
    stale_after_days: L1_FRESH_DAYS,
    awaiting_confirmation: inWindow,
    awaiting_confirmation_since_last_delivery: sinceDelivery,
    newest_awaiting_confirmation_at: inWindow > 0 ? awaiting.newest_at : null,
    text: evidenceAgeText(basis.last_delivered_at, daysRaw, tier, maxRec, {
      in_window: inWindow,
      since_last_delivery: sinceDelivery,
      newest_at: inWindow > 0 ? awaiting.newest_at : null,
    }),
  };
}

function sameInstant(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const ta = new Date(a).getTime();
  const tb = new Date(b).getTime();
  return Number.isFinite(ta) && Number.isFinite(tb) && ta === tb;
}

function deliveryInWindow(basis: L1Basis): boolean {
  const days = basis.days_since_last_delivery;
  return days !== null && days <= basis.window_days;
}

function evidenceForCode(
  code: string,
  input: {
    basis: L1Basis | null;
    observatoryId: string;
    verifiedTerms: VerifiedTerms | null;
    verifiedTermsObservatoryId?: string | null;
    l2: SellerFacts["l2"] | null;
    l2PurchaseId: string | null;
    /** 2026-12-24: L2 を兄弟行の購入から読んだとき、その行の id。 */
    l2ObservatoryId?: string | null;
    sellerHost?: string | null;
  },
): ReasonEvidenceRef[] {
  const { basis, observatoryId, verifiedTerms, l2, l2PurchaseId, sellerHost } = input;

  if (
    code === "l1_not_attempted" ||
    code === "l2_undeclared" ||
    code === "operator_blacklist" ||
    code === "pay_to_on_public_sanctions_list" ||
    code === "l1_waived_by_operator"
  ) {
    return [];
  }

  if (code === "seller_refunded_failures") {
    if (!sellerHost) return [];
    return [{ kind: "record", id: sellerHost, url: `${SITE}/sellers/${encodeURIComponent(sellerHost)}` }];
  }

  if (code === "l1_delivered" || code === "l1_stale") {
    const purchasesRecord: ReasonEvidenceRef[] = [
      { kind: "record", id: null, url: purchasesUrl(observatoryId) },
    ];
    if (!basis || !verifiedTerms?.purchase_id) return purchasesRecord;
    if (!sameInstant(verifiedTerms.verified_at, basis.last_delivered_at)) return purchasesRecord;
    if (code === "l1_delivered" && !deliveryInWindow(basis)) return purchasesRecord;
    // 2026-12-16: 判定が兄弟行の購入を読んだとき、その購入はその行の購入の頁にある。
    return purchaseAndTxRefs(verifiedTerms.purchase_id, verifiedTerms.network, input.verifiedTermsObservatoryId ?? observatoryId);
  }

  if (code.startsWith("l0_unverified")) {
    return [{ kind: "record", id: null, url: recordUrl(observatoryId) }];
  }

  if (code === "l2_conform" || code === "l2_conform_no_required_keys" || code === "l2_conform_binary_media" || code === "l2_mismatch" || code === "l2_example_mismatch" || code === "l2_mismatch_unexplained") {
    if (!l2PurchaseId) {
      return [{ kind: "record", id: null, url: purchasesUrl(observatoryId) }];
    }
    const refs = purchaseAndTxRefs(l2PurchaseId, null, input.l2ObservatoryId ?? observatoryId);
    if (l2?.response_hash) refs.push({ kind: "response_hash", id: l2.response_hash, url: null });
    if (l2?.declaration_hash) refs.push({ kind: "declaration_hash", id: l2.declaration_hash, url: null });
    if (l2?.diff_hash) refs.push({ kind: "diff_hash", id: l2.diff_hash, url: null });
    if (refs.length === 0) {
      return [{ kind: "record", id: null, url: purchasesUrl(observatoryId) }];
    }
    return refs;
  }

  if (
    code.startsWith("l0_") ||
    code === "offer_drifting" ||
    code === "payto_changed_unverified" ||
    code === "payto_changed_declared" ||
    code === "dialect_mismatch" ||
    code === "data_thin" ||
    code === "wash_dominated"
  ) {
    return [{ kind: "record", id: null, url: recordUrl(observatoryId) }];
  }

  if (
    code === "l1_paid_not_delivered" ||
    code === "l1_latest_failed" ||
    code === "l1_never_delivered" ||
    code === "l1_inconclusive" ||
    code.startsWith("l1_not_counted_") ||
    code === "l1_empty_2xx_settlement_unknown" ||
    code === "l1_paid_result_unseen" ||
    code === "l2_not_checked"
  ) {
    return [{ kind: "record", id: null, url: purchasesUrl(observatoryId) }];
  }

  return [];
}

export function explainReasons(input: {
  codes: readonly string[];
  role: "payer" | "payee";
  basis: L1Basis | null;
  observatoryId: string;
  verifiedTerms: VerifiedTerms | null;
  /** 2026-12-16: verifiedTerms の購入が兄弟行のものなら、その行の id（根拠の URL をその行の購入の頁にする）。 */
  verifiedTermsObservatoryId?: string | null;
  l2: SellerFacts["l2"] | null;
  l2PurchaseId: string | null;
  l2ObservatoryId?: string | null;
  /** J4: seller_refunded_failures の根拠リンク先（/sellers/[host]）。 */
  sellerHost?: string | null;
  /**
   * 2026-12-10（D2 S4・D16）: 渡されれば l0_fail の文を記録された落ち方（fail_reason）から作る（src/lib/answer/causes.ts）。
   * 省略なら固定文（コードの説明）のまま。判定・効き目・根拠は変えない。
   */
  l0?: Pick<SellerFacts["l0"], "status" | "fail_reason"> | null;
  /** 2026-12-24.3: l2_conform の公開文をキー照合ではなくバイナリ種類の文にする。 */
  l2ConformBinaryMedia?: boolean;
}): ReasonExplanation[] {
  return input.codes.map((code) => {
    const l0Cause = code === "l0_fail" ? l0FailCauseOf(input.l0) : null;
    const baseText =
      code === "l2_conform" && input.l2ConformBinaryMedia
        ? L2_CONFORM_BINARY_READING_TEXT
        : (reasonTextOf(code) ?? MISSING_TEXT);
    let text = l0Cause ? l0FailTextOf(l0Cause) : withAsyncResultNote(code, baseText);
    if (code === "l2_mismatch" || code === "l2_example_mismatch") {
      const detail = l2MismatchMissingKeysCount(input.l2?.missing_keys ?? null);
      if (detail) text = `${text} (${detail}, named in facts.l2.missing_keys)`;
    }
    const effect =
      input.role === "payer" ? effectForPayer(code, input.codes, input.basis) : effectForPayee(code);
    const evidence = input.role === "payee" ? [] : evidenceForCode(code, input);
    return {
      code,
      text,
      effect,
      max_recommendation: maxRecOf(effect),
      evidence_status: evidenceStatusOf(evidence),
      evidence,
    };
  });
}