import type { CapabilityTag } from "@/lib/discovery/capability-tags";
import { jobOfPath, pathWords, termsOfUrl } from "@/lib/find/terms";

type Rule = { tag: CapabilityTag; any: readonly string[]; all?: readonly string[] };

/** 決定論的・閉じた語彙。販売者登録タグが無い掲載への初期バケット（DB 上書きが優先）。 */
const RULES: readonly Rule[] = [
  { tag: "weather", any: ["weather"] },
  { tag: "translation", any: ["translate", "translation"] },
  { tag: "image-gen", any: ["image", "draw", "generate"], all: ["image"] },
  { tag: "image-gen", any: ["png", "webp"], all: ["image"] },
  { tag: "llm-inference", any: ["chat", "completion", "inference", "llm", "gpt"] },
  { tag: "embedding", any: ["embed", "embedding"] },
  { tag: "crypto-price", any: ["crypto", "token", "price"], all: ["token"] },
  { tag: "market-data", any: ["market", "stock", "forex", "equity"] },
  { tag: "news-feed", any: ["news", "rss", "headline", "feed"] },
  { tag: "audio-tts", any: ["tts", "speech", "audio", "voice"] },
  { tag: "code-exec", any: ["exec", "sandbox", "runtime"] },
  { tag: "code-exec", any: ["code"], all: ["exec"] },
  { tag: "doc-parse", any: ["pdf", "document", "ocr"] },
  { tag: "doc-parse", any: ["parse"], all: ["document"] },
  { tag: "kyc-verify", any: ["kyc", "identity"] },
  { tag: "kyc-verify", any: ["verify"], all: ["kyc"] },
  { tag: "onchain-analytics", any: ["onchain", "blockchain", "defi"] },
  { tag: "onchain-analytics", any: ["analytics"], all: ["onchain"] },
  { tag: "social-data", any: ["social", "twitter", "instagram", "tiktok", "reddit", "linkedin"] },
  { tag: "storage", any: ["storage", "upload", "ipfs", "archive"] },
  { tag: "web-search", any: ["exa", "serp", "brave", "bing"] },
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
  const job = jobOfPath(resourceUrl);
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
  for (const rule of RULES) {
    const hitAny = rule.any.some((w) => tokens.has(w));
    if (!hitAny) continue;
    if (rule.all && !rule.all.every((w) => tokens.has(w))) continue;
    return rule.tag;
  }
  return null;
}