/** Controlled capability vocabulary for find_x402_sellers (spec v2.2 §3.4(b)). */
export const CAPABILITY_TAGS_V1 = [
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

export type CapabilityTagV1 = (typeof CAPABILITY_TAGS_V1)[number];

const TAG_SET = new Set<string>(CAPABILITY_TAGS_V1);

const TAG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+){0,3}$/;

export const CAPABILITY_TAGS_ALLOWLIST_URL = "https://vet402.com/docs/mcp#capability-tags";

export const CAPABILITY_TAGS_MAX = 5;

/** Echo unknown tags only when they already look like a tag token. */
function unknownTagForResponse(raw: string): string {
  const t = raw.trim().toLowerCase();
  if (TAG_PATTERN.test(t) && t.length <= 32) return t;
  return "invalid";
}

export function isCapabilityTagV1(tag: string): tag is CapabilityTagV1 {
  return TAG_SET.has(tag);
}

export type CapabilityTagValidation =
  | { ok: true; tags: CapabilityTagV1[] }
  | { ok: false; code: "invalid_capability_tag"; unknown: string[] };

/** Reject unknown tags, enforce max length and count. */
export function validateCapabilityTagsInput(raw: unknown): CapabilityTagValidation {
  if (raw === undefined || raw === null) return { ok: true, tags: [] };
  if (!Array.isArray(raw)) {
    return { ok: false, code: "invalid_capability_tag", unknown: [unknownTagForResponse(String(raw))] };
  }
  if (raw.length > CAPABILITY_TAGS_MAX) {
    return { ok: false, code: "invalid_capability_tag", unknown: ["too_many_tags"] };
  }
  const tags: CapabilityTagV1[] = [];
  const unknown: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      unknown.push(unknownTagForResponse(String(item)));
      continue;
    }
    const t = item.trim().toLowerCase();
    if (!TAG_PATTERN.test(t) || t.length > 32) {
      unknown.push(unknownTagForResponse(item));
      continue;
    }
    if (!isCapabilityTagV1(t)) unknown.push(t);
    else if (!tags.includes(t)) tags.push(t);
  }
  if (unknown.length > 0) return { ok: false, code: "invalid_capability_tag", unknown };
  return { ok: true, tags };
}