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
import {
  CheckoutAlreadyCompleteError,
  expireOpenSubscriptionCheckouts,
  listAllSubscriptions,
  stripeReaderFromClient,
  subscriptionIsLiving,
  type StripeGuardReader,
} from "./subscription-guard";

const CLOSE_TIMEOUT_MS = 8_000;

export type CloseCheckoutsDeps = {
  loadAccount?: (accountId: string) => Promise<{ stripeCustomerId: string | null } | null>;
  /** null は「Stripe を使っていない」。 */
  reader?: () => StripeGuardReader | null;
  timeoutMs?: number;
};

/**
 * 期間はもう付いている。閉じられなくても付与の答えは変えず、人が見る記録を残す。
 * カードも払い終わっていれば（払い終わった画面か、生きた契約）billing_card_and_usdc を残す。
 */
export async function closeCheckoutsOfAccount(accountId: string, deps: CloseCheckoutsDeps = {}): Promise<void> {
  const report = (error: unknown) =>
    logServerErrorSafe(
      error instanceof CheckoutAlreadyCompleteError ? "billing_card_and_usdc" : "billing_checkout_left_open",
      new Error(`account ${accountId}: ${String(error)}`),
    );
  // 自分の失敗は自分で記録する。時間切れの後に分かったことも、ここで記録に残る。
  const work = (async () => {
    const reader = deps.reader ? deps.reader() : isStripeConfigured() ? stripeReaderFromClient(getStripe()) : null;
    if (!reader) return;
    const customerId = (await (deps.loadAccount ?? getAccountById)(accountId))?.stripeCustomerId;
    if (!customerId) return;
    await expireOpenSubscriptionCheckouts({ reader, customerId }).catch(report);
    const living = (await listAllSubscriptions(reader, customerId)).filter((s) => subscriptionIsLiving(s.status));
    if (living.length > 0) {
      throw new CheckoutAlreadyCompleteError(`customer ${customerId} subscription ${living.map((s) => s.id).join(",")}`);
    }
  })().catch(report);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      report(new Error("close_timeout"));
      resolve();
    }, deps.timeoutMs ?? CLOSE_TIMEOUT_MS);
  });
  await Promise.race([work, late]);
  clearTimeout(timer);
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
