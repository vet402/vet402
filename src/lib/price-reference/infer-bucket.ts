import type { CapabilityTag } from "@/lib/discovery/capability-tags";
import { legacyJobOfPath, pathWords, termsOfUrl } from "@/lib/find/terms";

type Rule = { tag: CapabilityTag; any: readonly string[]; all?: readonly string[] };

/**
 * Closed vocabulary for untagged listings. Signed prices fail closed:
 * a token that also names another use (token, chat, feed, price) does not
 * assign a bucket by itself. Ambiguous multi-bucket hits count as unclassified.
 */
const RULES: readonly Rule[] = [
  { tag: "weather", any: ["weather"] },
  { tag: "translation", any: ["translate", "translation"] },
  { tag: "image-gen", any: ["draw", "generate", "png", "webp"], all: ["image"] },
  { tag: "llm-inference", any: ["llm", "inference", "completion"] },
  { tag: "embedding", any: ["embed", "embedding"] },
  { tag: "crypto-price", any: ["crypto"], all: ["price"] },
  { tag: "crypto-price", any: ["token"], all: ["price"] },
  { tag: "market-data", any: ["stock", "forex", "equity"] },
  { tag: "news-feed", any: ["news", "rss", "headline"] },
  { tag: "audio-tts", any: ["tts"] },
  { tag: "code-exec", any: ["sandbox", "runtime"] },
  { tag: "code-exec", any: ["code"], all: ["exec"] },
  { tag: "doc-parse", any: ["pdf", "ocr"] },
  { tag: "doc-parse", any: ["parse"], all: ["document"] },
  { tag: "kyc-verify", any: ["kyc"] },
  { tag: "onchain-analytics", any: ["onchain", "blockchain", "defi"] },
  { tag: "social-data", any: ["twitter", "instagram", "tiktok", "reddit", "linkedin"] },
  { tag: "storage", any: ["ipfs"] },
  { tag: "web-search", any: ["serp"] },
  { tag: "web-search", any: ["search", "query"], all: ["search", "query"] },
];

function tokenSet(resourceUrl: string, description: string | null): Set<string> {
  const s = new Set<string>();
  const add = (w: string) => {
    const t = w.toLowerCase();
    if (t.length >= 3) s.add(t);
  };
  for (const w of pathWords(resourceUrl)) add(w);
  for (const w of termsOfUrl(resourceUrl)) add(w);
  const job = legacyJobOfPath(resourceUrl);
  for (const t of job.terms) add(t);
  if (description) {
    for (const part of description.toLowerCase().split(/[^a-z0-9]+/)) {
      if (part.length >= 3) add(part);
    }
  }
  return s;
}

export function inferUseBucket(resourceUrl: string, description: string | null): CapabilityTag | null {
  const tokens = tokenSet(resourceUrl, description);
  const hits = new Set<CapabilityTag>();
  for (const rule of RULES) {
    const hitAny = rule.any.some((w) => tokens.has(w));
    if (!hitAny) continue;
    if (rule.all && !rule.all.every((w) => tokens.has(w))) continue;
    hits.add(rule.tag);
  }
  if (hits.size !== 1) return null;
  return [...hits][0]!;
}
