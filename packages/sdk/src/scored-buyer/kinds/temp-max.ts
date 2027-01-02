import { utcDayId } from "../../roles-config.js";
import type { Kind } from "../kind.js";
import { localDayWindow } from "../local-day.js";
import { stationPlace } from "../places.js";
import { readTempMax } from "../read-forecast.js";

const timeZone = (station: string): string | null => stationPlace(station)?.timeZone ?? null;

/** The highest temperature of a local day at a weather station of the US, in tenths of a degree Celsius. */
export const tempMax: Kind = {
  name: "temp_max",
  answer_source: "nws-observations-1",
  subject: /^K[A-Z]{3}$/,
  timeZone,
  window(station, date) {
    const zone = timeZone(station);
    return zone === null ? null : localDayWindow(date, zone);
  },
  target: (nowMs) => utcDayId(Date.parse(utcDayId(nowMs)) + 2 * 86_400_000),
  values: [-900, 600],
  hours: [6, 25],
  read: ({ body, subject, date }) => readTempMax({ body, station: subject, date }),
};
