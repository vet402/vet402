export type ForecastShape = "open_meteo_daily" | "data_daily" | "forecast_daily" | "nws_periods" | "fx_rate";
export type ForecastQuery = {
    lat: string;
    lon: string;
    days: string;
    hours: string;
    units: string;
} | {
    latitude: string;
    longitude: string;
} | {
    base: string;
    quote: string;
    date: string;
};
/** Build shop input candidates for a shape. No network. */
export declare function forecastQuery(shape: ForecastShape, station: string, date?: string): ForecastQuery | null;
