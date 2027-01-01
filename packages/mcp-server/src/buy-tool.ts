/**
 * MCP tool `buy`: one purchase through Protect when it applies, otherwise through safe_pay with fallback off.
 */
import { buyEntryOn } from "./protect-child.js";
import { runOnce } from "./buy-tool-run.js";
import { BuyInputError, inOrder, requestKey, shareRunning, takeLateAnswerOfRequest, validateBuyAgain, validateBuyBody } from "./buy-tool-state.js";
import type { BuyToolDeps, BuyToolInput, BuyToolOutput } from "./buy-tool-types.js";
import { getSpendLedgerSetup, paymentCallStart } from "./spend-ledger-env.js";

export type { BuyRefund, BuyNextAction, BuyRoute, BuyRefundState, BuyToolInput, BuyToolOutput, BuyToolDeps } from "./buy-tool-types.js";
export { BuyInputError, validateBuyBody };
export { resetBuyToolStateForTests } from "./buy-tool-state.js";
export { protectUsedMarkPath } from "./buy-journal.js";

/**
 * Two calls that are the same in every input share one answer. Two for the same request with other limits go one after
 * the other: each decides by its own limits, and the second one sees what the first one did.
 */
export async function runBuyTool(input: BuyToolInput, deps: BuyToolDeps): Promise<BuyToolOutput> {
  const wrong = validateBuyBody(input.method ?? "GET", input.body) ?? validateBuyAgain(input);
  if (wrong !== null) throw new BuyInputError(wrong);
  return shareRunning(input, async () => {
    const spendSetup = deps.spendSetup ?? (await getSpendLedgerSetup(deps.env));
    // Before waiting for the other call, so that what it pays counts as paid during this one.
    const { callStart } = await paymentCallStart(spendSetup);
    const timing = { callStart, startedMs: callStart?.atMs ?? Date.now() };
    return inOrder(requestKey(input), () => runOnce(input, { ...deps, spendSetup }, timing));
  });
}

/**
 * For the other tools of this server that pay: the answer of an earlier `buy` for the same request that did not reach
 * the caller, or that is still awaited. When there is one, give it back and pay nothing. Null when the entry is off.
 */
export function takeUndeliveredBuyAnswer(
  input: { url: string; method?: string; body?: string; headers?: Record<string, string> },
  env: Record<string, string | undefined>,
): BuyToolOutput | null {
  if (!buyEntryOn(env)) return null;
  const out = takeLateAnswerOfRequest(input);
  return out === null ? null : { ...out, summary: `This is the answer of an earlier buy call for the same request. This call signed nothing. ${out.summary}` };
}
