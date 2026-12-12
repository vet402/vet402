// ============================================================
// FIND_ACTIONS、FIND_STANDALONE_OBJECTS、FIND_PAIRED_OBJECTS、foldUseToken、ParsedJob、jobOf、termsOfJob、pathWords、ほか 2 個 を export する。
// 入口: FIND_ACTIONS、FIND_STANDALONE_OBJECTS、FIND_PAIRED_OBJECTS、foldUseToken、ParsedJob、jobOf、termsOfJob、pathWords、jobOfPath、termsOfUrl。
// ============================================================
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
 * 仕事の語を取る（2026-12-12.3）。
 * 1語の q も文も、貼った URL の path も、同じ語彙に通す。
 * article と text は動作があるときだけ残す（単独だと説明の偶然に当たる）。
 * 閉じた語彙にするのは、任意の語を ILIKE に渡すと joke や osaka が無関係な掲載に当たるため。
 * 掲載が仕事に合うかの判定は fit.ts。path の切り方は pathWords。
 */
export const FIND_ACTIONS = new Set(["search", "convert", "translate", "scrape", "draw", "generate"]);
/** 文にこれだけあっても対象になる。 */
export const FIND_STANDALONE_OBJECTS = new Set(["image", "weather"]);
/** 動作と一緒にあるときだけ対象にする。単独だと「記事」や「text」が広すぎる。 */
export const FIND_PAIRED_OBJECTS = new Set(["article", "text"]);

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
  articles: "article",
  texts: "text",
  prices: "price",
  drawing: "draw",
  draws: "draw",
  generating: "generate",
  generator: "generate",
  generated: "generate",
};

const PHRASES: readonly (readonly [string, string])[] = [["token", "price"]];
const MAX_JOB_TERMS = 6;

export function foldUseToken(lower: string): string {
  return FOLD[lower] ?? lower;
}

function foldToken(lower: string): string {
  return foldUseToken(lower);
}

export type ParsedJob = {
  terms: string[];
  actions: string[];
  objects: string[];
};

function rolesFromTokens(tokens: string[]): ParsedJob {
  const terms: string[] = [];
  const actions: string[] = [];
  const objects: string[] = [];
  const seen = new Set<string>();
  const push = (term: string, kind: "action" | "object") => {
    if (seen.has(term) || terms.length >= MAX_JOB_TERMS) return;
    seen.add(term);
    terms.push(term);
    if (kind === "action") actions.push(term);
    else objects.push(term);
  };
  for (let i = 0; i < tokens.length; i++) {
    const a = tokens[i]!;
    const b = tokens[i + 1];
    if (b && a === "token" && foldToken(b) === "price" && PHRASES.some(([x, y]) => x === "token" && y === "price")) {
      push("token price", "object");
      i++;
      continue;
    }
    const folded = foldToken(a);
    if (FIND_ACTIONS.has(folded)) push(folded, "action");
    else if (FIND_STANDALONE_OBJECTS.has(folded) || FIND_PAIRED_OBJECTS.has(folded)) push(folded, "object");
  }
  if (actions.length === 0) {
    return {
      terms: terms.filter((term) => !FIND_PAIRED_OBJECTS.has(term)),
      actions,
      objects: objects.filter((term) => !FIND_PAIRED_OBJECTS.has(term)),
    };
  }
  return { terms, actions, objects };
}

export function jobOf(q: string): ParsedJob {
  const raws = q.trim().split(/[^A-Za-z0-9]+/).filter(Boolean);
  return rolesFromTokens(raws.map((raw) => raw.toLowerCase()));
}

export function termsOfJob(q: string): string[] {
  return jobOf(q).terms;
}

/** パスを左から右へ。ホストは見ない。掲載が仕事に合うかはここを使う。 */
export function pathWords(url: string): string[] {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return [];
  }
  if (parsed.protocol !== "https:") return [];
  const out: string[] = [];
  for (const seg of parsed.pathname.split("/").filter(Boolean)) {
    for (const token of tokensFromPiece(seg)) out.push(token);
  }
  return out;
}

/** 貼った URL の path の語を、q と同じ仕事の語にする。ホストは見ない。 */
export function jobOfPath(url: string): ParsedJob {
  return rolesFromTokens(pathWords(url));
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