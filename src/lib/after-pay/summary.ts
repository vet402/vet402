// after-pay の答えの先頭の要約（answer_summary の払った後の形）と、null の欄の理由。
// 材料は facts.ts の事実（読めた・読めなかった・対象外・決められない）だけで、判定も読み取りも足さない。
//
// 払い直しの決まり: この答えは取引の番号から始まるので、署名の未使用と期限切れを読めない。だから「もう一度払ってよい」とは一度も言わない。
//   お金が動いたと読めた           → do_not_pay_again
//   vet402 自身の公開の購入       → find_your_hash（呼び手の支払いの話ではない。自分の番号を確かめるまで払い直さない）
//   失敗・未着・読めない・言えない → do_not_pay_again_yet（失敗した取引の署名も、期限までは別の取引で通りうる）
//
// お金が動いた答えは「額・網・時刻」から始める（本物の支払いかを聞く人が、1 文目で分かるように）。払い直しの注意は do と next に残る。
// 売り手の URL・呼び手の網の名前は文に写さない。vet402 自身が買った URL だけは、shownSellerUrl を通した 1 語として書く。ほかの掲載のホスト名だけは、形を確かめた payee.paid_to_listed_on の値を書く（読まない網の名前は呼び手の文字そのものなので、money.network も null）。
import { amountText, offerAmountOf } from "@/lib/answer-summary/amount";
import { agoText, testCountsText, type AfterPayDo, type AfterPaymentSummary, type NullReason } from "@/lib/answer-summary/summary";
import { publicChainLabel } from "@/lib/observatory/chains";
import type { PaymentProof } from "@/lib/payment-proof/handle";
import type { AfterPayResult, PayToHosts } from "./check";
import type { AsksNow } from "./live-402";
import { factsOf, paymentNullReason, type AfterPayFacts } from "./facts";

/** vet402 自身がこの出品へ同じ網で払い、届いた購入のうち最後の 1 件。 */
export type LastDelivered = {
  id?: string;
  pay_to: string;
  asset: string | null;
  amount_units: string | null;
  delivered_at: string;
};

/** 読みの結果: 値、読んで無かった（null）、読んでいない、読み終わらなかった。 */
export type Looked<T> = { state: "read"; value: T | null } | { state: "not_looked_up" } | { state: "could_not_read" };

export type SummaryContext = {
  payment: PaymentProof;
  payee: AfterPayResult["payee"];
  delivery: AfterPayResult["delivery"];
  payerSent: boolean;
  /** 同じ宛先への送金が 2 本以上あり、payment.amount はそのうちの 1 本。 */
  severalTransfers: boolean;
  /** url が無く、同じ受取先を複数の出品が名乗る（どれに払ったか決められない）。 */
  severalListings: boolean;
  /** 支払いの送金はあるが、額を読めなかった（XRPL）。 */
  transferUnread: boolean;
  /** 受取先の照合か、届いた記録の読みが時間内に終わらなかった。 */
  unfinished: { payee: boolean; delivery: boolean };
  last: Looked<LastDelivered>;
  /** 払った先が掲載と違う時だけ: その住所を掲げる、ほかの今の掲載のホスト。 */
  elsewhere: Looked<PayToHosts>;
  /** 掲載の URL の 402 が今出している条件。払った時の 402 と同じとは限らない。 */
  asksNow: Looked<AsksNow>;
  paidAt: Looked<string>;
  /** 答えの時刻（ISO 8601 UTC）。何時間前の支払いかを言うため。 */
  asOf: string;
  /** refund_basis.grounds に、支払いを争う理由が 1 つでもあるか。 */
  hasGrounds: boolean;
  /** この取引が vet402 自身の公開の購入なら、その事実。そうでない時と、言えない時は null。 */
  own: { payer: string; on: string; delivered: boolean; url: "this" | "another" | "not_compared"; bought: string | null } | null;
  /** チェーンで見つからないが、vet402 自身の公開の購入記録にある取引。 */
  recorded?: { on: string; delivered: boolean } | null;
};

const COMPARE_402 = "Compare money.to and money.amount with the payTo and amount in the 402 you accepted.";
/** 402 を残していない時の代わりの手。今の 402 は払った時の物とは限らないと、同じ文で言う。 */
const NO_402 = "If you did not keep that 402, GET https://vet402.com/api/v1/diagnose with the url and method you paid reads the seller's current one, which can have changed since.";
/** 今の 402 を読んだ答えでは、読みに行かせずに、答えの中の欄を指す。 */
const NO_402_ASKS_NOW = "If you did not keep that 402, payee.asks_now has the current one, which can have changed since.";
/** 払った先が今の 402 とも違う時の、最初の 1 手。 */
const CHECK_HASH = "First check that this transaction hash is the payment you made to this URL.";
const SEND_BASIS = "send refund_basis.summary to the seller of the URL you called";
const OWN_URL = { this: "this URL", another: "a different URL from the one you sent", not_compared: "a URL in its catalog" } as const;
const findYourHash = (payer: string): string =>
  `If ${payer} is your wallet, do not pay again, and ask again with payer set to it to read this as your payment. If it is not, find your own transaction hash. It is in the PAYMENT-RESPONSE header of the answer you paid for, or in your wallet history. Send it here with the url you paid. Do not pay again until you have checked it.`;
const UNSEEN = "vet402 did not see the response to your request.";
/** 中身が空の結果（件数 0 など）でも、本文があれば vet402 の「届いた」に入る。中身の良し悪しは見ていない。 */
const NO_RESULTS = "If it came back with no results in it, ask the seller whether it charges for that. vet402 counts a non-empty 2xx as delivered and does not judge the results.";

function testsText(c: SummaryContext, chain: string): string {
  const d = c.delivery;
  if (d.paid_attempts_30d !== null) {
    const where = d.counts_scope === "paid_chain" ? `on ${chain}` : "on any chain";
    return `vet402's own past purchases ${where} in ${d.window_days} days: ${testCountsText(d.paid_attempts_30d, d.delivered_30d ?? 0, d.settled_not_delivered_30d ?? 0)}`;
  }
  if (d.status === "no_record_in_active_listings") return `no purchase by vet402 on ${chain} in ${d.window_days} days in its feed of active listings`;
  return c.unfinished.payee || c.unfinished.delivery ? "not read, because the lookup did not finish" : "not looked up";
}

type Said = { answer: string; do: AfterPayDo; moved: "yes" | "no" | "unknown"; next: string };

const yet = (answer: string, moved: "no" | "unknown", next: string): Said => ({ answer, do: "do_not_pay_again_yet", moved, next: `Do not pay again yet. ${next}` });
const paid = (answer: string, next: string): Said => ({ answer, do: "do_not_pay_again", moved: "yes", next: `Do not pay again. ${next}` });

/** 争う理由が無い時は、refund_basis を根拠の文と呼ばず、呼び手の手元の記録を足して送らせる。 */
const noResponse = (c: { hasGrounds: boolean }): string =>
  c.hasGrounds
    ? `If no usable response reached you, ${SEND_BASIS}.`
    : "refund_basis lists no reason to dispute this payment. If no usable response reached you, send the seller your request and the response you got, with refund_basis.summary.";

/** 事実（Fact）を文にする。場面を足す時は facts.ts に事実を足し、ここで読みの結果を推測しない。 */
function said(f: AfterPayFacts, chain: string, solana: boolean, ended: string, paidAt: string | null): Said {
  switch (f.payment.is) {
    case "out_of_scope":
      return yet("vet402 does not read this network, so it cannot say whether money moved.", "unknown", "Look the transaction up in an explorer of that network.");
    case "undecided":
      return paid(
        `Money moved on ${chain} to more than one recipient, so vet402 cannot tell which transfer is this payment.`,
        f.payerSent || solana
          ? "Compare the transfers at payment.explorer with the 402 you accepted."
          : "Ask again with payer, the wallet that paid, to read the transfers from it.",
      );
    case "unread":
      if (f.paymentWithoutAmount) {
        return yet(
          `This transaction succeeded on ${chain}, and vet402 could not read the amount of the payment in it.`,
          "unknown",
          "Compare the payment at payment.explorer with the 402 you accepted.",
        );
      }
      return f.payerSent
        ? yet(
            `This transaction succeeded on ${chain}, and vet402 could not read a transfer of ${f.assets} from the payer you sent.`,
            "unknown",
            "Open payment.explorer. Transfers from other wallets can be in it, and asking again without payer reads them.",
          )
        : yet(
            `This transaction succeeded on ${chain}, and vet402 could not read a transfer of ${f.assets} in it.`,
            "unknown",
            "Open payment.explorer. vet402 does not read transfers of other assets here.",
          );
    case "read":
      break;
  }
  switch (f.payment.value) {
    case "not_found":
      return yet(
        `This transaction is not found on ${chain} yet, so vet402 cannot say whether money moved.`,
        "unknown",
        "Ask again in 30 seconds with the same transaction. Not found yet does not mean the payment failed.",
      );
    case "failed":
      return yet(
        `This transaction failed on ${chain} and moved no payment.`,
        "no",
        "The signed payment may still be usable until it expires. Sign a new one only after it has expired and a later finalized block shows it unused.",
      );
    case "not_from_payer":
      return yet(
        "The transfers vet402 can read in this transaction do not come from the payer you sent.",
        "unknown",
        "Check that the transaction hash and the payer address are yours.",
      );
    case "moved":
      return movedText(f, chain, ended, paidAt);
  }
}

function movedText(f: AfterPayFacts, chainName: string, ended: string, paidAt: string | null): Said {
  const chain = `${chainName}${paidAt ? ` at ${paidAt}` : ""}`;
  const what =
    f.amount.is === "read" ? amountText(f.amount.value)
    : f.amount.is === "out_of_scope" ? "A payment (raw amount in payment.amount)"
    : "A payment of an amount vet402 could not read";
  if (f.to.is !== "read") {
    return paid(
      `${what} left the ${f.payerSent ? "payer" : "sending wallet"} on ${chain}, and vet402 could not read who received it.`,
      "Compare the transfer at payment.explorer with the 402 you accepted.",
    );
  }
  const moved = f.oneOfSeveral ? `${what}, one of several transfers to one address, moved on ${chain}` : `${what} moved on ${chain}`;
  if (f.listing.is === "out_of_scope") return paid(`${moved}, and vet402 has no listing to compare it with.`, `${COMPARE_402} ${UNSEEN}`);
  if (f.listing.is === "undecided") {
    return paid(`${moved} to a recipient that several listings name.`, "Ask again with url, the address you paid, to compare it with one listing.");
  }
  if (f.listing.is === "unread") {
    return paid(`${moved}, and vet402 did not finish comparing the recipient.`, `${COMPARE_402} Ask again in 30 seconds for the comparison.`);
  }

  const { status, fromUrl, namesRecipientOnNetwork } = f.listing.value;
  // 掲載を url で引いていない時は、受取先か取引から引いた掲載。「この出品」とも「合った」とも言わない。
  const it = fromUrl ? "this listing" : "a listing vet402 looked up";
  const price = f.lastPrice.is === "read" ? `the ${amountText(f.lastPrice.value)} of vet402's last delivered purchase ${fromUrl ? "here" : "of that listing"}` : "";
  const vs = { same: `the amount equals ${price}`, higher: `the amount is higher than ${price}`, lower: `the amount is lower than ${price}`, not_compared: "" }[f.vsLastPrice];
  const join = (fact: string) => `${moved}${fact}${vs ? `${fact.includes(", and ") ? ". Also" : ", and"} ${vs}` : ""}.`;
  const next = (text: string) => (fromUrl ? text : `Check that payee.listing.url is the URL you paid, or ask again with url. ${text}`);
  // 額が違う時は、受取先が合っていても 402 と見比べる。
  const closing = f.vsLastPrice === "higher" || f.vsLastPrice === "lower" ? `${COMPARE_402} ${UNSEEN}` : `${ended} ${NO_RESULTS} ${UNSEEN}`;

  switch (status) {
    case "match":
      return paid(join(fromUrl ? " to a recipient this listing names" : " to a recipient that a listing vet402 looked up names"), next(closing));
    case "payee_match_asset_unverified":
      return paid(
        join(fromUrl ? " to a recipient this listing names, in an asset the listing does not name or writes differently" : " to a recipient that a listing vet402 looked up names, in an asset the listing does not name or writes differently"),
        next(`Compare payment.asset with the asset in the 402 you accepted. ${UNSEEN}`),
      );
    case "past_payee_match":
      return paid(join(` to an earlier recipient of ${it} that vet402 also paid`), next(closing));
    case "mismatch":
      return paid(
        join(namesRecipientOnNetwork ? ` to an address ${it} does not name now` : `, a network ${it} names no recipient on now`),
        next(`${COMPARE_402} If they match, ask the seller of the URL you called for the response. If they differ, check that this hash is your payment, then ${SEND_BASIS}.`),
      );
    case "no_declaration":
      return paid(join(`, and ${it} names no recipient to compare with`), next(`${COMPARE_402} ${UNSEEN}`));
  }
}

/** 払った先をほかの掲載で見たか。探した範囲を同じ文で言い、見つからない事も見つかった事も、誰かの落ち度とは言わない。 */
function elsewhereText(e: SummaryContext["elsewhere"], chain: string): string {
  if (e.state !== "read") return "";
  if (!e.value) return ` vet402 also searched the first recipient it has on file for each current listing on ${chain} and did not find that address.`;
  const { hosts, more_hosts } = e.value;
  const where = hosts.length > 0 ? `, on ${hosts.join(", ")}${more_hosts ? " and other hosts" : ""}` : ", but vet402 has no host name it can show for them";
  return ` Other current listings name that address${where}. Several sellers can share one address.`;
}

/** 今の 402 と、払った先の住所を並べる。今の条件は払った時の物とは限らないので、同じ段でそう言う。値は形を確かめた 4 つだけ。 */
function asksNowText(c: SummaryContext, moved: Said["moved"]): string {
  const now = c.asksNow.state === "read" ? c.asksNow.value : null;
  const amount = now && offerAmountOf(now.network, now.asset, now.amount);
  if (!now || !amount || moved !== "yes" || !c.payment.to) return "";
  const evm = now.network.startsWith("eip155:");
  const sameTo = evm ? now.pay_to.toLowerCase() === c.payment.to.toLowerCase() : now.pay_to === c.payment.to;
  const asks = ` Right now the 402 at this URL asks for ${amountText(amount)} on ${publicChainLabel(now.network)} to ${sameTo ? "the address you paid" : now.pay_to}.`;
  return `${asks}${sameTo ? "" : ` This transaction paid ${c.payment.to}, so it may be a payment to another seller.`} The terms can change over time and differ per request.`;
}

/** 購入記録にある取引を、今チェーンで読めなかった時。呼び手の支払いとは言わず、「まだ無い」とも言わない。 */
const recordedText = (r: { on: string; delivered: boolean }, chain: string): Said =>
  yet(
    `This transaction is in vet402's own purchase record, from ${r.on}, and ${r.delivered ? "content came back" : "vet402 does not count it as delivered"}. vet402 could not read it on ${chain} for this answer.`,
    "unknown",
    "Ask again in 30 seconds with the same transaction, or open payment.explorer. If you did not make this payment, find your own transaction hash.",
  );

function ownText(own: NonNullable<SummaryContext["own"]>, ago: string | null, moved: string): Said {
  const came = own.delivered ? "content came back" : "vet402 does not count it as delivered";
  return {
    answer:
      `${moved} This transaction is vet402's own purchase of ${OWN_URL[own.url]}${own.bought ? ` (${own.bought})` : ""} on ${own.on}${ago ? ` (${ago})` : ""}, and ${came}. ` +
      `Unless your wallet is ${own.payer}, it is not your payment and says nothing about yours.`,
    do: "find_your_hash",
    moved: "yes",
    next: findYourHash(own.payer),
  };
}

/** payer を送られていない時は、読んだ送り主が呼び手の財布かを先に見させる。 */
function senderFirst(c: SummaryContext, s: Said, checkHash: boolean): string {
  const from = c.payment.from;
  if (c.payerSent || s.moved !== "yes" || !from) return checkHash ? `${CHECK_HASH} ` : "";
  return `${checkHash ? `${CHECK_HASH} See` : "First see"} whether ${from} is your wallet. If it is not, this may be another wallet's payment, so look for your own transaction hash. `;
}

/** 同じ支払いでも、ブロックの時刻と vet402 の時計は数秒ずれる。並べて出す時だけ、どちらの時計かを言う。 */
const TWO_CLOCKS = "at is the time of the block. record.last_delivered_at is from vet402's own clock, so for the same payment the two can differ by seconds.";

export function afterPaySummary(c: SummaryContext): AfterPaymentSummary {
  const p = c.payment;
  const f = factsOf(c);
  const chain = publicChainLabel(p.network);
  const paidAt = c.paidAt.state === "read" ? c.paidAt.value : null;
  const s = c.own ? ownText(c.own, agoText(paidAt, c.asOf), `${f.amount.is === "read" ? amountText(f.amount.value) : "A payment"} moved on ${chain}${paidAt ? ` at ${paidAt}` : ""}.`) : c.recorded ? recordedText(c.recorded, chain) : said(f, chain, p.network.startsWith("solana:"), noResponse(c), paidAt);
  const last = c.last.state === "read" ? c.last.value : null;
  const live = c.own ? "" : asksNowText(c, s.moved);
  const no402 = live ? NO_402_ASKS_NOW : NO_402;
  const mine = c.own ? "" : senderFirst(c, s, live !== "" && !live.includes("the address you paid"));
  const first = s.next.replace(/^Do not pay again\. /, (lead) => `${lead}${mine}`);
  return {
    answer: `${s.answer}${live}${c.own ? "" : elsewhereText(c.elsewhere, chain)}`,
    do: s.do,
    next: s.next.includes("the 402 you accepted") ? `${first} ${no402}` : first,
    money: {
      ...(paidAt && last ? { about: TWO_CLOCKS } : {}),
      moved: s.moved,
      amount: s.moved === "yes" && f.amount.is === "read" ? amountText(f.amount.value) : null,
      network: p.status === "unsupported_network" ? null : p.network,
      to: s.moved === "yes" && f.to.is === "read" ? f.to.value : null,
      at: paidAt,
      // vet402 の購入を vet402 の最後の値段と比べても、呼び手の支払いの事は何も言わない。
      amount_vs_last_price: c.own ? "not_compared" : f.vsLastPrice,
    },
    record: {
      last_price: f.lastPrice.is === "read" ? amountText(f.lastPrice.value) : null,
      last_paid_to: last?.pay_to ?? null,
      last_delivered_at: last?.delivered_at ?? null,
      tests: testsText(c, chain),
    },
  };
}

/** チェーンか記録を読めなかった時（503）の要約。支払いについては何も言えないので、必ず「まだ払い直さない」。 */
export const AFTER_PAY_UNREAD_SUMMARY: AfterPaymentSummary = {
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
    return paymentNullReason(factsOf(c));
  }
  if (path === "summary.money.at") return lookedReason(c.paidAt);
  if (path === "summary.record.last_price" && c.last.state === "read" && c.last.value) return "could_not_tell";
  if (path.startsWith("summary.record.")) return lookedReason(c.last);
  if (path === "payee.listings_declaring_paid_to") return "not_looked_up";
  if (path === "payee.past_payments") return c.unfinished.payee ? "could_not_read" : c.payee.status === "mismatch" ? "none_found" : "not_looked_up";
  if (path === "payee.paid_to_listed_on") return lookedReason(c.elsewhere);
  if (path === "payee.asks_now") return lookedReason(c.asksNow);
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
