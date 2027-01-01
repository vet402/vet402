const ID_RE = /^forecast-(\d{4}-\d{2}-\d{2})-(aidata|richteg|aex)-(K[A-Z]{3})$/;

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