import type { KindName } from "./kind.js";
export type TempMaxQuestion = {
    kind: "temp_max";
    station: string;
    start_ms: number;
    end_ms: number;
};
/** `station` holds the subject of any kind: a weather station, or a currency pair. */
export type Question = Omit<TempMaxQuestion, "kind"> & {
    kind: KindName;
};
export type ForecastPick = {
    shop: string;
    value_dc: number;
    period_start_ms: number;
    period_end_ms: number;
    receipt_sha256: string;
};
export type Forecast = {
    v: 1;
    role: string;
    question: Question;
    picks: ForecastPick[];
    rule: "abs-error-1";
    answer_source: string;
    made_at_ms: number;
};
export type ProofAnchor = {
    sha256: string;
    anchored_at_ms: number;
};
export type ProofResult = {
    ok: true;
    kind: "local_only";
} | {
    ok: true;
    kind: "before_start";
} | {
    ok: true;
    kind: "after_start";
} | {
    ok: false;
};
export type ObservationRow = {
    t_ms: number;
    value_dc: number;
};
export type AnswerResult = {
    status: "pending";
} | {
    status: "incomplete";
} | {
    status: "unscored";
    reason: "too_late" | "conflict" | "gap";
} | {
    status: "scored";
    value_dc: number;
    rows_sha256: string;
    rows_count: number;
    fetched_at_ms: number;
};
export type ScoreResult = {
    picks: {
        shop: string;
        error_dc: number | null;
    }[];
    baseline_error_dc: number | null;
};
export type PairedDay = {
    day: number;
    diff: number;
};
export type PairedInput = {
    forecast: Forecast;
    proof: ProofResult;
    answer: AnswerResult;
};
export type ShareEntry = {
    shop: string;
    pct: number;
};
export type DayDiff = {
    day: number;
    diff: number;
};
/** One entry per shop, in tenths of a degree. Null means that shop has no score for the day. */
export type ManyDay = {
    day: number;
    errors: Readonly<Record<string, number | null>>;
};
export type NextSharesResult = {
    ok: true;
    shares: ShareEntry[];
    reason: "moved" | "no_clear_difference" | "share_floor" | "too_soon" | "not_enough_days" | "too_many_shops";
    reviewed: boolean;
} | {
    ok: false;
    problems: string[];
};
