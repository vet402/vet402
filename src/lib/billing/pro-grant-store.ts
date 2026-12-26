// ============================================================
// USDC の Pro を付けた直後に、その口座の開いたカードの画面を閉じる。
// カードの側は「画面を作る → 期間を読む」、USDC の側は「期間を書く → 画面を閉じる」。
// どちらも書いてから相手を読むので、同時に来ても、どちらかが必ず相手を見つける。
// ============================================================
import { getAccountById } from "@/lib/db/accounts";
import type { PaymentStore } from "@/lib/payments/core/store";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { isStripeConfigured } from "./plans";
import { getStripe } from "./stripe";
import { CheckoutAlreadyCompleteError, expireOpenSubscriptionCheckouts, stripeReaderFromClient, type StripeGuardReader } from "./subscription-guard";

const CLOSE_TIMEOUT_MS = 8_000;

export type CloseCheckoutsDeps = {
  loadAccount?: (accountId: string) => Promise<{ stripeCustomerId: string | null } | null>;
  /** null は「Stripe を使っていない」。 */
  reader?: () => StripeGuardReader | null;
  timeoutMs?: number;
};

/** 期間はもう付いている。閉じられなくても付与の答えは変えず、人が見る記録を残す。 */
export async function closeCheckoutsOfAccount(accountId: string, deps: CloseCheckoutsDeps = {}): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reader = deps.reader ? deps.reader() : isStripeConfigured() ? stripeReaderFromClient(getStripe()) : null;
    if (!reader) return;
    const work = (async () => {
      const account = await (deps.loadAccount ?? getAccountById)(accountId);
      if (account?.stripeCustomerId) await expireOpenSubscriptionCheckouts({ reader, customerId: account.stripeCustomerId });
    })();
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("close_timeout")), deps.timeoutMs ?? CLOSE_TIMEOUT_MS);
    });
    await Promise.race([work, late]);
  } catch (error) {
    const paidTwice = error instanceof CheckoutAlreadyCompleteError;
    logServerErrorSafe(paidTwice ? "billing_card_and_usdc" : "billing_checkout_left_open", new Error(`account ${accountId}: ${String(error)}`));
  } finally {
    clearTimeout(timer);
  }
}

/** 付与の道は4つ（鍵つき・鍵なし・取り戻し・定時の見回り）。全部この台帳を通すので、ここで包めば抜けが無い。 */
export function closingCheckoutsAfterGrant(
  store: PaymentStore,
  close: (accountId: string) => Promise<void> = closeCheckoutsOfAccount,
): PaymentStore {
  return {
    ...store,
    async fulfillProGrant(key, nowIso, periodDays) {
      const granted = await store.fulfillProGrant(key, nowIso, periodDays);
      if (granted?.extended) {
        const row = await store.get(key).catch(() => null);
        if (row) await close(row.bindingValue);
        else logServerErrorSafe("billing_checkout_left_open", new Error("granted row unreadable"));
      }
      return granted;
    },
    async fulfillOutstandingProGrants(accountId, nowIso, periodDays) {
      const granted = await store.fulfillOutstandingProGrants(accountId, nowIso, periodDays);
      if (granted) await close(accountId);
      return granted;
    },
  };
}
