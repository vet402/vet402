import type { ObservationRow } from "./types.js";
/**
 * Parse NWS observation pages for one station. A row whose temperature is null, or whose
 * temperature.qualityControl is outside C, S, V, G and T, is dropped. Another station, another unit or a
 * malformed field in any row fails the whole parse.
 */
export declare function nwsObservations(pages: readonly unknown[], station: string): {
    ok: true;
    rows: ObservationRow[];
} | {
    ok: false;
};
