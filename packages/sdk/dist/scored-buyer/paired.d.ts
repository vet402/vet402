import type { PairedDay, PairedInput } from "./types.js";
export declare function pairedDays(input: {
    shops: readonly [string, string];
    stations: readonly string[];
    forecasts: readonly PairedInput[];
}): {
    ok: true;
    shops: readonly [string, string];
    days: PairedDay[];
} | {
    ok: false;
    problems: string[];
};
