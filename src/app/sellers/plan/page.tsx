import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import ReservationForm from "@/components/site/ReservationForm";
import SellerPlanBrowserPay from "@/components/sellers/SellerPlanBrowserPay";
import { apiEndpointId } from "@/lib/docs/api-endpoints-toc";
import { breadcrumbJsonLd, pageMetadata, webPageJsonLd } from "@/lib/seo";
import { reservationHostFromQuery } from "@/lib/waitlist/input";
import { safeJsonLd } from "@/lib/util/json-ld";
import { PRIORITY_RETEST_PAUSED } from "@/lib/observatory/priority-retest-price";
import { SELLER_PLAN_PRIORITY_SLOTS_PER_RUN } from "@/lib/observatory/seller-retest-requests";
import { MAX_PER_PURCHASE_UNITS } from "@/lib/observatory/max-purchase-units";
import { sellerPlanBracketLabel, sellerPlanPriceLabel } from "@/lib/sellers/seller-plan-labels";
import { readSellerPlanHostStatus, type SellerPlanHostStatus } from "@/lib/sellers/seller-plan-status";

const PATH = "/sellers/plan";
const DESCRIPTION =
  "vet402 sets a seller plan at $29, $99, or $299 for 30 days from Base USDC paid to the host in the last 30 days. The plan does not renew by itself. Paying does not buy a better verdict.";

export const metadata: Metadata = pageMetadata({
  title: "Seller plan",
  description: DESCRIPTION,
  path: PATH,
});

type Props = { searchParams: Promise<{ host?: string | string[] }> };

function usdOfUnits(units: bigint): string {
  const cents = units / 10_000n;
  return `$${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** 払う口を出さない理由の1行。条件は 402 の関門（seller-plan-pg の listed）と同じ式・同じ上限。 */
export function sellerPlanNotBuyableReason(status: SellerPlanHostStatus): string | null {
  if (status.buyable === "no_listing") {
    return `vet402 does not sell a seller plan for ${status.host}: the host is not in the vet402 catalog, so the plan would have nothing to re-measure.`;
  }
  if (status.buyable === "not_buyable") {
    return (
      `vet402 does not sell a seller plan for ${status.host}: the vet402 catalog has no listing on it that vet402 can buy for a ` +
      `re-measure (active, paid in USDC on Base over https, at or under ${usdOfUnits(MAX_PER_PURCHASE_UNITS)} per call, ` +
      `GET including when the listing does not name a method, or POST when the vet402 catalog records that the seller declared a request body).`
    );
  }
  return null;
}

/**
 * 2026-12-16: ?host= の最初の画面。段・受取の区分・次の一手。買えない host には理由の1行。枠が有効なら期限。
 * 段は 402 と同じ読み取り（seller-plan-status）。読めないものは出さない。
 */
function HostPlanSummary({ status }: { status: SellerPlanHostStatus }) {
  const reason = sellerPlanNotBuyableReason(status);
  const label = `Seller plan for ${status.host}`;
  const active = status.activeUntil ? (
    <p className="mt-2">
      Seller plan active until {status.activeUntil} UTC.{" "}
      <Link href="#free-remeasure" className="doc-link">
        Ask for the next re-measure
      </Link>
    </p>
  ) : null;
  if (reason) {
    return (
      <section aria-label={label} className="doc-p mt-6 border border-brand-deep px-4 py-3">
        {active}
        <p className="mt-2">{reason} Nothing can be paid for this host here.</p>
      </section>
    );
  }
  if (!status.offer && !active) {
    if (status.buyable !== "yes") return null;
    return (
      <section aria-label={label} className="doc-p mt-6 border border-brand-deep px-4 py-3">
        <p>vet402 could not read what {status.host} was paid just now, so this page shows no price. Try again in a minute.</p>
      </section>
    );
  }
  return (
    <section aria-label={label} className="doc-p mt-6 border border-brand-deep px-4 py-3">
      {status.offer ? (
        <>
          <p className="font-semibold text-brand-deep">
            {status.host}: {sellerPlanPriceLabel(status.offer.usd)}
          </p>
          <p className="mt-2">
            Paid to this host in Base USDC in the last 30 days: {sellerPlanBracketLabel(status.offer.tier)}.
          </p>
        </>
      ) : null}
      {active}
      <p className="mt-2">
        {status.activeUntil ? "To add 30 days: " : "Next: "}prove you run {status.host} (steps 1 to 3), then pay (step 4).{" "}
        <Link href="#pay" className="doc-link">
          How to pay for this host
        </Link>
      </p>
    </section>
  );
}

/**
 * 2026-12-09: 有料の優先測り直しの案内は PRIORITY_RETEST_PAUSED（priority-retest-price.ts の 1 か所）で切り替える。止めている間は
 * 止まっている文、再開したら再開後の文。priorityRetestPaused は試験が両方の文を描くためだけの口。
 */
export function SellerPlanArticle({
  initialHost = "",
  priorityRetestPaused = PRIORITY_RETEST_PAUSED,
  status = null,
}: {
  initialHost?: string;
  priorityRetestPaused?: boolean;
  /** ?host= の状態。null は読まなかった・読めなかったで、頁は今までどおり。 */
  status?: SellerPlanHostStatus | null;
}) {
  const hostStatus = status && initialHost && status.host === initialHost ? status : null;
  // 買えない host（402 の関門が断る host）には払う口を出さない。読めないときは今までどおり出す。
  const payOpen = !hostStatus || sellerPlanNotBuyableReason(hostStatus) === null;
  // 2026-12-16: 止まっているのは1回払いの優先の測り直しだけ。売り手枠の先頭の扱いは止まっていない。
  // ?host= のときは、売り手枠の箱と並んで「枠も止まっている」と読まれないよう、払う口の節より下に置く。
  const pausedBox = priorityRetestPaused ? (
    <p className="doc-p mt-6 border border-brand-deep px-4 py-3 font-semibold text-brand-deep">
      The one-off paid priority re-measure is paused. No payment is taken for it. The place ahead of other requests
      that a seller plan gives is not affected. The free re-measure below stays open.
    </p>
  ) : null;
  const sellerPage = (
    <Link href={initialHost ? `/sellers/${encodeURIComponent(initialHost)}` : "/sellers"} className="doc-link">
      {initialHost ? `the page for ${initialHost}` : "find your seller page"}
    </Link>
  );
  return (
    <article className="sheet">
      <h1 className="page-title mt-8">Seller plan</h1>
      {hostStatus ? <HostPlanSummary status={hostStatus} /> : null}
      <p className="doc-p mt-8">
        vet402 sets the price for 30 days from what the host was paid on Base USDC in the last 30 days. The plan does not
        renew by itself.
      </p>
      <table className="mt-6 w-full max-w-xl border-collapse text-left text-[0.9375rem] text-brand">
        <thead>
          <tr>
            <th scope="col" className="border border-brand-deep px-3 py-2">
              Paid to this host in the last 30 days
            </th>
            <th scope="col" className="border border-brand-deep px-3 py-2">
              Price for 30 days
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="border border-brand-deep px-3 py-2">Under $500, including nothing counted</td>
            <td className="border border-brand-deep px-3 py-2">$29</td>
          </tr>
          <tr>
            <td className="border border-brand-deep px-3 py-2">$500 and under $5,000</td>
            <td className="border border-brand-deep px-3 py-2">$99</td>
          </tr>
          <tr>
            <td className="border border-brand-deep px-3 py-2">$5,000 or more</td>
            <td className="border border-brand-deep px-3 py-2">$299</td>
          </tr>
        </tbody>
      </table>
      <p className="doc-p mt-6 border border-brand-deep px-4 py-3 font-semibold text-brand-deep">
        Paying does not buy a better verdict.{" "}
        <Link href="/integrity#no-paid-results" className="doc-link">
          Integrity Terms
        </Link>
      </p>
      {initialHost ? null : pausedBox}
      {payOpen ? (
        <>
          <h2 id="pay" className="sec-head mt-10 scroll-mt-24">
            Pay for this host
          </h2>
          {initialHost ? <SellerPlanBrowserPay host={initialHost} /> : null}
          <p className="doc-p mt-6">
            Prove the host, then POST{" "}
            <code>
              {initialHost
                ? `/api/v1/billing/seller-plan?host=${encodeURIComponent(initialHost)}`
                : "/api/v1/billing/seller-plan?host=<host>"}
            </code>
            . A request with no payment signature returns the price. A host that is not proven is refused before any charge.
          </p>
          <p className="doc-p">
            Paying from your own code: the price is above the default limit of the common payment client, so set that limit
            first. The setting and a code sample are in the{" "}
            <Link href={`/docs/api#${apiEndpointId("POST", "/api/v1/billing/seller-plan")}`} className="doc-link">
              API docs
            </Link>
            . Pay from an ordinary wallet that signs with its own key. Contract wallets such as Safe are not accepted.
          </p>
          <ol className="mt-4 list-decimal space-y-2 pl-5 text-[0.9375rem] text-brand">
            <li>
              POST <code>/api/v1/billing/seller-plan/proof</code> with a JSON body{" "}
              <code>{`{"host":"<host>"}`}</code>. Copy the token from the response.
            </li>
            <li>
              Put that token, and no other characters, at{" "}
              <code>https://&lt;host&gt;/.well-known/vet402-seller-plan</code>.
            </li>
            <li>
              POST <code>/api/v1/billing/seller-plan/proof/confirm</code> with the same JSON body.
            </li>
            <li>
              POST <code>/api/v1/billing/seller-plan</code> for that host with the payment signature. vet402 names the price
              for that host. 30 days. It does not renew by itself. If this host already has an active seller plan, a later
              POST with a new payment signature adds 30 days and charges again. The buttons on this page do not ask for
              another signature while that grant is active.
            </li>
          </ol>
        </>
      ) : null}
      {initialHost ? pausedBox : null}
      <h2 id="free-remeasure" className="sec-head mt-10 scroll-mt-24">
        Ask for a free re-measure
      </h2>
      <p className="doc-p">
        Free, with no plan. vet402 reads each request. When the listing answers with a payment request vet402 can pay,
        vet402 buys from it again with its own wallet and adds that purchase to the public record, whatever comes back.
        Asking does not change how the verdict is read.
      </p>
      <p className="doc-p">
        For a re-measure a seller asks for, and only for that one, vet402 can keep a private record of the paid request
        it sent: the full URL with its query, exactly as sent, and every request header vet402 set except the payment
        header. The payment and authorization values are never recorded. On request, vet402 sends that record to the
        seller who asked, so it can be laid next to the listing. Some purchases are made without a record, and then
        vet402 says so in the reply. The record is not part of the public record or the exports. Other purchases get
        no such record.
      </p>
      <ReservationForm interest="seller_retest" initialHost={initialHost} />
      {priorityRetestPaused ? (
        <p className="doc-p">
          Need a sooner purchase? The paid priority re-measure on each seller page is paused while vet402 fixes how it
          schedules the purchase, and no payment is taken. The free request above stays open. More on{" "}
          {sellerPage}.
        </p>
      ) : (
        <p className="doc-p">
          Need a sooner purchase? Each seller page has a paid priority re-measure, which tries the purchase on the hourly
          runs after L0, for up to 24 hours: {sellerPage}. If vet402 makes no paid purchase for that request in that
          time, the request closes as expired. It closes as refused when the listing leaves the catalog or vet402 could
          not record or confirm the payment. For either, the operator returns the same amount of USDC by hand to the
          wallet that paid, within 7 days of the paid request.
        </p>
      )}
      <h2 className="sec-head mt-10">What the plan covers</h2>
      <ul className="mt-4 list-disc space-y-2 pl-5 text-[0.9375rem] text-brand">
        <li>
          A re-measure request for that host is taken ahead of other re-measure requests, one request per host in each
          run, for at most {SELLER_PLAN_PRIORITY_SLOTS_PER_RUN} plan hosts in each run. Requests past that are not taken
          ahead and keep their usual place.
        </li>
        <li>
          Once per plan period, a request for that host sent through the free re-measure form above, by anyone, goes
          into the re-measure queue without waiting for a person to read it, and vet402 buys from the cheapest listing on
          that host it can buy. Later form requests in the same period are read like any other free request. Paying
          again moves the end date and starts a new period.
        </li>
        <li>
          While the seller plan for that host is active, vet402 queues an automatic paid test of that host about once per week
          when vet402 has not bought that host in the last 7 days with a purchase that is already on the public record, no
          open re-measure request is waiting for that host, and vet402 can buy a listing at or under{" "}
          {usdOfUnits(MAX_PER_PURCHASE_UNITS)} on that run. That purchase is on the public record once vet402 can show it.
          vet402 does not promise that the buyer-facing date stays within 7 days.
        </li>
      </ul>
      <h2 className="sec-head mt-10">Reserve a place</h2>
      <p className="doc-p">
        vet402 does not charge a card on this form and does not send mail from this list.
      </p>
      <ReservationForm interest="seller_plan" initialHost={initialHost} />
    </article>
  );
}

export default async function SellerPlanPage({ searchParams }: Props) {
  const query = await searchParams;
  const initialHost = reservationHostFromQuery(query.host);
  // 2026-12-16: 表示のために読むだけ。段は 402 と同じ読み取り。読めないものは null（頁は壊さない）。
  const status = initialHost ? await readSellerPlanHostStatus(initialHost) : null;
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const breadcrumb = breadcrumbJsonLd([
    { name: "Home", path: "/" },
    { name: "Seller plan", path: PATH },
  ]);
  const webPage = webPageJsonLd({ name: "Seller plan", description: DESCRIPTION, path: PATH });
  return (
    <main className="px-4 pt-8 pb-4 sm:px-6 md:px-8 md:pt-12">
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: safeJsonLd(breadcrumb) }}
      />
      <script
        type="application/ld+json"
        nonce={nonce}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: safeJsonLd(webPage) }}
      />
      <SellerPlanArticle initialHost={initialHost} status={status} />
    </main>
  );
}
