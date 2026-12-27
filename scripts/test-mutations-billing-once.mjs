#!/usr/bin/env node
/**
 * billing-once 変異試験（85 本。webhook と口座の行は TEST_DATABASE_URL が要る）。
 *   node scripts/test-mutations-billing-once.mjs [B01 ...]
 */
import { readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const GUARD = "src/lib/billing/subscription-guard.ts";
const CORE = "src/lib/billing/pro-usdc-core.ts";
const KEYLESS = "src/lib/billing/pro-keyless-core.ts";
const SEND_GATE = "src/lib/billing/pro-send-gate.ts";
const UNCHARGED = "src/lib/billing/pro-uncharged.ts";
const SWEEP = "src/lib/billing/pro-open-sweep.ts";
const WEBHOOK = "src/app/api/billing/webhook/route.ts";
const CHECKOUT = "src/lib/billing/checkout-handler.ts";

const UNIT_TESTS = ["tests/billing-once.test.ts", "tests/billing-once-interleave.test.ts", "tests/pro-usdc-c-audit.test.ts"];
if (process.env.TEST_DATABASE_URL) {
  UNIT_TESTS.push("tests/billing-once.pg.test.ts");
}
const TEST_TIMEOUT_MS = 180_000;

const MUTATIONS = [
  {
    id: "B01",
    what: "余りを expire する輪を外す",
    file: GUARD,
    find: "    if (id === keepId) continue;",
    replace: "    if (id) continue; /* MUTANT */",
  },
  {
    id: "B02",
    what: "生きた契約の確認を外す",
    file: GUARD,
    find: "  const living = subscriptions.filter((s) => subscriptionIsLiving(s.status));\n  const livingBlock",
    replace: "  const living: GuardSubscription[] = []; /* MUTANT */\n  const livingBlock",
  },
  {
    id: "B03",
    what: "USDC settle 前の expire を外す",
    file: SEND_GATE,
    find: "  if (account.stripeCustomerId) {\n    try {\n      await params.readers.expireStripeCheckouts(account.stripeCustomerId);",
    replace: "  if (false && account.stripeCustomerId) { /* MUTANT */\n    try {\n      await params.readers.expireStripeCheckouts(account.stripeCustomerId);",
  },
  {
    id: "B04",
    what: "Stripe が読めない時に USDC を進める",
    file: SEND_GATE,
    find: "  if (rowMovedOnDuringGate(afterLiving)) return params.answerRow();\n  if (outcome.blocked && outcome.kind === \"unreadable\") {\n    return unreadableResponse(params);\n  }\n",
    replace: "  if (rowMovedOnDuringGate(afterLiving)) return params.answerRow();\n  /* MUTANT */\n",
  },
  {
    id: "B05",
    what: "unpaid で契約番号を消す",
    file: GUARD,
    find: "  return {\n    plan,\n    stripeSubscriptionId: primary.id,\n    ...(alertTwo ? { alertTwoSubscriptions: true } : {}),\n  };",
    replace:
      "  return {\n    plan,\n    stripeSubscriptionId: primary.status === 'unpaid' ? null : primary.id,\n    ...(alertTwo ? { alertTwoSubscriptions: true } : {}),\n  }; /* MUTANT */",
  },
  {
    id: "B06",
    what: "USDC 期間中に free に落とす",
    file: GUARD,
    find: "      if (isCompedProAccount(params.account) || usdcActive) {",
    replace: "      if (isCompedProAccount(params.account)) { /* MUTANT */",
  },
  {
    id: "B07",
    what: "customer idempotency key を外す",
    file: GUARD,
    find: "    { idempotencyKey: customerIdempotencyKey(params.accountId, params.email) },",
    replace: "    {}, /* MUTANT no idempotency */",
  },
  {
    id: "B08",
    what: "見回りのずらしを外す",
    file: SWEEP,
    find: "allRows.length > room ? proOpenSweepRowOffset(started, allRows.length, room) : 0;",
    replace: "0; /* MUTANT */",
  },
  {
    id: "B09",
    what: "作る前に読む順を逆にする",
    file: GUARD,
    find: "  const known: string[] = [];\n  try {\n    sessions = await listAllCheckoutSessions(params.reader, customerId);\n    known.push(...openSubscriptionSessions(sessions).map((s) => s.id));\n    subscriptions = await listAllSubscriptions(params.reader, customerId);",
    replace: "  const known: string[] = [];\n  try {\n    subscriptions = await listAllSubscriptions(params.reader, customerId); /* MUTANT */\n    sessions = await listAllCheckoutSessions(params.reader, customerId);\n    known.push(...openSubscriptionSessions(sessions).map((s) => s.id));",
  },
  // B23（作った後に別の画面が払い終わっていても先へ進む）と B24（作った後に読む順だけを逆にする）は置かない。
  // どちらも答えが変わらない: 渡す前の片付け closeOpenSubscriptionSessions が一覧を読み直し、契約待ちの画面を数え、
  // まだ知らない契約番号を1つずつ読む。その片付けの方は B75・B76 と並べ替えの試験が守る。
  {
    id: "B10",
    what: "webhook が checkout で契約番号を先に書く",
    file: WEBHOOK,
    find: "        await setAccountStripeIds(accountId, { stripeCustomerId: customerId });",
    replace:
      "        await setAccountStripeIds(accountId, {\n          stripeCustomerId: customerId,\n          stripeSubscriptionId:\n            typeof session.subscription === \"string\" ? session.subscription : null,\n        }); /* MUTANT */",
  },
  {
    id: "B11",
    what: "昔の契約番号付き complete を支払い待ちとみなす",
    file: GUARD,
    find: "    (s) => s.mode === \"subscription\" && s.status === \"complete\" && !s.subscription,",
    replace:
      '    (s) => s.mode === "subscription" && s.status === "complete", /* MUTANT */',
  },
  {
    id: "B12",
    what: "primary を created だけで選ぶ",
    file: GUARD,
    find: "  const pool = livingPoolForPrimaryPick(living);",
    replace: "  const pool = living; /* MUTANT */",
  },
  {
    id: "B13",
    what: "DB 番号の有無だけで pending 判定",
    file: GUARD,
    find: "      storedSubscriptionMissingFromLiving(storedSubscriptionId, living),",
    replace: "!storedSubscriptionId, /* MUTANT */",
  },
  {
    id: "B14",
    what: "expire 後の retrieve を外す",
    file: GUARD,
    find: "  if (verifyKeep && keepId) {",
    replace: "  if (false && verifyKeep && keepId) { /* MUTANT */",
  },
  {
    id: "B15",
    what: "鍵なし Pro の新しい署名で Stripe の先読みを外す",
    file: KEYLESS,
    find: "      const stripeGate = await preflightCardRefusal({\n",
    replace: "      const stripeGate = null; /* MUTANT */\n      if (false) await preflightCardRefusal({\n",
  },
  {
    id: "B16",
    what: "使われた署名も Stripe の契約で断る",
    file: KEYLESS,
    find: "  if (!usedNonce && known) {",
    replace: "  if (known) { /* MUTANT */",
  },
  {
    id: "B17",
    what: "断る時に閉じない",
    file: GUARD,
    find: "    return finishSubscriptionCheckout(params.reader, customerId, {\n      keepId: null,\n      known,\n      knownSubscriptionIds: knownSubs,\n      result: livingBlock,\n    });",
    replace: "    return livingBlock; /* MUTANT */",
  },
  {
    id: "B18",
    what: "complete で輪を止める",
    file: GUARD,
    find: '    if (outcome === "complete") completeIds.add(id);',
    replace: '    if (outcome === "complete") { completeIds.add(id); break; } /* MUTANT */',
  },
  {
    id: "B19",
    what: "作った後の一覧の失敗で閉じない",
    file: GUARD,
    find: "  known.push(created.id);",
    replace: "  /* MUTANT */",
  },
  {
    id: "B21",
    what: "作った後に生きた契約が見つかっても、作った画面を残す",
    file: GUARD,
    find: "    return finishSubscriptionCheckout(params.reader, customerId, {\n      keepId: null,\n      known,\n      knownSubscriptionIds: knownSubs,\n      result: livingAfterBlock,\n    });",
    replace: "    return livingAfterBlock; /* MUTANT */",
  },
  {
    id: "B22",
    what: "ほかの画面が閉じられない時に、返す予定の1枚を残す",
    file: GUARD,
    find: "    if (keepId) return refuse([keepId]);",
    replace: "    /* MUTANT */",
  },
  {
    id: "B20",
    what: "閉じられない時も変更を進める",
    file: CHECKOUT,
    find: `        if (closed.unreadable) {
          return NextResponse.json({ error: "stripe_unreadable" }, { status: 503 });
        }`,
    replace: `        if (false && closed.unreadable) { /* MUTANT */
          return NextResponse.json({ error: "stripe_unreadable" }, { status: 503 });
        }`,
  },
  {
    id: "B25",
    what: "渡す直前の読み直しを外す",
    file: CHECKOUT,
    find: "    if (lateRefusal) {",
    replace: "    if (false && lateRefusal) { /* MUTANT */",
  },
  {
    id: "B26",
    what: "断る前の片付けを外す",
    file: CHECKOUT,
    find: "    if (account.stripeCustomerId) await closeQuietly(deps, account.stripeCustomerId);\n    return refusal;",
    replace: "    return refusal; /* MUTANT */",
  },
  {
    id: "B27",
    what: "いま作った画面を片付けに渡さない",
    file: CHECKOUT,
    find: "      await closeQuietly(deps, opened.customerId, [opened.sessionId]);\n      return lateRefusal;",
    replace: "      await closeQuietly(deps, opened.customerId); /* MUTANT */\n      return lateRefusal;",
  },
  {
    id: "B28",
    what: "USDC や口座が読めない時に画面を残す",
    file: CHECKOUT,
    find: "  await closeQuietly(deps, opened.customerId, [opened.sessionId]);\n  return NextResponse.json({ error: \"stripe_unreadable\" }, { status: 503 });",
    replace: "  /* MUTANT */\n  return NextResponse.json({ error: \"stripe_unreadable\" }, { status: 503 });",
  },
  {
    id: "B29",
    what: "customer の番号を先に残さない",
    file: GUARD,
    find: "  if (!params.customerId) await params.onCustomerCreated?.(customerId);",
    replace: "  /* MUTANT */",
  },
  {
    id: "B30",
    what: "閉じるのを一度しか試さない",
    file: GUARD,
    find: "    if (outcome === \"unreadable\") outcome = await expireCheckoutSession(reader, id);",
    replace: "    /* MUTANT */",
  },
  {
    id: "B31",
    what: "閉じ損ねを記録しない",
    file: GUARD,
    find: "      logServerErrorSafe(\"billing_checkout_left_open\", new Error(`customer ${customerId} session ${id}`));",
    replace: "      /* MUTANT */",
  },
  {
    id: "B32",
    what: "鍵つき: 断る前に行を読み直さない",
    file: CORE,
    find: "    if (raced) return continueRow(c, intake, raced);\n    return withUncharged(c, intake.key, intake, settleGate);",
    replace: "    return withUncharged(c, intake.key, intake, settleGate); /* MUTANT */",
  },
  {
    id: "B33",
    what: "鍵なし: 断る前に行を読み直さない",
    file: KEYLESS,
    find: "        if (raced) return continueRow(c, intake, raced);\n        return withUnchargedKeyless(c, intake, stripeGate);",
    replace: "        return withUnchargedKeyless(c, intake, stripeGate); /* MUTANT */",
  },
  {
    id: "B34",
    what: "USDC の 402 で断る時に画面を閉じない",
    file: SEND_GATE,
    find: "  if (account.stripeCustomerId) {\n    try {\n      await readers.expireStripeCheckouts(account.stripeCustomerId);",
    replace: "  if (false && account.stripeCustomerId) { /* MUTANT */\n    try {\n      await readers.expireStripeCheckouts(account.stripeCustomerId);",
  },
  {
    id: "B35",
    what: "付与の後に閉じない",
    file: "src/lib/billing/pro-grant-store.ts",
    find: "      if (granted?.extended) {",
    replace: "      if (false && granted?.extended) { /* MUTANT */",
  },
  {
    id: "B36",
    what: "まとめての付与の後に閉じない",
    file: "src/lib/billing/pro-grant-store.ts",
    find: "      if (granted) await close(accountId);",
    replace: "      /* MUTANT */",
  },
  {
    id: "B37",
    what: "片付けに時間の上限を置かない",
    file: "src/lib/billing/pro-grant-store.ts",
    find: "  await Promise.race([work, late]);",
    replace: "  await work; /* MUTANT */",
  },
  {
    id: "B38",
    what: "払い終わった画面を、USDC の側で見ない",
    file: GUARD,
    find: "    for (const s of completedSessionsAwaitingSubscription(listed)) completeIds.add(s.id);",
    replace: "    /* MUTANT */",
  },
  {
    id: "B39",
    what: "付与の後に生きた契約を見ない",
    file: "src/lib/billing/pro-grant-store.ts",
    find: "    if (living.length > 0) {",
    replace: "    if (false && living.length > 0) { /* MUTANT */",
  },
  {
    id: "B40",
    what: "期間が残る口座に free を書く",
    file: "src/lib/db/accounts.ts",
    find: "CASE WHEN ${plan}::text = 'free' AND accounts.pro_until > now() THEN 'pro' ELSE ${plan}::text END",
    replace: "${plan}::text",
  },
  {
    id: "B41",
    what: "webhook が Stripe を1回しか読まずに書く",
    file: WEBHOOK,
    find: "    while (prev.plan !== next.plan || prev.stripeSubscriptionId !== next.stripeSubscriptionId) {",
    replace: "    while (false) { /* MUTANT */",
  },
  {
    id: "B42",
    what: "カードと USDC の重なりを webhook が記録しない",
    file: WEBHOOK,
    find: "  if (billing.stripeSubscriptionId && proUntil && proUntil.getTime() > Date.now()) {",
    replace: "  if (false && billing.stripeSubscriptionId && proUntil) { /* MUTANT */",
  },
  {
    id: "B43",
    what: "契約が2本でも記録しない",
    file: WEBHOOK,
    find: "  if (billing.alertTwoSubscriptions) {",
    replace: "  if (false && billing.alertTwoSubscriptions) { /* MUTANT */",
  },
  {
    id: "B44",
    what: "past_due・incomplete・paused を終わった契約とみなす",
    file: GUARD,
    find: '  return status !== "canceled" && status !== "incomplete_expired";',
    replace: '  return status === "active" || status === "trialing" || status === "unpaid"; /* MUTANT */',
  },
  {
    id: "B45",
    what: "プラン変更の前に画面を閉じない",
    file: CHECKOUT,
    find: "      if (account.stripeCustomerId) {\n        const closed",
    replace: "      if (false && account.stripeCustomerId) { /* MUTANT */\n        const closed",
  },
  {
    id: "B46",
    what: "鍵のプランを書かない",
    file: "src/lib/db/accounts.ts",
    find: "UPDATE api_keys SET plan = acc.plan FROM acc WHERE api_keys.user_id = acc.id",
    replace: "UPDATE api_keys SET plan = api_keys.plan FROM acc WHERE api_keys.user_id = acc.id",
  },
  {
    id: "B48",
    what: "作った後の一覧で見えた画面を覚えない",
    file: GUARD,
    find: "    if (!created.url) throw new StripeGuardUnreadableError();\n    sessions = await listAllCheckoutSessions(params.reader, customerId);\n    known.push(...openSubscriptionSessions(sessions).map((s) => s.id));",
    replace: "    if (!created.url) throw new StripeGuardUnreadableError();\n    sessions = await listAllCheckoutSessions(params.reader, customerId); /* MUTANT */",
  },
  {
    id: "B47",
    what: "払われたのに口座が無くても 200 を返す",
    file: WEBHOOK,
    find: "    if (!checkoutAccountId) return null;",
    replace: "    return null; /* MUTANT */",
  },
  {
    id: "B49",
    file: CORE,
    find: "  const gateBlock = await openSendGate({\n",
    replace: "  const gateBlock = null; /* MUTANT */\n  if (false) await openSendGate({\n",
    what: "鍵つきの送り直しが関所を通らない",
  },
  {
    id: "B50",
    file: KEYLESS,
    find: "  const gateBlock = await openSendGate({\n",
    replace: "  const gateBlock = null; /* MUTANT */\n  if (false) await openSendGate({\n",
    what: "鍵なしの送り直しが関所を通らない",
  },
  {
    id: "B51",
    file: SEND_GATE,
    find: "  if (rowMovedOnDuringGate(afterLiving)) return params.answerRow();\n",
    replace: "  /* MUTANT */",
    what: "読む間に払い終えた結果を返さない（関所）",
  },
  {
    id: "B52",
    what: "読み直した口座が無い時も送る",
    file: SEND_GATE,
    find: "  if (!account) {\n    return unreadableResponse(params);\n  }",
    replace: "  if (!account) {\n    return null; /* MUTANT */\n  }",
  },
  {
    id: "B53",
    file: SEND_GATE,
    find: "  const released = await releaseLease(params.store, params.key, params.token, releaseReason);\n",
    replace: "  const released = false; /* MUTANT */\n  if (false) await releaseLease(params.store, params.key, params.token, releaseReason);\n",
    what: "released に戻す前に答える",
  },
  {
    id: "B54",
    file: SEND_GATE,
    find: "  if (params.now() - params.started > PRO_USDC_SETTLE_START_BY_MS) {\n",
    replace: "  if (false && params.now() - params.started > PRO_USDC_SETTLE_START_BY_MS) { /* MUTANT */\n",
    what: "遅れても送る（関所）",
  },
  {
    id: "B56",
    file: SEND_GATE,
    find: "  const load = params.readers.loadAccount;\n",
    replace: "  const load = undefined; /* MUTANT */\n",
    what: "口座を読む手段が無くても引く（鍵なし）",
  },
  {
    id: "B57",
    file: SEND_GATE,
    find: "  if (row.state === \"settling\") return !row.leaseActive;",
    replace: "  if (row.state === \"settling\") return false; /* MUTANT */",
    what: "送ってから落ちた行に「課金していない」と言う",
  },
  {
    id: "B58",
    file: UNCHARGED,
    find: "  if (rowMovedOn(row)) return params.continueRow(row);\n",
    replace: "  /* MUTANT */\n",
    what: "uncharged の行の読みを消す",
  },
  {
    id: "B59",
    file: GUARD,
    find: "  if (pricePlan === null && PLAN_KEEPING_STATUSES.has(primary.status)) {",
    replace: "  if (false) {",
    what: "知らない価格で払っている人を free にする",
  },
  {
    id: "B60",
    file: "src/lib/billing/plans.ts",
    find: "  if (previousPriceIds(process.env.STRIPE_PRICE_PRO_PREVIOUS).includes(priceId)) matches.push(\"pro\");\n",
    replace: "  /* MUTANT */\n",
    what: "前の Pro の価格を読まない",
  },
  {
    id: "B61",
    what: "カードの側の USDC ① を消す",
    file: CHECKOUT,
    find: "    if (usdcFlying) {\n      await closeQuietly(deps, opened",
    replace: "    if (usdcFlying && false) { /* MUTANT */\n      await closeQuietly(deps, opened",
  },
  {
    id: "B62",
    what: "カードの側で ①より先に期間を読む",
    file: CHECKOUT,
    find: "    let usdcFlying: boolean;\n    try {\n      usdcFlying = await deps.proPaymentInFlight(account.id);\n    } catch {\n      return usdcInFlightUnreadable(deps, opened);\n    }\n    if (usdcFlying) {\n      await closeQuietly(deps, opened.customerId, [opened.sessionId]);\n      return NextResponse.json(\n        {\n          error: \"usdc_payment_in_progress\",\n          detail: dashboardErrorMessage(\"usdc_payment_in_progress\"),\n        },\n        { status: 409 },\n      );\n    }\n\n    // 画面を作る間に USDC の期間が付いたかもしれない。渡す直前に読み直し、付いていれば閉じて断る。\n    let after: Awaited<ReturnType<typeof getAccountById>>;\n    try {\n      after = await (deps.loadAccount ?? getAccountById)(userId);\n    } catch {\n      return usdcInFlightUnreadable(deps, opened);\n    }\n    const lateRefusal = after\n      ? planRefusal(after, parsed.data.plan)\n      : NextResponse.json({ error: \"account_not_found\" }, { status: 404 });\n    if (lateRefusal) {\n      await closeQuietly(deps, opened.customerId, [opened.sessionId]);\n      return lateRefusal;\n    }\n\n",
    replace: "    // 画面を作る間に USDC の期間が付いたかもしれない。渡す直前に読み直し、付いていれば閉じて断る。\n    let after: Awaited<ReturnType<typeof getAccountById>>;\n    try {\n      after = await (deps.loadAccount ?? getAccountById)(userId);\n    } catch {\n      return usdcInFlightUnreadable(deps, opened);\n    }\n    const lateRefusal = after\n      ? planRefusal(after, parsed.data.plan)\n      : NextResponse.json({ error: \"account_not_found\" }, { status: 404 });\n    if (lateRefusal) {\n      await closeQuietly(deps, opened.customerId, [opened.sessionId]);\n      return lateRefusal;\n    }\n\n    let usdcFlying: boolean;\n    try {\n      usdcFlying = await deps.proPaymentInFlight(account.id);\n    } catch {\n      return usdcInFlightUnreadable(deps, opened);\n    }\n    if (usdcFlying) {\n      await closeQuietly(deps, opened.customerId, [opened.sessionId]);\n      return NextResponse.json(\n        {\n          error: \"usdc_payment_in_progress\",\n          detail: dashboardErrorMessage(\"usdc_payment_in_progress\"),\n        },\n        { status: 409 },\n      );\n    }\n\n    /* MUTANT */\n",
  },
  {
    id: "B63",
    what: "鍵つき: 関所が断っても進める",
    file: CORE,
    find: "  if (gateBlock) return withUncharged(c, intake.key, intake, gateBlock);\n",
    replace: "  /* MUTANT */\n",
  },
  {
    id: "B64",
    what: "鍵なし: 関所が断っても進める",
    file: KEYLESS,
    find: "  if (gateBlock) return withUnchargedKeyless(c, intake, gateBlock);\n",
    replace: "  /* MUTANT */\n",
  },
  {
    id: "B65",
    what: "鍵つき: verify で落ちた答えの前に行を読み直さない",
    file: CORE,
    find: "nextStepFor(verified.invalidReason ?? \"payment_invalid\"), intake);",
    replace: "nextStepFor(verified.invalidReason ?? \"payment_invalid\")); /* MUTANT */",
  },
  {
    id: "B66",
    what: "鍵なし: nonce が分かった後の 402 の前に行を読み直さない",
    file: KEYLESS,
    find: "  return withUnchargedKeyless(c, intake, await refuse402(c.request, reason, detail));",
    replace: "  return refuse402(c.request, reason, detail); /* MUTANT */",
  },
  {
    id: "B67",
    what: "① が読めない時に「動いていない」とみなす",
    file: CHECKOUT,
    find: "      usdcFlying = await deps.proPaymentInFlight(account.id);\n    } catch {\n      return usdcInFlightUnreadable(deps, opened);",
    replace: "      usdcFlying = await deps.proPaymentInFlight(account.id);\n    } catch {\n      usdcFlying = false; /* MUTANT */",
  },
  {
    id: "B68",
    what: "一覧が空なら、生きた契約を見ずに free にする",
    file: GUARD,
    find: "      subscriptions = [...subscriptions, ...found];",
    replace: "      return { plan: \"free\", stripeSubscriptionId: null }; /* MUTANT */",
  },
  {
    id: "B69",
    what: "顧客番号のある手付けの Pro を、手付けとみなさない",
    file: GUARD,
    find: "  return account.plan === \"pro\" && !account.stripeSubscriptionId && !account.proUntil;",
    replace: "  return account.plan === \"pro\" && !account.stripeSubscriptionId && !account.proUntil && !account.stripeCustomerId; /* MUTANT */",
  },
  {
    id: "B70",
    what: "関所の順を逆にする（契約を見てから画面を閉じる）",
    file: SEND_GATE,
    find: "  if (account.stripeCustomerId) {\n    try {\n      await params.readers.expireStripeCheckouts(account.stripeCustomerId);\n    } catch (error) {\n      if (error instanceof CheckoutAlreadyCompleteError) return livingBlockResponse(params);\n      return unreadableResponse(params);\n    }\n  }\n\n  let outcome: UsdcStripeGuardResult;\n  try {\n    const check = params.readers.stripeLivingCheck;\n    outcome = check ? await check(account) : ({ blocked: true, kind: \"unreadable\" } as const);\n  } catch {\n    return unreadableResponse(params);\n  }\n  const afterLiving = await gateGet(params);\n  if (afterLiving === \"unreadable\") return unreadableResponse(params);\n  if (rowMovedOnDuringGate(afterLiving)) return params.answerRow();\n  if (outcome.blocked && outcome.kind === \"unreadable\") {\n    return unreadableResponse(params);\n  }\n  if (outcome.blocked && outcome.kind === \"stripe_pro_active\") return livingBlockResponse(params);\n\n",
    replace: "  let outcome: UsdcStripeGuardResult;\n  try {\n    const check = params.readers.stripeLivingCheck;\n    outcome = check ? await check(account) : ({ blocked: true, kind: \"unreadable\" } as const);\n  } catch {\n    return unreadableResponse(params);\n  }\n  const afterLiving = await gateGet(params);\n  if (afterLiving === \"unreadable\") return unreadableResponse(params);\n  if (rowMovedOnDuringGate(afterLiving)) return params.answerRow();\n  if (outcome.blocked && outcome.kind === \"unreadable\") {\n    return unreadableResponse(params);\n  }\n  if (outcome.blocked && outcome.kind === \"stripe_pro_active\") return livingBlockResponse(params);\n\n  if (account.stripeCustomerId) {\n    try {\n      await params.readers.expireStripeCheckouts(account.stripeCustomerId);\n    } catch (error) {\n      if (error instanceof CheckoutAlreadyCompleteError) return livingBlockResponse(params);\n      return unreadableResponse(params);\n    }\n  }\n\n  /* MUTANT */\n",
  },
  {
    id: "B71",
    what: "鍵つき: 業者が答えない時に「課金していない」と言い切る",
    file: CORE,
    find: "      json({ error: \"facilitator_unavailable\", charged: \"unknown\",",
    replace: "      json({ error: \"facilitator_unavailable\", charged: false, /* MUTANT */",
  },
  {
    id: "B72",
    what: "鍵なし: 業者が答えない時に「課金していない」と言い切る",
    file: KEYLESS,
    find: "      { error: \"facilitator_unavailable\", charged: \"unknown\",",
    replace: "      { error: \"facilitator_unavailable\", charged: false, /* MUTANT */",
  },
  {
    id: "B73",
    what: "関所が手付けの Pro を断らない",
    file: SEND_GATE,
    find: "  if (compedProAccount(account)) return planBlockResponse(params, \"pro\");\n\n",
    replace: "  /* MUTANT */\n\n",
  },
  {
    id: "B74",
    what: "鍵つき: 送った後の結果を、再送の時にチェーンで確かめない",
    file: CORE,
    find: "    const resolved = await resolveRow(c, row);\n",
    replace: "    const resolved = null; /* MUTANT */\n",
  },
  {
    id: "B75",
    what: "番号つきの complete を契約の retrieve で見ない",
    file: GUARD,
    find: "    for (const s of listed) {\n      if (s.mode !== \"subscription\" || s.status !== \"complete\" || !s.subscription) continue;\n      if (knownSubs.has(s.subscription)) continue;\n      try {\n        const sub = await reader.subscriptions.retrieve(s.subscription);\n        if (subscriptionIsLiving(sub.status)) completeIds.add(s.id);\n      } catch {\n        unreadable = true;\n      }\n    }\n",
    replace: "    /* MUTANT */\n",
  },
  {
    id: "B76",
    what: "関所で一覧の契約番号を渡さない",
    file: GUARD,
    find: "    knownSubscriptionIds = subs.map((s) => s.id);",
    replace: "    knownSubscriptionIds = []; /* MUTANT */",
  },
  {
    id: "B77",
    what: "プラン変更の前の①を消す",
    file: CHECKOUT,
    find: "      let usdcFlying: boolean;\n      try {\n        usdcFlying = await deps.proPaymentInFlight(account.id);\n      } catch {\n        if (account.stripeCustomerId) await closeQuietly(deps, account.stripeCustomerId);\n        return NextResponse.json({ error: \"stripe_unreadable\" }, { status: 503 });\n      }\n      if (usdcFlying) {\n        if (account.stripeCustomerId) await closeQuietly(deps, account.stripeCustomerId);\n        return NextResponse.json(\n          {\n            error: \"usdc_payment_in_progress\",\n            detail: dashboardErrorMessage(\"usdc_payment_in_progress\"),\n          },\n          { status: 409 },\n        );\n      }\n      const readerForClose",
    replace: "      const readerForClose /* MUTANT */",
  },
  {
    id: "B78",
    what: "uncharged が charged:false のとき行を読まない",
    file: UNCHARGED,
    find: "  let row: PaymentRow | null;\n  try {\n    row = await params.store.get(params.key);\n",
    replace: "  const body = await params.response.clone().json().catch(() => ({}));\n  const charged = typeof body === \"object\" && body !== null ? (body as { charged?: unknown }).charged : undefined;\n  if (charged !== false) return params.response; /* MUTANT */\n  let row: PaymentRow | null;\n  try {\n    row = await params.store.get(params.key);\n",
  },
  {
    id: "B79",
    what: "業者の catch を withUncharged せず直接返す",
    file: CORE,
    find: "  } catch {\n    return withUncharged(\n      c,\n      intake.key,\n      intake,\n      json({ error: \"facilitator_unavailable\", charged: \"unknown\", detail: SAME_PRO_SIGNATURE_DETAIL }, 502, { \"Retry-After\": \"2\" }),\n    );\n  }",
    replace: "  } catch {\n    return json({ error: \"facilitator_unavailable\", charged: \"unknown\", detail: SAME_PRO_SIGNATURE_DETAIL }, 502, { \"Retry-After\": \"2\" }); /* MUTANT */\n  }",
  },
  {
    id: "B80",
    what: "checkout webhook がイベントの契約番号を捨てる",
    file: WEBHOOK,
    find: "        const eventSubscriptionId =\n          typeof session.subscription === \"string\" ? session.subscription : session.subscription?.id ?? null;\n        await setAccountStripeIds(accountId, { stripeCustomerId: customerId });\n        const retry = await applyPlanFromStripeCustomer(customerId, accountId, eventSubscriptionId);",
    replace: "        await setAccountStripeIds(accountId, { stripeCustomerId: customerId });\n        const retry = await applyPlanFromStripeCustomer(customerId, accountId); /* MUTANT */",
  },
  {
    id: "B81",
    what: "口座に古い契約番号があると、イベントの契約番号を読まない",
    file: GUARD,
    find: "[...new Set([params.account.stripeSubscriptionId, params.eventSubscriptionId])]",
    replace: "[params.account.stripeSubscriptionId ?? params.eventSubscriptionId] /* MUTANT */",
  },
  {
    id: "B82",
    what: "プラン変更で USDC を読めない時、開いた画面を残す",
    file: CHECKOUT,
    find: "        if (account.stripeCustomerId) await closeQuietly(deps, account.stripeCustomerId);\n        return NextResponse.json({ error: \"stripe_unreadable\" }, { status: 503 });",
    replace: "        return NextResponse.json({ error: \"stripe_unreadable\" }, { status: 503 }); /* MUTANT */",
  },
  {
    id: "B83",
    what: "業者の返事が無い支払いを、送っていない扱いに戻す（鍵つき）",
    file: CORE,
    find: "await store.finishPending(intake.key, token, signal.reason ?? \"settle_unknown\")",
    replace: "await store.finishReleased(intake.key, token, signal.reason ?? \"settle_unknown\") /* MUTANT */",
  },
  {
    id: "B84",
    what: "業者の返事が無い支払いを、送っていない扱いに戻す（鍵なし）",
    file: KEYLESS,
    find: "await c.deps.store.finishPending(intake.key, token, signal.reason ?? \"settle_unknown\")",
    replace: "await c.deps.store.finishReleased(intake.key, token, signal.reason ?? \"settle_unknown\") /* MUTANT */",
  },
  {
    id: "B85",
    what: "更新と解約の webhook がイベントの契約番号を捨てる",
    file: WEBHOOK,
    find: "applyPlanFromStripeCustomer(customerId, undefined, stale.id)",
    replace: "applyPlanFromStripeCustomer(customerId) /* MUTANT */",
  },
  {
    id: "B86",
    what: "請求失敗の webhook がイベントの契約番号を捨てる",
    file: WEBHOOK,
    find: "applyPlanFromStripeCustomer(customerId, undefined, invoiceSubscriptionId)",
    replace: "applyPlanFromStripeCustomer(customerId, undefined, invoiceSubscriptionId && null) /* MUTANT */",
  },
  {
    id: "B87",
    what: "打ち切る時に行を読まない（鍵つき）",
    file: CORE,
    find: "    return withUncharged(c, intake.key, intake, jsonUnknown());\n  }\n  const token",
    replace: "    return jsonUnknown(); /* MUTANT */\n  }\n  const token",
  },
  {
    id: "B88",
    what: "打ち切る時に行を読まない（鍵なし）",
    file: KEYLESS,
    find: "    return tryAgain(c, intake);\n  }\n  const token",
    replace: "    return jsonUnknownKeyless(); /* MUTANT */\n  }\n  const token",
  },
  {
    id: "B89",
    what: "関所: Scale と手付けの Pro を、画面を閉じる前に断る",
    file: SEND_GATE,
    find: "  if (account.stripeCustomerId) {\n    try {\n      await params.readers.expireStripeCheckouts(account.stripeCustomerId);\n    } catch (error) {\n      if (error instanceof CheckoutAlreadyCompleteError) return livingBlockResponse(params);\n      return unreadableResponse(params);\n    }\n  }\n  if (account.plan === \"scale\") return planBlockResponse(params, \"scale\");\n  if (compedProAccount(account)) return planBlockResponse(params, \"pro\");\n",
    replace: "  /* MUTANT */\n  if (account.plan === \"scale\") return planBlockResponse(params, \"scale\");\n  if (compedProAccount(account)) return planBlockResponse(params, \"pro\");\n  if (account.stripeCustomerId) {\n    try {\n      await params.readers.expireStripeCheckouts(account.stripeCustomerId);\n    } catch (error) {\n      if (error instanceof CheckoutAlreadyCompleteError) return livingBlockResponse(params);\n      return unreadableResponse(params);\n    }\n  }\n",
  },
  {
    id: "B90",
    what: "先読み: Scale と手付けの Pro を、画面を閉じる前に断る",
    file: SEND_GATE,
    find: "  if (account.stripeCustomerId) {\n    try {\n      await readers.expireStripeCheckouts(account.stripeCustomerId);\n    } catch (error) {\n      if (error instanceof CheckoutAlreadyCompleteError) {\n        return input.attachChargedFalse(input.json({ error: \"stripe_subscription_active\", detail: STRIPE_PRO_ACTIVE_DETAIL }, 409));\n      }\n      return input.json({ error: \"stripe_unreadable\", charged: \"unknown\" }, 503, { \"Retry-After\": \"2\" });\n    }\n  }\n  if (account.plan === \"scale\") {\n    return input.attachChargedFalse(input.json({ error: \"already_on_plan\", plan: \"scale\" }, 409));\n  }\n  if (compedProAccount(account)) {\n    return input.attachChargedFalse(input.json({ error: \"already_on_plan\", plan: \"pro\" }, 409));\n  }\n",
    replace: "  /* MUTANT */\n  if (account.plan === \"scale\") {\n    return input.attachChargedFalse(input.json({ error: \"already_on_plan\", plan: \"scale\" }, 409));\n  }\n  if (compedProAccount(account)) {\n    return input.attachChargedFalse(input.json({ error: \"already_on_plan\", plan: \"pro\" }, 409));\n  }\n  if (account.stripeCustomerId) {\n    try {\n      await readers.expireStripeCheckouts(account.stripeCustomerId);\n    } catch (error) {\n      if (error instanceof CheckoutAlreadyCompleteError) {\n        return input.attachChargedFalse(input.json({ error: \"stripe_subscription_active\", detail: STRIPE_PRO_ACTIVE_DETAIL }, 409));\n      }\n      return input.json({ error: \"stripe_unreadable\", charged: \"unknown\" }, 503, { \"Retry-After\": \"2\" });\n    }\n  }\n",
  },
  {
    id: "B91",
    what: "署名なし: Scale を、画面を閉じる前に断る",
    file: CORE,
    find: "  const stripeGate = await stripeProGate(c);\n  if (stripeGate) return stripeGate;\n  return payment402(c);",
    replace: "  if (account.plan === \"scale\") return attachChargedFalse(json({ error: \"already_on_plan\", plan: \"scale\" }, 409), c.request); /* MUTANT */\n  const stripeGate = await stripeProGate(c);\n  if (stripeGate) return stripeGate;\n  return payment402(c);",
  },
];

async function readSources(files) {
  const map = new Map();
  for (const f of files) {
    map.set(f, await readFile(join(ROOT, f), "utf8"));
  }
  return map;
}

function runTests() {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "npx",
      [
        "tsx",
        "--test",
        "--test-force-exit",
        "--test-concurrency=1",
        "--test-timeout=120000",
        ...UNIT_TESTS.map((t) => join(ROOT, t)),
      ],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          DATABASE_URL: process.env.TEST_DATABASE_URL ?? "",
        },
        stdio: "inherit",
      },
    );
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("test_timeout"));
    }, TEST_TIMEOUT_MS);
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve(code ?? 1);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function main() {
  const only = process.argv.slice(2).map((s) => s.toUpperCase());
  const runList = only.length > 0 ? MUTATIONS.filter((m) => only.includes(m.id)) : MUTATIONS;
  if (runList.length === 0) {
    console.error("no mutations matched", only.join(","));
    process.exit(2);
  }

  const files = [...new Set(runList.map((m) => m.file))];
  const originals = await readSources(files);
  // 直していない元の形で通ることを先に確かめる。通らなければ、変異が落ちても捕まえた証拠にならない。
  if ((await runTests()) !== 0) {
    console.error("baseline: tests fail without any mutation");
    process.exit(2);
  }
  let failed = 0;
  for (const m of runList) {
    const base = originals.get(m.file);
    if (base?.split(m.find).length !== 2 && !m.replaceAll) {
      console.error(`skip ${m.id}: anchor must appear once in ${m.file}`);
      failed++;
      continue;
    }
    const next = m.replaceAll ? base.replaceAll(m.find, m.replace) : base.replace(m.find, () => m.replace);
    await writeFile(join(ROOT, m.file), next);
    let code = 1;
    try {
      code = await runTests();
    } catch (e) {
      console.error(`${m.id}: ${e instanceof Error ? e.message : e}`);
      failed++;
    }
    await writeFile(join(ROOT, m.file), base);
    if (code === 0) {
      console.error(`FAIL ${m.id}: tests still passed (${m.what})`);
      failed++;
    } else {
      console.log(`OK ${m.id}: tests failed as expected (${m.what})`);
    }
  }
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});