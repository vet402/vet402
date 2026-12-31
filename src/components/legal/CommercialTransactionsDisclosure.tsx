import { BILLING_PLANS, PREPAID_PACKS, prepaidPackPriceLabel } from "@/lib/billing/plans";
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/support";
import {
  operatorNoticePriceTaxParagraph,
  operatorResponsibleLines,
  operatorSellerLineEn,
  operatorSellerLineJa,
  type OperatorLegalContext,
} from "@/lib/operator-legal-copy";
import { PRIORITY_RETEST_PAUSED, priorityRetestPriceLabel } from "@/lib/observatory/priority-retest-price";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL, overagePriceUsdcLabel } from "@/lib/keyless-daily/config";
import type { PaidCheckRails } from "@/lib/paid-check/config";

const PLAN_ORDER = ["free", "pro", "scale"] as const;

const SELLER_PLAN_TIERS = "29, 99 or 299";
const BLOCK_DAYS = "30";
const PRO_USDC = "49";
const SELLER_REFUND_DAYS = "14";
const USDC_DUST = "0.000001";
const CALL_PRICE_USDC = "0.002";
const RWA_USDC = "0.01";
const PRIORITY_HOURS = "24";
const PRIORITY_REFUND_DAYS = "7";
const CHAIN = "eip155:8453";

/** Prices as US$20. The en-CA style writes the currency with its country. */
const usdPrice = (usd: number) =>
  new Intl.NumberFormat("en-CA", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(usd);

const JA = {
  other:
    "vet402 からの追加費用はありません。カード発行会社の通貨換算その他の手数料と、インターネット接続の費用は、支払う人の負担です。",
  payMethod:
    "Stripe Checkout での支払い（支払いカードと、その頁で Stripe が提供するその他の方法）。カード番号は見ないし、保存もしません。",
  whenPay:
    "初月は Stripe Checkout を完了した時に請求します。その後は解約するまで、各月の期間の初めに前払いで自動的に更新され、請求されます。Pro と Scale を切り替えると、Stripe が次の請求書で差額を日割りします（アップグレードは請求、ダウングレードはクレジット）。",
  whenProvided:
    "Stripe から支払い成功の通知が来た時点で、有料の月間枠がその口座に適用されます。通知が届くと、Billing の頁に新しいプランが出ます。",
  cancel:
    "Billing の「Manage subscription」（Stripe の顧客ポータル）から、いつでも解約できます。解約料はありません。有料枠は今の期間の終わりまで続き、その後 Free に戻ります。",
  refundLead:
    "役務はデジタルで、支払いが成功した時点で提供されるため、法律が返金を求める場合を除き、解約した期間の未使用の lookup や未使用の時間は返金しません。詳細は",
  refundMid: "利用規約の第16節",
  refundTail:
    "にあります。この返金しない決まりは、サブスクリプションと前払いパックだけに当たります。有料の優先の測り直しには当たらず、その返金は下の行にあります。",
  overageX402:
    "鍵なしの呼び出しが日次の無料枠を超えたときの1回払いは、vet402 がその URL の判定を持っているときだけ求めます。x402（Base の USDC）で払った呼び出しは、判定を返せなかったときは請求しません。",
  overageMpp:
    "MPP（Solana の USDC。decision の口だけ）では、呼び出しの前に USDC を送ります。その呼び出しが判定を返せなかったとき（エラーまたは時間切れ）は、vet402 が支払いの記録を残し、申し出により返金します。トランザクション署名を添えてメールしてください。",
  overageBought: "判定を買った支払いは返金しません。",
  prepaidLead: (days: number) =>
    `月間枠を使ったあとに Billing で買える、任意の1回払いのパックです。各パックは、購入から ${days} 日で期限が切れる、決まった回数の API lookup を付与します。`,
  prepaidItem: (label: string, usd: number, credits: string, days: number) =>
    `${label}（${usdPrice(usd)}）: ${credits} 回の lookup。購入から ${days} 日有効`,
  prepaidTail:
    "前払いの lookup は、その口座の月間枠を使い切ったあとにだけ使います。期限を過ぎると繰り越さず、法律が返金を求める場合を除き、現金とは交換しません。",
  sellerPlan: (tiers: string, days: string) =>
    `Seller プラン: 1つのホストにつき ${days} 日で ${tiers} USDC。価格は、そのホストが直近 ${days} 日に受け取った Base の USDC によって決まり、プランの頁が支払う前に価格を出します。そのホストの再試験の要求を先に読み、公開の記録に直近7日のそのホストの購入が無い間は、有料の試験をおよそ週1回待ち行列に入れます。`,
  proUsdc: (usd: string, days: string) => `USDC で払う Pro: ${days} 日で ${usd} USDC。`,
  sellerPay: (days: string) =>
    `支払い: 財布が署名する1回の支払いで、Base の USDC を送ります。提供時期: 各支払いが ${days} 日の1ブロックを買います。vet402 がチェーン上で支払いを確認した時にプランが有効になり、ブロックはその時点から始まります。同じホストまたは同じ Pro の鍵の前のブロックがその時点でまだ続いているときは、新しいブロックは前のブロックが終わってから始まります。更新: どちらも自動では更新しないので、解約するものはありません。`,
  sellerRefundLead:
    "返金: チェーン上で確認した支払いは、下の場合と、法律が返金を求める場合を除き、返金しません。",
  sellerRefund1: (days: string) =>
    `支払ったのにプランが有効にならなかった。どちらかを選びます。vet402 の人が有効にし、その支払いの ${days} 日は、その人が有効にした時点、または同じホストか同じ Pro の鍵の前のブロックが終わる時点の遅い方から始まります。または vet402 がその支払いの全額を返し、ほかのすべてのブロックの日付はそのままです。`,
  sellerRefund2: (days: string) =>
    `1回払うつもりで、同じホストまたは同じ Pro の鍵に2回以上払った。vet402 は余分な支払いをそれぞれ返し、その ${days} 日のブロックを取り下げます。`,
  sellerRefund3: (days: string, dust: string) =>
    `vet402 がプランを早く終えた。各支払いについて、vet402 はその支払いの額に、そのブロックの残りの満日数を掛け、${days} で割り、${dust} USDC 未満の端数は切り捨てて返します。始まっていないブロックは全額返します。自分で早く使うのをやめたときは、何も返しません。`,
  sellerRefundAsk: (days: string) =>
    `返金を求めるときは、トランザクションハッシュを添えてメールしてください。人が読み、メールから ${days} 日以内に、支払った財布へ Base の USDC で返金を送ります。`,
  paidPrice: (check: string, search: string, rwa: string) =>
    `価格: seller check は1回 ${check} USDC。seller search は1回 ${search} USDC。RWA facts record は1回 ${rwa} USDC。402 の応答が、署名する前に価格を出し、その価格が適用されます。`,
  paidWhen: "提供時期: 呼び出しへの応答が役務であり、支払いと同じ応答で返ります。",
  paidRefundBase:
    "返金: Base の x402 では、vet402 は返す応答があるときだけ支払いを受け取り、応答が無いまま終わった呼び出しは請求しません。Base で請求されたのに応答が届かなかったときは、同じ署名済み要求をもう一度送ってください。応答が返り、2回目は請求しません。それでも駄目なときは、トランザクションハッシュを添えてメールすれば、vet402 が支払いを返します。",
  paidRefundSolana:
    "Solana の MPP では呼び出しの前に払えるので、応答が無いまま終わった呼び出しでも、すでに払っていることがあります。Solana で払って応答が無かったときは、トランザクション署名を添えてメールすれば、vet402 が支払いを返します。応答を受け取った支払いは、法律が求める場合を除き、返金しません。",
  priorityPaused:
    "いま停止中: このルートは priority_retest_paused と答え、支払いは受け取りません。下の条件は、再開してから適用されます。",
  priorityPrice: (price: string) =>
    `価格: 1要求あたり ${price}。それが全額です。vet402 はほかの料金を足しません。`,
  priorityPay: (chain: string) =>
    `支払い方法。Base（${chain}）の USDC を x402 で払います（支払う人が署名する EIP-3009 の認可を、CDP の x402 facilitator が settle する）。カードはありません。利用規約第17節の確認のあと、vet402 が署名済み認可を settle した時に支払いを受け取ります。`,
  priorityWhen: (hours: string) =>
    `提供時期: L0（掲載の 402 応答の無料の確認）は、有料の要求のあとの最初の毎時実行で動きます。L1（vet402 による実際の有料購入）は、L0 のあとの毎時実行で、有料の要求から ${hours} 時間まで試みます。`,
  priorityRefundTail: (hours: string, days: string) =>
    `のとおりです。要求が expired（${hours} 時間以内に有料の L1 を試みなかった）または refused（支払いのあと掲載が目録から外れた、または vet402 が支払いを記録も確認もできなかった）で閉じたとき、vet402 の運営者が、有料の要求から ${days} 日以内に、支払った財布へ Base で同じ額の USDC を手で返します。done に達した要求は返金しません。`,
  keylessPrice: (price: string, free: string) =>
    `価格: 1回の check あたり ${price} USDC。それが全額です。1つの IP から UTC の1日に /api/v1/check、/api/v1/decision、/api/v1/resources/{id}/decision へ出した最初の ${free} 回の無料のあと、それらの鍵なし呼び出しのそれぞれに、vet402 がその URL の判定を持っているときだけ求めます。判定の無い URL は無料の応答です。/check の頁と MCP の道具に有料の段はありません。vet402 はほかの料金を足しません。`,
  keylessWhenX402: "x402 では、その応答が判定を載せた 200 のときだけ支払いを受け取ります。",
  keylessWhenMpp:
    "MPP では呼び出しの前に USDC を送り、判定を返せなかった呼び出しの支払いは、返金の行のとおり、申し出により返金します。",
  env: "API: 任意の HTTPS クライアント。ダッシュボード: JavaScript とクッキーを有効にした、主要なウェブブラウザの現行版（ログインに必須のクッキーが1つ。",
  envTail: "を見てください）。",
  paidBaseNone: "有料の seller check と有料の seller search は、いま Base では支払いを受けません。",
  paidSolanaBaseNull:
    "/api/v1/paid/check の有料 seller check は、MPP で Solana の USDC で払えます。RWA facts record は Base の USDC です。",
  paidSolanaBoth:
    "/api/v1/paid/check の有料 seller check は、MPP で Solana の USDC でも払えます。有料の seller search と RWA facts record は Base の USDC です。",
  paidSolanaClosed: "MPP での Solana の USDC 払いは、いま閉じています。",
  paidOverageNote:
    "無料枠を超えた鍵なしの check は別の購入で、払い方は下の専用の行にあります。",
  keylessPayBase: `/api/v1/check は x402 で Base（${CHAIN}）の USDC だけを受けます。`,
  keylessPay429: "/api/v1/check は上限の先で 429 を返します（支払いはありません）。",
  keylessDecisionBoth: "x402 の Base の USDC、または MPP の Solana の USDC",
  keylessDecisionBase: "x402 の Base の USDC",
  keylessDecisionSolana: "MPP の Solana の USDC",
  keylessCheckPage: "/check の頁は支払いを受けません。",
} as const;

const LABELS = {
  en: {
    section: "Disclosure under Japan's Act on Specified Commercial Transactions",
    seller: "Seller",
    responsible: "Person responsible for operations, address, and telephone number",
    contact: "Contact",
    contactSuffix: "(email)",
    price: "Price",
    perMonth: (name: string, usd: number, limit: string) => `${name}: ${usdPrice(usd)} per month (${limit} lookups a month)`,
    other: "Other charges",
    payMethod: "Payment method",
    whenPay: "When you pay",
    whenProvided: "When the service is provided",
    cancel: "Cancellation",
    refunds: "Refunds",
    prepaid: "Prepaid lookup packs",
    sellerPlan: "Seller plan and Pro paid in USDC",
    paidCalls: "Paid calls without a subscription",
    priority: "Paid priority re-measure",
    keyless: "Key-less check past the free daily limit",
    env: "Operating environment",
  },
  ja: {
    section: "特定商取引法に基づく表記",
    seller: "販売事業者",
    responsible: "運営責任者・所在地・電話番号",
    contact: "連絡先",
    contactSuffix: "（メール）",
    price: "販売価格",
    perMonth: (name: string, usd: number, limit: string) => `${name}: 月額 ${usdPrice(usd)}（月 ${limit} 回の API lookup）`,
    other: "その他の費用",
    payMethod: "支払い方法",
    whenPay: "支払い時期",
    whenProvided: "提供時期",
    cancel: "解約",
    refunds: "返金",
    prepaid: "前払いの lookup パック",
    sellerPlan: "Seller プランおよび USDC での Pro",
    paidCalls: "サブスクリプション以外の有料呼び出し",
    priority: "優先の測り直し（有料）",
    keyless: "鍵なしの 1 回払い（日次無料枠超過）",
    env: "動作環境",
  },
} as const;

export type CommercialDisclosureLocale = keyof typeof LABELS;

export function CommercialTransactionsDisclosure(props: {
  locale: CommercialDisclosureLocale;
  operatorCtx?: OperatorLegalContext;
  prepaidEnabled: boolean;
  overageOffered: boolean;
  baseOverage: boolean;
  solanaOverage: boolean;
  rails: PaidCheckRails;
  showSectionHeading?: boolean;
}) {
  const {
    locale,
    operatorCtx,
    prepaidEnabled,
    overageOffered,
    baseOverage,
    solanaOverage,
    rails,
    showSectionHeading = true,
  } = props;
  const isJa = locale === "ja";
  const L = LABELS[locale];
  const responsible = operatorResponsibleLines(isJa ? "ja" : "en", operatorCtx);
  const sellerLine = isJa ? operatorSellerLineJa(operatorCtx) : operatorSellerLineEn(operatorCtx);
  const priceTax = operatorNoticePriceTaxParagraph(operatorCtx, isJa ? "ja" : "en");
  const planLocale = isJa ? "ja-JP" : "en-US";

  const paidRailsNoteEn = () => {
    let s = "";
    if (rails.base === null) {
      s += "The paid seller check and the paid seller search take no payment on Base at the moment. ";
    }
    if (solanaOverage) {
      s +=
        rails.base === null
          ? "The paid seller check at /api/v1/paid/check can be paid in USDC on Solana over MPP. The RWA facts record takes USDC on Base."
          : "The paid seller check at /api/v1/paid/check can also be paid in USDC on Solana over MPP. The paid seller search and the RWA facts record take USDC on Base.";
    } else {
      s += "Payment in USDC on Solana over MPP is closed at the moment.";
    }
    s += " ";
    if (overageOffered) {
      s += "A key-less check past the free limit is a separate purchase, and its payment methods are in its own row below.";
    }
    return s;
  };

  const paidRailsNoteJa = () => {
    let s = "";
    if (rails.base === null) {
      s += `${JA.paidBaseNone} `;
    }
    if (solanaOverage) {
      s += rails.base === null ? JA.paidSolanaBaseNull : JA.paidSolanaBoth;
    } else {
      s += JA.paidSolanaClosed;
    }
    if (overageOffered) {
      s += ` ${JA.paidOverageNote}`;
    }
    return s;
  };

  const keylessPayMethodsEn = () => {
    const base = baseOverage
      ? "/api/v1/check takes USDC on Base (eip155:8453) over x402 only."
      : "/api/v1/check answers 429 past the limit (no payment).";
    const decision =
      baseOverage && solanaOverage
        ? "USDC on Base over x402, or USDC on Solana over MPP."
        : baseOverage
          ? "USDC on Base over x402."
          : "USDC on Solana over MPP.";
    return `No card. ${base} /api/v1/decision and /api/v1/resources/{id}/decision take ${decision} The /check page takes no payment.`;
  };

  const keylessPayMethodsJa = () => {
    const base = baseOverage ? JA.keylessPayBase : JA.keylessPay429;
    const decision =
      baseOverage && solanaOverage
        ? JA.keylessDecisionBoth
        : baseOverage
          ? JA.keylessDecisionBase
          : JA.keylessDecisionSolana;
    return `カードはありません。 ${base} /api/v1/decision と /api/v1/resources/{id}/decision は ${decision}。${JA.keylessCheckPage}`;
  };

  return (
    <section id="commercial-transactions" className="scroll-mt-24 space-y-3">
      {showSectionHeading ? <h2 className="sec-head">{L.section}</h2> : null}
      <dl className="space-y-3">
        <div>
          <dt className="text-brand-deep">{L.seller}</dt>
          <dd className="mt-1">{sellerLine}</dd>
        </div>
        <div>
          <dt className="text-brand-deep">{L.responsible}</dt>
          <dd className="mt-1">
            {"disclosed" in responsible ? (
              responsible.disclosed
            ) : (
              <>
                {responsible.lead}{" "}
                <a className="doc-link" href={SUPPORT_MAILTO}>
                  {SUPPORT_EMAIL}
                </a>{" "}
                {responsible.tail}
              </>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-brand-deep">{L.contact}</dt>
          <dd className="mt-1">
            <a className="doc-link" href={SUPPORT_MAILTO}>
              {SUPPORT_EMAIL}
            </a>{" "}
            {L.contactSuffix}
          </dd>
        </div>
        <div>
          <dt className="text-brand-deep">{L.price}</dt>
          <dd className="mt-1">
            <ul className="list-disc space-y-1 pl-5">
              {PLAN_ORDER.map((id) => {
                const plan = BILLING_PLANS[id];
                return (
                  <li key={id}>
                    {L.perMonth(plan.name, plan.monthlyUsd, plan.monthlyLimit.toLocaleString(planLocale))}
                  </li>
                );
              })}
            </ul>
            <p className="mt-2">{priceTax}</p>
          </dd>
        </div>
        <div>
          <dt className="text-brand-deep">{L.other}</dt>
          <dd className="mt-1">
            {isJa
              ? JA.other
              : "None from vet402. Currency-conversion or other fees your card issuer charges, and the cost of your internet connection, are yours."}
          </dd>
        </div>
        <div>
          <dt className="text-brand-deep">{L.payMethod}</dt>
          <dd className="mt-1">
            {isJa
              ? JA.payMethod
              : "Payment through Stripe Checkout (payment card, and any other method Stripe offers on that page). vet402 does not see or store card numbers."}
          </dd>
        </div>
        <div>
          <dt className="text-brand-deep">{L.whenPay}</dt>
          <dd className="mt-1">{isJa ? JA.whenPay : "The first month is charged when you complete Stripe Checkout. The subscription then renews automatically every month and is charged in advance at the start of each monthly period until you cancel. If you switch between Pro and Scale, Stripe prorates the difference on your next invoice (a charge for an upgrade, a credit for a downgrade)."}</dd>
        </div>
        <div>
          <dt className="text-brand-deep">{L.whenProvided}</dt>
          <dd className="mt-1">
            {isJa
              ? JA.whenProvided
              : "The paid monthly quota applies to your account as soon as Stripe reports that the payment succeeded. The Billing page shows the new plan once that notice arrives."}
          </dd>
        </div>
        <div>
          <dt className="text-brand-deep">{L.cancel}</dt>
          <dd className="mt-1">
            {isJa
              ? JA.cancel
              : 'Cancel at any time from Billing → "Manage subscription" (the Stripe customer portal). There is no cancellation fee. The paid quota continues until the end of the current period, then the account returns to Free.'}
          </dd>
        </div>
        <div>
          <dt className="text-brand-deep">{L.refunds}</dt>
          <dd className="mt-1">
            {isJa ? (
              <>
                {JA.refundLead}{" "}
                <a className="doc-link" href="/legal/terms#paid-subscriptions">
                  {JA.refundMid}
                </a>
                {JA.refundTail}
                {overageOffered && (
                  <>
                    {" "}
                    {JA.overageX402}
                    {solanaOverage && (
                      <>
                        {" "}
                        {JA.overageMpp}{" "}
                        <a className="doc-link" href={SUPPORT_MAILTO}>
                          {SUPPORT_EMAIL}
                        </a>
                      </>
                    )}{" "}
                    {JA.overageBought}
                  </>
                )}
              </>
            ) : (
              <>
                The service is digital and is provided as soon as payment succeeds, so vet402 does not refund unused lookups or unused time on a cancelled period, except where the law requires a refund. Details are in{" "}
                <a className="doc-link" href="/legal/terms#paid-subscriptions">
                  section 16 of the Terms
                </a>
                . This no-refund rule covers the subscriptions and prepaid packs only. It does not apply to the paid priority re-measure, which has its own refund rule below.
                {overageOffered && (
                  <>
                    {" "}
                    A one-time payment for a key-less call past the free daily limit is asked for only for a URL vet402 has a verdict for. Paid over x402 (USDC on Base), a call that could not return a verdict is not charged.
                    {solanaOverage && (
                      <>
                        {" "}
                        Paid over MPP (USDC on Solana, decision routes only), the USDC is sent before the call. When that call could not return a verdict (an error or a timeout), vet402 keeps a record of the payment and refunds it on request: email{" "}
                        <a className="doc-link" href={SUPPORT_MAILTO}>
                          {SUPPORT_EMAIL}
                        </a>{" "}
                        with the transaction signature.
                      </>
                    )}{" "}
                    A payment that bought a verdict is not refunded.
                  </>
                )}
              </>
            )}
          </dd>
        </div>
        {prepaidEnabled && (
          <div>
            <dt className="text-brand-deep">{L.prepaid}</dt>
            <dd className="mt-1">
              {isJa ? (
                <>
                  <p>{JA.prepaidLead(PREPAID_PACKS.pack5.validityDays)}</p>
                  <ul className="mt-2 list-disc space-y-1 pl-5">
                    {(["pack5", "pack20"] as const).map((id) => {
                      const pack = PREPAID_PACKS[id];
                      return (
                        <li key={id}>
                          {JA.prepaidItem(
                            prepaidPackPriceLabel(id),
                            pack.usd,
                            pack.credits.toLocaleString(planLocale),
                            pack.validityDays,
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  <p className="mt-2">{JA.prepaidTail}</p>
                </>
              ) : (
                <>
                  <p>
                    Optional one-time packs on Billing after the monthly quota is spent. Each pack grants a fixed number of API lookups that expire{" "}
                    {PREPAID_PACKS.pack5.validityDays} days after purchase:
                  </p>
                  <ul className="mt-2 list-disc space-y-1 pl-5">
                    {(["pack5", "pack20"] as const).map((id) => {
                      const pack = PREPAID_PACKS[id];
                      return (
                        <li key={id}>
                          {prepaidPackPriceLabel(id)} ({usdPrice(pack.usd)}): {pack.credits.toLocaleString(planLocale)} lookups, valid{" "}
                          {pack.validityDays} days from purchase
                        </li>
                      );
                    })}
                  </ul>
                  <p className="mt-2">
                    Prepaid lookups are used only after the monthly quota for the account is exhausted. They do not roll over past expiry and are not exchanged for cash, except where applicable law requires a refund.
                  </p>
                </>
              )}
            </dd>
          </div>
        )}
        <div id="seller-plan-pro-usdc">
          <dt className="text-brand-deep">{L.sellerPlan}</dt>
          <dd className="mt-1 space-y-2">
            {isJa ? (
              <>
                <p>{JA.sellerPlan(SELLER_PLAN_TIERS, BLOCK_DAYS)}</p>
                <p>
                  <strong>{JA.proUsdc(PRO_USDC, BLOCK_DAYS)}</strong>
                </p>
                <p>
                  <strong>{JA.sellerPay(BLOCK_DAYS)}</strong>
                </p>
                <p>
                  <strong>{JA.sellerRefundLead}</strong>
                </p>
                <ul className="list-disc space-y-1 pl-5">
                  <li>{JA.sellerRefund1(BLOCK_DAYS)}</li>
                  <li>{JA.sellerRefund2(BLOCK_DAYS)}</li>
                  <li>{JA.sellerRefund3(BLOCK_DAYS, USDC_DUST)}</li>
                </ul>
                <p>
                  {JA.sellerRefundAsk(SELLER_REFUND_DAYS)}{" "}
                  <a className="doc-link" href={SUPPORT_MAILTO}>
                    {SUPPORT_EMAIL}
                  </a>
                </p>
              </>
            ) : (
              <>
                <p>
                  Seller plan: {SELLER_PLAN_TIERS} USDC for {BLOCK_DAYS} days for one host. The price depends on the Base USDC paid to that host in the last {BLOCK_DAYS} days, and the plan page shows the price before you pay. The plan has that host&apos;s re-test requests read first, and it queues a paid test about once a week while the public record shows no purchase of that host from the last seven days.
                </p>
                <p>
                  <strong>Pro paid in USDC:</strong> {PRO_USDC} USDC for {BLOCK_DAYS} days.
                </p>
                <p>
                  <strong>Payment:</strong> USDC on Base, sent in one payment that your wallet signs. <strong>When the service is provided:</strong> each payment buys one block of {BLOCK_DAYS} days. The plan turns on when vet402 confirms the payment on the chain, and the block starts at that moment. If an earlier block for the same host or the same Pro key is still running at that moment, the new block starts when the earlier one ends. <strong>Renewal:</strong> neither renews by itself, so there is nothing to cancel.
                </p>
                <p>
                  <strong>Refunds:</strong> a payment is not refunded once vet402 has confirmed it on the chain, except in the cases below or where the law requires a refund.
                </p>
                <ul className="list-disc space-y-1 pl-5">
                  <li>
                    You paid and the plan did not turn on. You choose one of two. A person at vet402 turns it on, and the {BLOCK_DAYS} days of that payment start at the moment the person turns it on, or when an earlier block for the same host or the same Pro key ends if that is later. Or vet402 returns the full amount of that payment, and the dates of every other block stay as they are.
                  </li>
                  <li>You paid more than once for the same host or the same Pro key when you meant to pay once. vet402 returns each extra payment and takes back its block of {BLOCK_DAYS} days.</li>
                  <li>
                    vet402 ends the plan early. For each payment, vet402 returns the amount of that payment multiplied by the number of full days left in its block and divided by {BLOCK_DAYS}, with any fraction below {USDC_DUST} USDC dropped. A block that has not started is returned in full. If you stop using the plan early yourself, nothing is returned.
                  </li>
                </ul>
                <p>
                  To ask for a refund, email{" "}
                  <a className="doc-link" href={SUPPORT_MAILTO}>
                    {SUPPORT_EMAIL}
                  </a>{" "}
                  with the transaction hash. A person reads the request and sends the refund within {SELLER_REFUND_DAYS} days of your email, in USDC on Base, to the wallet that paid.
                </p>
              </>
            )}
          </dd>
        </div>
        <div id="paid-calls-without-subscription">
          <dt className="text-brand-deep">{L.paidCalls}</dt>
          <dd className="mt-1 space-y-2">
            {isJa ? (
              <>
                <p>
                  <strong>{JA.paidPrice(CALL_PRICE_USDC, CALL_PRICE_USDC, RWA_USDC)}</strong>
                </p>
                <p>
                  <strong>支払い:</strong> Base の USDC を x402 で払います。{paidRailsNoteJa()}
                </p>
                <p>
                  <strong>{JA.paidWhen}</strong>
                </p>
                <p>
                  <strong>{JA.paidRefundBase}</strong> {JA.paidRefundSolana}{" "}
                  <a className="doc-link" href={SUPPORT_MAILTO}>
                    {SUPPORT_EMAIL}
                  </a>
                </p>
              </>
            ) : (
              <>
                <p>
                  <strong>Price:</strong> seller check, {CALL_PRICE_USDC} USDC per call. Seller search, {CALL_PRICE_USDC} USDC per call. RWA facts record, {RWA_USDC} USDC per call. The 402 answer shows the price before you sign, and that price is the one that applies.
                </p>
                <p>
                  <strong>Payment:</strong> USDC on Base over x402. {paidRailsNoteEn()}
                </p>
                <p>
                  <strong>When the service is provided:</strong> the answer to the call is the service, and it comes back in the same response.
                </p>
                <p>
                  <strong>Refunds:</strong> For payments on Base over x402, vet402 takes the payment only when it has an answer to give, and a call that ends without one is not charged. If you were charged on Base and the answer did not reach you, send the same signed request again: it returns the answer and is not charged a second time. If that does not work, email{" "}
                  <a className="doc-link" href={SUPPORT_MAILTO}>
                    {SUPPORT_EMAIL}
                  </a>{" "}
                  with the transaction hash, and vet402 returns the payment. For payments on Solana over MPP, you can pay before the call, so a call that ends without an answer can already be paid. If you paid on Solana and got no answer, email{" "}
                  <a className="doc-link" href={SUPPORT_MAILTO}>
                    {SUPPORT_EMAIL}
                  </a>{" "}
                  with the transaction signature, and vet402 returns the payment. A payment whose answer you received is not refunded, except where the law requires it.
                </p>
              </>
            )}
          </dd>
        </div>
        <div id="priority-re-measure">
          <dt className="text-brand-deep">{L.priority}</dt>
          <dd className="mt-1 space-y-2">
            {PRIORITY_RETEST_PAUSED && (
              <p>
                {isJa ? (
                  JA.priorityPaused
                ) : (
                  <>
                    Paused at the moment: the route answers <code>priority_retest_paused</code> and takes no payment. The terms below apply once it reopens.
                  </>
                )}
              </p>
            )}
            <p>
              {isJa ? (
                <>
                  <strong>{JA.priorityPrice(priorityRetestPriceLabel())}</strong>
                </>
              ) : (
                <>
                  <strong>Price:</strong> {priorityRetestPriceLabel()} per request, the full amount. vet402 adds no other charge.
                </>
              )}
            </p>
            <p>
              {isJa ? (
                <strong>{JA.priorityPay(CHAIN)}</strong>
              ) : (
                <>
                  <strong>Payment method.</strong> USDC on Base ({CHAIN}), paid over x402 (an EIP-3009 authorization that the payer signs, settled through the CDP x402 facilitator). No card. The payment is taken when vet402 settles the signed authorization, after the checks described in section 17 of the Terms.
                </>
              )}
            </p>
            <p>
              {isJa ? (
                <strong>{JA.priorityWhen(PRIORITY_HOURS)}</strong>
              ) : (
                <>
                  <strong>When the service is provided:</strong> L0, a free check of the listing&apos;s 402 answer, runs on the first hourly run after the paid request. L1, a real paid purchase by vet402, is tried on the hourly runs after L0, for up to {PRIORITY_HOURS} hours after the paid request.
                </>
              )}
            </p>
            <p>
              {isJa ? (
                <strong>
                  返金:{" "}
                  <a className="doc-link" href="/legal/terms#priority-re-measure">
                    利用規約第17節
                  </a>
                  {JA.priorityRefundTail(PRIORITY_HOURS, PRIORITY_REFUND_DAYS)}
                </strong>
              ) : (
                <>
                  <strong>Refunds:</strong> As in{" "}
                  <a className="doc-link" href="/legal/terms#priority-re-measure">
                    section 17 of the Terms
                  </a>
                  : when a request closes as expired (no paid L1 attempt made for it within {PRIORITY_HOURS} hours) or refused (the listing left the catalog after payment, or vet402 could not record or confirm the payment), the operator of vet402 returns the same amount of USDC by hand to the wallet that paid, on Base, within {PRIORITY_REFUND_DAYS} days of the paid request. A request that reaches done is not refunded.
                </>
              )}
            </p>
          </dd>
        </div>
        {overageOffered && (
          <div id="keyless-daily-overage">
            <dt className="text-brand-deep">{L.keyless}</dt>
            <dd className="mt-1 space-y-2">
              <p>
                {isJa ? (
                  <strong>{JA.keylessPrice(overagePriceUsdcLabel(), KEYLESS_DAILY_CHECK_LIMIT_LABEL)}</strong>
                ) : (
                  <>
                    <strong>Price:</strong> {overagePriceUsdcLabel()} USDC per check, the full amount, for each key-less call to /api/v1/check, /api/v1/decision or /api/v1/resources/{"{id}"}/decision after the first {KEYLESS_DAILY_CHECK_LIMIT_LABEL} free calls to them from one IP in a UTC day, asked for only when vet402 has a verdict for the URL. A URL with no verdict gets the free answer. The /check page and the MCP tools have no paid step. vet402 adds no other charge.
                  </>
                )}
              </p>
              <p>
                <strong>{isJa ? "支払い方法。" : "Payment method."}</strong>{" "}
                {isJa ? keylessPayMethodsJa() : keylessPayMethodsEn()}
              </p>
              <p>
                <strong>{isJa ? "提供時期:" : "When the service is provided:"}</strong>{" "}
                {isJa ? (
                  <>
                    応答は支払いと同じ応答で返ります。
                    {baseOverage ? ` ${JA.keylessWhenX402}` : ""}
                    {solanaOverage ? ` ${JA.keylessWhenMpp}` : ""}
                  </>
                ) : (
                  <>
                    The answer comes in the same response as the payment.
                    {baseOverage ? " Over x402 the payment is taken only when that answer is a 200 that carries a verdict." : ""}
                    {solanaOverage
                      ? " Over MPP the USDC is sent before the call, and a payment for a call that could not return a verdict is refunded on request, as in the Refunds row."
                      : ""}
                  </>
                )}
              </p>
            </dd>
          </div>
        )}
        <div>
          <dt className="text-brand-deep">{L.env}</dt>
          <dd className="mt-1">
            {isJa ? (
              <>
                {JA.env}
                <a className="doc-link" href="/legal/privacy">
                  プライバシーポリシー
                </a>
                {JA.envTail}
              </>
            ) : (
              <>
                API: any HTTPS client. Dashboard: a current version of a major web browser with JavaScript and cookies enabled (one strictly necessary login cookie; see the{" "}
                <a className="doc-link" href="/legal/privacy">
                  Privacy Policy
                </a>
                ).
              </>
            )}
          </dd>
        </div>
      </dl>
    </section>
  );
}