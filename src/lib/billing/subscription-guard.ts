// ============================================================
// Stripe の定期契約と Checkout を読み・絞る。checkout・USDC・webhook はここを通す。
// ============================================================
import type Stripe from "stripe";
import { billingBaseUrl } from "./base-url";
import { BILLING_PLANS, planFromStripePriceId, type PaidPlan } from "./plans";
import { checkoutDisposition, resolveAccountPlanFromStripe, type StoredPlan } from "./subscription-status";
import { dashboardErrorMessage } from "@/lib/dashboard/errors";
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

/** 払われている契約の価格が、Pro とも Scale とも読めない。読めない時と同じく、口座の権利は変えない。 */
export class UnknownStripePriceError extends StripeGuardUnreadableError {
  constructor(detail: string) {
    super(`stripe_price_unknown ${detail}`);
  }
}

/** カードの定期の支払いが、もう済んでいた（払い終わった画面か、生きた契約がある）。detail は人が調べるための番号。 */
export class CheckoutAlreadyCompleteError extends Error {
  constructor(detail?: string) {
    super(detail ? `checkout_already_complete ${detail}` : "checkout_already_complete");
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
  return account.plan === "pro" && !account.stripeSubscriptionId && !account.proUntil;
}

export type AccountBillingSnapshot = {
  plan: StoredPlan;
  stripeSubscriptionId: string | null;
  alertTwoSubscriptions?: boolean;
};

const PRIMARY_ACTIVE_STATUSES = new Set(["active", "trialing"]);
/** 有料のプランを持てる状態（subscription-status.ts と同じ）。この時に価格が読めなければ、free とは決めない。 */
const PLAN_KEEPING_STATUSES = new Set(["active", "trialing", "past_due"]);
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
    if (usdcActive) {
      return { plan: "pro", stripeSubscriptionId: null };
    }
    if (input.account.stripeSubscriptionId) {
      return { plan: input.account.plan as StoredPlan, stripeSubscriptionId: input.account.stripeSubscriptionId };
    }
    return { plan: "free", stripeSubscriptionId: null };
  }

  const { primary, alertTwo } = pickPrimaryLivingSubscription(living, input.account.stripeSubscriptionId);
  const pricePlan = planFromSubscription(primary);
  if (pricePlan === null && PLAN_KEEPING_STATUSES.has(primary.status)) {
    throw new UnknownStripePriceError(`account ${input.account.id} subscription ${primary.id}`);
  }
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
  const appUrl = billingBaseUrl();
  return {
    success: `${appUrl}/dashboard/billing?checkout=success&kind=${kind}`,
    cancel: `${appUrl}/dashboard/billing?checkout=cancelled`,
  };
}

export type SubscriptionCheckoutResult =
  | { ok: true; url: string; customerId: string; sessionId: string }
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

export type CloseOpenSubscriptionSessionsResult = {
  /** 払い終わった画面があった。閉じようとして分かった物と、もう complete で契約番号がまだ空の物の両方。 */
  complete: boolean;
  completeIds: string[];
  unreadable: boolean;
  closedOthers: boolean;
};

/**
 * keepId 以外の subscription Checkout を全部閉じる。払い終わった画面が1つでもあれば complete を立て、輪は止めない。
 * open だけを見ると、直前に払い終わった画面（契約がまだ一覧に出ない）を見落とし、USDC と二重に受け取ってしまう。
 * known は、一覧に出ていなくても在ると分かっている画面（いま作った物など）。一覧が読めない時も、それは閉じる。
 */
export async function closeOpenSubscriptionSessions(
  reader: StripeGuardReader,
  customerId: string,
  keepId: string | null,
  known: string[] = [],
  knownSubscriptionIds: string[] = [],
): Promise<CloseOpenSubscriptionSessionsResult> {
  const completeIds = new Set<string>();
  let unreadable = false;
  let closedOthers = false;
  const ids = new Set(known);
  const knownSubs = new Set(knownSubscriptionIds);
  try {
    const listed = await listAllCheckoutSessions(reader, customerId);
    for (const s of openSubscriptionSessions(listed)) ids.add(s.id);
    for (const s of completedSessionsAwaitingSubscription(listed)) completeIds.add(s.id);
    for (const s of listed) {
      if (s.mode !== "subscription" || s.status !== "complete" || !s.subscription) continue;
      if (knownSubs.has(s.subscription)) continue;
      try {
        const sub = await reader.subscriptions.retrieve(s.subscription);
        if (subscriptionIsLiving(sub.status)) completeIds.add(s.id);
      } catch {
        unreadable = true;
      }
    }
  } catch {
    unreadable = true;
  }
  for (const id of ids) {
    if (id === keepId) continue;
    closedOthers = true;
    let outcome = await expireCheckoutSession(reader, id);
    if (outcome === "unreadable") outcome = await expireCheckoutSession(reader, id);
    if (outcome === "complete") completeIds.add(id);
    else if (outcome === "unreadable") {
      unreadable = true;
      // 払える画面が残ったかもしれない。答えの種類によらず、人が見る記録を残す。
      logServerErrorSafe("billing_checkout_left_open", new Error(`customer ${customerId} session ${id}`));
    }
  }
  return { complete: completeIds.size > 0, completeIds: [...completeIds], unreadable, closedOthers };
}

type CheckoutCloseDecision = {
  keepId: string | null;
  result: SubscriptionCheckoutResult;
  known?: string[];
  knownSubscriptionIds?: string[];
  verifyKeepAfterClose?: boolean;
};

/** 答えを返す唯一の道。返す1枚のほかは閉じ、断る時は1枚も残さない。 */
async function finishSubscriptionCheckout(
  reader: StripeGuardReader,
  customerId: string,
  decision: CheckoutCloseDecision,
): Promise<SubscriptionCheckoutResult> {
  const { result, keepId } = decision;
  const knownSubs = decision.knownSubscriptionIds ?? [];
  const refuse = async (known: string[]): Promise<SubscriptionCheckoutResult> => {
    const last = await closeOpenSubscriptionSessions(reader, customerId, null, known, knownSubs);
    if (last.complete) return subscriptionPaymentPending();
    throw new StripeGuardUnreadableError();
  };
  const closed = await closeOpenSubscriptionSessions(reader, customerId, keepId, decision.known, knownSubs);
  if (closed.complete) {
    if (keepId) await closeOpenSubscriptionSessions(reader, customerId, null, [keepId], knownSubs);
    return subscriptionPaymentPending();
  }
  if (closed.unreadable) {
    if (keepId) return refuse([keepId]);
    throw new StripeGuardUnreadableError();
  }
  if (!result.ok) {
    if (result.error === "stripe_unreadable") throw new StripeGuardUnreadableError();
    return result;
  }

  const verifyKeep =
    decision.verifyKeepAfterClose ?? (closed.closedOthers && keepId !== null);
  if (verifyKeep && keepId) {
    let verified: GuardCheckoutSession;
    try {
      verified = await reader.checkout.sessions.retrieve(keepId);
    } catch {
      return refuse([keepId]);
    }
    if (verified.status === "complete") return subscriptionPaymentPending();
    if (verified.status !== "open" || !verified.url) {
      return {
        ok: false,
        status: 409,
        error: "checkout_changed_try_again",
        detail: dashboardErrorMessage("checkout_changed_try_again"),
      };
    }
    return { ...result, url: verified.url };
  }
  return result;
}

const STRIPE_UNREADABLE = { ok: false, status: 503, error: "stripe_unreadable" } as const;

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
  /** 新しい customer の番号を、画面を作る前に残す。残せなければ画面を作らない。 */
  onCustomerCreated?: (customerId: string) => Promise<void>;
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
  if (!params.customerId) await params.onCustomerCreated?.(customerId);

  let sessions: GuardCheckoutSession[];
  let subscriptions: GuardSubscription[];
  // 一度でも見えた定期の画面。後の一覧が読めない時も、これは閉じる。
  const known: string[] = [];
  try {
    sessions = await listAllCheckoutSessions(params.reader, customerId);
    known.push(...openSubscriptionSessions(sessions).map((s) => s.id));
    subscriptions = await listAllSubscriptions(params.reader, customerId);
  } catch {
    return finishSubscriptionCheckout(params.reader, customerId, {
      keepId: null,
      known,
      knownSubscriptionIds: [],
      result: STRIPE_UNREADABLE,
    });
  }

  let knownSubs = subscriptions.map((s) => s.id);
  if (params.storedSubscriptionId) knownSubs = [...knownSubs, params.storedSubscriptionId];
  const living = subscriptions.filter((s) => subscriptionIsLiving(s.status));
  const livingBlock = livingSubscriptionsBlockCheckout(living, params.storedSubscriptionId);
  if (livingBlock) {
    return finishSubscriptionCheckout(params.reader, customerId, {
      keepId: null,
      known,
      knownSubscriptionIds: knownSubs,
      result: livingBlock,
    });
  }

  const pendingComplete = completedSessionsAwaitingSubscription(sessions);
  if (pendingComplete.length > 0) {
    return finishSubscriptionCheckout(params.reader, customerId, {
      keepId: null,
      known,
      knownSubscriptionIds: knownSubs,
      result: subscriptionPaymentPending(),
    });
  }

  const openSubs = openSubscriptionSessions(sessions);
  const samePlanSessions = openSubs.filter((s) => planFromCheckoutSession(s) === params.plan);
  if (samePlanSessions.length > 0) {
    const canonical = pickCanonicalOpenSession(samePlanSessions);
    if (canonical?.url) {
      return finishSubscriptionCheckout(params.reader, customerId, {
        keepId: canonical.id,
        known,
        knownSubscriptionIds: knownSubs,
        result: { ok: true, url: canonical.url, customerId, sessionId: canonical.id },
      });
    }
  }

  const preCreateClose = await closeOpenSubscriptionSessions(params.reader, customerId, null, known, knownSubs);
  if (preCreateClose.complete) return subscriptionPaymentPending();
  if (preCreateClose.unreadable) throw new StripeGuardUnreadableError();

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
    // 返事が無くても作られていることがある。一覧で見つかれば閉じる。
    return finishSubscriptionCheckout(params.reader, customerId, {
      keepId: null,
      known,
      knownSubscriptionIds: knownSubs,
      result: STRIPE_UNREADABLE,
    });
  }

  known.push(created.id);
  try {
    if (!created.url) throw new StripeGuardUnreadableError();
    sessions = await listAllCheckoutSessions(params.reader, customerId);
    known.push(...openSubscriptionSessions(sessions).map((s) => s.id));
    subscriptions = await listAllSubscriptions(params.reader, customerId);
    knownSubs = subscriptions.map((s) => s.id);
    if (params.storedSubscriptionId) knownSubs = [...knownSubs, params.storedSubscriptionId];
  } catch {
    return finishSubscriptionCheckout(params.reader, customerId, {
      keepId: null,
      known,
      knownSubscriptionIds: knownSubs,
      result: STRIPE_UNREADABLE,
    });
  }

  const livingAfter = subscriptions.filter((s) => subscriptionIsLiving(s.status));
  const livingAfterBlock = livingSubscriptionsBlockCheckout(livingAfter, params.storedSubscriptionId);
  if (livingAfterBlock) {
    return finishSubscriptionCheckout(params.reader, customerId, {
      keepId: null,
      known,
      knownSubscriptionIds: knownSubs,
      result: livingAfterBlock,
    });
  }
  if (completedSessionsAwaitingSubscription(sessions).length > 0) {
    return finishSubscriptionCheckout(params.reader, customerId, {
      keepId: null,
      known,
      knownSubscriptionIds: knownSubs,
      result: subscriptionPaymentPending(),
    });
  }

  const openAfter = openSubscriptionSessions(sessions);
  const planOpen = openAfter.filter((s) => planFromCheckoutSession(s) === params.plan);
  const canonical = pickCanonicalOpenSession(planOpen);
  if (!canonical?.url) {
    return finishSubscriptionCheckout(params.reader, customerId, {
      keepId: null,
      known,
      knownSubscriptionIds: knownSubs,
      result: {
        ok: false,
        status: 409,
        error: "checkout_changed_try_again",
        detail: dashboardErrorMessage("checkout_changed_try_again"),
      },
    });
  }

  const hadDuplicate =
    planOpen.some((s) => s.id !== canonical.id) ||
    openAfter.some((s) => planFromCheckoutSession(s) !== params.plan);

  return finishSubscriptionCheckout(params.reader, customerId, {
    keepId: canonical.id,
    known,
    knownSubscriptionIds: knownSubs,
    result: { ok: true, url: canonical.url, customerId, sessionId: canonical.id },
    verifyKeepAfterClose: hadDuplicate || preCreateClose.closedOthers,
  });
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
  if (!params.reader || !params.customerId) return { blocked: true, kind: "unreadable" };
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
  let knownSubscriptionIds: string[] = [];
  try {
    const subs = await listAllSubscriptions(params.reader, params.customerId);
    knownSubscriptionIds = subs.map((s) => s.id);
  } catch {
    throw new StripeGuardUnreadableError();
  }
  const closed = await closeOpenSubscriptionSessions(
    params.reader,
    params.customerId,
    null,
    [],
    knownSubscriptionIds,
  );
  if (closed.complete) {
    throw new CheckoutAlreadyCompleteError(`customer ${params.customerId} session ${closed.completeIds.join(",")}`);
  }
  if (closed.unreadable) {
    throw new StripeGuardUnreadableError();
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
  eventSubscriptionId?: string | null;
  now?: Date;
}): Promise<AccountBillingSnapshot> {
  let subscriptions: GuardSubscription[];
  try {
    subscriptions = await listAllSubscriptions(params.reader, params.account.stripeCustomerId);
  } catch {
    throw new StripeGuardUnreadableError();
  }
  const living = subscriptions.filter((s) => subscriptionIsLiving(s.status));
  // 一覧にまだ無い契約は番号で読む。口座の番号は前の契約のことがあるので、今のイベントの番号も必ず読む。
  const unlisted = [...new Set([params.account.stripeSubscriptionId, params.eventSubscriptionId])].filter(
    (id): id is string => Boolean(id),
  );
  if (living.length === 0 && unlisted.length > 0) {
    let read: GuardSubscription[];
    try {
      read = await Promise.all(unlisted.map((id) => params.reader.subscriptions.retrieve(id)));
    } catch {
      throw new StripeGuardUnreadableError();
    }
    const found = read.filter((s) => subscriptionIsLiving(s.status));
    if (found.length > 0) {
      subscriptions = [...subscriptions, ...found];
    } else if (read.every((s) => s.status === "canceled" || s.status === "incomplete_expired")) {
      const now = params.now ?? new Date();
      const usdcActive =
        params.account.proUntil !== null && params.account.proUntil.getTime() > now.getTime();
      if (isCompedProAccount(params.account) || usdcActive) {
        return { plan: "pro", stripeSubscriptionId: null };
      }
      return { plan: "free", stripeSubscriptionId: null };
    }
  }
  return resolveAccountBillingFromStripeList({
    account: params.account,
    subscriptions,
    now: params.now ?? new Date(),
  });
}

/**
 * pro-open-sweep: 時刻から、候補の輪のどこから読むかを決める（DB 列は使わない）。
 * 1時間ごとに room 件ずつ進むので、候補が変わらなければ ceil(候補/room) 回で全件に届く。
 */
export function proOpenSweepRowOffset(nowMs: number, candidateCount: number, room: number): number {
  if (candidateCount <= 0) return 0;
  const hour = Math.floor(nowMs / 3_600_000);
  return (hour * room) % candidateCount;
}
