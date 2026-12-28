// after-pay の答えの先頭の要約（answer_summary の払った後の形）と、null の欄の理由。
// 照合の結果（payment・payee・delivery）から組み立てるだけで、判定も読み取りも足さない。
//
// 払い直しの決まり: この答えは取引の番号から始まるので、署名の未使用と期限切れを読めない。だから「もう一度払ってよい」とは一度も言わない。
//   お金が動いたと読めた           → do_not_pay_again
//   失敗・未着・読めない・言えない → do_not_pay_again_yet（失敗した取引の署名も、期限までは別の取引で通りうる）
//
// 売り手の URL・呼び手の網の名前は文に写さない（読まない網の名前は呼び手の文字そのものなので、money.network も null）。
import { amountText, ledgerAmountOf, tokenAmountOf } from "@/lib/answer-summary/amount";
import { amountVsLastPrice, type AnswerSummary, type NullReason, type SummaryDo } from "@/lib/answer-summary/summary";
import { publicChainLabel } from "@/lib/observatory/chains";
import type { PaymentProof } from "@/lib/payment-proof/handle";
import type { AfterPayResult } from "./check";

/** vet402 自身がこの出品へ同じ網で払い、届いた購入のうち最後の 1 件。 */
export type LastDelivered = { pay_to: string; asset: string | null; amount_units: string | null; delivered_at: string };

/** 読みの結果: 値、読んで無かった（null）、読んでいない、読み終わらなかった。 */
export type Looked<T> = { state: "read"; value: T | null } | { state: "not_looked_up" } | { state: "could_not_read" };

export type SummaryContext = {
  payment: PaymentProof;
  payee: AfterPayResult["payee"];
  delivery: AfterPayResult["delivery"];
  payerSent: boolean;
  /** 同じ宛先への送金が 2 本以上あり、payment.amount はそのうち一番大きい 1 本。 */
  severalTransfers: boolean;
  /** 受取先の照合か、届いた記録の読みが時間内に終わらなかった。 */
  unfinished: { payee: boolean; delivery: boolean };
  last: Looked<LastDelivered>;
  paidAt: Looked<string>;
};

const COMPARE_402 = "Compare money.to and money.amount with the payTo and amount in the 402 you accepted.";
const SEND_BASIS = "send the seller refund_basis.summary";
const UNSEEN = "vet402 did not see the response to your request.";

function testsText(c: SummaryContext, chain: string): string {
  const d = c.delivery;
  if (d.paid_attempts_30d !== null) {
    const where = d.counts_scope === "paid_chain" ? `on ${chain}` : "on any chain";
    return `vet402's own past purchases ${where} in ${d.window_days} days: ${d.paid_attempts_30d} paid, ${d.delivered_30d} delivered`;
  }
  if (d.status === "no_record_in_active_listings") return `no purchase by vet402 on ${chain} in ${d.window_days} days in its feed of active listings`;
  return c.unfinished.payee || c.unfinished.delivery ? "not read, because the lookup did not finish" : "not looked up";
}

function onChain(c: SummaryContext): { answer: string; do: SummaryDo; moved: "yes" | "no" | "unknown"; next: string; one: boolean } {
  const p = c.payment;
  const chain = publicChainLabel(p.network);
  const yet = (answer: string, moved: "no" | "unknown", next: string) =>
    ({ answer, do: "do_not_pay_again_yet" as const, moved, next: `Do not pay again yet. ${next}`, one: false });
  const paid = (answer: string, next: string, one = true) =>
    ({ answer, do: "do_not_pay_again" as const, moved: "yes" as const, next: `Do not pay again. ${next}`, one });

  if (p.status === "unsupported_network") {
    return yet("vet402 does not read this network, so it cannot say whether money moved.", "unknown", "Look the transaction up in an explorer of that network.");
  }
  if (p.status === "not_found") {
    return yet(
      `This transaction is not found on ${chain} yet, so vet402 cannot say whether money moved.`,
      "unknown",
      "Ask again in 30 seconds with the same transaction. Not found yet does not mean the payment failed.",
    );
  }
  if (p.status === "failed") {
    return yet(
      `This transaction failed on ${chain} and moved no payment.`,
      "no",
      "The same signed payment can still settle in another transaction. Sign a new one after the first has expired and the chain shows it unused.",
    );
  }
  if (p.ambiguous) {
    return paid(
      `Money moved on ${chain} to more than one recipient, so vet402 cannot tell which transfer is this payment.`,
      c.payerSent || p.network.startsWith("solana:")
        ? "Compare the transfers at payment.explorer with the 402 you accepted."
        : "Ask again with payer, the wallet that paid, to read the transfers from it.",
      false,
    );
  }
  const amount = tokenAmountOf(p.network, p.asset, p.amount);
  const what = amount ? amountText(amount) : "A payment (raw amount in payment.amount)";
  if (!p.to) {
    if (p.from) {
      return paid(`${what} left the payer on ${chain}, and vet402 could not read who received it.`, "Compare the transfer at payment.explorer with the 402 you accepted.");
    }
    if (c.payerSent && p.payer_found === false) {
      return yet(
        "The transfers vet402 can read in this transaction do not come from the payer you sent.",
        "unknown",
        "Check that the transaction hash and the payer address are yours.",
      );
    }
    const assets = (p.assets_read ?? []).join(" or ") || "a stablecoin";
    return yet(
      `This transaction succeeded on ${chain}, and vet402 read no transfer of ${assets} in it.`,
      "unknown",
      "Open payment.explorer. vet402 does not read transfers of other assets here.",
    );
  }

  const moved = c.severalTransfers ? `${what}, the largest of several transfers to one address, moved on ${chain}` : `${what} moved on ${chain}`;
  const last = c.last.state === "read" ? c.last.value : null;
  const lastAmount = last ? ledgerAmountOf(p.network, last.asset, last.amount_units) : null;
  const vs = c.severalTransfers ? "not_compared" : amountVsLastPrice(amount, lastAmount);
  const price = lastAmount ? amountText(lastAmount) : "";
  const priceText = `the ${price} of vet402's last delivered purchase here`;
  const vsText = { same: `the amount equals ${priceText}`, higher: `the amount is higher than ${priceText}`, lower: `the amount is lower than ${priceText}`, not_compared: "" }[vs];
  const join = (fact: string) => `${moved}${fact}${vsText ? `${fact.includes(", and ") ? ". Also" : ", and"} ${vsText}` : ""}.`;
  // 額が違う時は、受取先が合っていても 402 と見比べる。
  const closing = vs === "higher" || vs === "lower" ? `${COMPARE_402} ${UNSEEN}` : `If no usable response reached you, ${SEND_BASIS}. ${UNSEEN}`;

  switch (c.payee.status) {
    case "match": {
      const many = c.payee.listing?.matched_by === "payee_index" && c.delivery.status === "not_checked" && !c.unfinished.delivery;
      if (many) return paid(join(" to a recipient that several listings name"), "Ask again with url, the address you paid, to compare it with one listing.");
      return paid(join(" to a recipient this listing names"), closing);
    }
    case "payee_match_asset_unverified":
      return paid(join(" to a recipient this listing names, in an asset the listing does not name or writes differently"), `Compare payment.asset with the asset in the 402 you accepted. ${UNSEEN}`);
    case "past_payee_match":
      return paid(join(" to an earlier recipient of this listing that vet402 also paid"), closing);
    case "mismatch":
      return paid(
        join(c.payee.declared_pay_tos_on_paid_network.length === 0 ? `, a network this listing names no recipient on now` : " to an address this listing does not name now"),
        `${COMPARE_402} If they match, ask the seller for the response. If they differ, check that this hash is your payment, then ${SEND_BASIS}.`,
      );
    case "no_declaration":
      return paid(join(", and this listing names no recipient to compare with"), `${COMPARE_402} ${UNSEEN}`);
    case "no_listing":
      return paid(join(", and vet402 has no listing to compare it with"), `${COMPARE_402} ${UNSEEN}`);
    case "not_checked":
      return paid(join(", and vet402 did not finish comparing the recipient"), `${COMPARE_402} Ask again in 30 seconds for the comparison.`);
  }
}

export function afterPaySummary(c: SummaryContext): AnswerSummary {
  const p = c.payment;
  const s = onChain(c);
  const chain = publicChainLabel(p.network);
  const amount = s.one ? tokenAmountOf(p.network, p.asset, p.amount) : null;
  const last = c.last.state === "read" ? c.last.value : null;
  const lastAmount = last ? ledgerAmountOf(p.network, last.asset, last.amount_units) : null;
  return {
    answer: s.answer,
    do: s.do,
    next: s.next,
    money: {
      moved: s.moved,
      amount: amount ? amountText(amount) : null,
      network: p.status === "unsupported_network" ? null : p.network,
      to: s.one ? p.to : null,
      at: c.paidAt.state === "read" ? c.paidAt.value : null,
      amount_vs_last_price: c.severalTransfers || !p.to ? "not_compared" : amountVsLastPrice(amount, lastAmount),
    },
    record: {
      last_price: lastAmount ? amountText(lastAmount) : null,
      last_paid_to: last?.pay_to ?? null,
      last_delivered_at: last?.delivered_at ?? null,
      tests: testsText(c, chain),
    },
  };
}

/** チェーンか記録を読めなかった時（503）の要約。支払いについては何も言えないので、必ず「まだ払い直さない」。 */
export const AFTER_PAY_UNREAD_SUMMARY: AnswerSummary = {
  answer: "vet402 could not finish reading this payment, so it cannot say whether money moved.",
  do: "do_not_pay_again_yet",
  next: "Do not pay again yet. Send the same request again in 30 seconds. This answer says nothing about the payment.",
  money: { moved: "unknown", amount: null, network: null, to: null, at: null, amount_vs_last_price: "not_compared" },
  record: { last_price: null, last_paid_to: null, last_delivered_at: null, tests: "not read, because the lookup did not finish" },
};

const lookedReason = (l: Looked<unknown>): NullReason => (l.state === "read" ? "none_found" : l.state);

function reasonOf(path: string, c: SummaryContext): NullReason {
  const p = c.payment;
  if (path === "payment.payer_found") return c.payerSent && p.status === "confirmed" ? "could_not_tell" : "not_looked_up";
  if (path.startsWith("payment.") || path === "summary.money.amount" || path === "summary.money.to" || path === "summary.money.network") {
    if (p.status === "unsupported_network") return "not_looked_up";
    if (p.status !== "confirmed") return "none_found";
    return p.ambiguous || p.from || p.to ? "could_not_tell" : "none_found";
  }
  if (path === "summary.money.at") return lookedReason(c.paidAt);
  if (path === "summary.record.last_price" && c.last.state === "read" && c.last.value) return "could_not_tell";
  if (path.startsWith("summary.record.")) return lookedReason(c.last);
  if (path === "payee.listings_declaring_paid_to") return "not_looked_up";
  if (path === "payee.past_payments") return c.unfinished.payee ? "could_not_read" : c.payee.status === "mismatch" ? "none_found" : "not_looked_up";
  if (path === "payee.listing" && c.payee.status === "not_checked") return c.unfinished.payee ? "could_not_read" : "not_looked_up";
  if (path.startsWith("payee.") && c.payee.status !== "not_checked") return "none_found";
  if (path.startsWith("delivery.")) {
    if (c.delivery.status === "not_checked") return c.unfinished.payee || c.unfinished.delivery ? "could_not_read" : "not_looked_up";
    return "none_found";
  }
  return "not_looked_up";
}

/** 答えの中の null の欄を全部たどり、理由を付ける。delivery.note は「添え書きが無い」だけなので入れない。 */
export function nullReasonsOf(parts: Record<"summary" | "payment" | "payee" | "delivery", unknown>, c: SummaryContext): Record<string, NullReason> {
  const out: Record<string, NullReason> = {};
  const walk = (value: unknown, path: string): void => {
    if (value === null) {
      if (path !== "delivery.note") out[path] = reasonOf(path, c);
    } else if (typeof value === "object" && !Array.isArray(value)) {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) walk(v, `${path}.${k}`);
    }
  };
  for (const [k, v] of Object.entries(parts)) walk(v, k);
  return out;
}
