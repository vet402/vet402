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

export function isCapabilityTagV1(tag: string): tag is CapabilityTagV1 {
  return TAG_SET.has(tag);
}

export type CapabilityTagValidation =
  | { ok: true; tags: CapabilityTagV1[] }
  | { ok: false; code: "invalid_capability_tag"; unknown: string[]; unknown_count: number };

function invalidTagResult(count: number): CapabilityTagValidation {
  const n = Math.max(1, count);
  return {
    ok: false,
    code: "invalid_capability_tag",
    unknown: Array.from({ length: n }, () => "invalid"),
    unknown_count: n,
  };
}

/** Reject unknown tags, enforce max length and count. Never echo caller input. */
export function validateCapabilityTagsInput(raw: unknown): CapabilityTagValidation {
  if (raw === undefined || raw === null) return { ok: true, tags: [] };
  if (!Array.isArray(raw)) {
    return invalidTagResult(1);
  }
  if (raw.length > CAPABILITY_TAGS_MAX) {
    return invalidTagResult(raw.length);
  }
  const tags: CapabilityTagV1[] = [];
  let unknownCount = 0;
  for (const item of raw) {
    if (typeof item !== "string") {
      unknownCount += 1;
      continue;
    }
    const t = item.trim().toLowerCase();
    if (!TAG_PATTERN.test(t) || t.length > 32) {
      unknownCount += 1;
      continue;
    }
    if (!isCapabilityTagV1(t)) unknownCount += 1;
    else if (!tags.includes(t)) tags.push(t);
  }
  if (unknownCount > 0) return invalidTagResult(unknownCount);
  return { ok: true, tags };
}