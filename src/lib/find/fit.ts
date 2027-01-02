// 掲載が仕事の動作・対象に合うか（2026-12-12.2）。
// パスの語か、説明の動詞・動作の名か、説明の名詞だけを数える。
// 名詞の前に置いた過去分詞（scraped pages）と、二重引用符の中は数えない。
import {
  CRYPTO_WORDS,
  FIND_ACTIONS,
  FIND_PAIRED_OBJECTS,
  FIND_STANDALONE_OBJECTS,
  foldUseToken,
  pathWords,
  type JobUse,
} from "@/lib/find/terms";
import { fxPairOf } from "@/lib/find/fx-pair";
import { USE_TOPICS } from "@/lib/find/topics";

const PREPS = new Set(["of", "to", "for", "from", "into", "in", "on", "with", "by", "as", "at", "per", "and", "or"]);
const DETS = new Set(["a", "an", "the", "this", "that", "one", "its", "your"]);

/** draw と generate は同じ動作（画像を作る）。 */
const FAMILY: Record<string, string> = { draw: "depict", generate: "depict" };

export type FitKind = "none" | "partial" | "full";

/** exact: 用途に当たった道の区切り（/weather、/verify-email）が、仕事の語だけでできているか、仕事の語を 2 つ持つ。energy-weather のように別の語が付けば false。 */
export type ListingFit = { kind: FitKind; score: number; exact?: boolean };

export type JobRoles = {
  actions: readonly string[];
  objects: readonly string[];
  uses?: readonly JobUse[];
  words?: readonly string[];
  /** Currency or ticker symbols from the job (lowercase), for ordering within one fit. */
  symbols?: readonly string[];
  /** 為替の文の通貨と安定通貨（小文字）。掲載の URL の組と比べる（rank.ts）。 */
  currencies?: readonly string[];
  /** 用途に読まなかった語。順番にだけ使う（rank.ts）。 */
  leftover?: readonly string[];
  /** 掲載の URL の query の通貨の組を読まない（有料の find）。 */
  pathOnly?: true;
  phrase?: string;
};

function family(action: string): string {
  return FAMILY[action] ?? action;
}

type Evidence = { actions: Set<string>; objects: Set<string> };

function evidenceOfWords(words: string[]): Evidence {
  const actions = new Set<string>();
  const objects = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const next = words[i + 1];
    if (word === "token" && next && foldUseToken(next) === "price") {
      objects.add("token price");
      i++;
      continue;
    }
    const folded = foldUseToken(word);
    const prenominal = word.endsWith("ed") && next !== undefined && !PREPS.has(next) && !DETS.has(next);
    if (prenominal && FIND_ACTIONS.has(folded)) continue;
    if (FIND_ACTIONS.has(folded)) actions.add(family(folded));
    if (FIND_STANDALONE_OBJECTS.has(folded) || FIND_PAIRED_OBJECTS.has(folded)) objects.add(folded);
  }
  return { actions, objects };
}

function evidenceOfDescription(description: string | null): Evidence {
  const stripped = (description ?? "").replace(/"[^"]*"/g, " ");
  const words = stripped.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return evidenceOfWords(words);
}

function hits(want: readonly string[], have: Set<string>, asFamily: boolean): boolean {
  if (want.length === 0) return true;
  return want.some((term) => have.has(asFamily ? family(term) : term));
}

/** path の語を並びのまま返す。`_` で書いた用途の語は、この並びで隣り合う時だけ当たる。 */
function pathTokens(url: string): string[] {
  if (!URL.canParse(url)) return [];
  const parsed = new URL(url);
  if (parsed.protocol !== "https:") return [];
  let path = parsed.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // 壊れた % 符号は、そのままの字で読む。
  }
  return path.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

function hasPhrase(tokens: readonly string[], phrases: readonly string[]): boolean {
  return phrases.some((phrase) => {
    const need = phrase.split("_");
    return tokens.some((_, i) => need.every((word, j) => tokens[i + j] === word));
  });
}

const DESCRIBES = new Map(Object.entries(USE_TOPICS).map(([key, t]) => [key, new RegExp(`\\b(?:${t.describes})`, "i")]));

/** news summary の仕事で、説明が要約だと言う出品を同じ合い方の中で上にする。 */
const NEWS_SUMMARIZE_SAYS = /\bnews\s+summar/i;

function newsSummarizeBoost(listing: { description: string | null }, job: JobRoles): number {
  const uses = job.uses ?? [];
  if (!uses.some((u) => u.required && u.key === "news") || !uses.some((u) => u.key === "summarize")) return 0;
  const said = (listing.description ?? "").replace(/"[^"]*"/g, " ");
  if (NEWS_SUMMARIZE_SAYS.test(said)) return 2;
  if (/\bnews\b/i.test(said) && /\bsummariz/i.test(said)) return 2;
  return 0;
}

/** 道が用途を名指し、not_path の語が道に無く、売り手の説明も用途を名指す出品だけ。例外は、URL の query に通貨の組がある為替（有料の find では読まない）。 */
export function listingMatchesUse(listing: { url: string; description: string | null }, useKey: string, pathOnly?: true): boolean {
  const topic = USE_TOPICS[useKey];
  // 道にも説明にも為替の語が無くても、URL の query が通貨の組を名指していれば為替。
  if (!pathOnly && useKey === "exchange rate" && fxPairOf(listing.url) !== null) return true;
  if (!topic || !listing.description) return false;
  const tokens = pathTokens(listing.url);
  if (hasPhrase(tokens, topic.not_path)) return false;
  const said = listing.description.replace(/"[^"]*"/g, " ");
  if (!hasPhrase(tokens, topic.path)) {
    const broad = topic.broad;
    if (!broad || !hasPhrase(tokens, broad.path) || !broad.says.test(said) || broad.unless.test(said)) return false;
  }
  // 泳ぐ池の説明は、流動性プールとも言っていない限り別の物。「swimming pool ではない」という断りは数えない。
  const poolSaid = said.replace(/\b(?:not|no|without|except|never|non)\b(?:\W+(?:a|an|the|any|for))?\W+\bswimming\b/gi, " ");
  if (useKey === "liquidity pool" && /(?<!non-)\bswimming\b/i.test(poolSaid) && !/\b(?:liquidity|dex) pools?\b|\bpools? liquidity\b/i.test(said)) return false;
  return DESCRIBES.get(useKey)!.test(said);
}

const CRYPTO_SAYS = /\b(?:crypto|cryptocurrency|cryptocurrencies|bitcoin|btc|ethereum|eth|defi)\b/i;

/** crypto の市況を頼んだ文に、別の市場（天気の賭け、電力）のまとめを返さない。 */
const briefsAnotherMarket = (listing: { url: string; description: string | null }, job: JobRoles): boolean =>
  (job.uses ?? []).some((u) => u.key === "market brief") && (job.words ?? []).some((w) => CRYPTO_WORDS.has(w)) && !CRYPTO_SAYS.test(`${pathWords(listing.url).join(" ")} ${listing.description ?? ""}`);

/** 句（用途が読めない文）が、道か、引用符の外の説明に、その並びのままあるか。 */
function hasJobPhrase(listing: { url: string; description: string | null }, phrase: string): boolean {
  const need = [phrase.split(" ").join("_")];
  const desc = (listing.description ?? "").replace(/"[^"]*"/g, " ").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return hasPhrase(pathTokens(listing.url), need) || hasPhrase(desc, need);
}

/**
 * 用途・動作・対象に当たった道の区切りのうち、仕事の語（と、その用途の道の語）だけでできた物か、仕事の文の語を 2 つ以上持つ物があるか。
 * 同じ合い方の掲載の中で、頼んだ物そのもの（/weather）を、別の語を足した物（/energy-weather）より上にするため。
 */
function hasExactSegment(url: string, job: JobRoles): boolean {
  if (!job.words || !URL.canParse(url)) return false;
  const uses = (job.uses ?? []).filter((u) => u.required).flatMap((u) => USE_TOPICS[u.key]?.path ?? []).flatMap((p) => p.split("_"));
  const wanted = new Set([...job.actions, ...job.objects.flatMap((o) => o.split(" ")), ...uses].map(family));
  const said = new Set(job.words.map(family));
  const known = new Set([...said, ...wanted]);
  return new URL(url).pathname.split("/").some((seg) => {
    const words = pathWords(`https://x.invalid/${seg}`).map((w) => family(foldUseToken(w)));
    if (!words.some((w) => wanted.has(w))) return false;
    return words.every((w) => known.has(w)) || new Set(words.filter((w) => said.has(w))).size >= 2;
  });
}

/**
 * 動作と対象の両方を仕事が名指しているとき、両方揃えば full、片方なら partial、無ければ none。
 * 片方しか名指していないときは、その片方があれば full。
 * score はパスにある役割を説明だけより上にする（役割ごとにパス 2、説明 1）。
 * 用途は、要る物が1つでも合わなければ none。要らない用途は、合えば 1 点だけ足す。
 */
export function listingFit(
  listing: { url: string; description: string | null },
  job: JobRoles,
): ListingFit {
  if (job.phrase) return { kind: hasJobPhrase(listing, job.phrase) ? "full" : "none", score: 0 };
  const uses = job.uses ?? [];
  if (uses.some((u) => u.required && !listingMatchesUse(listing, u.key, job.pathOnly)) || briefsAnotherMarket(listing, job)) return { kind: "none", score: 0 };
  const path = evidenceOfWords(pathWords(listing.url));
  const desc = evidenceOfDescription(listing.description);
  const actions = new Set([...path.actions, ...desc.actions]);
  const objects = new Set([...path.objects, ...desc.objects]);
  const actionHit = hits(job.actions, actions, true);
  const objectHit = hits(job.objects, objects, false);
  const actionInPath = job.actions.length > 0 && hits(job.actions, path.actions, true);
  const objectInPath = job.objects.length > 0 && hits(job.objects, path.objects, false);
  const score =
    (job.actions.length > 0 ? (actionInPath ? 2 : actionHit ? 1 : 0) : 0) +
    (job.objects.length > 0 ? (objectInPath ? 2 : objectHit ? 1 : 0) : 0) +
    uses.filter((u) => !u.required && listingMatchesUse(listing, u.key, job.pathOnly)).length +
    newsSummarizeBoost(listing, job);

  if (uses.length > 0 && job.actions.length === 0 && job.objects.length === 0) return { kind: "full", score, exact: hasExactSegment(listing.url, job) };
  if (job.actions.length > 0 && job.objects.length > 0) {
    if (actionHit && objectHit) return { kind: "full", score, exact: hasExactSegment(listing.url, job) };
    if (actionHit || objectHit) return { kind: "partial", score: 1 };
    return { kind: "none", score: 0 };
  }
  if (actionHit && objectHit) return { kind: "full", score, exact: hasExactSegment(listing.url, job) };
  return { kind: "none", score: 0 };
}
