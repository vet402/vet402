import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { localDayWindow } from "../dist/scored-buyer/local-day.js";
import { forecastQuery } from "../dist/scored-buyer/query.js";
import { readTempMax } from "../dist/scored-buyer/read-forecast.js";
import { STATION_PLACES } from "../dist/scored-buyer/places.js";
import { parseForecast } from "../dist/scored-buyer/forecast.js";

const H = 3_600_000;
const DATE = "2027-01-15";
const STATION = "KORD";
const PLACE = STATION_PLACES[STATION];
const SHOP = "https://forecast.example/svc";
const RECEIPT = "c".repeat(64);

function openMeteoBody(over = {}) {
  return {
    location: {
      latitude: PLACE.latitude,
      longitude: PLACE.longitude,
      timezone: PLACE.timeZone,
    },
    daily: {
      time: [DATE],
      temperature_2m_max: [35],
    },
    daily_units: {
      temperature_2m_max: "°F",
    },
    ...over,
  };
}

function dataDailyBody(over = {}) {
  return {
    data: {
      place: {
        latitude: PLACE.latitude,
        longitude: PLACE.longitude,
        timezone: PLACE.timeZone,
      },
      units: { temperature: "°C" },
      daily: [{ date: DATE, temperature_max: 4.2 }],
    },
    ...over,
  };
}

function forecastDailyBody(over = {}) {
  return {
    coordinates: {
      latitude: String(PLACE.latitude),
      longitude: String(PLACE.longitude),
    },
    forecast: {
      timezone: PLACE.timeZone,
      daily: {
        time: [DATE],
        temperature_2m_max: [6.2],
      },
      daily_units: {
        temperature_2m_max: "°C",
      },
    },
    ...over,
  };
}

function nwsBody(over = {}) {
  const win = localDayWindow(DATE, PLACE.timeZone);
  assert.ok(win);
  const start_ms = win.start_ms + 7 * H;
  const end_ms = start_ms + 12 * H;
  const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
  return {
    coordinates: {
      latitude: PLACE.latitude,
      longitude: PLACE.longitude,
    },
    periods: [
      {
        startTime: iso(start_ms).replace("Z", "+00:00"),
        endTime: iso(end_ms).replace("Z", "+00:00"),
        isDaytime: true,
        temperature: 36,
        temperatureUnit: "F",
      },
    ],
    ...over,
  };
}

test("T1 open_meteo_daily reads temp max", () => {
  const r = readTempMax({ body: openMeteoBody(), station: STATION, date: DATE });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.shape, "open_meteo_daily");
});

test("T1 data_daily reads temp max", () => {
  const r = readTempMax({ body: dataDailyBody(), station: STATION, date: DATE });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.shape, "data_daily");
});

test("T1 forecast_daily reads temp max", () => {
  const r = readTempMax({ body: forecastDailyBody(), station: STATION, date: DATE });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.shape, "forecast_daily");
});

test("T1 nws_periods reads temp max", () => {
  const r = readTempMax({ body: nwsBody(), station: STATION, date: DATE });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.shape, "nws_periods");
});

test("T2 nws nighttime-only period is date_missing", () => {
  const base = nwsBody();
  const p = { ...base.periods[0], isDaytime: false };
  const r = readTempMax({ body: { ...base, periods: [p] }, station: STATION, date: DATE });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "date_missing");
});

test("T2 problem ambiguous_shape", () => {
  const r = readTempMax({
    body: { ...nwsBody(), ...openMeteoBody() },
    station: STATION,
    date: DATE,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "ambiguous_shape");
});

test("T2 problem unsupported_shape", () => {
  const r = readTempMax({ body: { hello: 1 }, station: STATION, date: DATE });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "unsupported_shape");
});

test("T2 problem place_mismatch", () => {
  const r = readTempMax({
    body: openMeteoBody({
      location: { latitude: PLACE.latitude, longitude: PLACE.longitude + 5, timezone: PLACE.timeZone },
    }),
    station: STATION,
    date: DATE,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "place_mismatch");
});

test("T2 problem place_missing", () => {
  const r = readTempMax({
    body: forecastDailyBody({ coordinates: { latitude: PLACE.latitude, longitude: undefined } }),
    station: STATION,
    date: DATE,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "place_missing");
});

test("T2 problem timezone_mismatch", () => {
  const r = readTempMax({
    body: openMeteoBody({ location: { ...openMeteoBody().location, timezone: "America/Denver" } }),
    station: STATION,
    date: DATE,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "timezone_mismatch");
});

test("T2 problem date_missing", () => {
  const r = readTempMax({
    body: openMeteoBody({ daily: { time: ["2027-01-14"], temperature_2m_max: [30] } }),
    station: STATION,
    date: DATE,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "date_missing");
});

test("T2 problem date_duplicate", () => {
  const r = readTempMax({
    body: openMeteoBody({
      daily: { time: [DATE, DATE], temperature_2m_max: [30, 31] },
    }),
    station: STATION,
    date: DATE,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "date_duplicate");
});

test("T2 problem period_unreadable", () => {
  const r2 = readTempMax({
    body: nwsBody({
      periods: [{ startTime: "2027-01-15T07:00:00", endTime: "2027-01-15T19:00:00-06:00", isDaytime: true, temperature: 40, temperatureUnit: "F" }],
    }),
    station: STATION,
    date: DATE,
  });
  assert.equal(r2.ok, false);
  if (!r2.ok) assert.equal(r2.problem, "period_unreadable");
});

test("T2 problem unit_missing", () => {
  const b = forecastDailyBody();
  delete b.forecast.daily_units;
  const r = readTempMax({ body: b, station: STATION, date: DATE });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "unit_missing");
});

test("T2 problem value_missing", () => {
  const r = readTempMax({
    body: openMeteoBody({ daily: { time: [DATE], temperature_2m_max: [null] } }),
    station: STATION,
    date: DATE,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "value_missing");
});

test("T2 problem value_out_of_range", () => {
  const r = readTempMax({
    body: openMeteoBody({ daily: { time: [DATE], temperature_2m_max: [200] } }),
    station: STATION,
    date: DATE,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "value_out_of_range");
});

test("T2 problem shape_inconsistent", () => {
  const r = readTempMax({
    body: openMeteoBody({ daily: { time: [DATE, "2027-01-16"], temperature_2m_max: [30] } }),
    station: STATION,
    date: DATE,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "shape_inconsistent");
});

test("T3 localDayWindow spring forward 23h America/Denver 2027-03-14", () => {
  const w = localDayWindow("2027-03-14", "America/Denver");
  assert.ok(w);
  assert.equal((w.end_ms - w.start_ms) / H, 23);
});

test("T3 localDayWindow fall back 25h America/Denver 2027-11-07", () => {
  const w = localDayWindow("2027-11-07", "America/Denver");
  assert.ok(w);
  assert.equal((w.end_ms - w.start_ms) / H, 25);
});

test("T3 localDayWindow normal day", () => {
  const w = localDayWindow(DATE, PLACE.timeZone);
  assert.ok(w);
  assert.equal((w.end_ms - w.start_ms) / H, 24);
});

test("T3 localDayWindow invalid 2027-02-30", () => {
  assert.equal(localDayWindow("2027-02-30", PLACE.timeZone), null);
});

test("T4 fahrenheit decimal negative celsius negative no minus zero dc", () => {
  const r = readTempMax({
    body: openMeteoBody({ daily: { time: [DATE], temperature_2m_max: [32.5] } }),
    station: STATION,
    date: DATE,
  });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.value_dc, Math.round(((32.5 - 32) * 50) / 9));
  const r2 = readTempMax({
    body: openMeteoBody({ daily: { time: [DATE], temperature_2m_max: [-4] } }),
    station: STATION,
    date: DATE,
  });
  assert.equal(r2.ok, true);
  const r3 = readTempMax({
    body: dataDailyBody({ data: { ...dataDailyBody().data, daily: [{ date: DATE, temperature_max: -0.1 }] } }),
    station: STATION,
    date: DATE,
  });
  assert.equal(r3.ok, true);
  if (r3.ok) assert.notEqual(Object.is(r3.value_dc, -0), true);
  if (r3.ok) assert.equal(r3.value_dc, -1);
});

test("T5 nearest other city response is place_mismatch", () => {
  const sfo = STATION_PLACES.KSFO;
  const r = readTempMax({
    body: openMeteoBody({
      location: { latitude: sfo.latitude, longitude: sfo.longitude, timezone: PLACE.timeZone },
    }),
    station: STATION,
    date: DATE,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "place_mismatch");
});

test("T6 hourly-only sample is unsupported_shape", () => {
  const hourly = {
    latitude: PLACE.latitude,
    longitude: PLACE.longitude,
    forecast: [{ time: "2026-10-13T10:00:00Z", temperatureC: 8.5 }],
  };
  const r = readTempMax({ body: hourly, station: STATION, date: DATE });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "unsupported_shape");
});

test("T6 probability interval sample is unsupported_shape", () => {
  const prob = {
    forecasts: [
      {
        date: DATE,
        most_likely: { bucket: "60-61°F", chance: 0.454 },
        buckets: [{ bucket: "58-59°F", chance: 0.2 }],
      },
    ],
  };
  const r = readTempMax({ body: prob, station: STATION, date: DATE });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "unsupported_shape");
});

test("T7 mixed shapes ambiguous_shape", () => {
  const r = readTempMax({
    body: {
      location: openMeteoBody().location,
      daily: openMeteoBody().daily,
      daily_units: openMeteoBody().daily_units,
      coordinates: { latitude: PLACE.latitude, longitude: PLACE.longitude },
      periods: [],
    },
    station: STATION,
    date: DATE,
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.problem, "ambiguous_shape");
});

test("T8 pick built from read passes parseForecast", () => {
  const read = readTempMax({ body: openMeteoBody(), station: STATION, date: DATE });
  assert.equal(read.ok, true);
  if (!read.ok) return;
  const made_at_ms = read.period_start_ms - H;
  const forecast = {
    v: 1,
    role: "wx-buyer",
    question: {
      kind: "temp_max",
      station: STATION,
      start_ms: read.period_start_ms,
      end_ms: read.period_end_ms,
    },
    picks: [
      {
        shop: SHOP,
        value_dc: read.value_dc,
        period_start_ms: read.period_start_ms,
        period_end_ms: read.period_end_ms,
        receipt_sha256: RECEIPT,
      },
    ],
    rule: "abs-error-1",
    answer_source: "nws-observations-1",
    made_at_ms,
  };
  assert.equal(parseForecast(forecast).ok, true);
});

function mulberry32(seed) {
  let t = seed;
  return () => {
    t += 0x6d2b79f5;
    let x = Math.imul(t ^ (t >>> 15), 1 | t);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

test("T9 seeded random 500 reads never throw", () => {
  const rng = mulberry32(0x5eed);
  const base = openMeteoBody();
  for (let i = 0; i < 500; i += 1) {
    const body = JSON.parse(JSON.stringify(base));
    const n = Math.floor(rng() * 8);
    for (let j = 0; j < n; j += 1) {
      const pick = rng();
      if (pick < 0.25 && Array.isArray(body.daily?.time)) body.daily.time.push("2099-01-01");
      else if (pick < 0.5) body.daily.temperature_2m_max[0] = rng() < 0.5 ? "x" : null;
      else if (pick < 0.75) delete body.location.longitude;
      else body.daily_units.temperature_2m_max = "K";
    }
    const r = readTempMax({ body, station: STATION, date: DATE });
    assert.equal(typeof r.ok, "boolean");
    if (r.ok) {
      const hours = (r.period_end_ms - r.period_start_ms) / H;
      assert.ok(hours >= 6 && hours <= 25);
      assert.ok(r.value_dc >= -900 && r.value_dc <= 600);
    }
  }
});

test("T10 forecast read symbols not in package exports", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const keys = Object.keys(pkg.exports ?? {});
  assert.ok(!keys.some((k) => k.includes("read-forecast")));
  assert.ok(!keys.some((k) => k.includes("forecast-read")));
  const index = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.ok(!index.includes("read-forecast"));
});

test("forecastQuery shapes", () => {
  assert.equal(forecastQuery("open_meteo_daily", STATION), null);
  assert.ok(forecastQuery("data_daily", STATION));
  assert.ok(forecastQuery("forecast_daily", STATION));
  assert.ok(forecastQuery("nws_periods", STATION));
});
test("coordinates outside the globe are place_mismatch, and the read ends", () => {
  for (const [latitude, longitude] of [[PLACE.latitude, 1e300], [PLACE.latitude, -1e300], [1e300, PLACE.longitude], [PLACE.latitude, PLACE.longitude + 360]]) {
    const body = openMeteoBody();
    body.location = { ...body.location, latitude, longitude };
    assert.deepEqual(readTempMax({ body, station: STATION, date: DATE }), { ok: false, problem: "place_mismatch" });
  }
});

test("minus zero is read as zero degrees Celsius", () => {
  const body = dataDailyBody();
  body.data = { ...body.data, units: { ...body.data.units, temperature: "°C" }, daily: [{ date: DATE, temperature_max: -0 }] };
  const r = readTempMax({ body, station: STATION, date: DATE });
  assert.equal(r.ok, true);
  assert.ok(Object.is(r.value_dc, 0));
});

test("a period that starts on a day that does not exist is period_unreadable", () => {
  const body = nwsBody();
  body.periods = [{ startTime: "2027-02-30T06:00:00-06:00", endTime: "2027-03-02T18:00:00-06:00", isDaytime: true, temperature: 40, temperatureUnit: "F" }];
  assert.deepEqual(readTempMax({ body, station: STATION, date: "2027-03-02" }), { ok: false, problem: "period_unreadable" });
});

const nwsDay = (periods) => ({ coordinates: { latitude: 41.97972, longitude: -87.90444 }, periods });
const nwsPeriod = (startTime, endTime, temperature, temperatureUnit = "F") => ({
  startTime, endTime, isDaytime: true, temperature, temperatureUnit,
});
const readKord = (periods) => readTempMax({ body: nwsDay(periods), station: "KORD", date: "2027-01-15" });
const SHORT = nwsPeriod("2027-01-15T06:00:00-06:00", "2027-01-15T07:00:00-06:00", 80);
const LONG = nwsPeriod("2027-01-15T12:00:00-06:00", "2027-01-16T00:00:00-06:00", 10);

test("R1: two daytime periods on the same day are refused, whatever their length or order", () => {
  assert.equal(readKord([LONG]).ok, true);
  for (const list of [[SHORT, LONG], [LONG, SHORT], [LONG, { ...SHORT, endTime: "bad" }], [LONG, { ...SHORT, temperature: "80" }]]) {
    assert.deepEqual(readKord(list), { ok: false, problem: "date_duplicate" });
  }
});

test("R2: one daytime period of an unusable length is unreadable", () => {
  assert.deepEqual(readKord([SHORT]), { ok: false, problem: "period_unreadable" });
});

test("R3: another day's unusable end, unit or value does not hide this day", () => {
  const other = nwsPeriod("2027-01-16T07:00:00-06:00", "2027-01-16T19:00:00", 99, "K");
  assert.equal(readKord([other, LONG]).ok, true);
  assert.equal(readKord([LONG, other]).ok, true);
});

test("R4: a start without an offset is refused, because its day is unknown", () => {
  const unknownDay = { ...LONG, startTime: "2027-01-16T07:00:00" };
  assert.deepEqual(readKord([LONG, unknownDay]), { ok: false, problem: "period_unreadable" });
});

test("R5: a unit outside the four is named as the unit", () => {
  assert.deepEqual(readKord([{ ...LONG, temperatureUnit: "K" }]), { ok: false, problem: "unit_unsupported" });
});
