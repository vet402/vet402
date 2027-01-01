import { isValidSafeInt } from "./forecast.js";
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
  const nullPicks = f.picks.map((p) => ({ shop: p.shop, error_dc: null as number | null }));

  if (answer?.status !== "scored" || !isValidSafeInt(answer.value_dc)) {
    return { picks: nullPicks, baseline_error_dc: null };
  }

  const picks = f.picks.map((p) => ({
    shop: p.shop,
    error_dc: absDiff(p.value_dc, answer.value_dc),
  }));

  // Persistence: the observed maximum of the same local window one day earlier, used as if it were a forecast.
  const baseline_error_dc = baselineAnswer?.status === "scored" && isValidSafeInt(baselineAnswer.value_dc) ? absDiff(baselineAnswer.value_dc, answer.value_dc) : null;

  return { picks, baseline_error_dc };
}
