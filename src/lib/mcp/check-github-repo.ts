// ============================================================
// MCP check_github_repo（2026-12-23・J3 #21・#23）。鍵なし・読むだけ。
//
// 公開 GitHub リポの URL を受け、受け取りコードの静的な規則の当たりと、lockfile にある x402 の SDK の版を
// 公表済みの脆弱性（OSV）と突き合わせた結果を返す。中身は src/lib/seller-repo。
// 外へ出る先は github.com・codeload.github.com・api.osv.dev の 3 つだけ。GitHub や OSV に届かなくても
// vet402 の障害（503）には数えない（state.unavailable を立てない）。
// DB に書かない。公開の記録・売り手の判定には影響しない。
// ============================================================
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { checkRepo, resolveRepo, type RepoCheck, type RepoCheckDeps, type RepoFinding, type RepoSkipReason } from "@/lib/seller-repo/check";
import { RepoReadError, type ResolvedRepo } from "@/lib/seller-repo/github";
import { parseRepoTarget } from "@/lib/seller-repo/target";
import { safeExcerpt, safeRepoText } from "@/lib/seller-repo/excerpt";
import { ERROR_TEXT, INPUT_TEXT, OUTPUT_TEXT, TOOL_TEXT } from "./text";

export const CHECK_GITHUB_REPO_TOOL = "check_github_repo" as const;
/** Each call can download up to 64 MB, so this tool has its own low bucket. */
export const CHECK_GITHUB_REPO_PER_MIN = 6;

const PLACES_PER_RULE = 5;
/** Same ceiling as the other tools (MAX_STRUCTURED_BYTES in tools.ts): the answer is sent twice in one response. */
const MAX_OUTPUT_BYTES = 7_000;

export const checkGithubRepoInput = z
  .object({
    url: z.string().max(4096).optional().describe(INPUT_TEXT.repo_url),
    ref: z.string().max(400).optional().describe(INPUT_TEXT.repo_ref),
    path: z.string().max(400).optional().describe(INPUT_TEXT.repo_path),
  })
  .strict();

const count = z.number().int().min(0);

export const checkGithubRepoOutput = z
  .object({
    repository: z.string(),
    ref: z.string().nullable(),
    commit: z.string(),
    path: z.string().nullable(),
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
                "rule_time_limit", "not_text", "symlink", "unsafe_path",
              ]),
              count,
            })
            .strict(),
        ),
        stopped_by: z.enum(["download_size_limit", "unpacked_size_limit", "entry_count_limit", "time_limit"]).nullable(),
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
        status: z.enum(["compared", "partly_compared", "not_compared", "no_x402_package_version", "no_lockfile", "lockfile_not_read"]),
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
        lockfiles_read: count,
        lockfiles_not_read: z.array(z.string()),
        not_published: z.array(z.string()),
        source: z.string(),
      })
      .strict(),
    repo_text_untrusted: z.literal(true),
    notes: z.array(z.string()),
    rules_url: z.string(),
    checked_at: z.string(),
    truncated: z.boolean(),
  })
  .strict();

export type CheckGithubRepoOutput = z.infer<typeof checkGithubRepoOutput>;
type HasInstructions = (text: string) => boolean;

const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 } as const;

const shownRef = (ref: string | null, has: HasInstructions) => (ref === null ? null : safeRepoText(ref, 200, has));

function groupByRule(findings: readonly RepoFinding[], has: HasInstructions): CheckGithubRepoOutput["findings"] {
  const rules = new Map<string, CheckGithubRepoOutput["findings"][number]>();
  for (const f of findings) {
    let row = rules.get(f.id);
    if (!row) rules.set(f.id, (row = { rule: f.id, severity: f.severity, count: 0, what_happens: f.whatHappens, fix: f.fix, places: [] }));
    row.count++;
    if (row.places.length < PLACES_PER_RULE) {
      row.places.push({ file: safeRepoText(f.file, 200, has), line: f.line, excerpt: safeExcerpt(f.rawLine, has) });
    }
  }
  return [...rules.values()].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.count - a.count);
}

function sdkStatus(r: RepoCheck): CheckGithubRepoOutput["sdk"]["status"] {
  if (r.packages.length > 0) {
    const unread = r.packages.filter((p) => p.status === "unread").length;
    if (unread === r.packages.length) return "not_compared";
    return unread > 0 || r.lockfilesNotRead.length > 0 || r.notPublished.length > 0 || r.stoppedBy !== null ? "partly_compared" : "compared";
  }
  if (r.lockfilesNotRead.length > 0 || r.stoppedBy !== null) return "lockfile_not_read";
  return r.lockfilesRead.length === 0 ? "no_lockfile" : "no_x402_package_version";
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function summaryOf(out: CheckGithubRepoOutput): string {
  const s: string[] = [];
  if (out.status === "no_code_read") s.push("No file the rules can read was found, so nothing is known about the code.");
  else {
    s.push(`The rules read ${plural(out.files.checked, "file")}, ${out.files.with_x402_code} with x402 code, and matched ${plural(out.findings_total, "line")} there.`);
    if (out.files.with_x402_code === 0) s.push("No x402 code was seen, so this says nothing about a seller.");
  }
  if (out.files.stopped_by !== null) s.push("Reading stopped at a limit, so part of the repository was not seen.");
  const bad = out.sdk.packages.filter((p) => p.result === "advisory_found").map((p) => `${p.name}@${p.version}`);
  const byStatus: Record<CheckGithubRepoOutput["sdk"]["status"], string> = {
    compared: "No published advisory was found for the x402 package versions in the lockfiles.",
    partly_compared: "No published advisory was found for the x402 package versions that could be compared. Some could not be compared.",
    not_compared: "The advisory database could not be read, so the x402 package versions were not compared.",
    no_x402_package_version: "The lockfiles hold no published x402 package version, so nothing was compared.",
    no_lockfile: "No lockfile was found, so x402 package versions are unknown.",
    lockfile_not_read: "A lockfile could not be read, so x402 package versions are unknown.",
  };
  s.push(bad.length > 0 ? `Published advisories cover ${bad.slice(0, 5).join(", ")}${bad.length > 5 ? " and others" : ""}.` : byStatus[out.sdk.status]);
  return s.join(" ");
}

/** Shortens lists until the answer fits. Counts stay, and packages with an advisory go last. */
function fit(out: CheckGithubRepoOutput): void {
  const size = () => Buffer.byteLength(JSON.stringify(out), "utf8");
  while (size() > MAX_OUTPUT_BYTES) {
    out.truncated = true;
    const longest = out.findings.reduce<CheckGithubRepoOutput["findings"][number] | null>(
      (best, f) => (f.places.length > 1 && (!best || f.places.length >= best.places.length) ? f : best),
      null,
    );
    if (longest) longest.places.pop();
    else if (out.sdk.lockfiles_not_read.length > 3) out.sdk.lockfiles_not_read.pop();
    else if (out.sdk.not_published.length > 3) out.sdk.not_published.pop();
    else if (out.sdk.packages.length > 4) out.sdk.packages.pop();
    else if (out.findings.length > 1) out.findings.pop();
    else if (out.sdk.packages.length > 0) out.sdk.packages.pop();
    else break;
  }
}

export function repoCheckOutput(r: RepoCheck, has: HasInstructions): CheckGithubRepoOutput {
  const skipped = (Object.entries(r.skipped) as [RepoSkipReason, number][]).map(([reason, n]) => ({ reason, count: n })).sort((a, b) => b.count - a.count);
  const partly =
    r.stoppedBy !== null || skipped.some((s) => ["file_too_large", "file_count_limit", "rule_time_limit", "not_text"].includes(s.reason));
  const rank = { advisory_found: 0, unread: 1, none_published: 2 } as const;
  const name = `${r.repo.owner}/${r.repo.repo}`;
  const out: CheckGithubRepoOutput = {
    repository: name,
    ref: shownRef(r.repo.ref, has),
    commit: r.repo.commit,
    path: r.repo.path === null ? null : safeRepoText(r.repo.path, 300, has),
    source_base_url: `https://github.com/${name}/blob/${r.repo.commit}/`,
    status: r.filesChecked === 0 ? "no_code_read" : partly ? "partly_read" : "read",
    summary: "",
    files: {
      checked: r.filesChecked,
      with_x402_code: r.x402Files,
      skipped: skipped.reduce((n, s) => n + s.count, 0),
      skipped_by_reason: skipped,
      stopped_by: r.stoppedBy,
      ignore_comments: r.ignoreComments,
    },
    findings_total: r.findings.length,
    findings_outside_x402_code: r.findingsElsewhere,
    findings: groupByRule(r.findings, has),
    sdk: {
      status: sdkStatus(r),
      packages_total: r.packages.length,
      packages: [...r.packages]
        .sort((a, b) => rank[a.status] - rank[b.status])
        .map((p) => ({
          name: safeRepoText(p.name, 120, has),
          ecosystem: p.ecosystem,
          version: p.version,
          lockfile: safeRepoText(p.lockfiles[0], 200, has),
          result: p.status,
          advisories: p.advisories.slice(0, 5).map((a) => ({
            id: a.id,
            aliases: a.aliases,
            url: a.url,
            severity: a.severity,
            summary: a.summary === null ? null : safeRepoText(a.summary, 160, has),
            fixed_in: a.fixedIn,
          })),
        })),
      lockfiles_read: r.lockfilesRead.length,
      lockfiles_not_read: r.lockfilesNotRead.slice(0, 20).map((f) => safeRepoText(f, 200, has)),
      not_published: r.notPublished.slice(0, 20).map((n) => safeRepoText(n, 120, has)),
      source: "https://osv.dev",
    },
    repo_text_untrusted: true,
    notes: [OUTPUT_TEXT.repo_rules_note, OUTPUT_TEXT.repo_unseen_note, OUTPUT_TEXT.repo_text_note],
    rules_url: "https://github.com/vet402/vet402/blob/main/docs/seller-ci.md",
    checked_at: r.checkedAt,
    truncated: r.lockfilesNotRead.length > 20 || r.notPublished.length > 20,
  };
  out.summary = summaryOf(out);
  fit(out);
  return out;
}

/** Finished answers by commit and folder. An answer with an unread part is not kept, so a retry reads again. */
export class RepoCheckCache {
  private readonly done = new Map<string, { at: number; value: CheckGithubRepoOutput }>();
  private readonly running = new Map<string, Promise<CheckGithubRepoOutput>>();
  constructor(
    private readonly nowMs: () => number = Date.now,
    private readonly ttlMs = 10 * 60_000,
    private readonly max = 100,
  ) {}
  /** refText: how a branch name is shown, since two names can point at the same commit. */
  async read(repo: ResolvedRepo, refText: (ref: string | null) => string | null, run: () => Promise<CheckGithubRepoOutput>): Promise<CheckGithubRepoOutput> {
    const key = `${`${repo.owner}/${repo.repo}`.toLowerCase()}@${repo.commit}:${repo.path ?? ""}`;
    const hit = this.done.get(key);
    if (hit && this.nowMs() - hit.at < this.ttlMs) return { ...hit.value, ref: refText(repo.ref) };
    this.done.delete(key);
    let job = this.running.get(key);
    if (!job) {
      job = run().finally(() => this.running.delete(key));
      this.running.set(key, job);
    }
    const value = await job;
    if (value.files.stopped_by === null && !value.files.skipped_by_reason.some((s) => s.reason === "rule_time_limit") && !value.sdk.packages.some((p) => p.result === "unread")) {
      this.done.set(key, { at: this.nowMs(), value });
      while (this.done.size > this.max) this.done.delete(this.done.keys().next().value!);
    }
    return { ...value, ref: refText(repo.ref) };
  }
}

const processCache = new RepoCheckCache();

export type CheckGithubRepoDeps = RepoCheckDeps & { cache?: RepoCheckCache | null };

type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };

function fail(code: keyof typeof ERROR_TEXT): ToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: code, message: ERROR_TEXT[code] }) }] };
}

export async function runCheckGithubRepo(
  args: { url?: string; ref?: string; path?: string },
  deps: CheckGithubRepoDeps,
  has: HasInstructions,
): Promise<ToolResult> {
  if (!args.url?.trim()) return fail("invalid_repo_url");
  const target = parseRepoTarget(args);
  if ("error" in target) return fail(target.error);
  try {
    const repo = await resolveRepo(target, deps);
    const run = async () => repoCheckOutput(await checkRepo(repo, deps), has);
    const out = await (deps.cache ? deps.cache.read(repo, (ref) => shownRef(ref, has), run) : run());
    return { structuredContent: out, content: [{ type: "text", text: JSON.stringify(out) }] };
  } catch (error) {
    if (error instanceof RepoReadError) return fail(error.code);
    logServerErrorSafe(`mcp.${CHECK_GITHUB_REPO_TOOL}`, error);
    return fail("repo_check_failed");
  }
}

export function registerCheckGithubRepoTool(server: McpServer, deps: CheckGithubRepoDeps | undefined, has: HasInstructions): void {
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
