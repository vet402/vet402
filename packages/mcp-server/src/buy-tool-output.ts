import type { OrderReading, QuoteReading, BuyRouteDecision, BuyFacts } from "./buy-route.js";
import { nothingBoughtAgain } from "./buy-route.js";
import { PAID_CONTENT_DIR_ENV, readPaidContent, type ToolPaymentState } from "./paid-content.js";
import type { BuyToolOutput, BuyNextAction } from "./buy-tool-types.js";
import { fieldsOf, hashFromPay } from "./buy-tool-state.js";

export function pickNextAction(state: ToolPaymentState, response: BuyToolOutput["response"]): BuyNextAction {
  const hasResponse = response !== null && response !== undefined &&
    (response.body_preview?.length ?? 0) > 0;
  if (state === "may_have_paid") return "call_buy_again_same_input";
  if (state === "paid" && hasResponse) return "use_response";
  if (state === "not_paid") return "stop";
  return "ask_human";
}

/** `possible` for what this call paid through Protect. What an earlier order can still give back is not known here. */
function refundStateOf(order: OrderReading, state: ToolPaymentState, signedNow: boolean | null, quote: QuoteReading): BuyToolOutput["refund_state"] {
  if (order.state === "returned") return "returned";
  if (signedNow === true) return "possible";
  if (state === "not_paid") return quote.kind === "no" && quote.reason === "unreadable" ? "unknown" : "none";
  return "unknown";
}

/** The answer when this call bought nothing, or when it is not known yet. */
export function stopOutput(decision: BuyRouteDecision, facts: BuyFacts, quote: QuoteReading, signedNow: boolean | null, notes: string[]): BuyToolOutput {
  const { order } = facts;
  const state: ToolPaymentState = decision.state === "answer" ? "may_have_paid" : decision.state;
  // The state can be "paid" for a purchase without the body or headers of this request.
  const ofPlainRequest = facts.needsBodyOrHeaders && order.other === null && (order.state === "paid" || order.state === "returned");
  const start = nothingBoughtAgain(facts.buyAgain, signedNow)?.summaryStart ?? (ofPlainRequest ? "This call bought nothing." : "");
  return {
    summary: [start, decision.reason, ...notes].filter(Boolean).join(" "),
    payment_state: state,
    route: "none",
    refund_state: refundStateOf(order, state, signedNow, quote),
    spent_usd: 0,
    response: null,
    payment_info_hash: (order.other === null ? order.paymentInfoHash : null) ?? facts.boughtBefore,
    reason_codes: [],
    next_action: pickNextAction(state, null),
  };
}

export async function protectResponseFromPay(
  raw: unknown,
  maxChars: number,
  env: Record<string, string | undefined>,
): Promise<NonNullable<BuyToolOutput["response"]> | null> {
  const p = fieldsOf(raw);
  if (p === null || typeof p.body !== "string" || p.body.length === 0) return null;
  const content = await readPaidContent(new Response(p.body, { headers: { "content-type": "application/json" } }), {
    maxChars,
    reasonCodes: [],
    ...(env[PAID_CONTENT_DIR_ENV] ? { dir: env[PAID_CONTENT_DIR_ENV] } : {}),
  });
  return content;
}

/** What this call signed. Null when it cannot be told. */
export function spentUsdFromPay(raw: unknown, quote: QuoteReading, signedNow: boolean | null): number | null {
  if (signedNow === false) return 0;
  const paid = fieldsOf(raw)?.amount_usd;
  if (typeof paid === "number" && Number.isFinite(paid) && paid > 0) return paid;
  return signedNow === true && quote.kind === "ok" ? quote.amountUsd : null;
}

/** The answer after `protect_pay`. */
export function protectOutput(o: {
  summaryParts: string[];
  state: ToolPaymentState;
  quote: QuoteReading;
  order: OrderReading;
  raw: unknown;
  response: BuyToolOutput["response"];
  signedNow: boolean | null;
  spent: number | null;
  reasonCodes: string[];
}): BuyToolOutput {
  return {
    summary: [...o.summaryParts, ...(o.spent === null ? ["The amount spent could not be confirmed."] : [])].join(" "),
    payment_state: o.state,
    route: "protect",
    refund_state: refundStateOf(o.order, o.state, o.signedNow, o.quote),
    spent_usd: o.spent ?? 0,
    response: o.response,
    payment_info_hash: hashFromPay(o.raw) ?? (o.order.other === null ? o.order.paymentInfoHash : null),
    reason_codes: o.reasonCodes,
    next_action: pickNextAction(o.state, o.response),
  };
}
