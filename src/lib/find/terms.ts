const STOP = new Set([
  "api",
  "apis",
  "rest",
  "public",
  "endpoint",
  "endpoints",
  "json",
  "query",
  "get",
  "post",
  "put",
  "data",
  "service",
  "services",
  "tool",
  "tools",
  "www",
  "http",
  "https",
  "index",
  "html",
  "php",
  "call",
  "run",
  "free",
  "premium",
  "prod",
  "beta",
  "test",
  "demo",
  "the",
  "and",
  "for",
  "with",
  "paid",
  "pay",
  "x402",
  "mcp",
  "v",
]);

const WORD = /^[a-z]{3,30}$/;

function decodeSegment(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function tokensFromPiece(piece: string): string[] {
  const lower = decodeSegment(piece).toLowerCase();
  return lower.split(/[-_.]+/).filter((t) => WORD.test(t) && !STOP.has(t));
}

function tokensFromPath(pathname: string): string[] {
  const parts = pathname.split("/").filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = parts.length - 1; i >= 0; i--) {
    for (const t of tokensFromPiece(parts[i]!)) {
      if (!seen.has(t)) {
        seen.add(t);
        out.push(t);
      }
    }
  }
  return out;
}

function tokensFromHost(hostname: string): string[] {
  const labels = hostname.toLowerCase().split(".");
  if (labels.length < 3) return [];
  const body = labels.slice(0, -2);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const label of body) {
    for (const t of tokensFromPiece(label)) {
      if (!seen.has(t)) {
        seen.add(t);
        out.push(t);
      }
    }
  }
  return out;
}

/**
 * 仕事の文から用途の語を取る（2026-12-12.1）。
 * 1語の q は今までどおりその語（語形と png/webp だけ畳む。abc も search も残す）。
 * 2語以上は用途の語だけを残す。止め語・地名・joke のように用途でない語は落とす。
 * 閉じた語彙にするのは、文の中の任意の語を ILIKE に渡すと joke や osaka が無関係な掲載に当たるため。
 * 順位（Wilson 下限・配達率 80%・30 日）は変えない。URL の取り方は termsOfUrl のまま。
 */
const USES = new Set(["search", "weather", "image", "convert", "translate", "scrape"]);

const FOLD: Record<string, string> = {
  searching: "search",
  searches: "search",
  searched: "search",
  images: "image",
  png: "image",
  webp: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  svg: "image",
  avif: "image",
  converting: "convert",
  conversion: "convert",
  conversions: "convert",
  converter: "convert",
  converted: "convert",
  translating: "translate",
  translation: "translate",
  translations: "translate",
  translator: "translate",
  translated: "translate",
  scraping: "scrape",
  scraper: "scrape",
  scrapers: "scrape",
  scraped: "scrape",
};

const PHRASES: readonly (readonly [string, string])[] = [["token", "price"]];
const MAX_JOB_TERMS = 6;

function foldToken(lower: string): string {
  return FOLD[lower] ?? lower;
}

export function termsOfJob(q: string): string[] {
  const raws = q.trim().split(/[^A-Za-z0-9]+/).filter(Boolean);
  if (raws.length === 0) return [];
  if (raws.length === 1) {
    const folded = foldToken(raws[0]!.toLowerCase());
    return folded ? [folded] : [];
  }
  const tokens = raws.map((raw) => raw.toLowerCase());
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (term: string) => {
    if (seen.has(term) || out.length >= MAX_JOB_TERMS) return;
    seen.add(term);
    out.push(term);
  };
  for (let i = 0; i < tokens.length; i++) {
    const a = tokens[i]!;
    const b = tokens[i + 1];
    if (b && PHRASES.some(([x, y]) => a === x && b === y)) {
      push(`${a} ${b}`);
      i++;
      continue;
    }
    const folded = foldToken(a);
    if (USES.has(folded)) push(folded);
  }
  return out;
}

/** Up to two use terms from an https URL path (then host labels). */
export function termsOfUrl(url: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }
  if (parsed.protocol !== "https:") return [];

  const fromPath = tokensFromPath(parsed.pathname);
  if (fromPath.length > 0) return fromPath.slice(0, 2);

  const fromHost = tokensFromHost(parsed.hostname);
  return fromHost.slice(0, 2);
}