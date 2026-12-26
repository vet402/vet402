import type { ProKeylessDeps } from "@/lib/billing/pro-keyless-core";

/** カードの契約が無い口座。鍵なし Pro は、口座とカードの側を読めなければ引き落とさないので、読める物を渡す。 */
export const NO_CARD_SIDE: Pick<ProKeylessDeps, "loadAccount" | "stripeLivingCheck" | "expireStripeCheckouts"> = {
  loadAccount: async (id) => ({ id, plan: "free", stripeSubscriptionId: null, stripeCustomerId: null, proUntil: null }),
  stripeLivingCheck: async () => ({ blocked: false }),
  expireStripeCheckouts: async () => {},
};
