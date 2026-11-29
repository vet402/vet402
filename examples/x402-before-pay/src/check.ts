// A counterparty check that runs inside x402Client.onBeforePaymentCreation.
// x402 calls the hook after it has picked the payment requirement and before it signs.
// Returning { abort: true, reason } stops the payment, so nothing is signed or sent.
import type { x402Client } from "@x402/fetch";
import type { PaymentCreationContext } from "@x402/core/client";
import { check, type CheckResult } from "vet402";

export type Verdict = { allow: true } | { allow: false; reason: string };

/** Any function with this shape plugs in. vet402 is one implementation. */
export type CounterpartyCheck = (ctx: PaymentCreationContext) => Promise<Verdict>;

/** What to do with a vet402 answer. Kept apart from the network call so it can be tested. */
export function verdictFromVet402(r: CheckResult, ctx: PaymentCreationContext): Verdict {
  if (r.recommendation === "BLOCK") {
    return { allow: false, reason: `vet402 BLOCK ${r.reasonCodes.join(",")}`.trim() };
  }
  if (r.recommendation === "UNKNOWN") return { allow: true }; // no record. Change this line to make it abort.
  const t = r.verifiedTerms; // payTo, amount and network of the last purchase where content came back
  const req = ctx.selectedRequirements;
  if (t && t.network === req.network && t.pay_to.toLowerCase() !== req.payTo.toLowerCase()) {
    return { allow: false, reason: "payTo differs from the last delivered purchase on this network" };
  }
  return { allow: true }; // ALLOW and WARN pass. Change this line to make WARN abort.
}

export const vet402Check: CounterpartyCheck = async (ctx) => {
  const url = ctx.paymentRequired.resource?.url;
  if (!url) return { allow: false, reason: "402 response has no resource url" };
  return verdictFromVet402(await check(url), ctx);
};

/** Registers the check on the client. A check that throws or times out aborts by default. */
export function withCounterpartyCheck(
  client: x402Client,
  checkFn: CounterpartyCheck,
  opts: { timeoutMs?: number; onTimeout?: "abort" | "allow" } = {},
): x402Client {
  const { timeoutMs = 3000, onTimeout = "abort" } = opts;
  return client.onBeforePaymentCreation(async (ctx) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<Verdict>((resolve) => {
      timer = setTimeout(
        () => resolve(onTimeout === "abort" ? { allow: false, reason: "counterparty check timed out" } : { allow: true }),
        timeoutMs,
      );
    });
    const v = await Promise.race([
      checkFn(ctx).catch((e: unknown): Verdict => ({ allow: false, reason: `counterparty check failed: ${String(e)}` })),
      timedOut,
    ]);
    clearTimeout(timer);
    if (!v.allow) return { abort: true, reason: v.reason };
  });
}
