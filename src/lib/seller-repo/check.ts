// ============================================================
// 公開 GitHub リポ 1 つの点検。取得 → 規則 → lockfile の版と公表済みの脆弱性の照合。
// 入口: checkRepo。
//
// 規則は npx vet402 audit が動かす組み立て済みのファイル（packages/vet402/dist/audit）をそのまま読む。写しを作らない。
// Next の組み立ては src の ".js" 付き import を .ts に読み替えないので dist を指す。dist が src と同じことは tests/vet402-code-audit.test.ts が見る。
// リポのコードは実行しない。中身はメモリの中だけで、DB にもディスクにも書かない。
// 読めなかった物・見なかった物は数と理由で返す（「問題なし」に数えない）。
//
// 量の関門（リポを書いた人が量を決められるので、覚える物は全部に上限がある）:
//   当たり … 1 ファイル・1 規則ごとに規則の側で止める。全体の上限の後はソースを見ない。場所は規則ごとに数件だけ持つ
//   版 … lockfile ごとに読み取りの側で止め、全体でも止める
//   計算 … 1 ファイルの上限と合計の上限。小さな段で進み、1 ファイルごと・20ms ごとにほかの要求へ番を渡す（turns.ts）
//   同時 … 1 つのサーバーで 2 件まで（src/lib/mcp/check-github-repo.ts）
// ============================================================
import { findingsSteps, mentionsX402, type AuditFinding } from "../../../packages/vet402/dist/audit/findings.js";
import { classifySourcePath, inSkippedDirectory, isTestPath } from "../../../packages/vet402/dist/audit/paths.js";
import { MAX_LINE_CHARS } from "../../../packages/vet402/dist/audit/scan-file.js";
import { lockfileKind, parseLockfileSteps, type SdkPackage } from "../../../packages/vet402/dist/audit/lockfiles.js";
import { compareWithAdvisories, type SdkAdvisoryRead } from "../../../packages/vet402/dist/audit/advisories.js";
import { ArchiveStop, ArchiveUnreadable, readTarGz, type ArchiveLimits, type ArchiveStopReason } from "./archive";
import { openArchive, resolveCommit, RepoReadError, type ResolvedRepo } from "./github";
import type { RepoTarget } from "./target";
import { TimeLimitReached } from "./time-limit";
import { WorkClock } from "./turns";

export type RepoCheckLimits = ArchiveLimits & {
  maxFiles: number;
  maxFileBytes: number;
  maxLockfiles: number;
  maxLockfileBytes: number;
  /** Matches of one rule in one file, and matches of all rules in all files. */
  maxPerRuleInFile: number;
  maxFindings: number;
  /** x402 package versions kept from all lockfiles. */
  maxVersions: number;
  /** One file, all rules. */
  fileTimeoutMs: number;
  lockfileTimeoutMs: number;
  /** All source files together, and all lockfiles together. Download time does not count. */
  rulesTimeoutMs: number;
  lockfilesTimeoutMs: number;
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
  // JSON.parse cannot be cut into steps, so this size bounds how long it holds the server. The largest of 20 real repositories had 2 MB.
  maxLockfileBytes: 4 * 1024 * 1024,
  maxPerRuleInFile: 200,
  maxFindings: 5_000,
  maxVersions: 200,
  fileTimeoutMs: 250,
  lockfileTimeoutMs: 400,
  rulesTimeoutMs: 5_000,
  lockfilesTimeoutMs: 1_500,
  readTimeoutMs: 12_000,
  advisoryTimeoutMs: 5_000,
  maxPackages: 24,
};

/** Matching lines kept for each rule, as places to show. The others are counted. */
const PLACES_KEPT = 5;
/** Names kept for each list. The others are counted. */
const NAMES_KEPT = 20;

export type RepoSkipReason =
  | "test_file"
  | "skipped_directory"
  | "unsupported_language"
  | "file_too_large"
  | "file_count_limit"
  | "rule_time_limit"
  | "match_count_limit"
  | "total_time_limit"
  | "not_text"
  | "symlink"
  | "unsafe_path";

export type RepoPlace = { file: string; line: number; rawLine: string };
export type RepoRuleHits = Pick<AuditFinding, "id" | "severity" | "whatHappens" | "fix"> & { count: number; places: RepoPlace[] };
export type RepoSdkPackage = SdkAdvisoryRead & { lockfile: string };
export type NameList = { total: number; first: string[] };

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
  /** Files with more matches of one rule than are counted. The totals are then lower bounds. */
  filesCutAtMatchLimit: number;
  /** Files with x402 code and a line too long to be read to its end. */
  filesWithLongLines: number;
  /** Findings in files that use x402 words, by rule. */
  rules: RepoRuleHits[];
  findingsTotal: number;
  /** Findings in the other files, counted and left out. */
  findingsElsewhere: number;
  lockfilesRead: number;
  lockfilesNotRead: NameList;
  packages: RepoSdkPackage[];
  /** The advisory database gave no answer for a version it was asked about. A second read could. */
  advisoryReadFailed: boolean;
  /** Lockfile entries for x402 packages past the version limit. They were not compared. */
  versionsLeftOut: number;
  /** x402 packages without a release number that can be compared. */
  notPublished: NameList;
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

function addName(list: NameList, name: string): void {
  list.total++;
  if (list.first.length < NAMES_KEPT) list.first.push(name);
}

type SourceRead = { hits: (RepoPlace & { rule: AuditFinding })[]; count: Map<string, number>; cut: boolean; longLines: boolean; x402: boolean; ignores: number };

/** One source file: all rules, then the few lines to show for each. */
function* sourceSteps(path: string, bytes: Buffer, maxPerRule: number): Generator<void, SourceRead, void> {
  const text = bytes.toString("utf8");
  const { findings, cut, longLines } = yield* findingsSteps(path, text, maxPerRule);
  yield;
  const count = new Map<string, number>();
  const hits: SourceRead["hits"] = [];
  const lines = findings.length > 0 ? text.split(/\r?\n/) : [];
  for (const f of findings) {
    const n = (count.get(f.id) ?? 0) + 1;
    count.set(f.id, n);
    if (n > PLACES_KEPT) continue;
    // Copied: a slice would keep the whole file in memory for as long as the line is kept.
    const rawLine = Buffer.from((lines[f.line - 1] ?? "").slice(0, MAX_LINE_CHARS).trimStart().slice(0, RAW_LINE_CHARS)).toString();
    hits.push({ file: path, line: f.line, rawLine, rule: f });
  }
  yield;
  return { hits, count, cut, longLines, x402: mentionsX402(text), ignores: text.split("vet402-audit-ignore").length - 1 };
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
    filesCutAtMatchLimit: 0,
    filesWithLongLines: 0,
    rules: [],
    findingsTotal: 0,
    findingsElsewhere: 0,
    lockfilesRead: 0,
    lockfilesNotRead: { total: 0, first: [] },
    packages: [],
    advisoryReadFailed: false,
    versionsLeftOut: 0,
    notPublished: { total: 0, first: [] },
  };
  const skip = (reason: RepoSkipReason) => {
    out.skipped[reason] = (out.skipped[reason] ?? 0) + 1;
  };
  const rules = new Map<string, RepoRuleHits>();
  const versions = new Map<string, { pkg: SdkPackage; lockfile: string }>();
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
    addName(out.lockfilesNotRead, path);
    return false;
  };

  const rulesClock = new WorkClock(limits.rulesTimeoutMs);
  const lockfilesClock = new WorkClock(limits.lockfilesTimeoutMs);

  const readLockfile = async (path: string, bytes: Buffer) => {
    try {
      const read = await lockfilesClock.run(parseLockfileSteps(path.slice(path.lastIndexOf("/") + 1), bytes.toString("utf8")), limits.lockfileTimeoutMs);
      out.versionsLeftOut += read.leftOut;
      for (const pkg of read.packages) {
        const key = `${pkg.ecosystem}:${pkg.name}@${pkg.version}`;
        if (versions.has(key)) continue;
        if (versions.size >= limits.maxVersions) out.versionsLeftOut++;
        else versions.set(key, { pkg, lockfile: path });
      }
      for (const p of read.notPublished) if (notPublished.size < limits.maxVersions) notPublished.add(p.name);
      out.lockfilesRead++;
    } catch {
      addName(out.lockfilesNotRead, path);
    }
  };

  const readSource = async (path: string, bytes: Buffer) => {
    if (out.findingsTotal >= limits.maxFindings) return skip("match_count_limit");
    if (rulesClock.left <= 0) return skip("total_time_limit");
    if (bytes.includes(0)) return skip("not_text");
    let read: SourceRead;
    try {
      read = await rulesClock.run(sourceSteps(path, bytes, limits.maxPerRuleInFile), limits.fileTimeoutMs);
    } catch (error) {
      if (!(error instanceof TimeLimitReached)) throw error;
      return skip("rule_time_limit");
    }
    out.filesChecked++;
    out.ignoreComments += read.ignores;
    if (read.cut) out.filesCutAtMatchLimit++;
    if (read.x402) out.x402Files++;
    if (read.x402 && read.longLines) out.filesWithLongLines++;
    for (const [id, n] of read.count) {
      if (!read.x402) {
        out.findingsElsewhere += n;
        continue;
      }
      out.findingsTotal += n;
      let row = rules.get(id);
      for (const h of read.hits) {
        if (h.rule.id !== id) continue;
        if (!row) rules.set(id, (row = { id, severity: h.rule.severity, whatHappens: h.rule.whatHappens, fix: h.rule.fix, count: 0, places: [] }));
        if (row.places.length < PLACES_KEPT) row.places.push({ file: h.file, line: h.line, rawLine: h.rawLine });
      }
      row!.count += n;
    }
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
        async file(path, bytes) {
          if (expired()) throw new ArchiveStop("time_limit");
          if (lockfileKind(path.slice(path.lastIndexOf("/") + 1)) !== null) await readLockfile(path, bytes);
          else await readSource(path, bytes);
        },
        ignored(reason, path) {
          // A linked lockfile is a lockfile that was not read, and the repository does not count as one without it.
          if (path !== null && lockfileKind(path.slice(path.lastIndexOf("/") + 1)) !== null && lockfileApplies(path, repo.path)) addName(out.lockfilesNotRead, path);
          if (path === null || inFolder(path) !== null) skip(reason);
        },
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

  out.rules = [...rules.values()];
  out.notPublished = { total: notPublished.size, first: [...notPublished].slice(0, NAMES_KEPT) };
  const rows = [...versions.values()];
  const read = await compareWithAdvisories(rows.map((r) => r.pkg), {
    fetch: deps.fetch,
    timeoutMs: limits.advisoryTimeoutMs,
    maxPackages: limits.maxPackages,
  });
  out.advisoryReadFailed = read.slice(0, limits.maxPackages).some((r) => r.status === "unread");
  out.packages = read.map((r, i) => ({ ...r, lockfile: rows[i].lockfile }));
  return out;
}
