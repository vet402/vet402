import type { ForecastShape } from "./query.js";
export type ReadTempMaxOk = {
    ok: true;
    value_dc: number;
    period_start_ms: number;
    period_end_ms: number;
    shape: ForecastShape;
};
export type ReadTempMaxFail = {
    ok: false;
    problem: string;
};
export type ReadTempMaxResult = ReadTempMaxOk | ReadTempMaxFail;
export declare function readTempMax(input: {
    body: unknown;
    station: string;
    date: string;
}): ReadTempMaxResult;
