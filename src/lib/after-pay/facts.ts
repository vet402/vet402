// after-pay の要約の材料。読みの結果を 4 つに分けた値（Fact）だけにして渡し、文の側では推測しない（2026-12-28 点検）。
//   read         読めた
//   unread       読もうとして読めなかった・読み終わらなかった
//   out_of_scope vet402 が読まない物・比べる相手が無い物
//   undecided    複数あって 1 つに決められない
import { ledgerAmountOf, tokenAmountOf, type TokenAmount } from "@/lib/answer-summary/amount";
import { amountVsLastPrice, type NullReason } from "@/lib/answer-summary/summary";
import type { SummaryContext } from "./summary";

export type Fact<T> = { is: "read"; value: T } | { is: "unread" } | { is: "out_of_scope" } | { is: "undecided" };

export type ComparedStatus = "match" | "payee_match_asset_unverified" | "past_payee_match" | "mismatch" | "no_declaration";

export type ListingFact = {
  status: ComparedStatus;
  /** 呼び手が払ったと言う URL の掲載か。false は、受取先か取引から vet402 が引いた掲載（払った URL とは限らない）。 */
  fromUrl: boolean;
  /** その掲載が、払った網の受取先を 1 つでも名乗るか。 */
  namesRecipientOnNetwork: boolean;
};

export type AfterPayFacts = {
  /**
   * 取引で起きた事。read: 失敗・未着・渡された財布からの送金が無い・お金が動いた。
   * unread: 成功した取引だが、支払いの送金を読めなかった（無かったとは言わない）。
   */
  payment: Fact<"failed" | "not_found" | "not_from_payer" | "moved">;
  payerSent: boolean;
  /** 支払いの送金はあると分かったが、額を読めなかった。 */
  paymentWithoutAmount: boolean;
  /** 読む資産の名前。 */
  assets: string;
  to: Fact<string>;
  /** out_of_scope: 額は読めたが、桁の分からない資産。 */
  amount: Fact<TokenAmount>;
  /** 同じ宛先への送金が 2 本以上あり、amount はそのうちの 1 本。 */
  oneOfSeveral: boolean;
  listing: Fact<ListingFact>;
  /** vet402 が最後に届いた購入で払った額と、その比べ方。 */
  lastPrice: Fact<TokenAmount>;
  vsLastPrice: "same" | "higher" | "lower" | "not_compared";
};

const read = <T>(value: T): Fact<T> => ({ is: "read", value });

function paymentFact(c: SummaryContext): AfterPayFacts["payment"] {
  const p = c.payment;
  if (p.status === "unsupported_network") return { is: "out_of_scope" };
  if (p.status !== "confirmed") return read(p.status);
  if (p.ambiguous) return { is: "undecided" };
  if (p.to || p.from) return read("moved");
  return c.payerSent && p.payer_found === false ? read("not_from_payer") : { is: "unread" };
}

function amountFact(c: SummaryContext): Fact<TokenAmount> {
  const p = c.payment;
  if (p.ambiguous) return { is: "undecided" };
  if (p.amount === null) return { is: "unread" };
  const amount = tokenAmountOf(p.network, p.asset, p.amount);
  return amount ? read(amount) : { is: "out_of_scope" };
}

function listingFact(c: SummaryContext): AfterPayFacts["listing"] {
  if (c.severalListings) return { is: "undecided" };
  if (c.payee.status === "not_checked") return { is: "unread" };
  if (c.payee.status === "no_listing" || !c.payee.listing) return { is: "out_of_scope" };
  return read({
    status: c.payee.status,
    fromUrl: c.payee.listing.matched_by === "url",
    namesRecipientOnNetwork: c.payee.declared_pay_tos_on_paid_network.length > 0,
  });
}

function lastPriceFact(c: SummaryContext): Fact<TokenAmount> {
  if (c.last.state === "could_not_read") return { is: "unread" };
  if (c.last.state === "not_looked_up" || c.last.value === null) return { is: "out_of_scope" };
  const price = ledgerAmountOf(c.payment.network, c.last.value.asset, c.last.value.amount_units);
  return price ? read(price) : { is: "unread" };
}

/** null の欄の理由を、文と同じ事実から決める。 */
export function paymentNullReason(f: AfterPayFacts): NullReason {
  if (f.payment.is === "out_of_scope") return "not_looked_up";
  return f.payment.is === "read" && f.payment.value !== "moved" ? "none_found" : "could_not_tell";
}

export function factsOf(c: SummaryContext): AfterPayFacts {
  const payment = paymentFact(c);
  const amount = amountFact(c);
  const lastPrice = lastPriceFact(c);
  const comparable = !c.severalTransfers && c.payment.to !== null && amount.is === "read" && lastPrice.is === "read";
  return {
    payment,
    payerSent: c.payerSent,
    paymentWithoutAmount: c.transferUnread,
    assets: (c.payment.assets_read ?? []).join(" or ") || "a stablecoin",
    to: payment.is === "undecided" ? { is: "undecided" } : c.payment.to ? read(c.payment.to) : { is: "unread" },
    amount,
    oneOfSeveral: c.severalTransfers,
    listing: listingFact(c),
    lastPrice,
    vsLastPrice: comparable ? amountVsLastPrice(amount.value, lastPrice.value) : "not_compared",
  };
}
