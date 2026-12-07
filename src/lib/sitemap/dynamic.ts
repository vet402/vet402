// ============================================================
// Shared pieces for the force-dynamic sitemaps (2026-11-29).
// sitemap.xml is prerendered at build and refreshed in the background. There its data-backed sections
// came back empty (build log: "read timeout" on all three), so the chain rosters and the reputation pages
// were in no sitemap. These routes are rendered per request like /sitemap-sellers.xml, which lists its
// hosts in production, and answer 503 instead of an empty urlset when a read fails.
// ============================================================
import { parseSellerHostParam } from "@/lib/sellers/host";

/** Under the 30 second function limit, so a slow read ends as a 503 with Retry-After and not a timeout. */
export const DYNAMIC_SITEMAP_READ_MS = 20_000;

export function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

export type DynamicSitemapUrl = { loc: string; lastmod?: string | null; changefreq: string; priority: number };

export function urlsetXml(urls: readonly DynamicSitemapUrl[]): string {
  const body = urls
    .map((u) => {
      const lastmod = u.lastmod ? `\n    <lastmod>${u.lastmod}</lastmod>` : "";
      return `  <url>\n    <loc>${xmlEscape(u.loc)}</loc>${lastmod}\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

export function withReadLimit<T>(read: Promise<T>, label: string, ms = DYNAMIC_SITEMAP_READ_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    read,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} read timeout`)), ms);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export function sitemapUnavailable(what: string): Response {
  return new Response(`${what} unavailable\n`, {
    status: 503,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Retry-After": "600" },
  });
}

export function sitemapResponse(urls: readonly DynamicSitemapUrl[]): Response {
  return new Response(urlsetXml(urls), {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      "x-vet402-rows": String(urls.length),
    },
  });
}

/**
 * Reputation hosts that also pass the I4 index gate: the /x402/sellers/{host} pages that render without noindex.
 * 2026-12-08 SEO P1-4: a host whose /sellers/{host} page renders (sellerPageHosts: the seller board hosts) has its
 * canonical on that page, so its /x402/sellers/{host} URL stays out of every sitemap.
 */
export function reputationSitemapHosts(
  reputationHosts: readonly string[],
  indexableHosts: readonly string[],
  sellerPageHosts: readonly string[],
): string[] {
  const indexable = new Set(indexableHosts);
  const canonicalElsewhere = new Set(sellerPageHosts);
  return [...new Set(reputationHosts)]
    .filter((h) => indexable.has(h) && !canonicalElsewhere.has(h) && parseSellerHostParam(h) === h)
    .sort((a, b) => a.localeCompare(b));
}
