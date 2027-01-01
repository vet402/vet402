import { localDayWindow } from "./local-day.js";
import { celsiusToDc, fahrenheitToDc, isObject } from "./forecast.js";
import { stationPlace } from "./places.js";
import type { ForecastShape } from "./query.js";

const MS_PER_HOUR = 3_600_000;
const MAX_DAILY_LEN = 20;
const MAX_PERIODS_LEN = 40;
const PLACE_TOLERANCE_DEG = 0.3;
const MIN_VALUE_DC = -900;
const MAX_VALUE_DC = 600;
const MIN_WINDOW_HOURS = 6;
const MAX_WINDOW_HOURS = 25;

const OFFSET_ISO_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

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

function fail(problem: string): ReadTempMaxFail {
  return { ok: false, problem };
}

function readCoord(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function lonDeltaDegrees(a: number, b: number): number {
  const d = Math.abs(a - b);
  return d > 180 ? 360 - d : d;
}

function placeMatches(
  lat: number | null,
  lon: number | null,
  place: { latitude: number; longitude: number },
): "ok" | "place_missing" | "place_mismatch" {
  if (lat === null || lon === null) return "place_missing";
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return "place_mismatch";
  if (Math.abs(lat - place.latitude) > PLACE_TOLERANCE_DEG) return "place_mismatch";
  if (lonDeltaDegrees(lon, place.longitude) > PLACE_TOLERANCE_DEG) return "place_mismatch";
  return "ok";
}

function tempToDc(raw: unknown, unit: string): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  // "-0.0" is a reading shops do send. It is zero.
  const value = raw === 0 ? 0 : raw;
  if (unit === "°C" || unit === "C") return celsiusToDc(value);
  if (unit === "°F" || unit === "F") {
    if (Number.isInteger(value)) return fahrenheitToDc(value);
    const dc = Math.round(((value - 32) * 50) / 9);
    return Object.is(dc, -0) ? 0 : dc;
  }
  return null;
}

function inValueRange(value_dc: number): boolean {
  return value_dc >= MIN_VALUE_DC && value_dc <= MAX_VALUE_DC;
}

function windowHoursOk(start_ms: number, end_ms: number): boolean {
  if (start_ms % MS_PER_HOUR !== 0 || end_ms % MS_PER_HOUR !== 0) return false;
  const span = end_ms - start_ms;
  if (span <= 0 || span % MS_PER_HOUR !== 0) return false;
  const hours = span / MS_PER_HOUR;
  return hours >= MIN_WINDOW_HOURS && hours <= MAX_WINDOW_HOURS;
}

function parseOffsetIso(s: string): number | null {
  if (!OFFSET_ISO_RE.test(s)) return null;
  const ms = Date.parse(s);
  // Date.parse turns 30 February into 2 March, so the calendar day is read on its own.
  const day = Date.parse(`${s.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(ms) || !Number.isFinite(day)) return null;
  return new Date(day).toISOString().slice(0, 10) === s.slice(0, 10) ? ms : null;
}

function hasLatLon(obj: Record<string, unknown>): boolean {
  return "latitude" in obj && "longitude" in obj;
}

function matchesOpenMeteo(body: Record<string, unknown>): boolean {
  if (!isObject(body.location)) return false;
  const loc = body.location;
  if (typeof loc.timezone !== "string") return false;
  if (!hasLatLon(loc)) return false;
  if (!isObject(body.daily)) return false;
  if (!Array.isArray(body.daily.time) || !Array.isArray(body.daily.temperature_2m_max)) return false;
  if (!isObject(body.daily_units) || typeof body.daily_units.temperature_2m_max !== "string") return false;
  return true;
}

function matchesDataDaily(body: Record<string, unknown>): boolean {
  if (!isObject(body.data)) return false;
  const data = body.data;
  if (!isObject(data.place)) return false;
  const place = data.place;
  if (typeof place.timezone !== "string") return false;
  if (!hasLatLon(place)) return false;
  if (!isObject(data.units) || typeof data.units.temperature !== "string") return false;
  if (!Array.isArray(data.daily)) return false;
  return true;
}

function matchesForecastDaily(body: Record<string, unknown>): boolean {
  if (!isObject(body.coordinates)) return false;
  if (!hasLatLon(body.coordinates)) return false;
  if (!isObject(body.forecast)) return false;
  if (typeof body.forecast.timezone !== "string") return false;
  if (!isObject(body.forecast.daily)) return false;
  const daily = body.forecast.daily;
  if (!Array.isArray(daily.time) || !Array.isArray(daily.temperature_2m_max)) return false;
  return true;
}

function matchesNws(body: Record<string, unknown>): boolean {
  if (!isObject(body.coordinates)) return false;
  if (!hasLatLon(body.coordinates)) return false;
  return Array.isArray(body.periods);
}

function detectShapes(body: Record<string, unknown>): ForecastShape[] {
  const hits: ForecastShape[] = [];
  if (matchesOpenMeteo(body)) hits.push("open_meteo_daily");
  if (matchesDataDaily(body)) hits.push("data_daily");
  if (matchesForecastDaily(body)) hits.push("forecast_daily");
  if (matchesNws(body)) hits.push("nws_periods");
  return hits;
}

function findDateIndex(times: unknown[], date: string): number | null {
  let found = -1;
  for (let i = 0; i < times.length; i += 1) {
    if (times[i] === date) {
      if (found >= 0) return -2;
      found = i;
    }
  }
  if (found < 0) return null;
  return found;
}

function readDailyIndex(
  times: unknown[],
  values: unknown[],
  unit: string,
  date: string,
): ReadTempMaxResult | { index: number; value_dc: number } {
  if (times.length > MAX_DAILY_LEN || values.length > MAX_DAILY_LEN) {
    return fail("shape_inconsistent");
  }
  if (times.length !== values.length) return fail("shape_inconsistent");
  const idx = findDateIndex(times, date);
  if (idx === null) return fail("date_missing");
  if (idx === -2) return fail("date_duplicate");
  const raw = values[idx];
  const value_dc = tempToDc(raw, unit);
  if (value_dc === null) return fail("value_missing");
  if (!inValueRange(value_dc)) return fail("value_out_of_range");
  return { index: idx, value_dc };
}

function readOpenMeteo(
  body: Record<string, unknown>,
  station: string,
  date: string,
): ReadTempMaxResult {
  const place = stationPlace(station);
  if (!place) return fail("place_mismatch");
  const loc = body.location as Record<string, unknown>;
  const pm = placeMatches(readCoord(loc.latitude), readCoord(loc.longitude), place);
  if (pm !== "ok") return fail(pm);
  if (loc.timezone !== place.timeZone) return fail("timezone_mismatch");
  const unit = (body.daily_units as Record<string, unknown>).temperature_2m_max as string;
  const daily = body.daily as Record<string, unknown>;
  const slot = readDailyIndex(daily.time as unknown[], daily.temperature_2m_max as unknown[], unit, date);
  if ("ok" in slot && slot.ok === false) return slot;
  const { value_dc } = slot as { index: number; value_dc: number };
  const win = localDayWindow(date, place.timeZone);
  if (!win) return fail("period_unreadable");
  if (!windowHoursOk(win.start_ms, win.end_ms)) return fail("period_unreadable");
  return {
    ok: true,
    value_dc,
    period_start_ms: win.start_ms,
    period_end_ms: win.end_ms,
    shape: "open_meteo_daily",
  };
}

function readDataDaily(
  body: Record<string, unknown>,
  station: string,
  date: string,
): ReadTempMaxResult {
  const place = stationPlace(station);
  if (!place) return fail("place_mismatch");
  const data = body.data as Record<string, unknown>;
  const pl = data.place as Record<string, unknown>;
  const pm = placeMatches(readCoord(pl.latitude), readCoord(pl.longitude), place);
  if (pm !== "ok") return fail(pm);
  if (pl.timezone !== place.timeZone) return fail("timezone_mismatch");
  const unit = (data.units as Record<string, unknown>).temperature as string;
  const daily = data.daily as unknown[];
  if (daily.length > MAX_DAILY_LEN) return fail("shape_inconsistent");
  const dates: unknown[] = [];
  const values: unknown[] = [];
  for (const row of daily) {
    if (!isObject(row)) return fail("shape_inconsistent");
    dates.push(row.date);
    values.push(row.temperature_max);
  }
  const slot = readDailyIndex(dates, values, unit, date);
  if ("ok" in slot && slot.ok === false) return slot;
  const { value_dc } = slot as { index: number; value_dc: number };
  const win = localDayWindow(date, place.timeZone);
  if (!win) return fail("period_unreadable");
  if (!windowHoursOk(win.start_ms, win.end_ms)) return fail("period_unreadable");
  return {
    ok: true,
    value_dc,
    period_start_ms: win.start_ms,
    period_end_ms: win.end_ms,
    shape: "data_daily",
  };
}

function readForecastDaily(
  body: Record<string, unknown>,
  station: string,
  date: string,
): ReadTempMaxResult {
  const place = stationPlace(station);
  if (!place) return fail("place_mismatch");
  const coords = body.coordinates as Record<string, unknown>;
  const pm = placeMatches(readCoord(coords.latitude), readCoord(coords.longitude), place);
  if (pm !== "ok") return fail(pm);
  const fc = body.forecast as Record<string, unknown>;
  if (fc.timezone !== place.timeZone) return fail("timezone_mismatch");
  let unit: string | null = null;
  if (isObject(fc.daily_units) && typeof fc.daily_units.temperature_2m_max === "string") {
    unit = fc.daily_units.temperature_2m_max;
  }
  if (unit === null) return fail("unit_missing");
  const daily = fc.daily as Record<string, unknown>;
  const slot = readDailyIndex(daily.time as unknown[], daily.temperature_2m_max as unknown[], unit, date);
  if ("ok" in slot && slot.ok === false) return slot;
  const { value_dc } = slot as { index: number; value_dc: number };
  const win = localDayWindow(date, place.timeZone);
  if (!win) return fail("period_unreadable");
  if (!windowHoursOk(win.start_ms, win.end_ms)) return fail("period_unreadable");
  return {
    ok: true,
    value_dc,
    period_start_ms: win.start_ms,
    period_end_ms: win.end_ms,
    shape: "forecast_daily",
  };
}

function readNws(
  body: Record<string, unknown>,
  station: string,
  date: string,
): ReadTempMaxResult {
  const place = stationPlace(station);
  if (!place) return fail("place_mismatch");
  const coords = body.coordinates as Record<string, unknown>;
  const pm = placeMatches(readCoord(coords.latitude), readCoord(coords.longitude), place);
  if (pm !== "ok") return fail(pm);
  const periods = body.periods as unknown[];
  if (periods.length > MAX_PERIODS_LEN) return fail("shape_inconsistent");

  const dayWin = localDayWindow(date, place.timeZone);
  if (!dayWin) return fail("period_unreadable");

  let chosen: {
    start_ms: number;
    end_ms: number;
    value_dc: number;
  } | null = null;

  for (const raw of periods) {
    if (!isObject(raw)) return fail("shape_inconsistent");
    if (raw.isDaytime !== true) continue;
    if (typeof raw.startTime !== "string" || typeof raw.endTime !== "string") {
      return fail("period_unreadable");
    }
    const start_ms = parseOffsetIso(raw.startTime);
    const end_ms = parseOffsetIso(raw.endTime);
    if (start_ms === null || end_ms === null) return fail("period_unreadable");
    if (!windowHoursOk(start_ms, end_ms)) continue;
    if (start_ms < dayWin.start_ms || start_ms >= dayWin.end_ms) continue;
    const unit = raw.temperatureUnit;
    if (typeof unit !== "string") return fail("unit_missing");
    const value_dc = tempToDc(raw.temperature, unit);
    if (value_dc === null) return fail("value_missing");
    if (!inValueRange(value_dc)) return fail("value_out_of_range");
    if (chosen !== null) return fail("date_duplicate");
    chosen = { start_ms, end_ms, value_dc };
  }

  if (chosen === null) return fail("date_missing");
  return {
    ok: true,
    value_dc: chosen.value_dc,
    period_start_ms: chosen.start_ms,
    period_end_ms: chosen.end_ms,
    shape: "nws_periods",
  };
}

export function readTempMax(input: {
  body: unknown;
  station: string;
  date: string;
}): ReadTempMaxResult {
  try {
    if (!isObject(input.body)) return fail("unsupported_shape");
    const shapes = detectShapes(input.body);
    if (shapes.length === 0) return fail("unsupported_shape");
    if (shapes.length > 1) return fail("ambiguous_shape");
    const shape = shapes[0]!;
    switch (shape) {
      case "open_meteo_daily":
        return readOpenMeteo(input.body, input.station, input.date);
      case "data_daily":
        return readDataDaily(input.body, input.station, input.date);
      case "forecast_daily":
        return readForecastDaily(input.body, input.station, input.date);
      case "nws_periods":
        return readNws(input.body, input.station, input.date);
      default:
        return fail("unsupported_shape");
    }
  } catch {
    return fail("unsupported_shape");
  }
}
