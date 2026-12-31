/** Tracked vet402-* temp dirs for agent-payments tests. Removes stale dirs older than one hour on each create. */
import { after } from "node:test";
import { lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const VET402_TMP_PREFIX = "vet402-";
const MAX_AGE_MS = 60 * 60 * 1000;

type TmpGlobal = { __vet402TmpOwned?: Set<string>; __vet402TmpHooked?: boolean };
const g = globalThis as TmpGlobal;
const owned = g.__vet402TmpOwned ?? (g.__vet402TmpOwned = new Set<string>());

function removeDir(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    /* already gone */
  }
}

function cleanupOwned(): void {
  for (const path of owned) removeDir(path);
  owned.clear();
}

function sweepStale(): void {
  const root = tmpdir();
  const cutoff = Date.now() - MAX_AGE_MS;
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) {
    if (!name.startsWith(VET402_TMP_PREFIX)) continue;
    const path = join(root, name);
    try {
      if (lstatSync(path, { bigint: false }).isSymbolicLink()) continue;
      if (lstatSync(path).mtimeMs < cutoff) removeDir(path);
    } catch {
      /* race */
    }
  }
}

function ensureHooks(): void {
  if (g.__vet402TmpHooked) return;
  g.__vet402TmpHooked = true;
  after(cleanupOwned);
  process.on("exit", cleanupOwned);
  const onSignal = (): void => {
    cleanupOwned();
    process.exit(128 + 2);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
}

/** Count vet402-* entries directly under $TMPDIR (symlinks excluded). */
export function countVet402TmpEntries(): number {
  try {
    return readdirSync(tmpdir()).filter((name) => name.startsWith(VET402_TMP_PREFIX)).length;
  } catch {
    return 0;
  }
}

/** New temp directory: `vet402-<name>-<random>/`. */
export function vet402TmpDir(name: string): string {
  return trackedMkdtempSync(`${VET402_TMP_PREFIX}${name}-`);
}

/** Any mkdtemp prefix under $TMPDIR; removed after the test process exits. */
export function trackedMkdtempSync(prefix: string): string {
  ensureHooks();
  sweepStale();
  const dir = mkdtempSync(join(tmpdir(), prefix));
  owned.add(dir);
  return dir;
}

/** `vet402TmpDir(name)` plus one file or subdirectory segment. */
export function vet402TmpPath(name: string, ...segments: string[]): string {
  return join(vet402TmpDir(name), ...segments);
}