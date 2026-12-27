import {
  FIND_ACTIONS, FIND_PAIRED_OBJECTS, FIND_STANDALONE_OBJECTS, foldUseToken, pathWords, type JobUse,
} from "@/lib/find/terms";
import { USE_TOPICS } from "@/lib/find/topics";

const PREPS = new Set(["of", "to", "for", "from", "into", "in", "on", "with", "by", "as", "at", "per", "and", "or"]);
const DETS = new Set(["a", "an", "the", "this", "that", "one", "its", "your"]);
const FAMILY: Record<string, string> = { draw: "depict", generate: "depict" };

export type FitKind = "none" | "partial" | "full";
export type ListingFit = { kind: FitKind; score: number };
export type JobRoles = { actions: readonly string[]; objects: readonly string[]; uses?: readonly JobUse[] };

function family(action: string): string { return FAMILY[action] ?? action; }
type Evidence = { actions: Set<string>; objects: Set<string> };

function foldToken(w: string): string { return foldUseToken(w); }

function evidenceOfWords(words: string[]): Evidence {
  const actions = new Set<string>();
  const objects = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const next = words[i + 1];
    if (word === "token" && next && foldToken(next) === "price") { objects.add("token price"); i++; continue; }
    const folded = foldToken(word);
    const prenominal = word.endsWith("ed") && next !== undefined && !PREPS.has(next) && !DETS.has(next);
    if (prenominal && FIND_ACTIONS.has(folded)) continue;
    if (FIND_ACTIONS.has(folded)) actions.add(family(folded));
    if (FIND_STANDALONE_OBJECTS.has(folded) || FIND_PAIRED_OBJECTS.has(folded)) objects.add(folded);
  }
  return { actions, objects };
}

function evidenceOfDescription(description: string | null): Evidence {
  const stripped = (description ?? "").replace(/"[^"]*"/g, " ");
  return evidenceOfWords(stripped.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
}

function hits(want: readonly string[], have: Set<string>, asFamily: boolean): boolean {
  if (want.length === 0) return true;
  return want.some((term) => have.has(asFamily ? family(term) : term));
}

function pathSegmentStrings(url: string): string[] {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return []; }
  if (parsed.protocol !== "https:") return [];
  return parsed.pathname.split("/").filter(Boolean).map((seg) => {
    try { return decodeURIComponent(seg).toLowerCase(); } catch { return seg.toLowerCase(); }
  });
}

function pathHasTopicPiece(url: string, pathPatterns: readonly string[]): boolean {
  const segments = pathSegmentStrings(url);
  for (const pat of pathPatterns) {
    const need = pat.split("_").filter(Boolean);
    if (need.length === 0) continue;
    for (const seg of segments) {
      const segTokens = seg.split(/[-_.]+/).filter(Boolean);
      let ok = true;
      for (let i = 0; i < need.length; i++) if (segTokens[i] !== need[i]) { ok = false; break; }
      if (ok) return true;
      if (need.length === 1 && segTokens.includes(need[0]!)) return true;
    }
  }
  for (const pat of pathPatterns) for (const piece of pat.split("_").filter(Boolean)) if (pathWords(url).includes(piece)) return true;
  return false;
}

function allPathTokens(url: string): string[] {
  const out: string[] = [];
  for (const seg of pathSegmentStrings(url)) for (const t of seg.split(/[-_.]+/).filter(Boolean)) out.push(t);
  return out;
}

function pathHasNotPiece(url: string, notPatterns: readonly string[]): boolean {
  if (notPatterns.length === 0) return false;
  const flat = allPathTokens(url);
  for (const pat of notPatterns) for (const piece of pat.split("_").filter(Boolean)) if (flat.includes(piece)) return true;
  return false;
}

function descriptionMatchesDescribes(description: string | null, describes: string): boolean {
  if (!description?.trim()) return false;
  return new RegExp(describes, "i").test(description.replace(/"[^"]*"/g, " "));
}

export function listingMatchesUse(listing: { url: string; description: string | null }, useKey: string): boolean {
  const topic = USE_TOPICS[useKey];
  if (!topic || !listing.description?.trim()) return false;
  if (!pathHasTopicPiece(listing.url, topic.path)) return false;
  if (pathHasNotPiece(listing.url, topic.not_path)) return false;
  return descriptionMatchesDescribes(listing.description, topic.describes);
}

export function listingFit(listing: { url: string; description: string | null }, job: JobRoles): ListingFit {
  const uses = job.uses ?? [];
  const path = evidenceOfWords(pathWords(listing.url));
  const desc = evidenceOfDescription(listing.description);
  const actions = new Set([...path.actions, ...desc.actions]);
  const objects = new Set([...path.objects, ...desc.objects]);
  const actionHit = hits(job.actions, actions, true);
  const objectHit = hits(job.objects, objects, false);
  const actionInPath = job.actions.length > 0 && hits(job.actions, path.actions, true);
  const objectInPath = job.objects.length > 0 && hits(job.objects, path.objects, false);
  let score =
    (job.actions.length > 0 ? (actionInPath ? 2 : actionHit ? 1 : 0) : 0) +
    (job.objects.length > 0 ? (objectInPath ? 2 : objectHit ? 1 : 0) : 0);
  for (const u of uses) if (!u.required && listingMatchesUse(listing, u.key)) score += 1;
  const required = uses.filter((u) => u.required);
  if (required.length > 0 && !required.every((u) => listingMatchesUse(listing, u.key))) return { kind: "none", score: 0 };
  const legacyRoles = job.actions.length > 0 || job.objects.length > 0;
  if (!legacyRoles && uses.length > 0) return { kind: "full", score };
  if (job.actions.length > 0 && job.objects.length > 0) {
    if (actionHit && objectHit) return { kind: "full", score };
    if (actionHit || objectHit) return { kind: "partial", score: 1 };
    return { kind: "none", score: 0 };
  }
  if (actionHit && objectHit) return { kind: "full", score };
  return { kind: "none", score: 0 };
}
