const ID_RE = /^forecast-(\d{4}-\d{2}-\d{2})-(aidata|richteg|aex)-(K[A-Z]{3})$/;

const SHOP_HOSTS = {
  aidata: "ai-data-marketplace-1042299154756.us-central1.run.app",
  richteg: "richteg.com",
  aex: "store.agentexchange.work",
} as const;

/** The id names the shop. A row whose URL is on another host is not that shop's forecast. */
export function isShopUrl(shop_short: ParsedForecastId["shop_short"], resource_url: unknown): boolean {
  try {
    return new URL(String(resource_url)).origin === `https://${SHOP_HOSTS[shop_short]}`;
  } catch {
    return false;
  }
}

export type ParsedForecastId = {
  purchase_utc_day: string;
  shop_short: "aidata" | "richteg" | "aex";
  station: string;
};

export function parseForecastSellerRequestId(id: string): ParsedForecastId | null {
  const m = ID_RE.exec(id);
  if (!m) return null;
  return {
    purchase_utc_day: m[1]!,
    shop_short: m[2]! as ParsedForecastId["shop_short"],
    station: m[3]!,
  };
}