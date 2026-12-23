import { lstatSync, realpathSync, readdirSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { lockfileKind } from "./lockfiles.js";
import { SKIP_DIR, SOURCE_EXT } from "./paths.js";

/** Default cap per source file (bytes). */
export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024;
/** Default cap on how many source files are scanned per audit run. */
export const DEFAULT_MAX_FILES = 10_000;

export type CollectSkipReason = "symlink" | "outside_root" | "file_too_large" | "file_count_limit";

export type CollectSkip = {
  /** Path relative to the audit root. */
  rel: string;
  reason: CollectSkipReason;
};

export type CollectOptions = {
  maxFileBytes?: number;
  maxFiles?: number;
};

export type CollectResult = {
  files: string[];
  skipped: CollectSkip[];
  /** Lockfiles found on the way, readable or in a format this package does not read. */
  lockfiles: string[];
};

function relPath(root: string, abs: string): string {
  return relative(root, abs) || basename(abs);
}

function isUnderRoot(rootReal: string, targetReal: string): boolean {
  if (targetReal === rootReal) return true;
  const prefix = rootReal.endsWith(sep) ? rootReal : rootReal + sep;
  return targetReal.startsWith(prefix);
}

export function collectSourceFiles(root: string, opts: CollectOptions = {}): CollectResult {
  const rootAbs = resolve(root);
  let rootReal: string;
  try {
    rootReal = realpathSync(rootAbs);
  } catch {
    return { files: [], skipped: [], lockfiles: [] };
  }

  const maxFileBytes = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES;
  const files: string[] = [];
  const skipped: CollectSkip[] = [];
  const lockfiles: string[] = [];
  const stack = [rootAbs];

  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      const full = join(dir, name);
      const rel = relPath(rootAbs, full);
      let lst;
      try {
        lst = lstatSync(full);
      } catch {
        continue;
      }

      if (lst.isSymbolicLink()) {
        skipped.push({ rel, reason: "symlink" });
        continue;
      }

      let resolved: string;
      try {
        resolved = realpathSync(full);
      } catch {
        continue;
      }
      if (!isUnderRoot(rootReal, resolved)) {
        skipped.push({ rel, reason: "outside_root" });
        continue;
      }

      if (lst.isDirectory()) {
        if (!SKIP_DIR.has(name)) stack.push(full);
        continue;
      }

      if (!lst.isFile()) continue;
      if (lockfileKind(name) !== null) lockfiles.push(full);

      const dot = name.lastIndexOf(".");
      if (dot === -1) continue;
      const ext = name.slice(dot);
      if (!SOURCE_EXT.has(ext)) continue;

      if (lst.size > maxFileBytes) {
        skipped.push({ rel, reason: "file_too_large" });
        continue;
      }

      if (files.length >= maxFiles) {
        skipped.push({ rel, reason: "file_count_limit" });
        continue;
      }

      files.push(full);
    }
  }

  files.sort();
  lockfiles.sort();
  return { files, skipped, lockfiles };
}