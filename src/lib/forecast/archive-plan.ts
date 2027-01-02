import { compareText } from "./compare.js";
import { localDayWindow } from "../../../packages/sdk/dist/scored-buyer/local-day.js";
import { stationPlace } from "../../../packages/sdk/dist/scored-buyer/places.js";
import { localDateInZone } from "./local-date.js";

const MS_PER_HOUR = 3_600_000;
const GRACE_MS = 3 * MS_PER_HOUR;

export type ArchiveTarget = {
  station: string;
  local_day: string;
  start_ms: number;
  end_ms: number;
};

/** Up to `count` local days per station that ended at least 3h before now_ms. */
export function archiveTargetsForStation(station: string, now_ms: number, count: number): ArchiveTarget[] {
  const place = stationPlace(station);
  if (place === null || count <= 0) return [];
  const out: ArchiveTarget[] = [];
  let probe = now_ms;
  for (let guard = 0; guard < 400 && out.length < count; guard += 1) {
    const local_day = localDateInZone(probe, place.timeZone);
    if (local_day === null) break;
    const win = localDayWindow(local_day, place.timeZone);
    if (win === null) {
      probe -= MS_PER_HOUR;
      continue;
    }
    if (now_ms >= win.end_ms + GRACE_MS) {
      const key = `${station}\t${local_day}`;
      if (!out.some((t) => `${t.station}\t${t.local_day}` === key)) {
        out.push({ station, local_day, start_ms: win.start_ms, end_ms: win.end_ms });
      }
    }
    probe = win.start_ms - MS_PER_HOUR;
  }
  out.sort((a, b) => compareText(a.local_day, b.local_day) || compareText(a.station, b.station));
  return out;
}

export function parseStationList(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}