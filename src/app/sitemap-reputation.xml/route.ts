// ============================================================
// Reputation page sitemap (2026-11-29).
// Lists /x402/sellers/{host} for hosts in the reputation index that also pass the I4 index gate. Those
// are the hosts whose page renders without noindex (src/app/x402/sellers/[host]/page.tsx). Every other
// host redirects to /sellers/{host}, so it stays out. Rendered per request (see src/lib/sitemap/dynamic.ts).
// ============================================================
import { getReputationHostsCached, reputationSellerPath } from "@/lib/sellers/reputation";
import { getIndexableSellerHostsCached } from "@/lib/sellers/seller-index";
import { SITE_URL } from "@/lib/site-url";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import {
  reputationSitemapHosts,
  sitemapResponse,
  sitemapUnavailable,
  withReadLimit,
  type DynamicSitemapUrl,
} from "@/lib/sitemap/dynamic";

export const dynamic = "force-dynamic";

export async function GET() {
  let hosts: string[];
  try {
    const [reputation, indexable] = await withReadLimit(
      Promise.all([getReputationHostsCached(), getIndexableSellerHostsCached()]),
      "reputation hosts",
    );
    hosts = reputationSitemapHosts(reputation, indexable);
  } catch (error) {
    logServerErrorSafe("sitemap-reputation.xml", error);
    return sitemapUnavailable("reputation hosts");
  }
  const urls: DynamicSitemapUrl[] = hosts.map((host) => ({
    loc: `${SITE_URL}${reputationSellerPath(host)}`,
    changefreq: "daily",
    priority: 0.5,
  }));
  return sitemapResponse(urls);
}
