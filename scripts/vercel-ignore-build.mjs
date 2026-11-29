#!/usr/bin/env node
// Vercel Ignored Build Step (vercel.json "ignoreCommand"). Exit 0 = skip this build, exit 1 = build.
//
// Why (2026-11-29, Vercel bill): preview builds of branches are about half of all builds
// (173 preview deployments in the 7 days to Nov 29, about 9.6 Build CPU minutes each).
// A push that changes only tests, CI, agent config or local scripts serves the same site
// as the preview that branch already has, so building it again buys nothing.
// CI's "production build" job still runs `next build` (type check included) on every push to a pull
// request and to main, so a type error in tests/ or scripts/ is still caught before merge.
//
// Rules, in order. Anything unclear builds (the safe side):
//   1. Only a preview of a branch other than main can be skipped. Production always builds.
//   2. A commit message containing "[preview]" always builds.
//   3. Vercel gives the SHA of this branch's last successful deployment (VERCEL_GIT_PREVIOUS_SHA).
//      The build machine has no .git (.vercelignore drops it), so the changed files come from
//      the GitHub compare API of this public repository. No SHA, an error, a timeout, a rate
//      limit or a list GitHub may have cut short: build.
//   4. If every changed file is under tests/, .github/, .claude/, scripts/ or ops/, skip.
//      Nothing under those paths is served or read by the site at runtime
//      (docs/, content/, public/ and packages/ are, so they always build).
//   5. Otherwise build.
//
// The branch keeps its last preview URL, which shows the same pages.

export const SKIPPABLE = /^(tests\/|\.github\/|\.claude\/|scripts\/|ops\/)/;
const GITHUB_COMPARE_LIMIT = 300; // the compare API lists at most 300 files

/** @returns {{ skip: boolean, reason: string }} */
export function decide(env, files) {
  if (env.VERCEL_ENV !== "preview" || env.VERCEL_GIT_COMMIT_REF === "main") {
    return { skip: false, reason: `not a branch preview (env=${env.VERCEL_ENV ?? "unset"}, ref=${env.VERCEL_GIT_COMMIT_REF ?? "unset"})` };
  }
  if ((env.VERCEL_GIT_COMMIT_MESSAGE ?? "").includes("[preview]")) return { skip: false, reason: "[preview] in the commit message" };
  if (!Array.isArray(files)) return { skip: false, reason: "changed files unknown" };
  if (files.length === 0) return { skip: false, reason: "no file changes (redeploy)" };
  if (files.length >= GITHUB_COMPARE_LIMIT) return { skip: false, reason: "file list may be cut short" };
  const site = files.find((f) => !SKIPPABLE.test(f));
  if (site) return { skip: false, reason: `site file changed: ${site}` };
  return { skip: true, reason: `only tests, CI or scripts changed (${files.length} files)` };
}

/** 前回の成功デプロイから今のコミットまでに変わったファイル。分からなければ null。 */
export async function changedFiles(env, fetchImpl = fetch) {
  const prev = env.VERCEL_GIT_PREVIOUS_SHA;
  const head = env.VERCEL_GIT_COMMIT_SHA;
  const owner = env.VERCEL_GIT_REPO_OWNER;
  const repo = env.VERCEL_GIT_REPO_SLUG;
  const sha = /^[0-9a-f]{7,40}$/;
  if (!prev || !head || !sha.test(prev) || !sha.test(head) || !owner || !repo) return null;
  const base = env.VERCEL_IGNORE_GITHUB_API ?? "https://api.github.com";
  const url = `${base}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/compare/${prev}...${head}`;
  try {
    const res = await fetchImpl(url, {
      headers: { accept: "application/vnd.github+json", "user-agent": "vercel-ignore-build (github.com/vet402/vet402)" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const body = await res.json();
    // ahead だけを数える（base が head の祖先でない＝履歴の書き換えは分からない扱い）。
    if (body?.status !== "ahead" && body?.status !== "identical") return null;
    if (!Array.isArray(body.files)) return null;
    const names = [];
    for (const f of body.files) {
      if (typeof f?.filename !== "string") return null;
      names.push(f.filename);
      if (typeof f.previous_filename === "string") names.push(f.previous_filename);
    }
    return names;
  } catch {
    return null;
  }
}

async function main() {
  const files = await changedFiles(process.env);
  const { skip, reason } = decide(process.env, files);
  console.log(`ignore-build: ${skip ? "skip this preview" : "build"} (${reason}; since ${process.env.VERCEL_GIT_PREVIOUS_SHA ?? "unset"})`);
  process.exit(skip ? 0 : 1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(() => process.exit(1));
}
