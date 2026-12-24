import { MAX_PER_PURCHASE_UNITS } from "@/lib/observatory/max-purchase-units";
import { SELLER_PLAN_PRIORITY_SLOTS_PER_RUN } from "@/lib/observatory/seller-retest-requests";
import { usdOfUnits } from "@/lib/sellers/seller-plan-covers-units";

/** /sellers/plan 「What the plan covers」と同じ事実だけ。値段・支払いの道は含めない。 */
export function SellerPlanCoversList() {
  return (
    <ul className="mt-4 list-disc space-y-2 pl-5 text-[0.9375rem] text-brand">
      <li>
        A re-measure request for that host is taken ahead of other re-measure requests, one request per host in each
        run, for at most {SELLER_PLAN_PRIORITY_SLOTS_PER_RUN} plan hosts in each run. Requests past that are not taken
        ahead and keep their usual place.
      </li>
      <li>
        Once per plan period, a request for that host sent through the free re-measure form on this page, by anyone, goes into
        the re-measure queue without waiting for a person to read it, and vet402 buys from the cheapest listing on that
        host it can buy. Later form requests in the same period are read like any other free request. Paying again moves
        the end date and starts a new period.
      </li>
      <li>
        While the seller plan for that host is active, vet402 queues an automatic paid test of that host about once per
        week when vet402 has not bought that host in the last 7 days with a purchase that is already on the public
        record, no open re-measure request is waiting for that host, and vet402 can buy a listing at or under{" "}
        {usdOfUnits(MAX_PER_PURCHASE_UNITS)} on that run. That purchase is on the public record once vet402 can show it.
        vet402 does not promise that the buyer-facing date stays within 7 days.
      </li>
    </ul>
  );
}

/** 売り手頁の先頭1行用。上の3項目の事実だけを短く並べる。 */
export function sellerPlanCoversLead(): string {
  return (
    `A seller plan takes re-measure requests for your host ahead of others (up to ${SELLER_PLAN_PRIORITY_SLOTS_PER_RUN} plan hosts per run), ` +
    `lets one free form request per plan period skip the queue, and can queue a weekly automatic test when vet402 has not bought in 7 days.`
  );
}