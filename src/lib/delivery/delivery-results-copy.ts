// ============================================================
// /delivery/results の固定文（2026-12-31）。
// ============================================================

export const DELIVERY_RESULTS_PATH = "/delivery/results";
export const DELIVERY_RESULTS_API_PATH = "/api/v1/delivery/results.json";

export const DELIVERY_RESULTS_TITLE = "x402 delivery results by seller host";

export const DELIVERY_RESULTS_DESCRIPTION =
  "How often vet402 received content back after paying x402 seller hosts, in a fixed 30-day window that advances each Monday UTC.";

/** 頁の 1 行目（読み手の得）。 */
export const DELIVERY_RESULTS_LEAD =
  "See which x402 seller hosts returned content when vet402 paid them, in a fixed 30-day window that updates each Monday UTC.";

export const DELIVERY_RESULTS_BELOW_THRESHOLD_NOTE =
  "Hosts with fewer than 20 paid purchase attempts in the window are not listed in the table.";

export const DELIVERY_RESULTS_NOT_NAMED_REASON =
  "vet402 is checking whether its own request caused the low rate.";

export const DELIVERY_RESULTS_CHECK_LINK = "/api/v1/check?url=";

export const DELIVERY_RESULTS_UNREAD =
  "vet402 could not read its purchase records for this page. Try again later.";