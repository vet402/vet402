import type { Forecast, ProofAnchor, ProofResult } from "./types.js";
export declare function isObject(v: unknown): v is Record<string, unknown>;
export declare function isValidSafeInt(n: unknown, min?: number, max?: number): n is number;
export declare function fahrenheitToDc(f: number): number | null;
export declare function celsiusToDc(c: number): number | null;
export declare function forecastSha256(f: Forecast): string;
export declare function parseForecast(raw: unknown): {
    ok: true;
    forecast: Forecast;
} | {
    ok: false;
    problems: string[];
};
export declare function proofOf(f: Forecast, anchor: ProofAnchor | null): ProofResult;
