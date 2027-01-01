import { forecastSha256, isObject, parseForecast } from "./forecast.js";
import { scoreForecast } from "./score.js";
import type { AnswerResult, Forecast, PairedDay, PairedInput, ProofResult } from "./types.js";

const MS_PER_DAY = 86_400_000;

function utcDay(start_ms: number): number {
  return Math.floor(start_ms / MS_PER_DAY);
}

function questionKey(f: Forecast): string {
  return `${f.question.station}\t${f.question.start_ms}\t${f.question.end_ms}`;
}

function isBeforeStart(proof: ProofResult): boolean {
  return proof.ok === true && proof.kind === "before_start";
}

function pickError(f: Forecast, answer: AnswerResult, shop: string): number | null {
  const scored = scoreForecast(f, answer, null);
  const row = scored.picks.find((p) => p.shop === shop);
  return row?.error_dc ?? null;
}

type Candidate = {
  forecast: Forecast;
  answer: AnswerResult;
  made_at_ms: number;
  sha: string;
};

function selectOne(candidates: Candidate[]): Candidate | null {
  if (candidates.length === 0) return null;
  let best = candidates[0]!;
  for (let i = 1; i < candidates.length; i += 1) {
    const c = candidates[i]!;
    if (c.made_at_ms < best.made_at_ms) best = c;
    else if (c.made_at_ms === best.made_at_ms && c.sha < best.sha) best = c;
  }
  return best;
}

export function pairedDays(input: {
  shops: readonly [string, string];
  stations: readonly string[];
  forecasts: readonly PairedInput[];
}): { ok: true; shops: readonly [string, string]; days: PairedDay[] } | { ok: false; problems: string[] } {
  if (!isObject(input) || !Array.isArray(input.shops) || input.shops.length !== 2 || !Array.isArray(input.stations) || !Array.isArray(input.forecasts)) {
    return { ok: false, problems: ["input_invalid"] };
  }
  const [shopA, shopB] = input.shops;
  const problems: string[] = [];
  const push = (code: string): void => {
    if (!problems.includes(code)) problems.push(code);
  };

  const byQuestion = new Map<string, Candidate[]>();
  const byStationDay = new Map<string, string>();
  if (shopA === shopB) push("shops_not_distinct");
  if (input.stations.length === 0 || new Set(input.stations).size !== input.stations.length) push("stations_invalid");

  for (const item of input.forecasts) {
    if (!isObject(item as unknown) || !isObject(item.proof as unknown)) {
      push("forecast_invalid");
      continue;
    }
    if (!isBeforeStart(item.proof)) continue;
    const parsed = parseForecast(item.forecast);
    if (!parsed.ok) {
      push("forecast_invalid");
      continue;
    }
    const f = parsed.forecast;
    if (!input.stations.includes(f.question.station)) continue;

    const day = utcDay(f.question.start_ms);
    const sdKey = `${f.question.station}\t${day}`;
    const prev = byStationDay.get(sdKey);
    const qk = questionKey(f);
    if (prev === undefined) byStationDay.set(sdKey, qk);
    else if (prev !== qk) push("duplicate_station_day");

    const list = byQuestion.get(qk) ?? [];
    list.push({
      forecast: f,
      answer: item.answer,
      made_at_ms: f.made_at_ms,
      sha: forecastSha256(f),
    });
    byQuestion.set(qk, list);
  }

  if (problems.length > 0) return { ok: false, problems };

  const selectedByQuestion = new Map<string, Candidate>();
  for (const [qk, list] of byQuestion) {
    const one = selectOne(list);
    if (one !== null) selectedByQuestion.set(qk, one);
  }

  const daysSet = new Set<number>();
  for (const c of selectedByQuestion.values()) {
    daysSet.add(utcDay(c.forecast.question.start_ms));
  }

  const days = [...daysSet].sort((a, b) => a - b);
  const out: PairedDay[] = [];

  for (const day of days) {
    let sum = 0;
    let allStations = true;
    for (const station of input.stations) {
      let found: Candidate | null = null;
      for (const c of selectedByQuestion.values()) {
        const f = c.forecast;
        if (f.question.station !== station) continue;
        if (utcDay(f.question.start_ms) !== day) continue;
        found = c;
      }
      if (found === null) {
        allStations = false;
        break;
      }

      const errA = pickError(found.forecast, found.answer, shopA);
      const errB = pickError(found.forecast, found.answer, shopB);
      if (errA === null || errB === null) {
        allStations = false;
        break;
      }
      sum += errA - errB;
    }
    if (!allStations) continue;
    out.push({ day, diff: sum });
  }

  return { ok: true, shops: [shopA, shopB], days: out };
}
