// 掲載が仕事の動作・対象に合うか（2026-12-12.2）。
// パスの語か、説明の動詞・動作の名か、説明の名詞だけを数える。
// 名詞の前に置いた過去分詞（scraped pages）と、二重引用符の中は数えない。
import {
  FIND_ACTIONS,
  FIND_PAIRED_OBJECTS,
  FIND_STANDALONE_OBJECTS,
  foldUseToken,
  pathWords,
  type JobUse,
} from "@/lib/find/terms";
import { USE_TOPICS } from "@/lib/find/topics";

const PREPS = new Set(["of", "to", "for", "from", "into", "in", "on", "with", "by", "as", "at", "per", "and", "or"]);
const DETS = new Set(["a", "an", "the", "this", "that", "one", "its", "your"]);

/** draw と generate は同じ動作（画像を作る）。 */
const FAMILY: Record<string, string> = { draw: "depict", generate: "depict" };

export type FitKind = "none" | "partial" | "full";

export type ListingFit = { kind: FitKind; score: number };

export type JobRoles = { actions: readonly string[]; objects: readonly string[]; uses?: readonly JobUse[] };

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

/** 道が用途を名指し、not_path の語が道に無く、売り手の説明も用途を名指す出品だけ。 */
export function listingMatchesUse(listing: { url: string; description: string | null }, useKey: string): boolean {
  const topic = USE_TOPICS[useKey];
  if (!topic || !listing.description) return false;
  const tokens = pathTokens(listing.url);
  if (!hasPhrase(tokens, topic.path) || hasPhrase(tokens, topic.not_path)) return false;
  return DESCRIBES.get(useKey)!.test(listing.description.replace(/"[^"]*"/g, " "));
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
  const uses = job.uses ?? [];
  if (uses.some((u) => u.required && !listingMatchesUse(listing, u.key))) return { kind: "none", score: 0 };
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
    uses.filter((u) => !u.required && listingMatchesUse(listing, u.key)).length;

  if (uses.length > 0 && job.actions.length === 0 && job.objects.length === 0) return { kind: "full", score };
  if (job.actions.length > 0 && job.objects.length > 0) {
    if (actionHit && objectHit) return { kind: "full", score };
    if (actionHit || objectHit) return { kind: "partial", score: 1 };
    return { kind: "none", score: 0 };
  }
  if (actionHit && objectHit) return { kind: "full", score };
  return { kind: "none", score: 0 };
}
