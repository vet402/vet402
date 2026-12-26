// ============================================================
// Stripe の定期契約と Checkout を読み・絞る。checkout・USDC・webhook はここを通す。
// ============================================================
import type Stripe from "stripe";
import { BILLING_PLANS, planFromStripePriceId, type PaidPlan } from "./plans";
import { checkoutDisposition, resolveAccountPlanFromStripe, type StoredPlan } from "./subscription-status";
import { getStripe } from "./stripe";
import { effectivePlanForKey } from "./pro-usdc-plan";
import { logServerInfoSafe } from "@/lib/util/log-safe";

export type GuardSubscription = {
  id: string;
  status: string;
  created: number;
  items: { data: { price?: { id?: string } }[] };
  metadata?: Record<string, string>;
};

export type GuardCheckoutSession = {
  id: string;
  url: string | null;
  status: string | null;
  mode: string | null;
  created: number;
  customer: string | null;
  subscription: string | null;
  metadata?: Record<string, string>;
};

export type StripeGuardReader = {
  subscriptions: {
    list: (params: {
      customer: string;
      status?: Stripe.SubscriptionListParams["status"];
      limit: number;
      starting_after?: string;
    }) => Promise<{ data: GuardSubscription[]; has_more: boolean }>;
    retrieve: (id: string) => Promise<GuardSubscription>;
  };
  checkout: {
    sessions: {
      list: (params: {
        customer: string;
        limit: number;
        starting_after?: string;
      }) => Promise<{ data: GuardCheckoutSession[]; has_more: boolean }>;
      create: (params: Stripe.Checkout.SessionCreateParams) => Promise<GuardCheckoutSession>;
      expire: (id: string) => Promise<GuardCheckoutSession>;
    };
  };
  customers: {
    create: (
      params: Stripe.CustomerCreateParams,
      options?: { idempotencyKey?: string },
    ) => Promise<{ id: string }>;
  };
};

export class StripeGuardUnreadableError extends Error {
  constructor(message = "stripe_unreadable") {
    super(message);
  }
}

export function subscriptionIsLiving(status: string | null | undefined): boolean {
  if (!status) return false;
  return status !== "canceled" && status !== "incomplete_expired";
}

export function customerIdempotencyKey(accountId: string, email: string): string {
  const normalized = email.toLowerCase().trim();
  return `acct_customer_${accountId}_${normalized}`;
}

async function listAllSubscriptions(
  reader: StripeGuardReader,
  customerId: string,
): Promise<GuardSubscription[]> {
  const out: GuardSubscription[] = [];
  let startingAfter: string | undefined;
  for (;;) {
    const page = await reader.subscriptions.list({
      customer: customerId,
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    out.push(...page.data);
    if (!page.has_more || page.data.length === 0) break;
    startingAfter = page.data[page.data.length - 1]!.id;
  }
  return out;
}

async function listAllCheckoutSessions(
  reader: StripeGuardReader,
  customerId: string,
): Promise<GuardCheckoutSession[]> {
  const out: GuardCheckoutSession[] = [];
  let startingAfter: string | undefined;
  for (;;) {
    const page = await reader.checkout.sessions.list({
      customer: customerId,
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    out.push(...page.data);
    if (!page.has_more || page.data.length === 0) break;
    startingAfter = page.data[page.data.length - 1]!.id;
  }
  return out;
}

function planFromSubscription(sub: GuardSubscription): PaidPlan | null {
  const priceId = sub.items.data[0]?.price?.id;
  return priceId ? planFromStripePriceId(priceId) : null;
}

function planFromCheckoutSession(session: GuardCheckoutSession): PaidPlan | null {
  const meta = session.metadata?.plan;
  if (meta === "pro" || meta === "scale") return meta;
  return null;
}

function sessionCustomerId(customer: string | Stripe.Customer | Stripe.DeletedCustomer | null): string | null {
  if (typeof customer === "string") return customer;
  if (customer && typeof customer === "object" && "id" in customer) return customer.id;
  return null;
}

function compareSessionsOldest(a: GuardCheckoutSession, b: GuardCheckoutSession): number {
  if (a.created !== b.created) return a.created - b.created;
  return a.id.localeCompare(b.id);
}

export function pickCanonicalOpenSession(sessions: GuardCheckoutSession[]): GuardCheckoutSession | null {
  const open = sessions.filter((s) => s.mode === "subscription" && s.status === "open" && s.url);
  if (open.length === 0) return null;
  open.sort(compareSessionsOldest);
  return open[0] ?? null;
}

export function openSubscriptionSessions(sessions: GuardCheckoutSession[]): GuardCheckoutSession[] {
  return sessions.filter((s) => s.mode === "subscription" && s.status === "open");
}

export function completedSubscriptionSessionsWithoutSub(
  sessions: GuardCheckoutSession[],
  livingSubIds: Set<string>,
): GuardCheckoutSession[] {
  return sessions.filter(
    (s) =>
      s.mode === "subscription" &&
      s.status === "complete" &&
      (!s.subscription || !livingSubIds.has(s.subscription)),
  );
}

export async function ensureStripeCustomer(params: {
  reader: StripeGuardReader;
  accountId: string;
  email: string;
  customerId?: string | null;
}): Promise<string> {
  if (params.customerId) return params.customerId;
  const created = await params.reader.customers.create(
    { email: params.email, metadata: { accountId: params.accountId } },
    { idempotencyKey: customerIdempotencyKey(params.accountId, params.email) },
  );
  return created.id;
}

export function subscriptionCheckoutUrls(kind: "subscription" | "prepaid"): {
  success: string;
  cancel: string;
} {
  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  return {
    success: `${appUrl}/dashboard/billing?checkout=success&kind=${kind}`,
    cancel: `${appUrl}/dashboard/billing?checkout=cancelled`,
  };
}

export type SubscriptionCheckoutResult =
  | { ok: true; url: string; customerId: string }
  | { ok: false; status: 409; error: "update_payment_method" }
  | { ok: false; status: 409; error: "subscription_payment_pending"; detail: string }
  | { ok: false; status: 503; error: "billing_not_configured" | "stripe_unreadable" };

export async function openSubscriptionCheckout(params: {
  reader: StripeGuardReader;
  accountId: string;
  email: string;
  plan: PaidPlan;
  customerId?: string | null;
}): Promise<SubscriptionCheckoutResult> {
  const priceId = BILLING_PLANS[params.plan].stripePriceId();
  if (!priceId) return { ok: false, status: 503, error: "billing_not_configured" };

  let customerId: string;
  try {
    customerId = await ensureStripeCustomer({
      reader: params.reader,
      accountId: params.accountId,
      email: params.email,
      customerId: params.customerId,
    });
  } catch {
    throw new StripeGuardUnreadableError();
  }

  let subscriptions: GuardSubscription[];
  let sessions: GuardCheckoutSession[];
  try {
    subscriptions = await listAllSubscriptions(params.reader, customerId);
    sessions = await listAllCheckoutSessions(params.reader, customerId);
  } catch {
    throw new StripeGuardUnreadableError();
  }

  const living = subscriptions.filter((s) => subscriptionIsLiving(s.status));
  if (living.length > 0) {
    const primary = living.sort((a, b) => a.created - b.created)[0]!;
    const disp = checkoutDisposition(primary.status);
    if (disp === "use_portal") {
      return { ok: false, status: 409, error: "update_payment_method" };
    }
    if (disp === "change_in_place") {
      return { ok: false, status: 409, error: "update_payment_method" };
    }
  }

  const livingIds = new Set(living.map((s) => s.id));
  const pendingComplete = completedSubscriptionSessionsWithoutSub(sessions, livingIds);
  if (pendingComplete.length > 0) {
    return {
      ok: false,
      status: 409,
      error: "subscription_payment_pending",
      detail:
        "Payment received. Your plan updates here in a moment. You do not need to pay again.",
    };
  }

  const openSubs = openSubscriptionSessions(sessions);
  const samePlanSessions = openSubs.filter((s) => planFromCheckoutSession(s) === params.plan);
  if (samePlanSessions.length > 0) {
    const canonical = pickCanonicalOpenSession(samePlanSessions);
    if (canonical?.url) {
      for (const session of samePlanSessions) {
        if (session.id !== canonical.id) {
          try {
            await params.reader.checkout.sessions.expire(session.id);
          } catch {
            throw new StripeGuardUnreadableError();
          }
        }
      }
      return { ok: true, url: canonical.url, customerId };
    }
  }

  for (const session of openSubs) {
    if (planFromCheckoutSession(session) !== params.plan) {
      try {
        await params.reader.checkout.sessions.expire(session.id);
      } catch {
        throw new StripeGuardUnreadableError();
      }
    }
  }

  const urls = subscriptionCheckoutUrls("subscription");
  let created: GuardCheckoutSession;
  try {
    created = await params.reader.checkout.sessions.create({
      mode: "subscription",
      customer: customerId,
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: urls.success,
      cancel_url: urls.cancel,
      metadata: { accountId: params.accountId, plan: params.plan },
      subscription_data: { metadata: { accountId: params.accountId, plan: params.plan } },
    });
  } catch {
    throw new StripeGuardUnreadableError();
  }

  if (!created.url) throw new StripeGuardUnreadableError();

  let afterSessions: GuardCheckoutSession[];
  try {
    afterSessions = await listAllCheckoutSessions(params.reader, customerId);
  } catch {
    throw new StripeGuardUnreadableError();
  }
  const openAfter = openSubscriptionSessions(afterSessions);
  if (openAfter.length <= 1 && openAfter[0]?.id === created.id) {
    return { ok: true, url: created.url, customerId };
  }

  const canonical = pickCanonicalOpenSession(openAfter);
  for (const session of openAfter) {
    if (canonical && session.id !== canonical.id) {
      try {
        await params.reader.checkout.sessions.expire(session.id);
      } catch (error) {
        const msg = error instanceof Error ? error.message : "";
        if (msg.includes("complete")) {
          return {
            ok: false,
            status: 409,
            error: "subscription_payment_pending",
            detail:
              "Payment received. Your plan updates here in a moment. You do not need to pay again.",
          };
        }
        throw new StripeGuardUnreadableError();
      }
    }
  }

  const url = canonical?.url ?? created.url;
  if (!url) throw new StripeGuardUnreadableError();
  return { ok: true, url, customerId };
}

export function stripeReaderFromClient(stripe: Stripe): StripeGuardReader {
  return {
    subscriptions: {
      list: (p) =>
        stripe.subscriptions.list(p).then((r) => ({
          data: r.data as GuardSubscription[],
          has_more: r.has_more,
        })),
      retrieve: (id) => stripe.subscriptions.retrieve(id).then((s) => s as GuardSubscription),
    },
    checkout: {
      sessions: {
        list: (p) =>
          stripe.checkout.sessions.list(p).then((r) => ({
            data: r.data.map((s) => ({
              id: s.id,
              url: s.url,
              status: s.status,
              mode: s.mode,
              created: s.created,
              customer: sessionCustomerId(s.customer),
              subscription:
                typeof s.subscription === "string" ? s.subscription : s.subscription?.id ?? null,
              metadata: (s.metadata ?? undefined) as Record<string, string> | undefined,
            })),
            has_more: r.has_more,
          })),
        create: (p) =>
          stripe.checkout.sessions.create(p).then((s) => ({
            id: s.id,
            url: s.url,
            status: s.status,
            mode: s.mode,
            created: s.created,
            customer: sessionCustomerId(s.customer),
            subscription:
              typeof s.subscription === "string" ? s.subscription : s.subscription?.id ?? null,
            metadata: (s.metadata ?? undefined) as Record<string, string> | undefined,
          })),
        expire: (id) =>
          stripe.checkout.sessions.expire(id).then((s) => ({
            id: s.id,
            url: s.url,
            status: s.status,
            mode: s.mode,
            created: s.created,
            customer: sessionCustomerId(s.customer),
            subscription:
              typeof s.subscription === "string" ? s.subscription : s.subscription?.id ?? null,
            metadata: (s.metadata ?? undefined) as Record<string, string> | undefined,
          })),
      },
    },
    customers: {
      create: (params, opts) => stripe.customers.create(params, opts),
    },
  };
}

export function defaultStripeReader(): StripeGuardReader {
  return stripeReaderFromClient(getStripe());
}

export type UsdcStripeGuardResult =
  | { blocked: true; kind: "stripe_pro_active" }
  | { blocked: false }
  | { blocked: true; kind: "unreadable" };

export async function usdcBlockedByLivingStripeSubscription(params: {
  reader: StripeGuardReader | null;
  customerId: string | null;
}): Promise<UsdcStripeGuardResult> {
  if (!params.reader || !params.customerId) return { blocked: false };
  try {
    const subs = await listAllSubscriptions(params.reader, params.customerId);
    if (subs.some((s) => subscriptionIsLiving(s.status))) {
      return { blocked: true, kind: "stripe_pro_active" };
    }
    return { blocked: false };
  } catch {
    return { blocked: true, kind: "unreadable" };
  }
}

export async function expireOpenSubscriptionCheckouts(params: {
  reader: StripeGuardReader;
  customerId: string;
}): Promise<void> {
  const sessions = await listAllCheckoutSessions(params.reader, params.customerId);
  for (const session of openSubscriptionSessions(sessions)) {
    try {
      await params.reader.checkout.sessions.expire(session.id);
    } catch (error) {
      const msg = error instanceof Error ? error.message : "";
      if (msg.includes("complete")) {
        throw new Error("checkout_already_complete");
      }
      throw error;
    }
  }
}

export type WebhookPlanUpdate = {
  plan: StoredPlan;
  stripeSubscriptionId: string | null;
  alertTwoSubscriptions?: boolean;
};

export function applySubscriptionToAccount(input: {
  account: {
    id: string;
    plan: string;
    stripeSubscriptionId: string | null;
    proUntil: Date | null;
  };
  subscription: GuardSubscription;
  now: Date;
}): WebhookPlanUpdate {
  const pricePlan = planFromSubscription(input.subscription);
  const resolved = resolveAccountPlanFromStripe({
    stripeStatus: input.subscription.status,
    pricePlan,
  });

  const clearId =
    input.subscription.status === "canceled" ||
    input.subscription.status === "incomplete_expired";

  const storedId = input.account.stripeSubscriptionId;
  const incomingId = input.subscription.id;

  let plan = resolved.plan;
  const usdcActive =
    input.account.proUntil !== null && input.account.proUntil.getTime() > input.now.getTime();
  if (usdcActive && clearId) {
    plan = effectivePlanForKey({
      keyPlan: input.account.plan,
      proUntil: input.account.proUntil,
      stripeSubscriptionId: storedId,
      now: input.now,
    }) as StoredPlan;
  }

  if (storedId && storedId !== incomingId && subscriptionIsLiving(input.subscription.status)) {
    if (storedId !== incomingId) {
      logServerInfoSafe("billing_two_subscriptions", { accountId: input.account.id });
      return {
        plan: effectivePlanForKey({
          keyPlan: input.account.plan,
          proUntil: input.account.proUntil,
          stripeSubscriptionId: storedId,
          now: input.now,
        }) as StoredPlan,
        stripeSubscriptionId: storedId,
        alertTwoSubscriptions: true,
      };
    }
  }

  if (storedId && storedId !== incomingId && clearId) {
    return {
      plan: effectivePlanForKey({
        keyPlan: input.account.plan,
        proUntil: input.account.proUntil,
        stripeSubscriptionId: storedId,
        now: input.now,
      }) as StoredPlan,
      stripeSubscriptionId: storedId,
    };
  }

  if (subscriptionIsLiving(input.subscription.status)) {
    if (storedId && storedId !== incomingId) {
      logServerInfoSafe("billing_two_subscriptions", { accountId: input.account.id });
      return {
        plan: effectivePlanForKey({
          keyPlan: input.account.plan,
          proUntil: input.account.proUntil,
          stripeSubscriptionId: storedId,
          now: input.now,
        }) as StoredPlan,
        stripeSubscriptionId: storedId,
        alertTwoSubscriptions: true,
      };
    }
    return {
      plan,
      stripeSubscriptionId: incomingId,
    };
  }

  return {
    plan,
    stripeSubscriptionId: clearId ? null : incomingId,
  };
}

/** pro-open-sweep: 先頭固定行が占めても後ろを回すためのずらし（DB 列は使わない）。 */
export function proOpenSweepRowOffset(nowMs: number): number {
  const hour = Math.floor(nowMs / 3_600_000);
  return hour % 9;
}