// 払う側の「後」: 自分の財布で払った x402 の支払いが、届いたか・払い先は合っていたかを後から確かめる。
// 署名も送金もしない。チェーンは payment-proof の読み手、掲載は x402_endpoints、届いたかは delivery 欄（sellers.json と同じ行）。
// 判定（src/lib/decision/）は呼ばない。ここで返すのは事実の突き合わせと、売り手へ送れる英語の要約だけ。
import type { PaymentProof } from "@/lib/payment-proof/handle";
import type { EndpointRef } from "@/lib/resolve/lookup";
import type { BazaarDeliveryField } from "@/lib/delivery/bazaar-field";
import { canonicalUrl } from "@/lib/ids/canonical";

export const AFTER_PAY_TYPE = "after_pay.v1";
export const AFTER_PAY_DOCS = "https://vet402.com/docs/api";
export const AFTER_PAY_WINDOW_DAYS = 30;

export type AfterPayInput = {
  network: string;
  transaction: string;
  /** 払った財布。渡すとその財布から出た送金だけを読む。 */
  payer: string | null;
  /** 払った URL。無ければ tx の索引、次に受取先の掲載から探す。 */
  url: string | null;
  method: string | null;
};

export type AfterPayListing = {
  url: string;
  method: string;
  declared_pay_to: string | null;
  catalog_status: EndpointRef["catalog_status"];
  /** url = 呼び手の URL / settlement_index = tx の索引 / payee_index = 受取先を掲げる掲載 */
  matched_by: "url" | "settlement_index" | "payee_index";
};

export type AfterPayPayeeStatus = "match" | "mismatch" | "no_listing" | "no_declaration" | "not_checked";
export type AfterPayDeliveryStatus =
  | "delivered"
  | "not_delivered"
  | "mixed"
  | "no_settled_record"
  | "no_paid_record"
  | "not_checked";

export type AfterPayGround =
  | "payment_not_found"
  | "payment_failed"
  | "unsupported_network"
  | "payer_not_in_transaction"
  | "paid_to_not_declared_pay_to"
  | "seller_not_delivering_in_vet402_record"
  | "seller_mixed_delivery_in_vet402_record";

export type AfterPayResult = {
  type: typeof AFTER_PAY_TYPE;
  payment: PaymentProof;
  payee: {
    status: AfterPayPayeeStatus;
    paid_to: string | null;
    listing: AfterPayListing | null;
    /** 受取先を掲げる掲載の件数（payee_index のとき）。 */
    listings_declaring_paid_to: number | null;
  };
  delivery: {
    status: AfterPayDeliveryStatus;
    window_days: number;
    paid_attempts_30d: number | null;
    delivered_30d: number | null;
    settled_not_delivered_30d: number | null;
    delivery_rate_band_30d: string | null;
    last_delivered_at_30d: string | null;
    record_url: string | null;
    note: string | null;
  };
  refund_basis: {
    grounds: AfterPayGround[];
    /** 売り手へそのまま送れる英語の要約。 */
    summary: string;
  };
  as_of: string;
  documentation: string;
};

export type AfterPayDeps = {
  proof: (input: { network: string; transaction: string; payer: string | null }) => Promise<PaymentProof>;
  /** 呼び手の URL（method が null なら GET → POST）の掲載。 */
  listingByUrl: (url: string, method: string | null) => Promise<EndpointRef | null>;
  /** tx の索引（settlements）から引いた掲載。 */
  listingByTx: (tx: string) => Promise<EndpointRef | null>;
  /** payee_id（chain:address）を受取先に掲げる掲載。 */
  listingsByPayee: (payeeId: string) => Promise<EndpointRef[]>;
  /** vet402 の有料購入の記録（直近 30 日）。 */
  delivery: (url: string, method: string) => Promise<BazaarDeliveryField | null>;
  now?: () => Date;
};

/** payee_id = `${network}:${address}`。アドレスに `:` は入らないので最後の `:` で切る。 */
export function splitPartyId(id: string): { network: string; address: string } | null {
  const at = id.lastIndexOf(":");
  if (at <= 0 || at === id.length - 1) return null;
  return { network: id.slice(0, at), address: id.slice(at + 1) };
}

function sameAddress(network: string, a: string, b: string): boolean {
  return network.startsWith("eip155:") ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function partyIdOf(network: string, address: string): string {
  return `${network}:${network.startsWith("eip155:") ? address.toLowerCase() : address}`;
}

function listingOf(ref: EndpointRef, matchedBy: AfterPayListing["matched_by"]): AfterPayListing {
  return {
    url: ref.canonical_url,
    method: ref.method,
    declared_pay_to: ref.payee_id,
    catalog_status: ref.catalog_status,
    matched_by: matchedBy,
  };
}

function comparePayee(payment: PaymentProof, listing: AfterPayListing): AfterPayPayeeStatus {
  if (!listing.declared_pay_to) return "no_declaration";
  const declared = splitPartyId(listing.declared_pay_to);
  if (!declared || !payment.to) return "not_checked";
  if (declared.network.toLowerCase() !== payment.network.toLowerCase()) return "mismatch";
  return sameAddress(payment.network, declared.address, payment.to) ? "match" : "mismatch";
}

function emptyDelivery(status: AfterPayDeliveryStatus, note: string | null): AfterPayResult["delivery"] {
  return {
    status,
    window_days: AFTER_PAY_WINDOW_DAYS,
    paid_attempts_30d: null,
    delivered_30d: null,
    settled_not_delivered_30d: null,
    delivery_rate_band_30d: null,
    last_delivered_at_30d: null,
    record_url: null,
    note,
  };
}

export function deliveryStatusOf(field: BazaarDeliveryField): AfterPayDeliveryStatus {
  const delivered = field.delivered30d;
  const missed = field.settledNotDelivered30d;
  if (delivered > 0 && missed > 0) return "mixed";
  if (delivered > 0) return "delivered";
  if (missed > 0) return "not_delivered";
  return "no_settled_record";
}

async function findListing(
  input: AfterPayInput,
  payment: PaymentProof,
  deps: AfterPayDeps,
): Promise<{ listing: AfterPayListing | null; declaringCount: number | null }> {
  if (input.url) {
    const ref = await deps.listingByUrl(input.url, input.method);
    return { listing: ref ? listingOf(ref, "url") : null, declaringCount: null };
  }
  const byTx = await deps.listingByTx(payment.tx);
  if (byTx) return { listing: listingOf(byTx, "settlement_index"), declaringCount: null };
  if (!payment.to) return { listing: null, declaringCount: null };
  const refs = await deps.listingsByPayee(partyIdOf(payment.network, payment.to));
  if (refs.length === 0) return { listing: null, declaringCount: 0 };
  return { listing: listingOf(refs[0]!, "payee_index"), declaringCount: refs.length };
}

export async function buildAfterPay(input: AfterPayInput, deps: AfterPayDeps): Promise<AfterPayResult> {
  const asOf = (deps.now ?? (() => new Date()))().toISOString();
  const payment = await deps.proof({ network: input.network, transaction: input.transaction, payer: input.payer });
  const grounds: AfterPayGround[] = [];

  if (payment.status !== "confirmed") {
    grounds.push(
      payment.status === "not_found"
        ? "payment_not_found"
        : payment.status === "failed"
          ? "payment_failed"
          : "unsupported_network",
    );
    const delivery = emptyDelivery("not_checked", "The payment is not a confirmed transfer, so delivery was not looked up.");
    const payee = { status: "not_checked" as const, paid_to: null, listing: null, listings_declaring_paid_to: null };
    return finish({ payment, payee, delivery, grounds, asOf, input });
  }
  if (!payment.to) {
    if (input.payer) grounds.push("payer_not_in_transaction");
    const delivery = emptyDelivery("not_checked", "No stablecoin transfer to a recipient was found in this transaction.");
    const payee = { status: "not_checked" as const, paid_to: null, listing: null, listings_declaring_paid_to: null };
    return finish({ payment, payee, delivery, grounds, asOf, input });
  }

  const { listing, declaringCount } = await findListing(input, payment, deps);
  const payeeStatus: AfterPayPayeeStatus = listing ? comparePayee(payment, listing) : "no_listing";
  if (payeeStatus === "mismatch") grounds.push("paid_to_not_declared_pay_to");
  const payee = { status: payeeStatus, paid_to: payment.to, listing, listings_declaring_paid_to: declaringCount };

  let delivery: AfterPayResult["delivery"];
  if (!listing) {
    delivery = emptyDelivery("not_checked", "vet402 lists no endpoint for this URL or recipient.");
  } else if (listing.matched_by === "payee_index" && (declaringCount ?? 0) > 1) {
    delivery = emptyDelivery(
      "not_checked",
      `${declaringCount} listings name this recipient. Pass url to read the delivery record of the one you paid.`,
    );
  } else {
    const field = await deps.delivery(listing.url, listing.method);
    if (!field) {
      delivery = emptyDelivery("no_paid_record", `vet402 has no paid request to this URL in the last ${AFTER_PAY_WINDOW_DAYS} days.`);
    } else {
      const status = deliveryStatusOf(field);
      if (status === "not_delivered") grounds.push("seller_not_delivering_in_vet402_record");
      if (status === "mixed") grounds.push("seller_mixed_delivery_in_vet402_record");
      delivery = {
        status,
        window_days: AFTER_PAY_WINDOW_DAYS,
        paid_attempts_30d: field.paidAttempts30d,
        delivered_30d: field.delivered30d,
        settled_not_delivered_30d: field.settledNotDelivered30d,
        delivery_rate_band_30d: field.deliveryRateBand30d,
        last_delivered_at_30d: field.lastDeliveredAt30d,
        record_url: field.recordUrl,
        note: null,
      };
    }
  }
  return finish({ payment, payee, delivery, grounds, asOf, input });
}

function finish(parts: {
  payment: PaymentProof;
  payee: AfterPayResult["payee"];
  delivery: AfterPayResult["delivery"];
  grounds: AfterPayGround[];
  asOf: string;
  input: AfterPayInput;
}): AfterPayResult {
  return {
    type: AFTER_PAY_TYPE,
    payment: parts.payment,
    payee: parts.payee,
    delivery: parts.delivery,
    refund_basis: { grounds: parts.grounds, summary: refundSummary(parts) },
    as_of: parts.asOf,
    documentation: AFTER_PAY_DOCS,
  };
}

/** 売り手に送れる英語。事実だけを並べ、vet402 の記録と呼び手の主張を混ぜない。 */
export function refundSummary(parts: {
  payment: PaymentProof;
  payee: AfterPayResult["payee"];
  delivery: AfterPayResult["delivery"];
  grounds: AfterPayGround[];
  asOf: string;
  input: AfterPayInput;
}): string {
  const { payment, payee, delivery, grounds } = parts;
  const lines: string[] = [];
  if (payment.status === "not_found") {
    lines.push(`Transaction ${payment.tx} was not found on ${payment.network}. There is no on-chain payment to refund.`);
  } else if (payment.status === "failed") {
    lines.push(`Transaction ${payment.tx} on ${payment.network} failed on chain${payment.block ? ` in block ${payment.block}` : ""}. No funds moved.`);
  } else if (payment.status === "unsupported_network") {
    lines.push(`vet402 does not read ${payment.network}, so transaction ${payment.tx} was not checked.`);
  } else if (!payment.to) {
    lines.push(
      `Transaction ${payment.tx} on ${payment.network} is confirmed${payment.block ? ` in block ${payment.block}` : ""}, but it carries no stablecoin transfer${parts.input.payer ? ` from ${parts.input.payer}` : ""}.`,
    );
  } else {
    lines.push(
      `Payment: transaction ${payment.tx} on ${payment.network}, confirmed in block ${payment.block ?? "unknown"}, moved ${payment.amount ?? "an unknown amount"} atomic units of ${payment.asset ?? "an unknown asset"} from ${payment.from ?? "an unknown sender"} to ${payment.to}.${payment.explorer ? ` Explorer: ${payment.explorer}` : ""}`,
    );
    const l = payee.listing;
    if (payee.status === "match" && l) {
      lines.push(`Recipient: ${payment.to} is the payTo the vet402 catalog lists for ${l.method} ${l.url}.`);
    } else if (payee.status === "mismatch" && l) {
      lines.push(
        `Recipient: the vet402 catalog lists ${l.declared_pay_to} as the payTo for ${l.method} ${l.url}, but this payment went to ${payment.network}:${payment.to}.`,
      );
    } else if (payee.status === "no_declaration" && l) {
      lines.push(`Recipient: the vet402 catalog lists ${l.method} ${l.url} without a payTo, so the recipient was not compared.`);
    } else {
      lines.push(`Recipient: no listing in the vet402 catalog matches this payment, so the recipient was not compared.`);
    }
    if (delivery.status === "delivered" || delivery.status === "not_delivered" || delivery.status === "mixed" || delivery.status === "no_settled_record") {
      lines.push(
        `Delivery record: in the last ${delivery.window_days} days vet402 made ${delivery.paid_attempts_30d} paid requests to this URL itself. Delivered with a non-empty 2xx: ${delivery.delivered_30d}. Paid without that: ${delivery.settled_not_delivered_30d}. Record: ${delivery.record_url}`,
      );
    } else if (delivery.note) {
      lines.push(`Delivery record: ${delivery.note}`);
    }
  }
  if (grounds.includes("paid_to_not_declared_pay_to")) {
    lines.push("Request: this payment went to an address the listing does not name. Please confirm who received it and refund it if it was not meant for this API.");
  } else if (grounds.includes("seller_not_delivering_in_vet402_record")) {
    lines.push("Request: vet402's own paid requests to this URL were settled without a usable response. If my paid request also came back without one, please refund this payment.");
  } else if (grounds.includes("seller_mixed_delivery_in_vet402_record")) {
    lines.push("Request: some of vet402's own paid requests to this URL were settled without a usable response. If my paid request was one of those, please refund this payment.");
  }
  lines.push(`Checked by vet402 at ${parts.asOf}. vet402 read the chain and its own purchase records; it did not see the response this payer received.`);
  return lines.join("\n");
}

/** URL の正規化（掲載の照合用）。https 以外や壊れた URL は null。 */
export function canonicalPaidUrl(raw: string): string | null {
  const c = canonicalUrl(raw);
  return c ? c.url : null;
}
