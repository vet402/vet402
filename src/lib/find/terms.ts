// FIND_ACTIONS、FIND_STANDALONE_OBJECTS、FIND_PAIRED_OBJECTS、foldUseToken、ParsedJob、jobOf、termsOfJob、pathWords、jobOfPath、termsOfUrl。
import { withoutUrlSecrets } from "@/lib/ids/url-text";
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

/** 作る・変える・集める動作のうち、その用途そのものを指すとき（qr code を作る、currency を変える）。ほかの組では用途を外す。 */
const MADE_USES = ["qr code", "screenshot", "speech", "summarize", "pdf", "markdown"];
const USES_OF_ACTION: Readonly<Record<string, readonly string[]>> = {
  create: MADE_USES,
  make: MADE_USES,
  generate: MADE_USES,
  convert: ["speech", "markdown", "pdf", "exchange rate", "time zone", "geocode"],
  scrape: ["reddit", "instagram", "tweet", "youtube", "jobs", "real estate", "news"],
  translate: [],
  draw: [],
};
/**
 * 動作の ing 形と、動作としてしか読めない過去形を、元の形で読む（sending an email、bought bitcoin）。
 * 用途を外すかどうかだけに使う。返す語は、前からある FOLD が畳む（generated an image は generate と image）。
 * scheduled・paid・updated などの過去形は、用途を飾る語（scheduled flight status）なので入れない。
 */
const DOUBLED = new Set(["swap", "transfer"]);
const ACTION_FORMS = new Map<string, string>([
  ["sent", "send"], ["bought", "buy"], ["booked", "book"], ["created", "create"], ["generated", "generate"],
  ["converted", "convert"], ["scraped", "scrape"], ["wrote", "write"], ["hired", "hire"], ["transferred", "transfer"], ["cancelling", "cancel"],
]);
for (const verb of [...JOB_VERBS, ...Object.keys(USES_OF_ACTION)]) {
  ACTION_FORMS.set(`${DOUBLED.has(verb) ? verb + verb.at(-1) : verb.replace(/e$/, "")}ing`, verb);
}
const verbOf = (token: string): string => ACTION_FORMS.get(token) ?? token;

/** 1語だけで用途を指す語。ほかの用途・対象・動作が文に無いときだけ読む（bitcoin news は news のまま）。 */
const LONE_WORDS: Readonly<Record<string, string>> = {
  bitcoin: "bitcoin price",
  btc: "bitcoin price",
  ethereum: "ethereum price",
  eth: "ethereum price",
  crypto: "crypto price",
  cryptocurrency: "crypto price",
  stock: "stock price",
  stocks: "stock price",
  flight: "flight status",
  flights: "flight status",
  ip: "ip address",
};
/** すぐ後ろの用途を打ち消す語（news not sentiment、email check without a domain）。冠詞などは飛ばして見る。 */
const NEGATIONS = new Set(["not", "no", "without", "except", "never", "non"]);
const DETERMINERS = new Set(["a", "an", "the", "this", "that", "any", "my", "your"]);
const TOPIC_PREPS = new Set(["about", "for", "of", "on", "in", "from", "to", "by", "with", "into", "at"]);
type AskPattern = { key: string; tokens: readonly string[] };
const ASK_PATTERNS: AskPattern[] = [];
for (const [key, topic] of Object.entries(USE_TOPICS)) {
  // 用途の名前そのものも、いつも通じる（known_jobs に出す名前なので）。
  for (const ask of new Set([key.replace(/ /g, "_"), ...topic.ask])) ASK_PATTERNS.push({ key, tokens: ask.split("_").filter(Boolean) });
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
  return Object.prototype.hasOwnProperty.call(FOLD, lower) ? FOLD[lower]! : lower;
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

function isNegated(tokens: string[], span: UseSpan): boolean {
  let i = span.start - 1;
  while (i >= 0 && DETERMINERS.has(tokens[i]!)) i--;
  return i >= 0 && NEGATIONS.has(tokens[i]!);
}

function consumedOf(spans: UseSpan[]): Set<number> {
  const out = new Set<number>();
  for (const s of spans) for (let i = s.start; i < s.end; i++) out.add(i);
  return out;
}

/**
 * 用途を外す動作が文にあるか。用途そのものを指す動作（USES_OF_ACTION）は外さない。
 * 用途の語のすぐ後ろの動詞は名詞として読む（reddit post、news update）。
 */
function actionLeavesUsesOut(tokens: string[], consumed: Set<number>, spans: UseSpan[]): boolean {
  return tokens.some((token, i) => {
    if (consumed.has(i)) return false;
    const action = foldToken(verbOf(token));
    const own = Object.prototype.hasOwnProperty.call(USES_OF_ACTION, action) ? USES_OF_ACTION[action] : undefined;
    if (own) return !spans.every((s) => own.includes(s.key));
    return JOB_VERBS.has(verbOf(token)) && !consumed.has(i - 1);
  });
}

function firstPrepIndex(tokens: string[]): number {
  for (let i = 0; i < tokens.length; i++) if (TOPIC_PREPS.has(tokens[i]!)) return i;
  return -1;
}

/**
 * 要る用途は1つだけ。最初の前置詞より前の用途のうち、英語の主になる最後の1つ（company jobs は jobs）。
 * 前に無ければ全部の中の最後。summarize は動詞なので、先頭にあればそれ（summarize this pdf）。残りは順位を上げるだけ。
 */
function requiredUses(tokens: string[], spans: UseSpan[]): JobUse[] {
  const seen = new Set<string>();
  const unique = spans.filter((s) => (seen.has(s.key) ? false : (seen.add(s.key), true)));
  const prepAt = firstPrepIndex(tokens);
  const before = unique.filter((s) => prepAt < 0 || s.start < prepAt);
  const named = before.length > 0 ? before : unique;
  const main = named[0]?.key === "summarize" ? named[0] : named.at(-1);
  return unique.map((s) => ({ key: s.key, required: s === main }));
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
  const uses = requiredUses(tokens, spans);
  // 要る用途は、上限の数の中に必ず残す（読む物と、答えに出す語をそろえる）。
  const main = uses.find((u) => u.required)?.key;
  for (const e of events) {
    if (seenTerm.has(e.term)) continue;
    const keep = main !== undefined && e.term !== main && !seenTerm.has(main) ? 1 : 0;
    if (terms.length >= MAX_JOB_TERMS - keep) continue;
    seenTerm.add(e.term);
    terms.push(e.term);
    if (e.kind === "action") actions.push(e.term);
    else if (e.kind === "object") objects.push(e.term);
  }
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

function parseTokens(tokens: string[], loneWords: boolean): ParsedJob {
  const legacy = rolesFromTokens(tokens);
  const reserved = reservedTokenPriceIndices(tokens);
  const spans = findUseSpans(tokens, reserved).filter((s) => !isNegated(tokens, s));
  if (spans.length === 0) {
    const onlySearch = legacy.objects.length === 0 && legacy.actions.every((a) => a === "search");
    const at = tokens.findIndex((t) => Object.prototype.hasOwnProperty.call(LONE_WORDS, t));
    if (!loneWords || !onlySearch || at < 0 || tokens.some((t) => JOB_VERBS.has(verbOf(t)) || NEGATIONS.has(t))) return legacy;
    const key = LONE_WORDS[tokens[at]!]!;
    return { terms: [key], actions: [], objects: [], uses: [{ key, required: true }] };
  }
  const consumed = new Set([...consumedOf(spans), ...reserved]);
  if (actionLeavesUsesOut(tokens, consumed, spans)) return legacy;
  const timed = legacyTimedTerms(tokens, consumedOf(spans)).filter(
    (t) => t.kind === "object" || t.term === "search" || !USES_OF_ACTION[t.term],
  );
  const dropSearch = !timed.some(
    (t) => t.kind === "object" && (FIND_STANDALONE_OBJECTS.has(t.term) || t.term === "token price"),
  );
  return mergeJob(tokens, spans, timed, dropSearch);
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
  return parseTokens(raws.map((raw) => raw.toLowerCase()), true);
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
  return parseTokens(pathWords(url), false);
}

export function legacyJobOfPath(url: string): Pick<ParsedJob, "terms" | "actions" | "objects"> {
  const j = rolesFromTokens(pathWords(url));
  return { terms: j.terms, actions: j.actions, objects: j.objects };
}

/** 仕事の文に住所が入っていれば、url= の答えと同じく、サイトと道だけを写す。 */
export const redactFindInput = withoutUrlSecrets;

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