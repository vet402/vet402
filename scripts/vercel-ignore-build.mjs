#!/usr/bin/env node
// Vercel Ignored Build Step (vercel.json "ignoreCommand"). Exit 0 = skip this build, exit 1 = build.
//
// Why (2026-12-22, Vercel bill): Build CPU was 12,772 minutes ($34.43) in one month, and preview
// builds of branches were about half of all builds. All preview URLs together
// got 37 requests in the 8 days to Dec 21, 2026.
// CI's "production build" job runs `next build` (type check included) on every push to a pull request
// and to main, so a build that breaks is still caught before merge.
//
// Rules, in order. Anything unclear builds (the safe side):
//   1. Only a preview of a branch other than main can be skipped. Production always builds.
//   2. A preview is built only when the commit message contains "[preview]".
//      To look at a page on a preview URL, put [preview] in the last commit message of the push.
//   3. No commit message in the environment: build.
//
// Before 2026-12-22 a preview was skipped only when nothing but tests, CI or scripts had changed.

/** @returns {{ skip: boolean, reason: string }} */
export function decide(env) {
  if (env.VERCEL_ENV !== "preview" || !env.VERCEL_GIT_COMMIT_REF || env.VERCEL_GIT_COMMIT_REF === "main") {
    return { skip: false, reason: `not a branch preview (env=${env.VERCEL_ENV ?? "unset"}, ref=${env.VERCEL_GIT_COMMIT_REF ?? "unset"})` };
  }
  const message = env.VERCEL_GIT_COMMIT_MESSAGE;
  if (!message) return { skip: false, reason: "commit message unknown" };
  if (message.includes("[preview]")) return { skip: false, reason: "[preview] in the commit message" };
  return { skip: true, reason: "no [preview] in the commit message" };
}

function main() {
  const { skip, reason } = decide(process.env);
  console.log(`ignore-build: ${skip ? "skip this preview" : "build"} (${reason})`);
  process.exit(skip ? 0 : 1);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
