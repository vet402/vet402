import {
  CAPABILITY_TAGS_DOC_URL,
  isCapabilityTag,
  type CapabilityTag,
} from "@/lib/discovery/capability-tags";
import { getDb } from "@/lib/db/client";
import { loadBucketAggregate } from "@/lib/price-reference/query";
import { priceReferenceEnabled } from "@/lib/price-reference/config";
import type { PriceReferenceV1 } from "@/lib/price-reference/types";

const NETWORK_PATTERN = /^[a-z0-9-]+:[a-zA-Z0-9-]+$/;

export type PriceReferenceParseError =
  | "missing_use_bucket"
  | "invalid_use_bucket"
  | "invalid_network"
  | "temporarily_unavailable"
  | "signature_unavailable";

export function parsePriceReferenceQuery(
  useBucketRaw: string | null | undefined,
  networkRaw: string | null | undefined,
): { ok: true; input: { use_bucket: CapabilityTag; network: string | null } } | { ok: false; code: PriceReferenceParseError } {
  const use_bucket = useBucketRaw?.trim();
  if (!use_bucket) return { ok: false, code: "missing_use_bucket" };
  if (!isCapabilityTag(use_bucket)) return { ok: false, code: "invalid_use_bucket" };
  const networkTrim = networkRaw?.trim();
  if (networkTrim && !NETWORK_PATTERN.test(networkTrim)) return { ok: false, code: "invalid_network" };
  return { ok: true, input: { use_bucket, network: networkTrim || null } };
}

export async function loadSignedPriceReference(
  db: NonNullable<ReturnType<typeof getDb>>,
  input: { use_bucket: CapabilityTag; network: string | null },
): Promise<{ ok: true; body: PriceReferenceV1 } | { ok: false; code: "temporarily_unavailable" | "signature_unavailable" }> {
  let body: Awaited<ReturnType<typeof loadBucketAggregate>>;
  try {
    body = await loadBucketAggregate(db, input);
  } catch {
    return { ok: false, code: "temporarily_unavailable" };
  }
  if (!body) return { ok: false, code: "signature_unavailable" };
  return { ok: true, body };
}

export async function runGetPriceReference(
  useBucketRaw: string | null | undefined,
  networkRaw: string | null | undefined,
): Promise<{ ok: true; body: PriceReferenceV1 } | { ok: false; code: PriceReferenceParseError }> {
  if (!priceReferenceEnabled()) return { ok: false, code: "temporarily_unavailable" };
  const parsed = parsePriceReferenceQuery(useBucketRaw, networkRaw);
  if (!parsed.ok) return parsed;
  const db = getDb();
  if (!db) return { ok: false, code: "temporarily_unavailable" };
  const loaded = await loadSignedPriceReference(db, parsed.input);
  if (!loaded.ok) return loaded;
  return loaded;
}

export const USE_BUCKET_ERROR_HINT = `Allowed use_bucket values are listed at ${CAPABILITY_TAGS_DOC_URL}.`;