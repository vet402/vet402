import type { SellerDetail } from "@/lib/sellers/board";
import { isDelivered } from "@/lib/observatory/delivery";
import type { Bucket } from "@/lib/sellers/fix-modes";

export type SellerOgInput = {
  host: string;
  /** Same meaning as l1_basis.latest_counted_delivered on GET /api/v1/check. */
  latestCountedDelivered: boolean;
  /** UTC calendar date YYYY-MM-DD for the last delivery when shown. */
  lastDeliveredDate: string | null;
};

export const SELLER_OG_GENERIC_TITLE = "Seller record on vet402";

export const SELLER_OG_GENERIC_DESCRIPTION =
  "Purchase records from vet402 paid calls. Facts with denominators, not a score on a badge.";

export type OgCardCopy = {
  title: string;
  description: string;
  alt: string;
  /** True when the rendered image text includes the seller host. */
  includesHost: boolean;
};

type LatestSignal = { at: string; delivered: boolean };

function bucketDelivered(bucket: Bucket | undefined): boolean {
  return bucket === "delivered";
}

function latestSignalForListing(l: SellerDetail["listings"][number]): LatestSignal | null {
  const base = l.latest;
  const other = l.otherChain;
  if (!base && !other) return null;
  const baseAt = base?.facts.attemptedAt ?? null;
  const otherAt = other?.attemptedAt ?? null;
  if (other && otherAt && (!baseAt || otherAt > baseAt)) {
    return { at: otherAt, delivered: isDelivered(other) };
  }
  if (base) {
    return { at: baseAt!, delivered: bucketDelivered(base.bucket) };
  }
  return null;
}

/** Host-level latest counted result (newest purchase signal across listings). */
export function sellerLatestCountedDelivered(detail: SellerDetail): { delivered: boolean; at: string | null } {
  let newest: LatestSignal | null = null;
  for (const l of detail.listings) {
    const sig = latestSignalForListing(l);
    if (!sig) continue;
    if (!newest || sig.at > newest.at) newest = sig;
  }
  return { delivered: newest?.delivered === true, at: newest?.at ?? null };
}

export function formatOgDeliveryDate(iso: string | null): string | null {
  if (!iso) return null;
  const day = iso.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

/** Pure builder for seller OGP copy and for tests (no host name when not delivered). */
export function buildSellerOgCopy(input: SellerOgInput): OgCardCopy {
  if (!input.latestCountedDelivered) {
    return {
      title: SELLER_OG_GENERIC_TITLE,
      description: SELLER_OG_GENERIC_DESCRIPTION,
      alt: `${SELLER_OG_GENERIC_TITLE}. ${SELLER_OG_GENERIC_DESCRIPTION}`,
      includesHost: false,
    };
  }
  const date = input.lastDeliveredDate;
  const title = input.host;
  const description = date ? `Last delivered ${date}` : "Last delivered";
  return {
    title,
    description,
    alt: `${title}. ${description}. vet402.com`,
    includesHost: true,
  };
}

/** Text fields that appear on the generated PNG (for forbidden-word tests). */
export function sellerOgVisibleText(copy: OgCardCopy): string {
  return `${copy.title} ${copy.description} vet402.com`;
}