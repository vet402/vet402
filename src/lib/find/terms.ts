// FIND_ACTIONS、FIND_STANDALONE_OBJECTS、FIND_PAIRED_OBJECTS、foldUseToken、ParsedJob、jobOf、termsOfJob、pathWords、jobOfPath、termsOfUrl。
import { withoutUrlSecrets } from "@/lib/ids/url-text";
import { USE_TOPICS } from "@/lib/find/topics";
import { currenciesOf, isCurrencyRateOnly, isTickerPriceOnly, symbolsOf } from "@/lib/find/price-symbols";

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
const MADE_USES = ["image generation", "qr code", "screenshot", "speech", "summarize", "pdf", "markdown"];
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

/** summarize と並んだ時、用途の表に無く standalone 対象として読む情報（weather だけ）。 */
export const SUMMARIZE_INFO_OBJECTS = new Set(["weather"]);

/** summarize と並んだ時、要約の対象になる情報の用途（渡す物の pdf などは含めない）。 */
const SUMMARIZE_INFO_USES = new Set([
  "news",
  "stock price",
  "crypto price",
  "bitcoin price",
  "ethereum price",
  "sec filing",
  "company",
  "reddit",
  "tweet",
  "sentiment",
]);
/** summarize this pdf のように、渡す物そのものを指す用途。これがある時は従来どおり summarize を先頭で読む。 */
const SUMMARIZE_OBJECT_USES = new Set(["pdf", "markdown", "youtube", "transcription", "screenshot"]);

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
  mp3: "transcription",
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
  serp: "search",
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

const SEARCHED_AS_NOTE =
  "vet402 searched for the names in searched_as in place of your words. A seller can do a related job, so read its own description before you choose it.";

const quoted = (names: readonly string[]) => names.map((n) => `"${n}"`).join(" or ");

/** 仕事を分ける語と記号（generate image and transcribe audio）。 */
const JOB_SEPARATOR = /\b(?:and|or|then|plus)\b|[,;&+]/i;
/** これだけでは仕事にならない動作。もう 1 つの仕事として薦めない。 */
const BARE_ACTIONS = new Set(["search", "convert", "draw", "generate"]);

/**
 * 1 つの文に仕事が 2 つ以上ある時、この答えが探した仕事と、探していない仕事。1 つの時と、片方も読めない時は null。
 * 混ぜた一覧にしないのは、順位が 1 つの仕事への合い方で決まり、片方が limit の枠を使い切るため。
 */
export function splitJobsOf(q: string): { searched: string[]; others: string[] } | null {
  // 変換は、元と先を並べても 1 つの仕事（convert pdf and docx to markdown）。
  if (queryTokens(q).some((t) => foldToken(t) === "convert")) return null;
  const main = jobOf(q);
  const key = main.uses.find((u) => u.required)?.key;
  const searched = key ? [key] : main.terms;
  const names: string[] = [];
  for (const part of q.split(JOB_SEPARATOR)) {
    const job = jobOf(part);
    if (queryTokens(part).some((t) => NEGATIONS.has(t)) || job.terms.every((t) => BARE_ACTIONS.has(t))) continue;
    const name = job.uses.find((u) => u.required)?.key ?? job.terms.join(" ");
    if (!names.includes(name)) names.push(name);
  }
  const own = key ?? main.terms.join(" ");
  const others = names.filter((n) => n !== own).slice(0, 3);
  return names.includes(own) && others.length > 0 ? { searched, others } : null;
}

export const splitJobsText = (s: { searched: readonly string[]; others: readonly string[] }): string =>
  `Your words name more than one job, and this answer is for ${quoted([s.searched.join(" ")])}. For the rest, search again with ${quoted(s.others)} alone.`;

/** 0 件だった文の、次に打つ言葉。別の仕事の名と、ほかの条件を外した用途の名。 */
export function searchAgainOf(q: string): string[] {
  const main = jobOf(q);
  const key = main.uses.find((u) => u.required)?.key;
  // 用途のほかに動作や対象も要った時だけ、用途だけの問いは今の問いより広い。
  const wider = key && main.actions.length + main.objects.length > 0 ? [key] : [];
  return [...new Set([...wider, ...(splitJobsOf(q)?.others ?? [])])];
}

/**
 * 送られた言い方に無い用途の名で探した時だけ、その名を言う（email verification → email check）。
 * 仕事が 2 つある文では、どちらを探した一覧かと、もう片方の探し方を言う。
 * 0 件の時（listed=false）は言わない。語の全部に合う掲載が無いだけで、片方の仕事なら売り手がいることがある（weather and news）。
 */
export function searchedAs(input: string, terms: readonly string[], listed = true): { searched_as?: string[]; searched_as_note?: string } {
  const split = listed ? splitJobsOf(input) : null;
  if (split) return { searched_as: split.searched, searched_as_note: splitJobsText(split) };
  const said = ` ${input.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  // 用途の名でない語をその用途に読んだ時も言う（news headlines の headlines は news）。
  const folded = queryTokens(input).filter((t) => Object.entries(USE_TOPICS).some(([key, topic]) => terms.includes(key) && !key.split(" ").includes(t) && topic.ask.includes(t))).length > 0;
  const other = terms.filter((t) => folded || !said.includes(` ${t} `));
  return other.length > 0 ? { searched_as: other, searched_as_note: SEARCHED_AS_NOTE } : {};
}

export type JobUse = { key: string; required: boolean };

export type ParsedJob = {
  terms: string[];
  actions: string[];
  objects: string[];
  uses: JobUse[];
  /** 文の語（小文字・語形を畳んだ物）。道の語がこの語だけでできた掲載を、同じ合い方の中で上にする（fit.ts）。 */
  words?: string[];
  /** ISO 4217 か銘柄記号（小文字）。同じ合い方の中で、道か説明に持つ行を先にする。 */
  symbols?: string[];
  /** 為替の文の通貨と安定通貨（小文字）。URL の query の組が同じ通貨の掲載を、同じ合い方の中で先にする。 */
  currencies?: string[];
  /** 用途に読まなかった語。同じ合い方の中で、多く持つ行を先にする。無料の find だけが渡す。 */
  leftover?: readonly string[];
  /** 掲載の URL の query の通貨の組を読まない。有料の find だけが渡す。 */
  pathOnly?: true;
  /** 用途が 1 つも読めない文の、句そのもの（speech to text）。道か説明にこの並びがある掲載だけに合う。 */
  phrase?: string;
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

/** 後から足した用途。今までの用途か動作が 1 つでも読めた文では使わない（読み方を変えない）。 */
const ADDED_USES: ReadonlySet<string> = new Set(["company financials", "liquidity pool", "smart money", "market brief"]);
/** company と読めた文を読み直す時に見ない用途。残る company financials が見つかれば、広い方の company と置き換える。 */
const COMPANY_REREAD_SKIPS: ReadonlySet<string> = new Set(["company", "liquidity pool", "smart money", "market brief"]);
/** 市況のまとめ。すぐ前の語が crypto・cryptocurrency・NEUTRAL・飾りの語のどれでもない文（job market、energy market）は読まないので、marketBriefOf だけが読む。 */
const BRIEF_ONLY: ReadonlySet<string> = new Set(["market brief"]);
export const CRYPTO_WORDS: ReadonlySet<string> = new Set(["crypto", "cryptocurrency"]);

function findUseSpans(tokens: string[], reserved: Set<number>, skip?: ReadonlySet<string>): UseSpan[] {
  const consumed = new Set<number>(reserved);
  const spans: UseSpan[] = [];
  let i = 0;
  while (i < tokens.length) {
    let best: { key: string; len: number } | null = null;
    for (const pat of ASK_PATTERNS) {
      if (i + pat.tokens.length > tokens.length || skip?.has(pat.key)) continue;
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

/** 「A を B に」の用途（text to speech）を、逆向き（speech to text）に頼んでいるか。 */
function isReversed(tokens: string[], span: UseSpan): boolean {
  return ASK_PATTERNS.some(({ key, tokens: ask }) => {
    const at = ask.indexOf("to");
    if (key !== span.key || at <= 0 || at === ask.length - 1) return false;
    const back = [...ask.slice(at + 1), "to", ...ask.slice(0, at)];
    return tokens.some((_, i) => i <= span.start && i + back.length >= span.end && back.every((w, j) => tokens[i + j] === w));
  });
}

/**
 * 絵の形で返る用途（qr code・screenshot）が文にあれば、画像を作る用途は読まない（qr code image generation は qr code）。
 * 画像を作る用途のすぐ後ろの of は、絵に描く物を言う。描く物は探す用途ではない（an image of a stock price は株価を探していない）。
 */
function withoutImageSubject(tokens: string[], spans: UseSpan[]): UseSpan[] {
  if (spans.some((s) => s.key === "qr code" || s.key === "screenshot")) return spans.filter((s) => s.key !== "image generation");
  const image = spans.find((s) => s.key === "image generation" && tokens[s.end] === "of");
  return image ? spans.filter((s) => s.start <= image.start) : spans;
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
 * 前に無ければ全部の中の最後。summarize は動詞なので、先頭にあればそれ（summarize this pdf）。
 * news summary のように情報の用途と summarize が並ぶ時は、情報の側を必須にし、summarize は順位だけ（語順は問わない）。
 */
function requiredUses(tokens: string[], spans: UseSpan[]): JobUse[] {
  const seen = new Set<string>();
  const unique = spans.filter((s) => (seen.has(s.key) ? false : (seen.add(s.key), true)));
  const prepAt = firstPrepIndex(tokens);
  const before = unique.filter((s) => prepAt < 0 || s.start < prepAt);
  const named = before.length > 0 ? before : unique;
  const keys = new Set(unique.map((s) => s.key));
  const infoSpans = unique.filter((s) => SUMMARIZE_INFO_USES.has(s.key));
  let main: UseSpan | undefined;
  if (keys.has("summarize") && infoSpans.length > 0 && !unique.some((s) => SUMMARIZE_OBJECT_USES.has(s.key))) {
    const infoBefore = infoSpans.filter((s) => prepAt < 0 || s.start < prepAt);
    const infoNamed = infoBefore.length > 0 ? infoBefore : infoSpans;
    main = infoNamed.at(-1);
  } else {
    main = named[0]?.key === "summarize" ? named[0] : named.at(-1);
  }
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
  let uses = requiredUses(tokens, spans);
  // weather は用途の表に無いので、並んだ summarize だけを順位用にする（上限の枠を summarize に取らせない）。
  if (
    uses.some((u) => u.key === "summarize") &&
    !spans.some((s) => SUMMARIZE_OBJECT_USES.has(s.key) || SUMMARIZE_INFO_USES.has(s.key)) &&
    tokens.some((t) => SUMMARIZE_INFO_OBJECTS.has(t))
  ) {
    uses = uses.map((u) => (u.key === "summarize" ? { ...u, required: false } : u));
  }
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

/**
 * market brief と、その言い換え。残りの語に別の用途が読めた文では読まない。
 * 今まで読めていた文の読み方を変えるのは crypto と言った時だけ（crypto market summary は、文書の要約を頼んでいない）。
 */
function marketBriefOf(tokens: string[], before: ParsedJob, loneWords: boolean): ParsedJob | null {
  const span = findUseSpans(tokens, new Set()).find((s) => BRIEF_ONLY.has(s.key));
  if (!span || isNegated(tokens, span)) return null;
  const crypto = tokens.some((t) => CRYPTO_WORDS.has(t));
  // 飾り語は飛ばして、その前の語を見る（energy the market brief は energy の市況）。
  let prev = span.start - 1;
  while (prev >= 0 && FILLER.has(tokens[prev]!)) prev -= 1;
  const of = CRYPTO_WORDS.has(tokens[span.start]!) ? undefined : tokens[prev];
  if (of !== undefined && !CRYPTO_WORDS.has(of) && !NEUTRAL.has(of)) return null;
  const rest = tokens.filter((t, i) => (i < span.start || i >= span.end) && !CRYPTO_WORDS.has(t));
  // 残りに別の用途（liquidity pool のような、後から足した用途も）があれば、そちらを読む。
  if (parseWith(rest, loneWords, BRIEF_ONLY).terms.length > 0) return null;
  if (before.terms.length > 0 && !crypto) return null;
  return { terms: ["market brief"], actions: [], objects: [], uses: [{ key: "market brief", required: true }] };
}

function parseTokens(tokens: string[], loneWords: boolean): ParsedJob {
  const before = parseWith(tokens, loneWords, ADDED_USES);
  const brief = marketBriefOf(tokens, before, loneWords);
  if (brief) return brief;
  if (before.terms.length === 0) return parseWith(tokens, loneWords, BRIEF_ONLY);
  // company とだけ読めた文で、決算の語に当たったときだけ、company を company financials の1つに置き換える。
  if (before.terms.length > 1 || before.terms[0] !== "company") return before;
  const wider = parseWith(tokens, loneWords, COMPANY_REREAD_SKIPS);
  return wider.uses.some((u) => u.key === "company financials") ? wider : before;
}

function parseWith(tokens: string[], loneWords: boolean, skip?: ReadonlySet<string>): ParsedJob {
  const legacy = rolesFromTokens(tokens);
  const reserved = reservedTokenPriceIndices(tokens);
  const spans = withoutImageSubject(tokens, findUseSpans(tokens, reserved, skip).filter((s) => !isNegated(tokens, s) && !isReversed(tokens, s)));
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
  const tokens = queryTokens(q);
  let job = parseTokens(tokens, true);
  // 今まで 1 つも読めなかった文だけを、銘柄の値段として読み直す。
  if (job.terms.length === 0 && isTickerPriceOnly(q)) job = parseTokens(["token", "price"], true);
  if (job.terms.length === 0 && isCurrencyRateOnly(q)) job = parseTokens(["exchange", "rate"], true);
  const symbols = symbolsOf(q, job.terms);
  const currencies = currenciesOf(q, job.terms);
  return { ...job, words: [...new Set(tokens.map(foldToken))], ...(symbols.length > 0 ? { symbols } : {}), ...(currencies.length > 0 ? { currencies } : {}) };
}

const queryTokens = (q: string): string[] => q.trim().split(/[^A-Za-z0-9]+/).filter(Boolean).map((raw) => raw.toLowerCase());

/** 意味を持たない語。落とした語の一覧と、句の端には数えない。 */
const FILLER = new Set([
  ...DETERMINERS, ...TOPIC_PREPS, ...STOP, "or", "is", "are", "be", "it", "its", "as", "me", "we", "us", "our", "you", "some", "all", "please", "find",
  "need", "want", "give", "show", "tell", "using", "use", "via", "that", "which", "what", "how", "can", "do", "does", "best", "cheap", "cheapest",
]);
/** market の前に来ても、別の市場の名ではない語。 */
export const NEUTRAL: ReadonlySet<string> = new Set(["daily", "weekly", "today", "latest", "current", "live", "quick", "short", "morning", "overall", "global", "general", "full", "monthly", "quarterly", "annual", "yearly", "hourly", "biweekly", "early", "late", "opening", "closing", "pre", "post", "evening", "nightly", "intraday", "midday"]);
const MAX_PHRASE_WORDS = 5;

/**
 * 用途が 1 つも読めない文だけに使う、句の読み。端の飾りの語を落とした並びが 2〜5 語で、意味のある語が 2 つ以上ある時だけ。
 * 1 語は読まない（joke や osaka が無関係な掲載の説明に当たるため）。動作の文と否定の文も読まない。
 */
export function phraseJobOf(q: string): ParsedJob | null {
  const tokens = queryTokens(q);
  let start = 0;
  let end = tokens.length;
  while (start < end && FILLER.has(tokens[start]!)) start++;
  while (end > start && FILLER.has(tokens[end - 1]!)) end--;
  const span = tokens.slice(start, end);
  if (span.length < 2 || span.length > MAX_PHRASE_WORDS || span.some((t) => NEGATIONS.has(t))) return null;
  if (span.filter((t) => !FILLER.has(t) && WORD.test(t)).length < 2) return null;
  const phrase = span.join(" ");
  return { terms: [phrase], actions: [], objects: [], uses: [], words: [...new Set(tokens.map(foldToken))], phrase };
}

/** 用途の言い方に入っていても、どれを返すかを決める語。用途だけでは満たせないので、使わなかった語に数える。 */
const PICKING: ReadonlySet<string> = new Set(["trending", "top", "hot"]);

/** 答えに使わなかった語。飾りの語は数えない。用途の名の中の語と、畳んで用途になった語は使った語。 */
export function unreadWordsOf(q: string, job: ParsedJob): string[] {
  const tokens = queryTokens(q);
  const brief = job.uses.some((u) => BRIEF_ONLY.has(u.key));
  const used = new Set([...job.terms, ...job.uses.flatMap((u) => USE_TOPICS[u.key]?.ask ?? [])].flatMap((t) => t.split(/[ _]/)));
  PICKING.forEach((w) => used.delete(w));
  // 掲載の側に crypto を求める（fit.ts）ので、使った語。
  if (brief) CRYPTO_WORDS.forEach((w) => used.add(w));
  const spans = findUseSpans(tokens, reservedTokenPriceIndices(tokens)).filter((s) => job.uses.some((u) => u.key === s.key));
  const inUse = consumedOf(spans);
  const out: string[] = [];
  tokens.forEach((t, i) => {
    if ((inUse.has(i) && !PICKING.has(t)) || used.has(t) || used.has(foldToken(t)) || FILLER.has(t) || t.length < 2 || t.length > 30) return;
    if (Object.prototype.hasOwnProperty.call(LONE_WORDS, t) && job.uses.some((u) => u.key === LONE_WORDS[t])) return;
    if (!out.includes(t)) out.push(t);
  });
  return out;
}

/** 用途の名に無いが、その用途の売り手の答えに入っている事の多い語。言い換えの例だけに使い、検索の語には読まない。 */
const NEAR_WORDS: Readonly<Record<string, readonly string[]>> = {
  liquidity: ["token risk", "token price"],
  holders: ["token risk"],
  audio: ["transcription", "speech"],
  podcast: ["transcription"],
};

/** 文と語を共有する用途の名前（token holders なら token price と token risk）。言い換えの例に使う。 */
export function closestJobsOf(q: string, not: readonly string[]): string[] {
  // search・generate などの動作は多くの用途の名に付くので、近さの手がかりにしない。
  const words = new Set(queryTokens(q).filter((t) => !FILLER.has(t)).map(foldToken).filter((t) => !FIND_ACTIONS.has(t)));
  const shares = (phrase: string) => phrase.split(/[ _]/).some((w) => words.has(foldToken(w)));
  const near = [...words].flatMap((w) => (Object.hasOwn(NEAR_WORDS, w) ? NEAR_WORDS[w]! : []));
  const sharing = Object.keys(USE_TOPICS)
    .concat("token price", "weather", "image")
    .filter((key) => shares(key) || (USE_TOPICS[key]?.ask ?? []).some(shares));
  return [...new Set([...near, ...sharing])].filter((key) => !not.includes(key)).slice(0, 4);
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

/** 0 件の時に言う、次に打つ言葉の文。 */
export const searchAgainText = (names: readonly string[]): string => (names.length > 0 ? ` Search again with ${quoted(names)} alone.` : "");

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

/** 同じ条件を通った相手がまだいるか。いる時は、出し方も言う。 */
export function moreSellers(more: boolean, next: readonly string[] = []): { more_sellers: boolean; more_sellers_note?: string; more_sellers_urls?: string[] } {
  if (!more) return { more_sellers: false };
  if (next.length === 0) return { more_sellers: true, more_sellers_note: "Ask again with a higher limit, up to 10, to see them." };
  return { more_sellers: true, more_sellers_note: "Ask again with a higher limit, up to 10, to see them. more_sellers_urls has the next ones without their verdict, so check one before you pay it.", more_sellers_urls: [...next] };
}

/** 頼んだ語が 1 つも無い行に付ける。同じ意味の語で当たった行（llm と chat model）もあるので、順位は変えずに、何で当たったかを言う。 */
export function matchNote(match: readonly string[], terms: readonly string[]): { match_note?: string } {
  if (match.length > 0) return {};
  return { match_note: `None of your words is in the URL path, URL query, description or use tags of this row. It is here for ${terms.length > 0 ? terms.join(", ") : "a related use"}, so read seller_description first.` };
}

/** 語形の違い（addresses と address、screen と screening、transcribe と transcript）を同じ語と読む。表示だけに使い、検索には使わない。 */
function stemOf(word: string): string {
  const w = foldToken(word);
  if (w === "news") return w; // new の複数形ではない
  if (/^transcri(?:be[sd]?|bing|pts?|ptions?)$/.test(w)) return "transcri";
  const singular = w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : /(?:ss|sh|ch|x)es$/.test(w) ? w.slice(0, -2) : w.length > 3 && /[^sui]s$/.test(w) ? w.slice(0, -1) : w;
  const base = singular.replace(/(?:ing|ed)$/, "");
  const cut = base !== singular && base.length >= 4 ? base.replace(/([b-df-hj-np-rtv-z])\1$/, "$1") : singular;
  return cut.length > 4 ? cut.replace(/e$/, "") : cut;
}

type ListingWords = { url: string; description: string | null; capabilityTags?: readonly string[] | null };

/** この掲載の道・query・説明・vet402 の付けた用途の札にある語（語形を畳んだ物）。 */
function stemsOf(listing: ListingWords): Set<string> {
  const query = URL.canParse(listing.url) ? new URL(listing.url).search.toLowerCase().split(/[^a-z0-9]+/) : [];
  return new Set([...pathWords(listing.url), ...query, ...(listing.description ?? "").toLowerCase().split(/[^a-z0-9]+/), ...(listing.capabilityTags ?? []).flatMap((t) => t.toLowerCase().split(/[^a-z0-9]+/))].filter(Boolean).map(stemOf));
}

/** 会社の住所か財布かを決めるのは input-fit.ts。この語だけでは、どちらの売り手も先にできない。 */
const NOT_ORDERING: ReadonlySet<string> = new Set(["address", "addresses"]);

/** 残った語のうち、この掲載が持つ数。同じ合い方の中の順番にだけ使う。 */
export function leftoverHits(listing: ListingWords, leftover: readonly string[] | undefined): number {
  if (!leftover || leftover.length === 0) return 0;
  const has = stemsOf(listing);
  return leftover.filter((w) => !NOT_ORDERING.has(w) && has.has(stemOf(w))).length;
}

/** 頼んだ文の意味のある語のうち、この掲載にある語。順位の理由と、絞り込みに使わなかった語の両方が見える。 */
export function matchWordsOf(q: string, listing: ListingWords): string[] {
  const has = stemsOf(listing);
  return [...new Set(queryTokens(q))].filter((t) => !FILLER.has(t) && t.length >= 2 && t.length <= 30 && has.has(stemOf(t)));
}

const PLAIN_WORD = /^[a-z]{3,20}$/;

/**
 * 順位は変えずに、行ごとの食い違いを言う。
 *   not_matched  絞り込みに使わなかった語のうち、この行の道と説明に無い語（web search の web）。
 *   url_adds     用途の語とハイフンで 1 つの名になっている、頼まれていない語（translate に対する leetspeak-translator の leetspeak）。
 */
export function rowGaps(q: string, unread: readonly string[], match: readonly string[], terms: readonly string[], url: string): { not_matched?: string[]; url_adds?: string[] } {
  const missing = unread.filter((w) => !match.includes(w));
  const asked = new Set(queryTokens(q).map(foldToken));
  const parts = URL.canParse(url) ? [...new URL(url).hostname.toLowerCase().split("."), ...new URL(url).pathname.toLowerCase().split("/")] : [];
  const uses = new Set(terms.flatMap((t) => t.split(" ")).map(foldToken));
  const adds = parts.flatMap((part) => {
    const words = part.split(/[-_]/).filter(Boolean);
    return words.length > 1 && words.some((w) => uses.has(foldToken(w))) ? words.filter((w) => PLAIN_WORD.test(w) && !uses.has(foldToken(w)) && !asked.has(foldToken(w)) && !STOP.has(w) && !FILLER.has(w)) : [];
  });
  return { ...(missing.length > 0 ? { not_matched: missing } : {}), ...(adds.length > 0 ? { url_adds: [...new Set(adds)].slice(0, 5) } : {}) };
}

/** 用途に読まなかった語のうち、先頭の行に無い語。AI は先頭の行を使うので、下の行にだけ在る語も言う。 */
export function wordsNotInFirst(unread: readonly string[], matches: readonly (readonly string[])[]): string[] {
  const first = new Set(matches[0] ?? []);
  return unread.filter((w) => !first.has(w));
}

/** 使わなかった語がある時に、候補より前で言う。候補がその語まで満たすとは限らない。 */
export const WORDS_NOT_USED = "The first row in sellers does not have the words in words_not_used in its URL path, URL query, description or use tags. The host is not read. vet402 did not filter by them.";
/** REST の行だけが match を持つ。MCP は WORDS_NOT_USED を使う。 */
export const WORDS_NOT_USED_NOTE = "The first seller below does not have the words in words_not_used in its URL path, URL query, description or use tags. The host is not read. vet402 did not filter by them. match on a row lists your words that it has.";

/** 用途に読んだ語と、読まなかった語の扱い（239）。読まなかった語でも先頭の行に在る物は words_not_used に出ないので、ここで言う。 */
export function queryTermsNote(terms: readonly string[], unread: readonly string[], unused: readonly string[]): { query_terms_note?: string } {
  const inRows = unread.filter((w) => !unused.includes(w));
  if (terms.length === 0 || inRows.length === 0) return {};
  return { query_terms_note: `vet402 searched for ${terms.join(", ")}. It has no use named ${inRows.join(" or ")}, so ${inRows.length === 1 ? "that word" : "those words"} left no seller out.` };
}
