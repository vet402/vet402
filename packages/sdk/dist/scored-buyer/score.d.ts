import type { AnswerResult, Forecast, ScoreResult } from "./types.js";
export declare function scoreForecast(f: Forecast, answer: AnswerResult, baselineAnswer: AnswerResult | null): ScoreResult;
