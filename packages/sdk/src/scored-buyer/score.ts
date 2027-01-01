import { isObject, isValidSafeInt } from "./forecast.js";
import type { AnswerResult, Forecast, ScoreResult } from "./types.js";

function absDiff(a: number, b: number): number {
  const d = a - b;
  return d < 0 ? -d : d;
}

export function scoreForecast(
  f: Forecast,
  answer: AnswerResult,
  baselineAnswer: AnswerResult | null,
): ScoreResult {
  const answered = answer?.status === "scored" && isValidSafeInt(answer.value_dc);
  const picks = (Array.isArray(f?.picks) ? f.picks : [])
    .filter((p) => isObject(p as unknown))
    .map((p) => ({ shop: p.shop, error_dc: answered && isValidSafeInt(p.value_dc) ? absDiff(p.value_dc, answer.value_dc) : null }));
  if (!answered) return { picks, baseline_error_dc: null };

  // Persistence: the observed maximum of the same local window one day earlier, used as if it were a forecast.
  const baseline_error_dc = baselineAnswer?.status === "scored" && isValidSafeInt(baselineAnswer.value_dc) ? absDiff(baselineAnswer.value_dc, answer.value_dc) : null;

  return { picks, baseline_error_dc };
}
