import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { answerOf } from "./answer.js";
import { nwsObservations } from "./observations.js";
import type { ScoredDayDeps } from "./run-day.js";

const MS_PER_HOUR = 3_600_000;
const GRACE_MS = 3 * MS_PER_HOUR;
const MAX_BYTES = 20 * 1024 * 1024;
const STATION_RE = /^K[A-Z]{3}$/;
const NAME_RE = /^(\d{8}T\d{6}Z)_(\d{8}T\d{6}Z)_([0-9a-f]{16})\.json\.gz$/;

function stampMs(stamp: string): number {
  const y = Number(stamp.slice(0, 4));
  const mo = Number(stamp.slice(4, 6));
  const d = Number(stamp.slice(6, 8));
  const h = Number(stamp.slice(9, 11));
  const mi = Number(stamp.slice(11, 13));
  const s = Number(stamp.slice(13, 15));
  return Date.UTC(y, mo - 1, d, h, mi, s);
}

type NamedArchive = { path: string; startMs: number; endMs: number; name: string };

function listArchives(dir: string): NamedArchive[] {
  const out: NamedArchive[] = [];
  for (const name of readdirSync(dir)) {
    const m = NAME_RE.exec(name);
    if (!m) continue;
    out.push({ path: join(dir, name), startMs: stampMs(m[1]!), endMs: stampMs(m[2]!), name });
  }
  return out;
}

function pickArchive(archives: NamedArchive[], fromMs: number, toMs: number): NamedArchive | null {
  const needEnd = toMs + GRACE_MS;
  const fits = archives.filter((a) => a.startMs <= fromMs && a.endMs >= needEnd);
  if (fits.length === 0) return null;
  fits.sort((a, b) => {
    if (a.endMs !== b.endMs) return a.endMs - b.endMs;
    if (a.startMs !== b.startMs) return b.startMs - a.startMs;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  return fits[0]!;
}

function readArchiveFile(path: string): string {
  const st = lstatSync(path);
  if (st.isSymbolicLink()) throw new Error("archive_symlink");
  if (!st.isFile()) throw new Error("archive_not_file");
  const raw = readFileSync(path);
  let body: Buffer;
  try {
    body = gunzipSync(raw, { maxOutputLength: MAX_BYTES });
  } catch {
    throw new Error("archive_gzip_invalid");
  }
  const base = path.split("/").pop() ?? "";
  const m = NAME_RE.exec(base);
  if (!m) throw new Error("archive_name_invalid");
  const got = createHash("sha256").update(body).digest("hex").slice(0, 16);
  if (got !== m[3]) throw new Error("archive_hash_mismatch");
  return body.toString("utf8");
}

function parsePages(text: string): unknown[] {
  const lines = text.split("\n").filter((l) => l.length > 0);
  if (lines.length === 0) throw new Error("archive_empty");
  const pages: unknown[] = [];
  for (const line of lines) {
    try {
      pages.push(JSON.parse(line));
    } catch {
      throw new Error("archive_json_invalid");
    }
  }
  return pages;
}

/** Reads NWS observations from on-disk archive files. No network. */
export function observeFromArchive(input: { folder: string; nowMs: () => number }): ScoredDayDeps["observe"] {
  const { folder, nowMs } = input;
  if (!folder.startsWith("/")) throw new Error("folder_not_absolute");

  return async ({ station, from_ms, to_ms }) => {
    if (!STATION_RE.test(station)) {
      throw new Error("station_invalid");
    }
    const dir = join(folder, station);
    let archives: NamedArchive[];
    try {
      archives = listArchives(dir);
    } catch (e) {
      // No folder yet means no reading yet. Any other failure is not an answer.
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("archive_folder_unreadable");
      archives = [];
    }
    const chosen = pickArchive(archives, from_ms, to_ms);
    const question = { kind: "temp_max" as const, station, start_ms: from_ms, end_ms: to_ms };
    const now = nowMs();
    if (chosen === null) {
      return answerOf({ question, rows: [], complete: false, now_ms: now, fetched_at_ms: now });
    }
    const text = readArchiveFile(chosen.path);
    const pages = parsePages(text);
    const parsed = nwsObservations(pages, station);
    if (!parsed.ok) throw new Error("archive_observations_invalid");
    return answerOf({
      question,
      rows: parsed.rows,
      complete: true,
      now_ms: now,
      fetched_at_ms: chosen.endMs,
    });
  };
}
