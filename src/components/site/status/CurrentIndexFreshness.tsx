import { getChainFreshnessCached } from "@/lib/health/status-cached-reads";
import {
  publicSettlementsIndexOf,
  settlementsIndexHeadline,
} from "@/lib/health/public-index-freshness";

/** Shown in /status section 1 so "ok" is read together with index lag (G2 availability). */
export async function CurrentIndexFreshness() {
  const { rows, readAt } = await getChainFreshnessCached();
  if (rows === null) {
    return (
      <span className="text-brand-lift">
        Settlements index: not read when this page was built.
      </span>
    );
  }
  const headline = settlementsIndexHeadline(publicSettlementsIndexOf(rows, readAt));
  const when = readAt.slice(0, 16).replace("T", " ") + " UTC";
  return (
    <>
      {headline}{" "}
      <span className="text-brand-lift">
        Read {when}. A data lag is not an outage, so it does not change the status above.
      </span>
    </>
  );
}