// ============================================================
// 公開 GitHub リポ 1 つの点検。取得 → 規則 → lockfile の版と公表済みの脆弱性の照合。
// 入口: checkRepo。
//
// 規則は npx vet402 audit が動かす組み立て済みのファイル（packages/vet402/dist/audit）をそのまま読む。写しを作らない。
// Next の組み立ては src の ".js" 付き import を .ts に読み替えないので dist を指す。dist が src と同じことは tests/vet402-code-audit.test.ts が見る。
// リポのコードは実行しない。中身はメモリの中だけで、DB にもディスクにも書かない。
// 読めなかった物・見なかった物は数と理由で返す（「問題なし」に数えない）。
// ============================================================
import { compareFindings, findingsForText, mentionsX402, type AuditFinding } from "../../../packages/vet402/dist/audit/findings.js";
import { classifySourcePath, inSkippedDirectory, isTestPath } from "../../../packages/vet402/dist/audit/paths.js";
import { lockfileKind, parseLockfile, type SdkPackage } from "../../../packages/vet402/dist/audit/lockfiles.js";
import { compareWithAdvisories, type SdkAdvisoryRead } from "../../../packages/vet402/dist/audit/advisories.js";
import { ArchiveStop, ArchiveUnreadable, readTarGz, type ArchiveLimits, type ArchiveStopReason } from "./archive";
import { openArchive, resolveCommit, RepoReadError, type ResolvedRepo } from "./github";
import type { RepoTarget } from "./target";
import { runWithTimeLimit, TimeLimitReached } from "./time-limit";

export type RepoCheckLimits = ArchiveLimits & {
  maxFiles: number;
  maxFileBytes: number;
  maxLockfiles: number;
  maxLockfileBytes: number;
  /** One file, all rules. */
  fileTimeoutMs: number;
  /** Download and rules together. */
  readTimeoutMs: number;
  advisoryTimeoutMs: number;
  maxPackages: number;
};

/** Refs lookup. With readTimeoutMs and advisoryTimeoutMs it stays below the 30 s of the route. */
export const RESOLVE_TIMEOUT_MS = 4_000;

/** x402-foundation/x402 was 40 MB packed and 123 MB unpacked on 2026-12-23. */
export const REPO_CHECK_LIMITS: RepoCheckLimits = {
  maxDownloadBytes: 64 * 1024 * 1024,
  maxUnpackedBytes: 300 * 1024 * 1024,
  maxEntries: 40_000,
  maxFiles: 3_000,
  maxFileBytes: 512 * 1024,
  maxLockfiles: 40,
  maxLockfileBytes: 8 * 1024 * 1024,
  fileTimeoutMs: 300,
  readTimeoutMs: 16_000,
  advisoryTimeoutMs: 5_000,
  maxPackages: 24,
};

export type RepoSkipReason =
  | "test_file"
  | "skipped_directory"
  | "unsupported_language"
  | "file_too_large"
  | "file_count_limit"
  | "rule_time_limit"
  | "not_text"
  | "symlink"
  | "unsafe_path";

export type RepoFinding = AuditFinding & { rawLine: string };
export type RepoSdkPackage = SdkAdvisoryRead & { lockfiles: string[] };

export type RepoCheck = {
  repo: ResolvedRepo;
  checkedAt: string;
  /** Set when reading ended before the end of the repository. */
  stoppedBy: ArchiveStopReason | null;
  filesChecked: number;
  x402Files: number;
  skipped: Partial<Record<RepoSkipReason, number>>;
  /** Lines with a vet402-audit-ignore comment, which some rules pass over. */
  ignoreComments: number;
  /** Findings in files that use x402 words. */
  findings: RepoFinding[];
  /** Findings in the other files, counted and left out. */
  findingsElsewhere: number;
  lockfilesRead: string[];
  lockfilesNotRead: string[];
  packages: RepoSdkPackage[];
  notPublished: string[];
};

export type RepoCheckDeps = { fetch?: typeof fetch; now?: () => number; limits?: Partial<RepoCheckLimits> };

/** Enough to see a whole key that starts inside the 120 characters shown, and short enough for the hiding patterns. */
const RAW_LINE_CHARS = 400;

/** A lockfile counts when it sits in the folder, below it, or in a folder above it (workspaces keep one at the root). */
function lockfileApplies(file: string, folder: string | null): boolean {
  if (inSkippedDirectory(file) || isTestPath(file)) return false;
  if (folder === null) return true;
  const dir = file.slice(0, Math.max(0, file.lastIndexOf("/")));
  return dir === "" || `${folder}/`.startsWith(`${dir}/`) || dir.startsWith(`${folder}/`);
}

export async function resolveRepo(target: RepoTarget, deps: RepoCheckDeps = {}): Promise<ResolvedRepo> {
  return resolveCommit(target, deps.fetch ?? fetch, AbortSignal.timeout(RESOLVE_TIMEOUT_MS));
}

export async function checkRepo(repo: ResolvedRepo, deps: RepoCheckDeps = {}): Promise<RepoCheck> {
  const limits = { ...REPO_CHECK_LIMITS, ...deps.limits };
  const now = deps.now ?? Date.now;
  const deadline = now() + limits.readTimeoutMs;
  const expired = () => now() >= deadline;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), limits.readTimeoutMs);

  const out: RepoCheck = {
    repo,
    checkedAt: new Date(now()).toISOString(),
    stoppedBy: null,
    filesChecked: 0,
    x402Files: 0,
    skipped: {},
    ignoreComments: 0,
    findings: [],
    findingsElsewhere: 0,
    lockfilesRead: [],
    lockfilesNotRead: [],
    packages: [],
    notPublished: [],
  };
  const skip = (reason: RepoSkipReason) => {
    out.skipped[reason] = (out.skipped[reason] ?? 0) + 1;
  };
  const versions = new Map<string, { pkg: SdkPackage; lockfiles: string[] }>();
  const notPublished = new Set<string>();
  let folderSeen = repo.path === null;
  let accepted = 0;
  let lockfiles = 0;

  /** Path below the chosen folder, or null when the file is outside it. */
  const inFolder = (path: string): string | null =>
    repo.path === null ? path : path.startsWith(`${repo.path}/`) ? path.slice(repo.path.length + 1) : null;

  const wantLockfile = (path: string, size: number): boolean => {
    const kind = lockfileKind(path.slice(path.lastIndexOf("/") + 1));
    if (kind === null || !lockfileApplies(path, repo.path)) return false;
    if (kind === "readable" && size <= limits.maxLockfileBytes && lockfiles < limits.maxLockfiles) {
      lockfiles++;
      return true;
    }
    out.lockfilesNotRead.push(path);
    return false;
  };

  const readLockfile = (path: string, text: string) => {
    try {
      const read = runWithTimeLimit(() => parseLockfile(path.slice(path.lastIndexOf("/") + 1), text), limits.fileTimeoutMs * 5);
      for (const pkg of read.packages) {
        const key = `${pkg.ecosystem}:${pkg.name}@${pkg.version}`;
        const row = versions.get(key) ?? { pkg, lockfiles: [] };
        row.lockfiles.push(path);
        versions.set(key, row);
      }
      for (const p of read.notPublished) notPublished.add(p.name);
      out.lockfilesRead.push(path);
    } catch {
      out.lockfilesNotRead.push(path);
    }
  };

  const readSource = (path: string, text: string) => {
    let read: { found: RepoFinding[]; x402: boolean; ignores: number };
    try {
      read = runWithTimeLimit(() => {
        const found = findingsForText(path, text);
        const lines = found.length > 0 ? text.split(/\r?\n/) : [];
        return {
          found: found.map((f) => ({ ...f, rawLine: (lines[f.line - 1] ?? "").trimStart().slice(0, RAW_LINE_CHARS) })),
          x402: mentionsX402(text),
          ignores: text.split("vet402-audit-ignore").length - 1,
        };
      }, limits.fileTimeoutMs);
    } catch (error) {
      if (!(error instanceof TimeLimitReached)) throw error;
      skip("rule_time_limit");
      return;
    }
    out.filesChecked++;
    out.ignoreComments += read.ignores;
    if (read.x402) {
      out.x402Files++;
      out.findings.push(...read.found);
    } else out.findingsElsewhere += read.found.length;
  };

  try {
    const body = await openArchive(repo, deps.fetch ?? fetch, abort.signal);
    const info = await readTarGz(
      body,
      limits,
      {
        want(path, size) {
          const rel = inFolder(path);
          if (rel !== null) folderSeen = true;
          if (wantLockfile(path, size)) return true;
          if (rel === null) return false;
          const kind = classifySourcePath(rel);
          if (kind === "other") return false;
          if (kind !== "source") return skip(kind), false;
          if (isTestPath(rel)) return skip("test_file"), false;
          if (size > limits.maxFileBytes) return skip("file_too_large"), false;
          if (accepted >= limits.maxFiles) return skip("file_count_limit"), false;
          accepted++;
          return true;
        },
        file(path, bytes) {
          if (expired()) throw new ArchiveStop("time_limit");
          const text = bytes.toString("utf8");
          if (lockfileKind(path.slice(path.lastIndexOf("/") + 1)) !== null) return readLockfile(path, text);
          if (text.includes("\0")) return skip("not_text");
          readSource(path, text);
        },
        ignored: skip,
      },
      expired,
    );
    // GitHub writes the commit id into the archive. Another id means this is not what was asked for.
    if (info.commit !== repo.commit) throw new RepoReadError("github_unreadable");
  } catch (error) {
    if (error instanceof ArchiveStop) out.stoppedBy = error.reason;
    else if (error instanceof ArchiveUnreadable) throw new RepoReadError("github_unreadable");
    else throw error;
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
  if (!folderSeen && out.stoppedBy === null) throw new RepoReadError("repo_path_not_found");

  out.findings.sort(compareFindings);
  out.notPublished = [...notPublished].sort();
  const rows = [...versions.values()];
  const read = await compareWithAdvisories(rows.map((r) => r.pkg), {
    fetch: deps.fetch,
    timeoutMs: limits.advisoryTimeoutMs,
    maxPackages: limits.maxPackages,
  });
  out.packages = read.map((r, i) => ({ ...r, lockfiles: rows[i].lockfiles }));
  return out;
}
