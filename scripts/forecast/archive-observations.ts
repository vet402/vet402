// Archives api.weather.gov station observations for local civil days (no DB, no keys).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { readBodyCappedDetailed } from "../../src/lib/net/read-capped.js";
import { archiveTargetsForStation, parseStationList } from "../../src/lib/forecast/archive-plan.js";
import { observationFilePath } from "../../src/lib/forecast/observation-archive.js";
import {
  coverageComplete,
  isAllowedNextUrl,
  MAX_PAGES,
  observationsStartUrl,
  PAGE_MAX_BYTES,
  paginationNext,
} from "../../src/lib/forecast/nws-fetch.js";
import { sha256Utf8 } from "../../src/lib/forecast/safe-json.js";

const DEFAULT_STATIONS = "KSEA,KORD,KBOS";
const USER_AGENT = "vet402-forecast/1";
const FETCH_TIMEOUT_MS = 20_000;
const DAY_COUNT = 5;

function parseArgs(argv: string[]): { dir: string; stations: string[]; now_ms: number } {
  let dir = "";
  let stations = parseStationList(DEFAULT_STATIONS);
  let now_ms = Date.now();
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dir") {
      dir = argv[++i] ?? "";
    } else if (a === "--station") {
      stations = parseStationList(argv[++i] ?? DEFAULT_STATIONS);
    } else if (a === "--now") {
      const n = Number(argv[++i]);
      if (Number.isInteger(n)) now_ms = n;
    }
  }
  if (!dir) throw new Error("usage: archive-observations.ts --dir <path> [--station KSEA,KORD,KBOS] [--now <ms>]");
  return { dir, stations, now_ms };
}

function readCompleteArchive(path: string): boolean {
  if (!existsSync(path)) return false;
  try {
    const o = JSON.parse(readFileSync(path, "utf8")) as { complete?: unknown };
    return o.complete === true;
  } catch {
    return false;
  }
}

async function fetchPage(url: string, signal: AbortSignal): Promise<{ ok: true; text: string } | { ok: false }> {
  const attempt = async (): Promise<{ ok: true; text: string } | { ok: false }> => {
    const res = await fetch(url, { headers: { Accept: "application/geo+json", "User-Agent": USER_AGENT }, signal });
    if (res.status === 429 || (res.status >= 500 && res.status <= 599)) {
      return { ok: false as const };
    }
    if (!res.ok) return { ok: false };
    const cap = await readBodyCappedDetailed(res, PAGE_MAX_BYTES);
    if (cap.error !== null || cap.bytes > PAGE_MAX_BYTES) return { ok: false };
    return { ok: true, text: cap.text };
  };
  const first = await attempt();
  if (first.ok) return first;
  await new Promise((r) => setTimeout(r, 1000));
  return attempt();
}

async function archiveOneDay(dir: string, target: ReturnType<typeof archiveTargetsForStation>[number]): Promise<void> {
  const path = observationFilePath(dir, target.station, target.local_day);

  const startIso = new Date(target.start_ms).toISOString();
  const endIso = new Date(target.end_ms).toISOString();
  let url: string | null = observationsStartUrl(target.station, startIso, endIso);
  const pages: string[] = [];
  const pages_sha256: string[] = [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    for (let page = 0; page < MAX_PAGES && url !== null; page += 1) {
      const got = await fetchPage(url, controller.signal);
      if (!got.ok) {
        throw new Error(`fetch_failed:${target.station}:${target.local_day}`);
      }
      pages.push(got.text);
      pages_sha256.push(sha256Utf8(got.text));
      // The source keeps offering older pages, so stop as soon as the day is covered.
      if (coverageComplete(pages, target.start_ms)) break;
      const next = paginationNext(got.text);
      if (next !== null && isAllowedNextUrl(next)) url = next;
      else url = null;
    }
    if (!coverageComplete(pages, target.start_ms)) {
      throw new Error(`incomplete_coverage:${target.station}:${target.local_day}`);
    }
    const doc = {
      v: 1 as const,
      station: target.station,
      day: target.local_day,
      start_ms: target.start_ms,
      end_ms: target.end_ms,
      fetched_at_ms: Date.now(),
      complete: true as const,
      pages,
      pages_sha256,
    };
    mkdirSync(dirname(path), { recursive: true });
    const tmp = join(dirname(path), `.${target.local_day}.json.${createHash("sha256").update(path).digest("hex").slice(0, 8)}.tmp`);
    writeFileSync(tmp, JSON.stringify(doc), "utf8");
    renameSync(tmp, path);
  } finally {
    clearTimeout(timer);
  }
}

export async function main(argv: string[]): Promise<number> {
  const { dir, stations, now_ms } = parseArgs(argv);
  let failed: string | null = null;
  for (const station of stations) {
    const targets = archiveTargetsForStation(station, now_ms, DAY_COUNT);
    for (const target of targets) {
      const path = observationFilePath(dir, station, target.local_day);
      if (readCompleteArchive(path)) continue;
      try {
        await archiveOneDay(dir, target);
      } catch (e) {
        failed = e instanceof Error ? e.message : String(e);
        process.stderr.write(`${failed}\n`);
      }
    }
  }
  return failed === null ? 0 : 1;
}

import { pathToFileURL } from "node:url";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv).then((code) => {
    process.exitCode = code;
  });
}