/** One purchase: read, decide (buy-route.ts), act, and read again when something changed in between. */
import type { BuyFacts, BuyRouteDecision, OrderReading } from "./buy-route.js";
import { buysDirectAgain, chooseBuyRoute, knownState, nothingBoughtAgain, ORDER_UNREAD, protectNeverUsed, readProtectOrder, readProtectPay, stateAfterProtectPay } from "./buy-route.js";
import { acquireChild, ensureProtectUsedMark, protectNeverUsedFacts } from "./buy-tool-child.js";
import { protectOutput, protectResponseFromPay, spentUsdFromPay, stopOutput } from "./buy-tool-output.js";
import { paidMeanwhile, readBoughtBefore, readBuySnapshot, readEarlier, snapshotToFacts, type BuySnapshot } from "./buy-tool-snapshot.js";
import { holdLateAnswer, takeLateAnswer } from "./buy-tool-state.js";
import type { BuyCallTiming, BuyToolDeps, BuyToolInput, BuyToolOutput } from "./buy-tool-types.js";
import { ceilingNotes, MAX_PER_TX_USD_ENV, resolveMaxPerTxUsd } from "./ceiling.js";
import { resolveEvmPayer } from "./payer.js";
import { releaseSessionSpend, sessionCapUsd, tryReserveSessionSpend } from "./policy-env.js";
import type { ProtectChild } from "./protect-child.js";
import type { ToolPaymentState } from "./paid-content.js";
import { runSafePayTool, type SafePaySigner, type SafePayToolOutput } from "./safe-pay-tool.js";
import { getSpendLedgerSetup } from "./spend-ledger-env.js";

/** Reading again after a resume and once more after a change. A purchase that still moves then is left for later. */
const MAX_PASSES = 4;

type Pass = {
  input: BuyToolInput;
  deps: BuyToolDeps;
  timing: BuyCallTiming;
  decision: BuyRouteDecision;
  facts: BuyFacts;
  snap: BuySnapshot;
  notes: string[];
};
/** Nothing was signed. `again`: what the decision was made from is not so any more. `received`: an earlier order was taken up. */
type Done = BuyToolOutput | "again" | "received";

const stopped = (p: Pass, change: Partial<BuyRouteDecision> = {}, order: OrderReading = p.snap.order, signedNow: boolean | null = false): BuyToolOutput =>
  stopOutput({ ...p.decision, ...change }, { ...p.facts, order }, p.snap.quote, signedNow, p.notes);

async function readOrderNow(child: ProtectChild, url: string, method: string): Promise<OrderReading> {
  const r = await child.call("protect_order", { url, method });
  return r.fault === null ? readProtectOrder(r.answer) : ORDER_UNREAD;
}

const sameReading = (a: OrderReading, b: OrderReading): boolean =>
  a.state !== "unread" && a.state === b.state && (a.other === null) === (b.other === null)
  && (a.paymentInfoHash ?? "").toLowerCase() === (b.paymentInfoHash ?? "").toLowerCase();

/** Undefined signer: the wallet is read here, after the child read it, so that `unchanged()` speaks of both. */
async function signerOf(deps: BuyToolDeps): Promise<SafePaySigner | null> {
  if (deps.signer !== undefined) return deps.signer;
  try {
    return (await resolveEvmPayer(deps.env)).signer;
  } catch {
    return null;
  }
}

export async function runOnce(input: BuyToolInput, deps: BuyToolDeps, timing: BuyCallTiming): Promise<BuyToolOutput> {
  const late = takeLateAnswer(input);
  if (late !== null) return late;

  const ceiling = resolveMaxPerTxUsd(input.max_usd, deps.env[MAX_PER_TX_USD_ENV]);
  const notes = ceilingNotes(ceiling);
  const setup = deps.spendSetup ?? (await getSpendLedgerSetup(deps.env));

  let readAgain = false;
  let last: Pass | null = null;
  for (let i = 0; i < MAX_PASSES; i += 1) {
    const child = await acquireChild(deps);
    const signer = await signerOf(deps);
    const neverFacts = await protectNeverUsedFacts(deps.env);
    const snap = await readBuySnapshot(input, deps, setup, signer, child, neverFacts, readAgain, ceiling.effective);
    const facts = snapshotToFacts(input, deps, snap, timing.callStart);
    const decision = chooseBuyRoute(facts);
    const p: Pass = { input, deps, timing, decision, facts, snap, notes };
    last = p;
    if (decision.act === "stop") return stopped(p);
    const done = decision.act === "direct" ? await payDirect(p) : decision.act === "protect" ? await payThroughProtect(p) : await resume(p);
    if (done === "received") readAgain = true;
    else if (done !== "again") return done;
  }
  return stopped(last!, { state: "may_have_paid", reason: "The records changed while this was read. Try again later." });
}

/** Receives what was bought before. It never buys. */
async function resume(p: Pass): Promise<Done> {
  const { child, order, method } = p.snap;
  if (child === null || !child.unchanged()) return "again";
  const target = p.decision.act === "resume_other" && order.other !== null ? order.other : { url: p.input.url, method };
  const args = { url: target.url, method: target.method, max_usd: p.snap.maxUsd, resume_only: true, privacy_level: "none", relay: "none" };
  const pay = await child.call("protect_pay", args, p.deps.protectCallTimeoutMs);
  if (pay.fault === "changed") return "again";
  // What comes late here is of an earlier order, and the next call can receive it again.
  if (pay.fault !== null) return stopped(p, { state: "may_have_paid" }, order, null);
  return p.decision.act === "resume" ? afterProtectPay(p, child, pay.answer) : "received";
}

/** The state of the money now, for a call that signed nothing. `stateOf` gets what the records say after the wait. */
async function stateNow(p: Pass, stateOf: (earlier: ToolPaymentState) => ToolPaymentState): Promise<ToolPaymentState> {
  const { input, deps, snap, timing } = p;
  const state = stateOf(await readEarlier(input, deps, snap.setup, snap.signer));
  if (state !== "not_paid") return state;
  if (await paidMeanwhile(input, deps, snap.signer, timing.callStart)) return "may_have_paid";
  return snap.boughtBefore === null ? state : "paid";
}

/** From an answer of `protect_pay`, on time or late. The order and the records are read after it. */
async function afterProtectPay(p: Pass, child: ProtectChild, raw: unknown): Promise<BuyToolOutput> {
  const { input, snap, facts, deps, notes } = p;
  const pay = readProtectPay(raw);
  const order = await readOrderNow(child, input.url, snap.method);
  const state = await stateNow(p, (earlier) => stateAfterProtectPay(pay, order, earlier));
  let response: BuyToolOutput["response"] = null;
  try {
    if (state === "paid" && !pay.nothingToResume) response = await protectResponseFromPay(raw, snap.maxChars, deps.env);
  } catch {
    // The purchase stands without its text. Calling again receives it again.
  }
  return protectOutput({
    summaryParts: [nothingBoughtAgain(facts.buyAgain, pay.signedNow)?.summaryStart ?? p.decision.reason, ...notes],
    state, quote: snap.quote, order, raw, response,
    signedNow: pay.signedNow,
    spent: spentUsdFromPay(raw, snap.quote, pay.signedNow),
    reasonCodes: pay.nothingToResume ? ["nothing_to_resume"] : [],
  });
}

async function payThroughProtect(p: Pass): Promise<Done> {
  const { input, deps, facts, snap, timing } = p;
  const { child, method, maxUsd } = snap;
  if (child === null) return "again";
  const marked = await ensureProtectUsedMark(deps.env);
  const order = await readOrderNow(child, input.url, method);
  if (!sameReading(order, snap.order) || !child.unchanged()) return "again";
  const stopHere = async (rule: string, reason: string): Promise<BuyToolOutput> =>
    stopped(p, { rule, state: await stateNow(p, (earlier) => knownState(order, earlier)), reason }, order);
  if (!marked) return stopHere("protect_mark", "A file that vet402 needs before a purchase could not be made.");
  if (!tryReserveSessionSpend(maxUsd, sessionCapUsd(deps.env.VOUCH_SESSION_MAX_USD))) {
    return stopHere("session", "This would go over the limit for this session.");
  }
  /** One time, and only on the word of Protect that this call signed nothing. */
  const settleSession = (raw: unknown): void => {
    if (readProtectPay(raw).signedNow === false) releaseSessionSpend(maxUsd);
  };
  // The payments that were finished when this call started go to Protect by their ids, so no clock decides what came before.
  const finishedIds = timing.callStart?.finishedIds ?? null;
  if (finishedIds === null || (await paidMeanwhile(input, deps, snap.signer, timing.callStart, true))) {
    releaseSessionSpend(maxUsd);
    return "again";
  }
  const args = {
    url: input.url, method, max_usd: maxUsd, call_started_at_ms: timing.startedMs, call_finished_ids: [...finishedIds], privacy_level: "none", relay: "none",
    ...(facts.buyAgain === null || buysDirectAgain(facts) ? {} : { buy_again: facts.buyAgain }),
  };
  const pay = await child.call("protect_pay", args, deps.protectCallTimeoutMs);
  if (pay.fault === "changed") {
    // It was not sent.
    releaseSessionSpend(maxUsd);
    return "again";
  }
  const open = stopped(p, { state: "may_have_paid", reason: "The result of the payment is not known yet." }, snap.order, null);
  if (pay.fault === null) {
    settleSession(pay.answer);
    try {
      return await afterProtectPay(p, child, pay.answer);
    } catch {
      return open;
    }
  }
  if (pay.late !== null) {
    holdLateAnswer(input, open, pay.late.then(async (finished) => {
      if (finished.fault !== null) return null;
      settleSession(finished.answer);
      return afterProtectPay(p, child, finished.answer);
    }));
  }
  return open;
}

async function payDirect(p: Pass): Promise<Done> {
  const { input, deps, snap, timing } = p;
  const child = await acquireChild(deps);
  if (child !== snap.child) return "again";
  if (child === null ? !protectNeverUsed(await protectNeverUsedFacts(deps.env)) : (await readOrderNow(child, input.url, snap.method)).state !== "none" || !child.unchanged()) return "again";
  const out = await (deps.runSafePay ?? runSafePayTool)(
    {
      url: input.url, method: snap.method as "GET" | "POST", body: input.body, contentType: input.content_type, headers: input.headers,
      maxUsd: snap.maxUsd, fallback: "off", maxContentChars: snap.maxChars,
    },
    {
      env: deps.env, signer: snap.signer, fetch: deps.fetch, spendLedger: snap.setup.ledger, ...deps.safePay,
      ...(timing.callStart === undefined ? {} : { callStart: timing.callStart }),
    },
  );
  deps.onDirect?.(out);
  return directOutput(out, p, (await readBoughtBefore(input, deps, snap.signer))?.number ?? null);
}

function directOutput(out: SafePayToolOutput, p: Pass, bought: string | null): BuyToolOutput {
  // Refused: what the caller wanted to buy again was still bought before.
  const refusedAgain = out.payment_state === "not_paid" && p.facts.boughtBefore !== null;
  const state = refusedAgain ? "paid" : out.payment_state;
  const arrived = state === "paid" && (out.response?.body_preview?.length ?? 0) > 0;
  return {
    summary: [refusedAgain ? nothingBoughtAgain(p.facts.buyAgain, false)?.summaryStart : p.decision.reason, out.summary, ...p.notes].filter(Boolean).join(" "),
    payment_state: state,
    route: "direct",
    refund_state: "none",
    spent_usd: out.spent_usd,
    response: out.response ?? null,
    payment_info_hash: bought,
    reason_codes: out.reason_codes ?? [],
    next_action: arrived ? "use_response" : state === "may_have_paid" ? "call_buy_again_same_input" : state === "not_paid" ? "stop" : "ask_human",
  };
}
