export const INDEXNOW_KEY = "ec4e403cca67243a3da131d92f6412c9";

/**
 * Sitemaps submitted besides /sitemap.xml, each with its own lastmod window (2026-11-29).
 * /sitemap-observatory.xml is left out on purpose: its per-endpoint pages are thousands of rows that
 * change every day, and #191 already keeps SEO crawlers off /observatory/e/ for load.
 */
export const EXTRA_SITEMAPS = ["sitemap-sellers.xml", "sitemap-erc8004.xml"];

/** Lastmod window in days for EXTRA_SITEMAPS on a deploy run (they change daily, so 1 day avoids resending). */
export const EXTRA_SINCE_DAYS = 1;

/**
 * @param {string} xml
 * @returns {{ loc: string; lastmod: string | null }[]}
 */
export function parseSitemap(xml) {
  const out = [];
  for (const block of xml.matchAll(/<url>([\s\S]*?)<\/url>/gi)) {
    const chunk = block[1];
    const locM = chunk.match(/<loc>\s*([^<]+?)\s*<\/loc>/i);
    if (!locM) continue;
    const lastmodM = chunk.match(/<lastmod>\s*([^<]+?)\s*<\/lastmod>/i);
    out.push({
      loc: locM[1].trim(),
      lastmod: lastmodM ? lastmodM[1].trim() : null,
    });
  }
  return out;
}

/**
 * @param {{ loc: string; lastmod: string | null }[]} entries
 * @param {{ all?: boolean; sinceDays?: number; now?: Date; host: string }} opts
 * @returns {string[]}
 */
export function selectUrls(entries, opts) {
  const { all = false, sinceDays = 3, now = new Date(), host } = opts;
  const home = `https://${host}/`;
  const cutoff = now.getTime() - sinceDays * 86_400_000;
  const seen = new Set();
  const urls = [];

  for (const { loc, lastmod } of entries) {
    let u;
    try {
      u = new URL(loc);
    } catch {
      continue;
    }
    if (u.protocol !== "https:" || u.host !== host) continue;
    if (all) {
      if (!seen.has(loc)) {
        seen.add(loc);
        urls.push(loc);
      }
      continue;
    }
    let include = false;
    if (lastmod) {
      const t = Date.parse(lastmod);
      if (Number.isFinite(t) && t >= cutoff) include = true;
    }
    if (include && !seen.has(loc)) {
      seen.add(loc);
      urls.push(loc);
    }
  }

  if (!all) {
    if (!seen.has(home)) {
      seen.add(home);
      urls.unshift(home);
    }
  }

  return urls.slice(0, 10_000);
}

/**
 * @param {string} host
 * @param {string[]} urls
 */
export function buildPayload(host, urls) {
  return {
    host,
    key: INDEXNOW_KEY,
    keyLocation: `https://${host}/${INDEXNOW_KEY}.txt`,
    urlList: urls,
  };
}

/**
 * Join URL lists in order, dropping repeats, capped at the IndexNow limit of 10,000.
 * @param {...string[]} lists
 * @returns {string[]}
 */
export function mergeUrlLists(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const u of list) {
      if (seen.has(u)) continue;
      seen.add(u);
      out.push(u);
    }
  }
  return out.slice(0, 10_000);
}

/**
 * Read one extra sitemap. Any failure (HTTP status, network, body) is logged and answers null,
 * so the main sitemap is still sent.
 * @param {string} url
 * @param {{ fetch?: typeof fetch; log?: (msg: string) => void }} [deps]
 * @returns {Promise<{ loc: string; lastmod: string | null }[] | null>}
 */
export async function readExtraSitemap(url, deps = {}) {
  const f = deps.fetch ?? fetch;
  const log = deps.log ?? ((msg) => console.error(msg));
  try {
    const res = await f(url);
    if (!res.ok) {
      log(`Skipped ${url}: HTTP ${res.status}`);
      return null;
    }
    return parseSitemap(await res.text());
  } catch (err) {
    log(`Skipped ${url}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}
