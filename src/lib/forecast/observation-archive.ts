import { readFileSync } from "node:fs";
import { join } from "node:path";
import { answerOf } from "../../../packages/sdk/dist/scored-buyer/answer.js";
import { localDayWindow } from "../../../packages/sdk/dist/scored-buyer/local-day.js";
import { nwsObservations } from "../../../packages/sdk/dist/scored-buyer/observations.js";
import { stationPlace } from "../../../packages/sdk/dist/scored-buyer/places.js";
import type { AnswerResult, TempMaxQuestion } from "../../../packages/sdk/dist/scored-buyer/types.js";
import { civilPrevDay } from "./local-date.js";
import type { ObservationArchiveFile } from "./types.js";

export function observationFilePath(dir: string, station: string, day: string): string {
  return join(dir, "observations", station, `${day}.json`);
}

export function readObservationArchiveFile(raw: string): ObservationArchiveFile | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const o = parsed as ObservationArchiveFile;
  if (o.v !== 1 || o.complete !== true) return null;
  if (typeof o.station !== "string" || typeof o.day !== "string") return null;
  if (!Number.isInteger(o.start_ms) || !Number.isInteger(o.end_ms)) return null;
  if (!Array.isArray(o.pages)) return null;
  return o;
}

function answerForLocalDay(input: {
  dir: string;
  station: string;
  local_day: string;
  now_ms: number;
}): AnswerResult {
  const place = stationPlace(input.station);
  if (place === null) return { status: "incomplete" };
  const win = localDayWindow(input.local_day, place.timeZone);
  if (win === null) return { status: "incomplete" };
  const question: TempMaxQuestion = {
    kind: "temp_max",
    station: input.station,
    start_ms: win.start_ms,
    end_ms: win.end_ms,
  };
  const path = observationFilePath(input.dir, input.station, input.local_day);
  let archive: ObservationArchiveFile | null = null;
  try {
    archive = readObservationArchiveFile(readFileSync(path, "utf8"));
  } catch {
    return { status: "incomplete" };
  }
  if (archive === null) return { status: "incomplete" };
  const obs = nwsObservations(archive.pages, input.station);
  if (!obs.ok) return { status: "incomplete" };
  return answerOf({
    question,
    rows: obs.rows,
    complete: true,
    now_ms: input.now_ms,
    fetched_at_ms: archive.fetched_at_ms,
  });
}

export function loadObservationAnswer(input: {
  dir: string;
  question: TempMaxQuestion;
  local_day: string;
  now_ms: number;
}): { answer: AnswerResult; baseline: AnswerResult | null } {
  const answer = answerForLocalDay({
    dir: input.dir,
    station: input.question.station,
    local_day: input.local_day,
    now_ms: input.now_ms,
  });
  const prevDay = civilPrevDay(input.local_day);
  const baseline =
    prevDay === null
      ? null
      : answerForLocalDay({
          dir: input.dir,
          station: input.question.station,
          local_day: prevDay,
          now_ms: input.now_ms,
        });
  return { answer, baseline };
}