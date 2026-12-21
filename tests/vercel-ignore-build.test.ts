// ============================================================
// Vercel の Ignored Build Step（scripts/vercel-ignore-build.mjs・2026-12-22 Vercel の請求）。
// 本番は常にビルドする。preview は、commit の文に [preview] があるときだけ作る。
// 分からないとき（環境・枝・commit の文が無い）は必ずビルドする。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decide } from "../scripts/vercel-ignore-build.mjs";

const SCRIPT = join(process.cwd(), "scripts/vercel-ignore-build.mjs");
const PREVIEW = { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/x", VERCEL_GIT_COMMIT_MESSAGE: "feat: a page" };

test("vercel.json の ignoreCommand がこのスクリプトを呼ぶ", () => {
  const cfg = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8"));
  assert.equal(cfg.ignoreCommand, "node scripts/vercel-ignore-build.mjs");
});

test("本番・main・環境や枝が不明なときは必ずビルドする", () => {
  assert.equal(decide({ ...PREVIEW, VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main" }).skip, false);
  assert.equal(decide({ ...PREVIEW, VERCEL_ENV: "production" }).skip, false);
  assert.equal(decide({ ...PREVIEW, VERCEL_GIT_COMMIT_REF: "main" }).skip, false);
  assert.equal(decide({ ...PREVIEW, VERCEL_GIT_COMMIT_REF: "" }).skip, false);
  assert.equal(decide({}).skip, false);
});

test("preview: [preview] があれば作り、無ければ飛ばす。commit の文が分からなければ作る", () => {
  assert.equal(decide(PREVIEW).skip, true);
  assert.equal(decide({ ...PREVIEW, VERCEL_GIT_COMMIT_MESSAGE: "feat: a page [preview]" }).skip, false);
  assert.equal(decide({ ...PREVIEW, VERCEL_GIT_COMMIT_MESSAGE: "" }).skip, false);
});

test("CI の production build は pull request ごとに next build を回す（preview の代わりの関門）", () => {
  const ci = readFileSync(join(process.cwd(), ".github/workflows/ci.yml"), "utf8");
  assert.match(ci, /pull_request/);
  assert.match(ci, /production build/i);
});

test("スクリプトの終了コード: 飛ばすは 0、ビルドは 1", () => {
  const run = (env: Record<string, string>) =>
    spawnSync("node", [SCRIPT], { env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", ...env }, stdio: "ignore" }).status;
  assert.equal(run(PREVIEW), 0);
  assert.equal(run({ ...PREVIEW, VERCEL_GIT_COMMIT_MESSAGE: "x [preview]" }), 1);
  assert.equal(run({ ...PREVIEW, VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main" }), 1);
});
