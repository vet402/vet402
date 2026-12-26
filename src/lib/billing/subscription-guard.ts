// ============================================================
// Stripe の定期契約と Checkout を読み・絞る。checkout・USDC・webhook はここを通す。
// ============================================================
import type Stripe from "stripe";
import { BILLING_PLANS, planFromStripePriceId, type PaidPlan } from "./plans";
import { checkoutDisposition, resolveAccountPlanFromStripe, type StoredPlan } from "./subscription-status";
import { getStripe } from "./stripe";
import { logServerErrorSafe } from "@/lib/util/log-safe";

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
      retrieve: (id: string) => Promise<GuardCheckoutSession>;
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

import { dashboardErrorMessage } from "@/lib/dashboard/errors";

export function subscriptionIsLiving(status: string | null | undefined): boolean {
  if (!status) return false;
  return status !== "canceled" && status !== "incomplete_expired";
}

export function customerIdempotencyKey(accountId: string, email: string): string {
  const normalized = email.toLowerCase().trim();
  return `acct_customer_${accountId}_${normalized}`;
}

export async function listAllSubscriptions(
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

export async function listAllCheckoutSessions(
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

/** 契約番号がまだ空の complete 画面だけ「届いた支払い」として扱う。 */
export function completedSessionsAwaitingSubscription(sessions: GuardCheckoutSession[]): GuardCheckoutSession[] {
  return sessions.filter(
    (s) => s.mode === "subscription" && s.status === "complete" && !s.subscription,
  );
}

export function isCompedProAccount(account: {
  plan: string;
  stripeSubscriptionId: string | null;
  proUntil: Date | null;
  stripeCustomerId?: string | null;
}): boolean {
  return (
    account.plan === "pro" &&
    !account.stripeSubscriptionId &&
    !account.proUntil &&
    !account.stripeCustomerId
  );
}

export type AccountBillingSnapshot = {
  plan: StoredPlan;
  stripeSubscriptionId: string | null;
  alertTwoSubscriptions?: boolean;
};

const PRIMARY_ACTIVE_STATUSES = new Set(["active", "trialing"]);
const PRIMARY_PORTAL_STATUSES = new Set(["past_due", "unpaid", "incomplete", "paused"]);

function livingPoolForPrimaryPick(living: GuardSubscription[]): GuardSubscription[] {
  const activeTrialing = living.filter((s) => PRIMARY_ACTIVE_STATUSES.has(s.status));
  if (activeTrialing.length > 0) return activeTrialing;
  const needsPortal = living.filter((s) => PRIMARY_PORTAL_STATUSES.has(s.status));
  if (needsPortal.length > 0) return needsPortal;
  return living;
}

function pickPrimaryLivingSubscription(
  living: GuardSubscription[],
  storedId: string | null,
): { primary: GuardSubscription; alertTwo: boolean } {
  const pool = livingPoolForPrimaryPick(living);
  const sorted = [...pool].sort((a, b) => a.created - b.created);
  if (living.length <= 1) {
    return { primary: sorted[0]!, alertTwo: false };
  }
  const storedInPool = storedId ? pool.find((s) => s.id === storedId) : null;
  return { primary: storedInPool ?? sorted[0]!, alertTwo: true };
}

function storedSubscriptionMissingFromLiving(
  storedId: string | null | undefined,
  living: GuardSubscription[],
): boolean {
  if (!storedId) return true;
  return !living.some((s) => s.id === storedId);
}

/** Stripe の契約一覧から口座のプランと契約番号を一度に決める（webhook 共通）。 */
export function resolveAccountBillingFromStripeList(input: {
  account: {
    id: string;
    plan: string;
    stripeSubscriptionId: string | null;
    proUntil: Date | null;
    stripeCustomerId?: string | null;
  };
  subscriptions: GuardSubscription[];
  now: Date;
}): AccountBillingSnapshot {
  const living = input.subscriptions.filter((s) => subscriptionIsLiving(s.status));
  const usdcActive =
    input.account.proUntil !== null && input.account.proUntil.getTime() > input.now.getTime();

  if (living.length === 0) {
    if (isCompedProAccount(input.account)) {
      return { plan: "pro", stripeSubscriptionId: null };
    }
    const plan: StoredPlan = usdcActive ? "pro" : "free";
    return { plan, stripeSubscriptionId: null };
  }

  const { primary, alertTwo } = pickPrimaryLivingSubscription(living, input.account.stripeSubscriptionId);
  const pricePlan = planFromSubscription(primary);
  const plan = resolveAccountPlanFromStripe({
    stripeStatus: primary.status,
    pricePlan,
  }).plan;

  return {
    plan,
    stripeSubscriptionId: primary.id,
    ...(alertTwo ? { alertTwoSubscriptions: true } : {}),
  };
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
  | { ok: false; status: 409; error: "checkout_changed_try_again"; detail: string }
  | { ok: false; status: 503; error: "billing_not_configured" | "stripe_unreadable" };

async function expireCheckoutSession(
  reader: StripeGuardReader,
  sessionId: string,
): Promise<"expired" | "complete" | "unreadable"> {
  try {
    await reader.checkout.sessions.expire(sessionId);
    return "expired";
  } catch {
    try {
      const s = await reader.checkout.sessions.retrieve(sessionId);
      if (s.status === "complete") return "complete";
      if (s.status === "expired") return "expired";
      return "unreadable";
    } catch {
      return "unreadable";
    }
  }
}

function subscriptionPaymentPending(): SubscriptionCheckoutResult {
  return {
    ok: false,
    status: 409,
    error: "subscription_payment_pending",
    detail: dashboardErrorMessage("subscription_payment_pending"),
  };
}

function livingSubscriptionsBlockCheckout(
  living: GuardSubscription[],
  storedSubscriptionId: string | null | undefined,
): SubscriptionCheckoutResult | null {
  if (living.length === 0) return null;

  const activeTrialingStoredDead = living.some(
    (s) =>
      (s.status === "active" || s.status === "trialing") &&
      storedSubscriptionMissingFromLiving(storedSubscriptionId, living),
  );
  if (activeTrialingStoredDead) {
    return subscriptionPaymentPending();
  }

  const needsPortal = living.some((s) => checkoutDisposition(s.status) === "use_portal");
  if (needsPortal) {
    return { ok: false, status: 409, error: "update_payment_method" };
  }

  const changeInPlace = living.some((s) => checkoutDisposition(s.status) === "change_in_place");
  if (changeInPlace) {
    return { ok: false, status: 409, error: "update_payment_method" };
  }

  return null;
}

export async function openSubscriptionCheckout(params: {
  reader: StripeGuardReader;
  accountId: string;
  email: string;
  plan: PaidPlan;
  customerId?: string | null;
  storedSubscriptionId?: string | null;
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

  let sessions: GuardCheckoutSession[];
  let subscriptions: GuardSubscription[];
  try {
    sessions = await listAllCheckoutSessions(params.reader, customerId);
    subscriptions = await listAllSubscriptions(params.reader, customerId);
  } catch {
    throw new StripeGuardUnreadableError();
  }

  const living = subscriptions.filter((s) => subscriptionIsLiving(s.status));
  const livingBlock = livingSubscriptionsBlockCheckout(living, params.storedSubscriptionId);
  if (livingBlock) return livingBlock;

  const pendingComplete = completedSessionsAwaitingSubscription(sessions);
  if (pendingComplete.length > 0) {
    return subscriptionPaymentPending();
  }

  const openSubs = openSubscriptionSessions(sessions);
  const samePlanSessions = openSubs.filter((s) => planFromCheckoutSession(s) === params.plan);
  if (samePlanSessions.length > 0) {
    const canonical = pickCanonicalOpenSession(samePlanSessions);
    if (canonical?.url) {
      for (const session of openSubs) {
        if (session.id === canonical.id) continue;
        const outcome = await expireCheckoutSession(params.reader, session.id);
        if (outcome === "complete") return subscriptionPaymentPending();
        if (outcome === "unreadable") throw new StripeGuardUnreadableError();
      }
      return { ok: true, url: canonical.url, customerId };
    }
  }

  for (const session of openSubs) {
    if (planFromCheckoutSession(session) === params.plan) continue;
    const outcome = await expireCheckoutSession(params.reader, session.id);
    if (outcome === "complete") return subscriptionPaymentPending();
    if (outcome === "unreadable") throw new StripeGuardUnreadableError();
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

  try {
    sessions = await listAllCheckoutSessions(params.reader, customerId);
    subscriptions = await listAllSubscriptions(params.reader, customerId);
  } catch {
    throw new StripeGuardUnreadableError();
  }

  const livingAfter = subscriptions.filter((s) => subscriptionIsLiving(s.status));
  const livingAfterBlock = livingSubscriptionsBlockCheckout(livingAfter, params.storedSubscriptionId);
  if (livingAfterBlock) {
    const outcome = await expireCheckoutSession(params.reader, created.id);
    if (outcome === "complete") return subscriptionPaymentPending();
    if (outcome === "unreadable") throw new StripeGuardUnreadableError();
    return livingAfterBlock;
  }

  const openAfter = openSubscriptionSessions(sessions);
  const planOpen = openAfter.filter((s) => planFromCheckoutSession(s) === params.plan);

  for (const session of openAfter) {
    if (planFromCheckoutSession(session) !== params.plan) {
      const outcome = await expireCheckoutSession(params.reader, session.id);
      if (outcome === "complete") return subscriptionPaymentPending();
      if (outcome === "unreadable") throw new StripeGuardUnreadableError();
    }
  }

  const canonical = pickCanonicalOpenSession(planOpen);
  if (!canonical?.url) {
    return {
      ok: false,
      status: 409,
      error: "checkout_changed_try_again",
      detail: dashboardErrorMessage("checkout_changed_try_again"),
    };
  }

  let expiredExtra = false;
  for (const session of planOpen) {
    if (session.id === canonical.id) continue;
    expiredExtra = true;
    const outcome = await expireCheckoutSession(params.reader, session.id);
    if (outcome === "complete") return subscriptionPaymentPending();
    if (outcome === "unreadable") throw new StripeGuardUnreadableError();
  }

  let returnUrl = canonical.url;
  if (expiredExtra) {
    const verified = await params.reader.checkout.sessions.retrieve(canonical.id);
    if (verified.status === "complete") return subscriptionPaymentPending();
    if (verified.status !== "open" || !verified.url) {
      return {
        ok: false,
        status: 409,
        error: "checkout_changed_try_again",
        detail: dashboardErrorMessage("checkout_changed_try_again"),
      };
    }
    returnUrl = verified.url;
  }

  return { ok: true, url: returnUrl, customerId };
}

function mapCheckoutSession(s: Stripe.Checkout.Session): GuardCheckoutSession {
  return {
    id: s.id,
    url: s.url,
    status: s.status,
    mode: s.mode,
    created: s.created,
    customer: sessionCustomerId(s.customer),
    subscription: typeof s.subscription === "string" ? s.subscription : s.subscription?.id ?? null,
    metadata: (s.metadata ?? undefined) as Record<string, string> | undefined,
  };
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
            data: r.data.map((s) => mapCheckoutSession(s)),
            has_more: r.has_more,
          })),
        create: (p) => stripe.checkout.sessions.create(p).then((s) => mapCheckoutSession(s)),
        expire: (id) => stripe.checkout.sessions.expire(id).then((s) => mapCheckoutSession(s)),
        retrieve: (id) => stripe.checkout.sessions.retrieve(id).then((s) => mapCheckoutSession(s)),
      },
    },
    customers: {
      create: (params, opts) => stripe.customers.create(params, opts),
    },
  };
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
    const outcome = await expireCheckoutSession(params.reader, session.id);
    if (outcome === "complete") {
      throw new Error("checkout_already_complete");
    }
    if (outcome === "unreadable") {
      throw new StripeGuardUnreadableError();
    }
  }
}

export async function syncAccountBillingFromStripe(params: {
  reader: StripeGuardReader;
  account: {
    id: string;
    plan: string;
    stripeSubscriptionId: string | null;
    proUntil: Date | null;
    stripeCustomerId: string;
  };
  now?: Date;
}): Promise<AccountBillingSnapshot> {
  let subscriptions: GuardSubscription[];
  try {
    subscriptions = await listAllSubscriptions(params.reader, params.account.stripeCustomerId);
  } catch {
    throw new StripeGuardUnreadableError();
  }
  const snapshot = resolveAccountBillingFromStripeList({
    account: params.account,
    subscriptions,
    now: params.now ?? new Date(),
  });
  if (snapshot.alertTwoSubscriptions) {
    logServerErrorSafe("billing_two_subscriptions", new Error(`account ${params.account.id}`));
  }
  return snapshot;
}

/** pro-open-sweep: 先頭固定行が占めても後ろを回すためのずらし（DB 列は使わない）。 */
export function proOpenSweepRowOffset(nowMs: number): number {
  const hour = Math.floor(nowMs / 3_600_000);
  return hour % 9;
}