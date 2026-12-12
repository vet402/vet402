// ============================================================
// loadSellerOgSignal を export する。
// 入口: loadSellerOgSignal。
// ============================================================
import { formatOgDeliveryDate, sellerLatestCountedDelivered } from "@/lib/og/seller-og";
import { getSellerDetailCached } from "@/lib/sellers/cached";

/**
 * One read of "was the latest counted purchase delivered" for a seller host, shared by the OG image
 * route and the page's share meta so both make the same call. A failed or empty read counts as not
 * delivered (the generic card), never as delivered.
 */
export async function loadSellerOgSignal(
  host: string,
): Promise<{ latestCountedDelivered: boolean; lastDeliveredDate: string | null }> {
  try {
    const detail = await getSellerDetailCached(host);
    if (!detail) return { latestCountedDelivered: false, lastDeliveredDate: null };
    const latest = sellerLatestCountedDelivered(detail);
    return { latestCountedDelivered: latest.delivered, lastDeliveredDate: formatOgDeliveryDate(latest.at) };
  } catch {
    return { latestCountedDelivered: false, lastDeliveredDate: null };
  }
}
