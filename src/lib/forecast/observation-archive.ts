import { join } from "node:path";
import { answerOf } from "../../../packages/sdk/dist/scored-buyer/answer.js";
import { localDayWindow } from "../../../packages/sdk/dist/scored-buyer/local-day.js";
import { nwsObservations } from "../../../packages/sdk/dist/scored-buyer/observations.js";
import { stationPlace } from "../../../packages/sdk/dist/scored-buyer/places.js";
import type { AnswerResult, TempMaxQuestion } from "../../../packages/sdk/dist/scored-buyer/types.js";
import { civilPrevDay } from "./local-date.js";
import { coverageComplete } from "./nws-fetch.js";
import { sha256Utf8 } from "./safe-json.js";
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
  if (!Array.isArray(o.pages) || !Array.isArray(o.pages_sha256) || o.pages.length !== o.pages_sha256.length) return null;
  // The pages decide, and the saved flag alone does not: a changed page or a page set that misses the start is not read.
  if (!o.pages.every((p, i) => typeof p === "string" && sha256Utf8(p) === o.pages_sha256[i])) return null;
  if (!coverageComplete(o.pages, o.start_ms)) return null;
  return o;
}

function parsePage(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** Reads one saved file. A throw means that the day is not saved. */
export type ReadText = (path: string) => string;

function answerForLocalDay(input: {
  readText: ReadText;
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
    archive = readObservationArchiveFile(input.readText(path));
  } catch {
    return { status: "incomplete" };
  }
  if (archive === null || archive.station !== input.station || archive.day !== input.local_day) return { status: "incomplete" };
  if (archive.start_ms !== win.start_ms || archive.end_ms !== win.end_ms) return { status: "incomplete" };
  // coverageComplete read a time from these pages, and a page that is not JSON fails as a whole here.
  const obs = nwsObservations(archive.pages.map(parsePage), input.station);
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
  readText: ReadText;
  dir: string;
  question: TempMaxQuestion;
  local_day: string;
  now_ms: number;
}): { answer: AnswerResult; baseline: AnswerResult | null } {
  const answer = answerForLocalDay({
    readText: input.readText,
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
          readText: input.readText,
          dir: input.dir,
          station: input.question.station,
          local_day: prevDay,
          now_ms: input.now_ms,
        });
  return { answer, baseline };
}