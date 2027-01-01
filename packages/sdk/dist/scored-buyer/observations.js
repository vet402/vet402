import { celsiusToDc, isObject, isValidSafeInt } from "./forecast.js";
const ALLOWED_QC = new Set(["C", "S", "V", "G", "T"]);
const DEG_C = "wmoUnit:degC";
function stationSuffix(stationUrl, expected) {
    if (typeof stationUrl !== "string")
        return false;
    const parts = stationUrl.split("/");
    const tail = parts[parts.length - 1] ?? "";
    return tail === expected;
}
function parseTimestampMs(ts) {
    if (typeof ts !== "string" || !/T.*(Z|[+-]\d{2}:\d{2})$/.test(ts))
        return null;
    const ms = Date.parse(ts);
    if (!Number.isFinite(ms))
        return null;
    return ms;
}
function pageFeatures(page) {
    if (!isObject(page))
        return null;
    if (!Array.isArray(page.features))
        return null;
    return page.features;
}
/**
 * Parse NWS observation pages for one station. A row whose temperature is null, or whose
 * temperature.qualityControl is outside C, S, V, G and T, is dropped. Another station, another unit or a
 * malformed field in any row fails the whole parse.
 */
export function nwsObservations(pages, station) {
    if (!Array.isArray(pages))
        return { ok: false };
    const rawRows = [];
    for (const page of pages) {
        const features = pageFeatures(page);
        if (features === null)
            return { ok: false };
        for (const feature of features) {
            if (!isObject(feature))
                return { ok: false };
            const props = feature.properties;
            if (!isObject(props))
                return { ok: false };
            if (typeof props.station !== "string" || !stationSuffix(props.station, station))
                return { ok: false };
            const t_ms = parseTimestampMs(props.timestamp);
            if (t_ms === null)
                return { ok: false };
            const temp = props.temperature;
            if (!isObject(temp))
                return { ok: false };
            if (temp.unitCode !== DEG_C)
                return { ok: false };
            if (temp.value === null)
                continue;
            if (typeof temp.value !== "number" || !Number.isFinite(temp.value))
                return { ok: false };
            if (typeof temp.qualityControl !== "string" || !ALLOWED_QC.has(temp.qualityControl))
                continue;
            const value_dc = celsiusToDc(temp.value);
            // No such air temperature has been measured on Earth, so the report is not usable.
            if (!isValidSafeInt(value_dc, -900, 600))
                continue;
            rawRows.push({ t_ms, value_dc });
        }
    }
    rawRows.sort((a, b) => a.t_ms - b.t_ms || a.value_dc - b.value_dc);
    const out = [];
    for (const row of rawRows) {
        const last = out[out.length - 1];
        if (last !== undefined && last.t_ms === row.t_ms) {
            if (last.value_dc !== row.value_dc) {
                out.push(row);
            }
            continue;
        }
        out.push(row);
    }
    return { ok: true, rows: out };
}
