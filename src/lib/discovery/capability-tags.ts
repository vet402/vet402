/**
 * P1-4 / P2-2 統制語彙（spec v2.2 §3.4(b)・§4.2）。find の capability_tags と get_price_reference の use_bucket で共有する。
 */
export const CAPABILITY_TAGS = [
  "web-search",
  "market-data",
  "crypto-price",
  "news-feed",
  "weather",
  "llm-inference",
  "embedding",
  "image-gen",
  "audio-tts",
  "code-exec",
  "doc-parse",
  "translation",
  "kyc-verify",
  "onchain-analytics",
  "social-data",
  "storage",
] as const;

export type CapabilityTag = (typeof CAPABILITY_TAGS)[number];

const TAG_SET = new Set<string>(CAPABILITY_TAGS);

const TAG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+){0,3}$/;

export function isCapabilityTag(value: string): value is CapabilityTag {
  return TAG_SET.has(value);
}

/** 未知タグは invalid_capability_tag（REST 400 / MCP エラー）。 */
export function parseCapabilityTags(raw: readonly string[] | undefined, max = 5): CapabilityTag[] | "invalid_capability_tag" {
  if (!raw?.length) return [];
  if (raw.length > max) return "invalid_capability_tag";
  const out: CapabilityTag[] = [];
  const seen = new Set<string>();
  for (const tag of raw) {
    if (typeof tag !== "string" || !TAG_PATTERN.test(tag) || tag.length > 32) return "invalid_capability_tag";
    if (!isCapabilityTag(tag)) return "invalid_capability_tag";
    if (seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

export const CAPABILITY_TAGS_DOC_URL = "https://vet402.com/docs/api#capability-tags";