import { compareText } from "./compare.js";
import { normalizeFindBuySource } from "../../../packages/sdk/dist/find-buy-job.js";
import { readTempMax } from "../../../packages/sdk/dist/scored-buyer/read-forecast.js";
import { addUtcDays } from "./utc-day.js";
import { isShopUrl, parseForecastSellerRequestId } from "./parse-id.js";
import { FORECAST_BODY_MAX_BYTES, parseJsonBodyCapped, sha256Utf8 } from "./safe-json.js";
import type { PurchaseRow, SkippedPurchase } from "./types.js";

const SHA256_RE = /^[0-9a-f]{64}$/;

export type ParsedPick = {
  seller_request_id: string;
  shop: string;
  station: string;
  local_day: string;
  value_dc: number;
  period_start_ms: number;
  period_end_ms: number;
  receipt_sha256: string;
  attempted_at_ms: number;
  tx_hash: string | null;
};

export function materializePicks(rows: readonly PurchaseRow[]): {
  picks: ParsedPick[];
  skipped: SkippedPurchase[];
} {
  const picks: ParsedPick[] = [];
  const skipped: SkippedPurchase[] = [];

  for (const row of rows) {
    const id = row.seller_request_id;
    const parsedId = parseForecastSellerRequestId(id);
    if (parsedId === null) {
      skipped.push({ seller_request_id: id, reason: "id_invalid" });
      continue;
    }
    const local_day = addUtcDays(parsedId.purchase_utc_day, 2);
    if (local_day === null) {
      skipped.push({ seller_request_id: id, reason: "target_day_invalid" });
      continue;
    }
    if (row.status !== "settled") {
      skipped.push({ seller_request_id: id, reason: "not_settled" });
      continue;
    }
    if (!Number.isInteger(row.attempted_at_ms)) {
      skipped.push({ seller_request_id: id, reason: "attempted_at_invalid" });
      continue;
    }
    if (!isShopUrl(parsedId.shop_short, row.resource_url)) {
      skipped.push({ seller_request_id: id, reason: "shop_mismatch" });
      continue;
    }
    if (typeof row.full_body !== "string") {
      skipped.push({ seller_request_id: id, reason: `body_not_kept:${row.full_body_reason ?? "unknown"}` });
      continue;
    }
    if (typeof row.response_sha256 !== "string" || !SHA256_RE.test(row.response_sha256)) {
      skipped.push({ seller_request_id: id, reason: "response_sha256_missing" });
      continue;
    }
    const bodyHash = sha256Utf8(row.full_body);
    if (bodyHash !== row.response_sha256) {
      skipped.push({ seller_request_id: id, reason: "body_sha256_mismatch" });
      continue;
    }
    const bodyParsed = parseJsonBodyCapped(row.full_body, FORECAST_BODY_MAX_BYTES);
    if (!bodyParsed.ok) {
      skipped.push({ seller_request_id: id, reason: bodyParsed.reason });
      continue;
    }
    let shop: string;
    try {
      const url = new URL(normalizeFindBuySource({ url: row.resource_url }).value);
      // The query names the city, so with it one shop would count as another shop in every city.
      shop = `${url.origin}${url.pathname}`;
    } catch {
      skipped.push({ seller_request_id: id, reason: "resource_url_invalid" });
      continue;
    }
    const read = readTempMax({ body: bodyParsed.value, station: parsedId.station, date: local_day });
    if (!read.ok) {
      skipped.push({ seller_request_id: id, reason: `read_temp_max:${read.problem}` });
      continue;
    }
    picks.push({
      seller_request_id: id,
      shop,
      station: parsedId.station,
      local_day,
      value_dc: read.value_dc,
      period_start_ms: read.period_start_ms,
      period_end_ms: read.period_end_ms,
      receipt_sha256: row.response_sha256,
      attempted_at_ms: row.attempted_at_ms,
      tx_hash: row.tx_hash,
    });
  }

  picks.sort((a, b) => {
    const c = compareText(a.station, b.station);
    if (c !== 0) return c;
    const d = compareText(a.local_day, b.local_day);
    if (d !== 0) return d;
    return compareText(a.shop, b.shop);
  });
  return { picks, skipped };
}