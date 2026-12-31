// ============================================================
// MCP check_github_repo（2026-12-23・J3 #21・#23）。鍵なし・読むだけ。
//
// 公開 GitHub リポの URL を受け、受け取りコードの静的な規則の当たりと、lockfile にある x402 の SDK の版を
// 公表済みの脆弱性（OSV）と突き合わせた結果を返す。中身は src/lib/seller-repo。
// 外へ出る先は github.com・codeload.github.com・api.osv.dev の 3 つだけ。GitHub や OSV に届かなくても
// vet402 の障害（503）には数えない（state.unavailable を立てない）。
// DB に書かない。公開の記録・売り手の判定には影響しない。
// ============================================================
import type { ToolRegistrar } from "./register";
import { z } from "zod";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { checkRepo, resolveRepo, type RepoCheck, type RepoCheckDeps, type RepoSkipReason } from "@/lib/seller-repo/check";
import { RepoReadError, type ResolvedRepo } from "@/lib/seller-repo/github";
import { parseRepoTarget } from "@/lib/seller-repo/target";
import { safeExcerpt, safeRepoText, safeVersion } from "@/lib/seller-repo/excerpt";
import { completeHttpsUrl } from "@/lib/ids/url-text";
import { listRequired } from "./required-args";
import { ERROR_TEXT, INPUT_TEXT, OUTPUT_TEXT, TOOL_TEXT } from "./text";

export const CHECK_GITHUB_REPO_TOOL = "check_github_repo" as const;
/** Each call can download up to 64 MB, so this tool has its own low bucket. */
export const CHECK_GITHUB_REPO_PER_MIN = 6;

/** Same ceiling as the other tools (MAX_STRUCTURED_BYTES in tools.ts): the answer is sent twice in one response. */
const MAX_OUTPUT_BYTES = 7_000;

export const checkGithubRepoInput = z
  .object({
    url: z.string().max(4096).optional().describe(INPUT_TEXT.repo_url),
    ref: z.string().max(400).optional().describe(INPUT_TEXT.repo_ref),
    path: z.string().max(400).optional().describe(INPUT_TEXT.repo_path),
  })
  .strict()
  .meta(listRequired("url"));

const count = z.number().int().min(0);

export const checkGithubRepoOutput = z
  .object({
    repository: z.string(),
    ref: z.string().nullable(),
    commit: z.string(),
    path: z.string().nullable(),
    commit_origin: z.enum(["branch_or_tag", "not_confirmed"]),
    source_base_url: z.string(),
    status: z.enum(["read", "partly_read", "no_code_read"]),
    summary: z.string(),
    files: z
      .object({
        checked: count,
        with_x402_code: count,
        skipped: count,
        skipped_by_reason: z.array(
          z
            .object({
              reason: z.enum([
                "test_file", "skipped_directory", "unsupported_language", "file_too_large", "file_count_limit",
                "rule_time_limit", "match_count_limit", "total_time_limit", "not_text", "symlink", "unsafe_path",
              ]),
              count,
            })
            .strict(),
        ),
        stopped_by: z.enum(["download_size_limit", "unpacked_size_limit", "entry_count_limit", "time_limit"]).nullable(),
        cut_at_match_limit: count,
        with_long_lines: count,
        ignore_comments: count,
      })
      .strict(),
    findings_total: count,
    findings_outside_x402_code: count,
    findings: z.array(
      z
        .object({
          rule: z.string(),
          severity: z.enum(["high", "medium", "low"]),
          count,
          what_happens: z.string(),
          fix: z.string(),
          places: z.array(z.object({ file: z.string(), line: z.number().int().min(1), excerpt: z.string() }).strict()),
        })
        .strict(),
    ),
    sdk: z
      .object({
        status: z.enum(["compared", "partly_compared", "not_compared", "no_comparable_version", "no_x402_package", "no_lockfile", "lockfile_not_read"]),
        packages_total: count,
        packages: z.array(
          z
            .object({
              name: z.string(),
              ecosystem: z.enum(["npm", "PyPI"]),
              version: z.string(),
              lockfile: z.string(),
              result: z.enum(["advisory_found", "none_published", "unread"]),
              advisories: z.array(
                z
                  .object({
                    id: z.string(),
                    aliases: z.array(z.string()),
                    url: z.string(),
                    severity: z.string().nullable(),
                    summary: z.string().nullable(),
                    fixed_in: z.array(z.string()),
                  })
                  .strict(),
              ),
            })
            .strict(),
        ),
        versions_left_out: count,
        lockfiles_read: count,
        lockfiles_not_read_total: count,
        lockfiles_not_read: z.array(z.string()),
        not_comparable_total: count,
        not_comparable: z.array(z.string()),
        source: z.string(),
      })
      .strict(),
    repo_text_untrusted: z.literal(true),
    repo_text_fields: z.array(z.string()),
    notes: z.array(z.string()),
    rules_url: z.string(),
    checked_at: z.string(),
    truncated: z.boolean(),
  })
  .strict();

/** A second read could see more, so the answer is not kept. Limits on size and count give the same answer each time. */
const worthARetry = (r: RepoCheck): boolean =>
  r.stoppedBy === "time_limit" || r.advisoryReadFailed || Boolean(r.skipped.rule_time_limit || r.skipped.total_time_limit);

export type CheckGithubRepoOutput = z.infer<typeof checkGithubRepoOutput>;
type Sdk = CheckGithubRepoOutput["sdk"];
type HasInstructions = (text: string) => boolean;

/** Fields whose text comes from the repository. No other field repeats it, and the summary does not either. */
export const REPO_TEXT_FIELDS = [
  "ref", "path", "findings.places.file", "findings.places.excerpt", "sdk.packages.name", "sdk.packages.version",
  "sdk.packages.lockfile", "sdk.lockfiles_not_read", "sdk.not_comparable",
] as const;

/** Reasons that leave code of the running seller unseen. Tests are left out on purpose and do not count. */
const LEFT_UNSEEN: ReadonlySet<RepoSkipReason> = new Set<RepoSkipReason>([
  "skipped_directory", "unsupported_language", "file_too_large", "file_count_limit", "rule_time_limit", "match_count_limit",
  "total_time_limit", "not_text", "symlink", "unsafe_path",
]);
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;
const RESULT_ORDER = { advisory_found: 0, unread: 1, none_published: 2 } as const;

/** The names of vet402's own tools, spelled in a repository, are there to make an agent call them. */
const TOOL_NAME = new RegExp(`\\b(?:${Object.keys(TOOL_TEXT).map((n) => n.replace(/_/g, "[ _-]")).join("|")})\\b`, "i");
const withToolNames = (has: HasInstructions): HasInstructions => (text) => TOOL_NAME.test(text) || has(text);

/** A full commit id holds no words. Every other ref is a name somebody chose. */
const shownRef = (ref: string | null, has: HasInstructions) =>
  ref === null || /^[0-9a-f]{40}$/.test(ref) ? ref : safeRepoText(ref, 200, withToolNames(has));

function sdkStatus(r: RepoCheck): Sdk["status"] {
  const gaps = r.lockfilesNotRead.total > 0 || r.stoppedBy !== null;
  if (r.packages.length > 0) {
    const unread = r.packages.filter((p) => p.status === "unread").length;
    if (unread === r.packages.length) return "not_compared";
    return unread > 0 || gaps || r.notPublished.total > 0 || r.versionsLeftOut > 0 ? "partly_compared" : "compared";
  }
  if (gaps) return "lockfile_not_read";
  if (r.lockfilesRead === 0) return "no_lockfile";
  return r.notPublished.total > 0 ? "no_comparable_version" : "no_x402_package";
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const SDK_SENTENCE: Record<Sdk["status"], string> = {
  compared: "No published advisory was found for the x402 package versions in the lockfiles.",
  partly_compared: "No published advisory was found for the x402 package versions that could be compared. Some could not be compared.",
  not_compared: "The advisory database could not be read, so the x402 package versions were not compared.",
  no_comparable_version: "The lockfiles name x402 packages without a release number that can be compared, so nothing was compared.",
  no_x402_package: "The lockfiles that were read name no x402 package.",
  no_lockfile: "No lockfile was found, so x402 package versions are unknown.",
  lockfile_not_read: "A lockfile could not be read, so x402 package versions are unknown.",
};

/** Built from counts and fixed sentences. It repeats no text from the repository. */
function summaryOf(out: CheckGithubRepoOutput, r: RepoCheck): string {
  const s: string[] = [];
  const atLeast = out.files.cut_at_match_limit > 0 || r.skipped.match_count_limit ? "at least " : "";
  if (out.status === "no_code_read") s.push("No file the rules can read was found, so nothing is known about the code.");
  else {
    s.push(`The rules read ${plural(out.files.checked, "file")}, ${out.files.with_x402_code} with x402 code, and matched ${atLeast}${plural(out.findings_total, "line")} there.`);
    if (out.files.with_x402_code === 0) s.push("No x402 code was seen, so this says nothing about a seller.");
  }
  if (atLeast) s.push("A limit on the number of matches was reached, so the counts are too low and some files may be unread.");
  if (out.files.stopped_by !== null) s.push("Reading stopped at a limit, so part of the repository was not seen.");
  if (r.filesWithLongLines > 0) s.push(`${plural(r.filesWithLongLines, "file")} with x402 code ${r.filesWithLongLines === 1 ? "has" : "have"} lines over 2,000 characters, and the rest of those lines was not read.`);
  if (r.skipped.rule_time_limit || r.skipped.total_time_limit) s.push("Some files were left out because reading them took too long.");
  const unseen = out.files.skipped_by_reason.reduce((n, x) => n + (LEFT_UNSEEN.has(x.reason) ? x.count : 0), 0);
  if (unseen > 0) s.push(`${plural(unseen, "file")} that may hold seller code ${unseen === 1 ? "was" : "were"} not read. files.skipped_by_reason says why.`);
  const bad = r.packages.filter((p) => p.status === "advisory_found").length;
  if (bad === 0) s.push(SDK_SENTENCE[out.sdk.status]);
  else {
    s.push(`Published advisories cover ${plural(bad, "x402 package version")} in the lockfiles. sdk.packages names ${bad === 1 ? "it" : "them"}.`);
    if (out.sdk.status === "partly_compared") s.push("Other versions could not be compared.");
  }
  if (out.commit_origin === "not_confirmed") {
    s.push("vet402 saw no branch or tag of this repository that points at this commit, and did not check whether one of them contains it. It may belong to a fork, and somebody else may have written it.");
  }
  return s.join(" ");
}

/** How many rows of each list are shown. The first size that fits is used, so an answer is measured a few times at most. */
const SIZES = [
  { places: 5, packages: 24, advisories: 5, names: 20 },
  { places: 5, packages: 12, advisories: 5, names: 10 },
  { places: 3, packages: 8, advisories: 5, names: 5 },
  { places: 3, packages: 4, advisories: 3, names: 3 },
  { places: 2, packages: 4, advisories: 2, names: 3 },
  { places: 1, packages: 3, advisories: 2, names: 2 },
  { places: 1, packages: 1, advisories: 1, names: 1 },
  { places: 0, packages: 1, advisories: 1, names: 0 },
] as const;

function sized(full: CheckGithubRepoOutput, n: (typeof SIZES)[number]): CheckGithubRepoOutput {
  let cut = false;
  const first = <T>(list: readonly T[], max: number, total = list.length): T[] => {
    if (total > max) cut = true;
    return list.slice(0, max);
  };
  const { sdk } = full;
  const out: CheckGithubRepoOutput = {
    ...full,
    findings: full.findings.map((f) => ({ ...f, places: first(f.places, n.places) })),
    sdk: {
      ...sdk,
      packages: first(sdk.packages, n.packages, sdk.packages_total).map((p) => ({ ...p, advisories: first(p.advisories, n.advisories) })),
      lockfiles_not_read: first(sdk.lockfiles_not_read, n.names, sdk.lockfiles_not_read_total),
      not_comparable: first(sdk.not_comparable, n.names, sdk.not_comparable_total),
    },
  };
  return { ...out, truncated: cut };
}

function fit(full: CheckGithubRepoOutput): CheckGithubRepoOutput {
  let out = full;
  for (const size of SIZES) {
    out = sized(full, size);
    if (Buffer.byteLength(JSON.stringify(out), "utf8") <= MAX_OUTPUT_BYTES) break;
  }
  return out;
}

export function repoCheckOutput(r: RepoCheck, hasText: HasInstructions): CheckGithubRepoOutput {
  const has = withToolNames(hasText);
  const skipped = (Object.entries(r.skipped) as [RepoSkipReason, number][])
    .map(([reason, n]) => ({ reason, count: n }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
  const partly = r.stoppedBy !== null || r.filesCutAtMatchLimit > 0 || r.filesWithLongLines > 0 || r.versionsLeftOut > 0 || skipped.some((s) => LEFT_UNSEEN.has(s.reason));
  const name = `${r.repo.owner}/${r.repo.repo}`;
  const out: CheckGithubRepoOutput = {
    repository: name,
    ref: shownRef(r.repo.ref, has),
    commit: r.repo.commit,
    path: r.repo.path === null ? null : safeRepoText(r.repo.path, 300, has),
    commit_origin: r.repo.origin,
    source_base_url: `https://github.com/${name}/blob/${r.repo.commit}/`,
    status: r.filesChecked === 0 ? "no_code_read" : partly ? "partly_read" : "read",
    summary: "",
    files: {
      checked: r.filesChecked,
      with_x402_code: r.x402Files,
      skipped: skipped.reduce((n, s) => n + s.count, 0),
      skipped_by_reason: skipped,
      stopped_by: r.stoppedBy,
      cut_at_match_limit: r.filesCutAtMatchLimit,
      with_long_lines: r.filesWithLongLines,
      ignore_comments: r.ignoreComments,
    },
    findings_total: r.findingsTotal,
    findings_outside_x402_code: r.findingsElsewhere,
    findings: [...r.rules]
      .sort(
        (a, b) =>
          SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
          b.count - a.count ||
          a.id.localeCompare(b.id),
      )
      .map((f) => ({
        rule: f.id,
        severity: f.severity,
        count: f.count,
        what_happens: f.whatHappens,
        fix: f.fix,
        places: f.places.map((p) => ({ file: safeRepoText(p.file, 200, has), line: p.line, excerpt: safeExcerpt(p.rawLine, has) })),
      })),
    sdk: {
      status: sdkStatus(r),
      packages_total: r.packages.length,
      packages: [...r.packages]
        .sort(
          (a, b) =>
            RESULT_ORDER[a.status] - RESULT_ORDER[b.status] ||
            a.name.localeCompare(b.name) ||
            a.lockfile.localeCompare(b.lockfile),
        )
        .slice(0, SIZES[0].packages)
        .map((p) => ({
          name: safeRepoText(p.name, 120, has),
          ecosystem: p.ecosystem,
          version: safeVersion(p.version),
          lockfile: safeRepoText(p.lockfile, 200, has),
          result: p.status,
          advisories: p.advisories.slice(0, SIZES[0].advisories).map((a) => ({
            id: a.id,
            aliases: a.aliases,
            url: a.url,
            severity: a.severity,
            summary: a.summary === null ? null : safeRepoText(a.summary, 160, hasText),
            fixed_in: a.fixedIn,
          })),
        })),
      versions_left_out: r.versionsLeftOut,
      lockfiles_read: r.lockfilesRead,
      lockfiles_not_read_total: r.lockfilesNotRead.total,
      lockfiles_not_read: r.lockfilesNotRead.first.map((f) => safeRepoText(f, 200, has)),
      not_comparable_total: r.notPublished.total,
      not_comparable: r.notPublished.first.map((n) => safeRepoText(n, 120, has)),
      source: "https://osv.dev",
    },
    repo_text_untrusted: true,
    repo_text_fields: [...REPO_TEXT_FIELDS],
    notes: [OUTPUT_TEXT.repo_rules_note, OUTPUT_TEXT.repo_unseen_note, OUTPUT_TEXT.repo_text_note],
    rules_url: "https://github.com/vet402/vet402/blob/main/docs/seller-ci.md",
    checked_at: r.checkedAt,
    truncated: false,
  };
  out.summary = summaryOf(out, r);
  return fit(out);
}

/** One check can unpack 300 MB and compute for seconds, so one server runs two at a time. Others are told to come back. */
const MAX_RUNNING = 2;
export const BUSY_RETRY_AFTER_SECONDS = 20;
let runningChecks = 0;

class RepoCheckBusy extends Error {}

async function withSlot<T>(run: () => Promise<T>): Promise<T> {
  if (runningChecks >= MAX_RUNNING) throw new RepoCheckBusy("repo_check_busy");
  runningChecks++;
  try {
    return await run();
  } finally {
    runningChecks--;
  }
}

type Checked = { value: CheckGithubRepoOutput; keep: boolean };

/** Finished answers by commit and folder. An answer that a second read could complete is not kept. */
export class RepoCheckCache {
  private readonly done = new Map<string, { at: number; value: CheckGithubRepoOutput }>();
  private readonly running = new Map<string, Promise<Checked>>();
  constructor(
    private readonly nowMs: () => number = Date.now,
    private readonly ttlMs = 10 * 60_000,
    private readonly max = 100,
  ) {}
  /** refText: how a branch name is shown, since two names can point at the same commit. */
  async read(repo: ResolvedRepo, refText: (ref: string | null) => string | null, run: () => Promise<Checked>): Promise<CheckGithubRepoOutput> {
    // The origin is part of the answer, and the same commit can be asked for by id or by branch.
    const key = `${`${repo.owner}/${repo.repo}`.toLowerCase()}@${repo.commit}:${repo.origin}:${repo.path ?? ""}`;
    const hit = this.done.get(key);
    if (hit && this.nowMs() - hit.at < this.ttlMs) return { ...hit.value, ref: refText(repo.ref) };
    this.done.delete(key);
    let job = this.running.get(key);
    if (!job) {
      job = run().finally(() => this.running.delete(key));
      this.running.set(key, job);
    }
    const { value, keep } = await job;
    if (keep) {
      this.done.set(key, { at: this.nowMs(), value });
      while (this.done.size > this.max) this.done.delete(this.done.keys().next().value!);
    }
    return { ...value, ref: refText(repo.ref) };
  }
}

const processCache = new RepoCheckCache();

export type CheckGithubRepoDeps = RepoCheckDeps & { cache?: RepoCheckCache | null };

type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

function fail(code: keyof typeof ERROR_TEXT, extra: Record<string, number> = {}): ToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: code, message: ERROR_TEXT[code], ...extra }) }] };
}

export async function runCheckGithubRepo(
  args: { url?: string; ref?: string; path?: string },
  deps: CheckGithubRepoDeps,
  has: HasInstructions,
): Promise<ToolResult> {
  if (!args.url?.trim()) return fail("invalid_repo_url");
  const target = parseRepoTarget({ ...args, url: completeHttpsUrl(args.url) });
  if ("error" in target) return fail(target.error);
  try {
    const repo = await resolveRepo(target, deps);
    const run = () =>
      withSlot<Checked>(async () => {
        const r = await checkRepo(repo, deps);
        return { value: repoCheckOutput(r, has), keep: !worthARetry(r) };
      });
    const out = await (deps.cache ? deps.cache.read(repo, (ref) => shownRef(ref, has), run) : run().then((c) => c.value));
    return { structuredContent: out, content: [{ type: "text", text: JSON.stringify(out) }] };
  } catch (error) {
    if (error instanceof RepoReadError) return fail(error.code);
    if (error instanceof RepoCheckBusy) return fail("repo_check_busy", { retry_after_seconds: BUSY_RETRY_AFTER_SECONDS });
    logServerErrorSafe(`mcp.${CHECK_GITHUB_REPO_TOOL}`, error);
    return fail("repo_check_failed");
  }
}

export function registerCheckGithubRepoTool(server: ToolRegistrar, deps: CheckGithubRepoDeps | undefined, has: HasInstructions): void {
  const text = TOOL_TEXT.check_github_repo;
  server.registerTool(
    CHECK_GITHUB_REPO_TOOL,
    {
      title: text.title,
      description: text.description,
      inputSchema: checkGithubRepoInput,
      outputSchema: checkGithubRepoOutput,
      annotations: { title: text.title, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args) => runCheckGithubRepo(args, deps ?? { cache: processCache }, has),
  );
}
