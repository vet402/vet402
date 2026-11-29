// ============================================================
// Chain seller roster sitemap (2026-11-29).
// Lists /x402/chains/{slug}/sellers for lanes whose roster has at least one host. The roster is built
// from the same I4 index gate as /sellers/{host}, and a lane with no host answers 404 (page.tsx), so every
// URL here is an indexable page. Rendered per request (see src/lib/sitemap/dynamic.ts).
// ============================================================
import { GUIDE_CHAINS } from "@/components/site/x402-guides";
import { chainSellersPath, getChainSellerRosterCached, rosterAsOfDay } from "@/lib/sellers/chain-roster";
import { SITE_URL } from "@/lib/site-url";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { sitemapResponse, sitemapUnavailable, withReadLimit, type DynamicSitemapUrl } from "@/lib/sitemap/dynamic";

export const dynamic = "force-dynamic";

export async function GET() {
  let rosters;
  try {
    rosters = await withReadLimit(
      Promise.all(GUIDE_CHAINS.map(async (chain) => ({ chain, roster: await getChainSellerRosterCached(chain.caip2) }))),
      "chain roster",
    );
  } catch (error) {
    logServerErrorSafe("sitemap-chains.xml", error);
    return sitemapUnavailable("chain seller rosters");
  }
  const urls: DynamicSitemapUrl[] = rosters
    .filter(({ roster }) => roster.rows.length > 0)
    .map(({ chain, roster }) => ({
      loc: `${SITE_URL}${chainSellersPath(chain.slug)}`,
      lastmod: rosterAsOfDay(roster),
      changefreq: "daily",
      priority: 0.55,
    }));
  return sitemapResponse(urls);
}
