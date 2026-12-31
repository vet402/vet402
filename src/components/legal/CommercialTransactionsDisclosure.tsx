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

const LABELS = {
  en: {
    section: "Disclosure under Japan's Act on Specified Commercial Transactions",
    seller: "Seller",
    responsible: "Person responsible for operations, address, and telephone number",
    contact: "Contact",
    contactSuffix: "(email)",
    price: "Price",
    perMonth: (name: string, usd: number, limit: string) => `${name}: US$${usd} per month (${limit} lookups a month)`,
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
    perMonth: (name: string, usd: number, limit: string) => `${name}: 月額 US$${usd}（月 ${limit} 回の API lookup）`,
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
}) {
  const { locale, operatorCtx, prepaidEnabled, overageOffered, baseOverage, solanaOverage, rails } = props;
  const L = LABELS[locale];
  const responsible = operatorResponsibleLines(locale === "ja" ? "ja" : "en", operatorCtx);
  const sellerLine = locale === "ja" ? operatorSellerLineJa(operatorCtx) : operatorSellerLineEn(operatorCtx);
  const priceTax = operatorNoticePriceTaxParagraph(operatorCtx);
  const planLocale = locale === "ja" ? "ja-JP" : "en-US";
  return (
    <section id="commercial-transactions" className="scroll-mt-24 space-y-3">
          <h2 className="sec-head">
            {L.section}
          </h2>
          <dl className="space-y-3">
            <div>
              <dt className="text-brand-deep">{L.seller}</dt>
              <dd className="mt-1">{sellerLine}</dd>
            </div>
            <div>
              <dt className="text-brand-deep">
                {L.responsible}
              </dt>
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
                None from vet402. Currency-conversion or other fees your card issuer charges, and
                the cost of your internet connection, are yours.
              </dd>
            </div>
            <div>
              <dt className="text-brand-deep">{L.payMethod}</dt>
              <dd className="mt-1">
                Payment through Stripe Checkout (payment card, and any other method Stripe offers on
                that page). We do not see or store card numbers.
              </dd>
            </div>
            <div>
              <dt className="text-brand-deep">{L.whenPay}</dt>
              <dd className="mt-1">
                The first month is charged when you complete Stripe Checkout. The subscription then
                renews automatically every month and is charged in advance at the start of each
                monthly period until you cancel. If you switch between Pro and Scale, Stripe
                prorates the difference on your next invoice (a charge for an upgrade, a credit for
                a downgrade).
              </dd>
            </div>
            <div>
              <dt className="text-brand-deep">{L.whenProvided}</dt>
              <dd className="mt-1">
                The paid monthly quota applies to your account as soon as Stripe tells us the
                payment succeeded. The Billing page shows the new plan once that notice arrives.
              </dd>
            </div>
            <div>
              <dt className="text-brand-deep">{L.cancel}</dt>
              <dd className="mt-1">
                Cancel at any time from Billing → &quot;Manage subscription&quot; (the Stripe
                customer portal). There is no cancellation fee. The paid quota continues until the
                end of the current period, then the account returns to Free.
              </dd>
            </div>
            <div>
              <dt className="text-brand-deep">{L.refunds}</dt>
              <dd className="mt-1">
                The service is digital and is provided as soon as payment succeeds, so we do not
                refund unused lookups or unused time on a cancelled period, except where the law
                requires a refund. Details are in{" "}
                <a className="doc-link" href="/legal/terms#paid-subscriptions">
                  section 16 of the Terms
                </a>
                . This no-refund rule covers the subscriptions and prepaid packs only. It does not
                apply to the paid priority re-measure, which has its own refund rule below.
                {/* 2026-12-14（特命A 案1）: 上限を超えた 1 回払い。払い方ごとに分ける。根拠: gate.ts（支払いを求める前に答えを引き、
                    判定のある問いだけ 402）、overage-payment.ts（x402 は判定の出た 200 のときだけ settle。MPP は判定を返せなかった先払いを
                    mpp_unused_prepaid に残す）。試験 tests/keyless-daily-settle-only-verdict-1214.test.ts と keyless-daily-scope-1214.pg.test.ts。 */}
                {overageOffered && (
                  <>
                    {" "}
                    A one-time payment for a key-less call past the free daily limit is asked for only for a URL vet402 has a
                    verdict for. Paid over x402 (USDC on Base), a call that could not return a verdict is not charged.
                    {solanaOverage && (
                      <>
                        {" "}
                        Paid over MPP (USDC on Solana, decision routes only), the USDC is sent before the call. When that
                        call could not return a verdict (an error or a timeout), vet402 keeps a record of the payment and
                        refunds it on request: email{" "}
                        <a className="doc-link" href={SUPPORT_MAILTO}>
                          {SUPPORT_EMAIL}
                        </a>{" "}
                        with the transaction signature.
                      </>
                    )}{" "}
                    A payment that bought a verdict is not refunded.
                  </>
                )}
              </dd>
            </div>
            {prepaidEnabled && (
              <div>
                <dt className="text-brand-deep">{L.prepaid}</dt>
                <dd className="mt-1">
                  <p>
                    Optional one-time packs on Billing after the monthly quota is spent. Each pack
                    grants a fixed number of API lookups that expire {PREPAID_PACKS.pack5.validityDays}{" "}
                    days after purchase:
                  </p>
                  <ul className="mt-2 list-disc space-y-1 pl-5">
                    {(["pack5", "pack20"] as const).map((id) => {
                      const pack = PREPAID_PACKS[id];
                      return (
                        <li key={id}>
                          {prepaidPackPriceLabel(id)} (US${pack.usd}):{" "}
                          {pack.credits.toLocaleString("en-US")} lookups, valid {pack.validityDays}{" "}
                          days from purchase
                        </li>
                      );
                    })}
                  </ul>
                  <p className="mt-2">
                    Prepaid lookups are used only after the monthly quota for the account is
                    exhausted. They do not roll over past expiry and are not exchanged for cash,
                    except where applicable law requires a refund.
                  </p>
                </dd>
              </div>
            )}
            <div id="seller-plan-pro-usdc">
              <dt className="text-brand-deep">{L.sellerPlan}</dt>
              <dd className="mt-1 space-y-2">
                <p>
                  Seller plan: 29, 99 or 299 USDC for 30 days for one host. The price depends on the Base USDC paid
                  to that host in the last 30 days, and the plan page shows the price before you pay. The plan has
                  that host&apos;s re-test requests read first, and it queues a paid test about once a week while the
                  public record shows no purchase of that host from the last seven days.
                </p>
                <p>
                  <strong>Pro paid in USDC:</strong> 49 USDC for 30 days.
                </p>
                <p>
                  <strong>Payment:</strong> USDC on Base, sent in one payment that your wallet signs.{" "}
                  <strong>When the service is provided:</strong> each payment buys one block of 30 days. The plan
                  turns on when vet402 confirms the payment on the chain, and the block starts at that moment. If
                  an earlier block for the same host or the same Pro key is still running at that moment, the new
                  block starts when the earlier one ends. <strong>Renewal:</strong> neither renews by itself, so
                  there is nothing to cancel.
                </p>
                <p>
                  <strong>Refunds:</strong> a payment is not refunded once vet402 has confirmed it on the chain,
                  except in the cases below or where the law requires a refund.
                </p>
                <ul className="list-disc space-y-1 pl-5">
                  <li>
                    You paid and the plan did not turn on. You choose one of two. A person at vet402 turns it on,
                    and the 30 days of that payment start at the moment the person turns it on, or when an earlier
                    block for the same host or the same Pro key ends if that is later. Or vet402 returns the full
                    amount of that payment, and the dates of every other block stay as they are.
                  </li>
                  <li>
                    You paid more than once for the same host or the same Pro key when you meant to pay once.
                    vet402 returns each extra payment and takes back its block of 30 days.
                  </li>
                  <li>
                    vet402 ends the plan early. For each payment, vet402 returns the amount of that payment
                    multiplied by the number of full days left in its block and divided by 30, with any fraction
                    below 0.000001 USDC dropped. A block that has not started is returned in full. If you stop
                    using the plan early yourself, nothing is returned.
                  </li>
                </ul>
                <p>
                  To ask for a refund, email{" "}
                  <a className="doc-link" href={SUPPORT_MAILTO}>
                    {SUPPORT_EMAIL}
                  </a>{" "}
                  with the transaction hash. A person reads the request and sends the refund within 14 days of your
                  email, in USDC on Base, to the wallet that paid.
                </p>
              </dd>
            </div>
            <div id="paid-calls-without-subscription">
              <dt className="text-brand-deep">{L.paidCalls}</dt>
              <dd className="mt-1 space-y-2">
                <p>
                  <strong>Price:</strong> seller check, 0.002 USDC per call. Seller search, 0.002 USDC per call. RWA
                  facts record, 0.01 USDC per call. The 402 answer shows the price before you sign, and that price is
                  the one that applies.
                </p>
                <p>
                  <strong>Payment:</strong> USDC on Base over x402.{" "}
                  {rails.base === null
                    ? "The paid seller check and the paid seller search take no payment on Base at the moment. "
                    : ""}
                  {solanaOverage
                    ? rails.base === null
                      ? "The paid seller check at /api/v1/paid/check can be paid in USDC on Solana over MPP. The RWA facts record takes USDC on Base."
                      : "The paid seller check at /api/v1/paid/check can also be paid in USDC on Solana over MPP. The paid seller search and the RWA facts record take USDC on Base."
                    : "Payment in USDC on Solana over MPP is closed at the moment."}{" "}
                  {overageOffered
                    ? "A key-less check past the free limit is a separate purchase, and its payment methods are in its own row below."
                    : null}
                </p>
                <p>
                  <strong>When the service is provided:</strong> the answer to the call is the service, and it comes
                  back in the same response.
                </p>
                <p>
                  <strong>Refunds:</strong> For payments on Base over x402, vet402 takes the payment only when it
                  has an answer to give, and a call that ends without one is not charged. If you were charged on Base
                  and the answer did not reach you, send the same signed request again: it returns the answer and is
                  not charged a second time. If that does not work, email{" "}
                  <a className="doc-link" href={SUPPORT_MAILTO}>
                    {SUPPORT_EMAIL}
                  </a>{" "}
                  with the transaction hash, and vet402 returns the payment. For payments on Solana over MPP, you can
                  pay before the call, so a call that ends without an answer can already be paid. If you paid on
                  Solana and got no answer, email{" "}
                  <a className="doc-link" href={SUPPORT_MAILTO}>
                    {SUPPORT_EMAIL}
                  </a>{" "}
                  with the transaction signature, and vet402 returns the payment. A payment whose answer you received
                  is not refunded, except where the law requires it.
                </p>
              </dd>
            </div>
            {/* 2026-12-09: 有料の優先測り直し（x402・USDC）の表示。値段は priority-retest-price.ts の定数、返金は terms §17。 */}
            <div id="priority-re-measure">
              <dt className="text-brand-deep">{L.priority}</dt>
              <dd className="mt-1 space-y-2">
                {PRIORITY_RETEST_PAUSED && (
                  <p>
                    Paused at the moment: the route answers <code>priority_retest_paused</code> and
                    takes no payment. The terms below apply once it reopens.
                  </p>
                )}
                <p>
                  <strong>Price:</strong> {priorityRetestPriceLabel()} per request, the full amount.
                  vet402 adds no other charge.
                </p>
                <p>
                  <strong>Payment method.</strong> USDC on Base (eip155:8453), paid over x402 (an
                  EIP-3009 authorization that the payer signs, settled through the CDP x402
                  facilitator). No card. The payment is taken when vet402 settles the signed
                  authorization, after the checks described in section 17 of the Terms.
                </p>
                <p>
                  <strong>When the service is provided:</strong> L0, a free check of the
                  listing&apos;s 402 answer, runs on the first hourly run after the paid request. L1,
                  a real paid purchase by vet402, is tried on the hourly runs after L0, for up to 24
                  hours after the paid request.
                </p>
                <p>
                  <strong>Refunds:</strong> As in{" "}
                  <a className="doc-link" href="/legal/terms#priority-re-measure">
                    section 17 of the Terms
                  </a>
                  : when a request closes as expired (no paid L1 attempt made for it within 24 hours)
                  or refused (the listing left the catalog after payment, or vet402 could not record or confirm the payment), the operator of vet402
                  returns the same amount of USDC by hand to the wallet that paid, on Base, within 7 days of the paid request. A request
                  that reaches done is not refunded.
                </p>
              </dd>
            </div>
            {/* 2026-12-14: 鍵なしの日の無料枠を超えた 1 回ごとの判定。値段は keyless-daily/config.ts の overagePriceAtomic。旗が閉じているか払える口が無ければ出さない。 */}
            {overageOffered && (
              <div id="keyless-daily-overage">
                <dt className="text-brand-deep">{L.keyless}</dt>
                <dd className="mt-1 space-y-2">
                  <p>
                    <strong>Price:</strong> {overagePriceUsdcLabel()} USDC per check, the full amount, for each key-less call
                    to /api/v1/check, /api/v1/decision or /api/v1/resources/{"{id}"}/decision after the first{" "}
                    {KEYLESS_DAILY_CHECK_LIMIT_LABEL} free calls to them from one IP in a UTC day, asked for only when vet402
                    has a verdict for the URL. A URL with no verdict gets the free answer. The /check page and the MCP tools
                    have no paid step. vet402 adds no other charge.
                  </p>
                  <p>
                    <strong>Payment method.</strong> No card.{" "}
                    {baseOverage
                      ? "/api/v1/check takes USDC on Base (eip155:8453) over x402 only."
                      : "/api/v1/check answers 429 past the limit (no payment)."}{" "}
                    /api/v1/decision and /api/v1/resources/{"{id}"}/decision take{" "}
                    {baseOverage && solanaOverage
                      ? "USDC on Base over x402, or USDC on Solana over MPP."
                      : baseOverage
                        ? "USDC on Base over x402."
                        : "USDC on Solana over MPP."}{" "}
                    The /check page takes no payment.
                  </p>
                  <p>
                    <strong>When the service is provided:</strong> The answer comes in the same response as the payment.
                    {baseOverage ? " Over x402 the payment is taken only when that answer is a 200 that carries a verdict." : ""}
                    {solanaOverage
                      ? " Over MPP the USDC is sent before the call, and a payment for a call that could not return a verdict is refunded on request, as in the Refunds row."
                      : ""}
                  </p>
                </dd>
              </div>
            )}
            <div>
              <dt className="text-brand-deep">{L.env}</dt>
              <dd className="mt-1">
                API: any HTTPS client. Dashboard: a current version of a major web browser with
                JavaScript and cookies enabled (one strictly necessary login cookie; see the{" "}
                <a className="doc-link" href="/legal/privacy">
                  Privacy Policy
                </a>
                ).
              </dd>
            </div>
          </dl>
        </section>


  );
}
