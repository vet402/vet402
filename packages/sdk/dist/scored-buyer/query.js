import { stationPlace } from "./places.js";
/** Build shop input candidates for a shape. No network. */
export function forecastQuery(shape, station, date = "") {
    if (shape === "fx_rate") {
        const quote = /^EUR-(USD|JPY|GBP)$/.exec(station)?.[1];
        return quote === undefined || date === "" ? null : { base: "EUR", quote, date };
    }
    const place = stationPlace(station);
    if (!place)
        return null;
    switch (shape) {
        case "open_meteo_daily":
            return null;
        case "data_daily":
            return {
                lat: String(place.latitude),
                lon: String(place.longitude),
                days: "3",
                hours: "0",
                units: "metric",
            };
        case "forecast_daily":
        case "nws_periods":
            return {
                latitude: String(place.latitude),
                longitude: String(place.longitude),
            };
        default:
            return null;
    }
}
