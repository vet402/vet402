// ============================================================
// PUBLIC_CHANGE_TYPES と、削除イベント行を PublicChange に直す toPublicChange を export する。
// 入口: PUBLIC_CHANGE_TYPES, PublicChangeType, PublicChange, DelistingEventRow, toPublicChange, verdictWordsFromProbeRows。
// ============================================================
import { SITE_URL } from "@/lib/site-url";
import { sellerHostOfResourceKey } from "@/lib/sellers/host";
import { publicProbeWord, type ProbeWord } from "@/lib/observatory/l0-verdict";

export const PUBLIC_CHANGE_TYPES = [
  "seller.listing_changed",
  "seller.settle_drop",
  "seller.verdict_changed",
  "endpoint.payto_changed",
  "endpoint.down",
  "endpoint.recovered",
  "endpoint.price_changed",
  "delivery.failed",
  "delivery.refunded",
] as const;
export type PublicChangeType = (typeof PUBLIC_CHANGE_TYPES)[number];

export type PublicChange = {
  changeId: string;
  type: PublicChangeType;
  sellerHost: string;
  endpointId: string;
  resourceKey: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  detectedOn: string;
  publishedAt: string;
  recordUrl: string;
  changesUrl: string;
};

export type DelistingEventRow = {
  id: string;
  endpointId: string;
  eventType: string;
  detectedOn: string;
  prevValue: unknown;
  newValue: unknown;
  createdAt: Date | string | null;
  resourceKey: string;
  endpointStatus?: string | null;
};

function publicTypeForDbEvent(eventType: string): PublicChangeType | null {
  if (eventType === "delisted" || eventType === "relisted") return "seller.listing_changed";
  if (eventType === "settle_drop") return "seller.settle_drop";
  if (eventType === "verdict_changed") return "seller.verdict_changed";
  if (eventType === "payto_changed") return "endpoint.payto_changed";
  if (eventType === "endpoint_down") return "endpoint.down";
  if (eventType === "endpoint_recovered") return "endpoint.recovered";
  if (eventType === "price_changed") return "endpoint.price_changed";
  if (eventType === "delivery_failed") return "delivery.failed";
  if (eventType === "delivery_refunded") return "delivery.refunded";
  return null;
}

function jsonRecord(v: unknown): Record<string, unknown> {
  if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  return {};
}

export function toPublicChange(row: DelistingEventRow): PublicChange | null {
  const type = publicTypeForDbEvent(row.eventType);
  if (!type) return null;
  const publishedAt =
    row.createdAt instanceof Date
      ? row.createdAt.toISOString()
      : row.createdAt
        ? new Date(row.createdAt).toISOString()
        : new Date(0).toISOString();
  const sellerHost = sellerHostOfResourceKey(row.resourceKey);
  return {
    changeId: row.id,
    type,
    sellerHost,
    endpointId: row.endpointId,
    resourceKey: row.resourceKey,
    before: jsonRecord(row.prevValue),
    after: jsonRecord(row.newValue),
    detectedOn: row.detectedOn,
    publishedAt,
    recordUrl: `${SITE_URL}/observatory/e/${row.endpointId}`,
    changesUrl: `${SITE_URL}/api/v1/observatory/changes?since=${row.id}`,
  };
}

/** Map a DB verdict_changed payload to public words (tests and probe-transition). */
export function verdictWordsFromProbeRows(
  catalogStatus: string | null | undefined,
  verdictsNewestFirst: readonly string[],
): ProbeWord {
  return publicProbeWord(catalogStatus, verdictsNewestFirst);
}