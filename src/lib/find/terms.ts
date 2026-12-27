// FIND_ACTIONS、FIND_STANDALONE_OBJECTS、FIND_PAIRED_OBJECTS、foldUseToken、ParsedJob、jobOf、termsOfJob、pathWords、jobOfPath、termsOfUrl。
import { USE_TOPICS } from "@/lib/find/topics";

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

export const JOB_VERBS = new Set([
  "send", "book", "buy", "sell", "order", "register", "create", "make", "write", "post", "publish",
  "delete", "update", "transfer", "swap", "mint", "deploy", "sign", "pay", "apply", "hire", "play",
  "subscribe", "cancel", "upload", "schedule", "remind", "reply", "notify", "invite",
]);
const USE_BLOCKING_ACTIONS = new Set(["convert", "translate", "scrape", "draw", "generate"]);
const TOPIC_PREPS = new Set(["about", "for", "of", "on", "in", "from", "to", "by", "with", "into", "at"]);
const LEGACY_OVER_USE_ACTIONS = new Set(["translate", "scrape", "draw", "generate"]);
type AskPattern = { key: string; tokens: readonly string[] };
const ASK_PATTERNS: AskPattern[] = [];
for (const [key, topic] of Object.entries(USE_TOPICS)) {
  for (const ask of topic.ask) ASK_PATTERNS.push({ key, tokens: ask.split("_").filter(Boolean) });
}
ASK_PATTERNS.sort((a, b) => b.tokens.length - a.tokens.length);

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
export const MAX_JOB_TERMS = 6;

export function foldUseToken(lower: string): string {
  return FOLD[lower] ?? lower;
}

function foldToken(lower: string): string {
  return foldUseToken(lower);
}

export type JobUse = { key: string; required: boolean };

export type ParsedJob = {
  terms: string[];
  actions: string[];
  objects: string[];
  uses: JobUse[];
};

type UseSpan = { key: string; start: number; end: number };

function reservedTokenPriceIndices(tokens: string[]): Set<number> {
  const reserved = new Set<number>();
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i] === "token" && foldToken(tokens[i + 1]!) === "price") {
      reserved.add(i);
      reserved.add(i + 1);
    }
  }
  return reserved;
}

function findUseSpans(tokens: string[], reserved: Set<number>): UseSpan[] {
  const consumed = new Set<number>(reserved);
  const spans: UseSpan[] = [];
  let i = 0;
  while (i < tokens.length) {
    let best: { key: string; len: number } | null = null;
    for (const pat of ASK_PATTERNS) {
      if (i + pat.tokens.length > tokens.length) continue;
      let ok = true;
      for (let j = 0; j < pat.tokens.length; j++) {
        if (consumed.has(i + j) || tokens[i + j] !== pat.tokens[j]) {
          ok = false;
          break;
        }
      }
      if (ok && (!best || pat.tokens.length > best.len)) best = { key: pat.key, len: pat.tokens.length };
    }
    if (!best) {
      i++;
      continue;
    }
    for (let j = 0; j < best.len; j++) consumed.add(i + j);
    spans.push({ key: best.key, start: i, end: i + best.len });
    i += best.len;
  }
  return spans;
}

function consumedOf(spans: UseSpan[]): Set<number> {
  const out = new Set<number>();
  for (const s of spans) for (let i = s.start; i < s.end; i++) out.add(i);
  return out;
}

function hasJobVerb(tokens: string[]): boolean {
  return tokens.some((t) => JOB_VERBS.has(t));
}

function prefersLegacyActionOverUses(tokens: string[]): boolean {
  return tokens.some((t) => LEGACY_OVER_USE_ACTIONS.has(foldToken(t)));
}

function hasBlockingAction(tokens: string[], consumed: Set<number>): boolean {
  for (let i = 0; i < tokens.length; i++) {
    if (consumed.has(i)) continue;
    if (USE_BLOCKING_ACTIONS.has(foldToken(tokens[i]!))) return true;
  }
  return false;
}

function firstPrepIndex(tokens: string[]): number {
  for (let i = 0; i < tokens.length; i++) if (TOPIC_PREPS.has(tokens[i]!)) return i;
  return -1;
}

function useRequirementsFromTokens(tokens: string[], spans: UseSpan[]): JobUse[] {
  if (spans.length === 0) return [];
  const seen = new Set<string>();
  const unique = spans.filter((s) => (seen.has(s.key) ? false : (seen.add(s.key), true)));
  if (unique.length === 1) return [{ key: unique[0]!.key, required: true }];
  const prepAt = firstPrepIndex(tokens);
  const anyBefore = prepAt >= 0 && unique.some((s) => s.start < prepAt);
  if (!anyBefore) return unique.map((s, i) => ({ key: s.key, required: i === 0 }));
  return unique.map((s) => ({ key: s.key, required: prepAt < 0 || s.start < prepAt }));
}

type TimedTerm = { pos: number; term: string; kind: "action" | "object" };

function legacyTimedTerms(tokens: string[], consumed: Set<number>): TimedTerm[] {
  const out: TimedTerm[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (consumed.has(i)) continue;
    const a = tokens[i]!;
    const b = tokens[i + 1];
    if (b && !consumed.has(i + 1) && a === "token" && foldToken(b) === "price") {
      out.push({ pos: i, term: "token price", kind: "object" });
      i++;
      continue;
    }
    const folded = foldToken(a);
    if (FIND_ACTIONS.has(folded)) out.push({ pos: i, term: folded, kind: "action" });
    else if (FIND_STANDALONE_OBJECTS.has(folded) || FIND_PAIRED_OBJECTS.has(folded)) {
      out.push({ pos: i, term: folded, kind: "object" });
    }
  }
  return out;
}

function mergeJob(
  tokens: string[],
  spans: UseSpan[],
  legacyTimed: TimedTerm[],
  dropSearchWithUses: boolean,
): ParsedJob {
  const events: { pos: number; term: string; kind?: "action" | "object" }[] = [];
  const seenUse = new Set<string>();
  for (const s of spans) {
    if (!seenUse.has(s.key)) {
      seenUse.add(s.key);
      events.push({ pos: s.start, term: s.key });
    }
  }
  for (const lt of legacyTimed) {
    if (dropSearchWithUses && lt.kind === "action" && lt.term === "search") continue;
    events.push(lt);
  }
  events.sort((a, b) => a.pos - b.pos || a.term.localeCompare(b.term));
  const terms: string[] = [];
  const actions: string[] = [];
  const objects: string[] = [];
  const seenTerm = new Set<string>();
  for (const e of events) {
    if (seenTerm.has(e.term) || terms.length >= MAX_JOB_TERMS) continue;
    seenTerm.add(e.term);
    terms.push(e.term);
    if (e.kind === "action") actions.push(e.term);
    else if (e.kind === "object") objects.push(e.term);
  }
  const uses = useRequirementsFromTokens(tokens, spans);
  if (actions.length === 0) {
    return {
      terms: terms.filter((t) => !FIND_PAIRED_OBJECTS.has(t)),
      actions,
      objects: objects.filter((t) => !FIND_PAIRED_OBJECTS.has(t)),
      uses,
    };
  }
  return { terms, actions, objects, uses };
}

function parseTokens(tokens: string[]): ParsedJob {
  if (hasJobVerb(tokens)) return rolesFromTokens(tokens);
  if (prefersLegacyActionOverUses(tokens)) return rolesFromTokens(tokens);
  const reserved = reservedTokenPriceIndices(tokens);
  const spans = findUseSpans(tokens, reserved);
  const consumed = new Set([...consumedOf(spans), ...reserved]);
  if (spans.length > 0 && hasBlockingAction(tokens, consumed)) return rolesFromTokens(tokens);
  const legacyTimed = legacyTimedTerms(tokens, consumed);
  if (reserved.size > 0 && !legacyTimed.some((t) => t.term === "token price")) {
    for (let i = 0; i < tokens.length - 1; i++) {
      if (reserved.has(i)) {
        legacyTimed.push({ pos: i, term: "token price", kind: "object" });
        break;
      }
    }
  }
  if (spans.length === 0) return rolesFromTokens(tokens);
  const dropSearch = !legacyTimed.some(
    (t) => t.kind === "object" && (FIND_STANDALONE_OBJECTS.has(t.term) || t.term === "token price"),
  );
  return mergeJob(tokens, spans, legacyTimed, dropSearch);
}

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
      uses: [],
    };
  }
  return { terms, actions, objects, uses: [] };
}

export function jobOf(q: string): ParsedJob {
  const raws = q.trim().split(/[^A-Za-z0-9]+/).filter(Boolean);
  return parseTokens(raws.map((raw) => raw.toLowerCase()));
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
  return parseTokens(pathWords(url));
}

export function legacyJobOfPath(url: string): Pick<ParsedJob, "terms" | "actions" | "objects"> {
  const j = rolesFromTokens(pathWords(url));
  return { terms: j.terms, actions: j.actions, objects: j.objects };
}

export function redactFindInput(text: string): string {
  return text.replace(/https?:\/\/[^/\s]+:[^@\s/]+@[^\s]+/gi, (raw) => {
    try {
      const u = new URL(raw);
      u.username = "";
      u.password = "";
      return u.toString().replace(/\/$/, "");
    } catch {
      return raw.replace(/(https?:\/\/)[^@\s]+@/i, "$1");
    }
  });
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