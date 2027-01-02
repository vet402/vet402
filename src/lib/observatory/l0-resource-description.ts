// L0 probe: seller text from the 402 envelope for raw_response_meta.resourceDescription (read-time fill only).
import { challengeDocumentOf } from "@/lib/observatory/arc-gateway";

export const L0_STORED_RESOURCE_DESCRIPTION_MAX = 500;

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Control and format characters become one space; empty after trim → undefined (field omitted). */
export function capL0ResourceDescriptionForMeta(raw: string): string | undefined {
  const flat = raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, " ").trim();
  if (!flat) return undefined;
  const cps = Array.from(flat);
  if (cps.length <= L0_STORED_RESOURCE_DESCRIPTION_MAX) return flat;
  return cps.slice(0, L0_STORED_RESOURCE_DESCRIPTION_MAX).join("");
}

/**
 * v2 `resource.description`, else v1 `accepts[0].description` from the same document as parseChallenge.
 * Non-strings and empty after cap are omitted (caller should not set the meta key).
 */
export function resourceDescriptionFrom402(input: { bodyText: string; headers: Headers }): string | undefined {
  const doc = challengeDocumentOf(input);
  const rec = asRecord(doc);
  if (!rec) return undefined;

  const resource = rec.resource;
  const resourceRec = asRecord(resource);
  if (resourceRec && typeof resourceRec.description === "string") {
    const capped = capL0ResourceDescriptionForMeta(resourceRec.description);
    if (capped) return capped;
  }

  const accepts = rec.accepts;
  if (Array.isArray(accepts) && accepts.length > 0) {
    const first = asRecord(accepts[0]);
    if (first && typeof first.description === "string") {
      const capped = capL0ResourceDescriptionForMeta(first.description);
      if (capped) return capped;
    }
  }
  return undefined;
}