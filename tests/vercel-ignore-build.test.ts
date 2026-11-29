// ============================================================
// Vercel の Ignored Build Step（scripts/vercel-ignore-build.mjs・2026-11-29 Vercel の請求）。
// 本番は常にビルドする。preview は、前回の成功デプロイから tests/ .github/ .claude/ scripts/ ops/ だけが
// 変わったときだけ飛ばす。分からないとき（SHA が無い・GitHub が答えない・一覧が切れているかも）は必ずビルドする。
// ビルド機には .git が無い（.vercelignore）ので、変わったファイルは GitHub の compare API から読む。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { changedFiles, decide } from "../scripts/vercel-ignore-build.mjs";

const SCRIPT = join(process.cwd(), "scripts/vercel-ignore-build.mjs");
const PREV = "a".repeat(40);
const HEAD = "b".repeat(40);
const PREVIEW = { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/x" };
const GIT = { VERCEL_GIT_PREVIOUS_SHA: PREV, VERCEL_GIT_COMMIT_SHA: HEAD, VERCEL_GIT_REPO_OWNER: "vet402", VERCEL_GIT_REPO_SLUG: "vet402" };

test("vercel.json の ignoreCommand がこのスクリプトを呼ぶ", () => {
  const cfg = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8"));
  assert.equal(cfg.ignoreCommand, "node scripts/vercel-ignore-build.mjs");
});

test("本番・main・環境が不明なときは、試験だけの変更でも必ずビルドする", () => {
  const tests = ["tests/a.test.ts"];
  assert.equal(decide({ VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main" }, tests).skip, false);
  assert.equal(decide({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "main" }, tests).skip, false);
  assert.equal(decide({}, tests).skip, false);
});

test("preview: 試験・CI・agent 設定・scripts・ops だけなら飛ばす", () => {
  const files = ["tests/a.test.ts", ".github/workflows/ci.yml", ".claude/x.md", "scripts/x.mjs", "ops/n.md"];
  assert.equal(decide(PREVIEW, files).skip, true);
});

test("preview: 頁・部品・public・docs・content・packages・設定が1つでも変われば作る", () => {
  for (const f of ["src/components/x.tsx", "src/app/page.tsx", "public/a.svg", "docs/openapi.yaml", "content/r.md", "packages/rwa/a.ts", "vercel.json", "package.json", "package-lock.json", "next.config.ts", "README.md", "SKILL.md", "data/x.json"]) {
    assert.equal(decide(PREVIEW, ["tests/a.test.ts", f]).skip, false, f);
  }
});

test("preview: 一覧が無い・空・300件に届いた・[preview] のときはビルドする", () => {
  assert.equal(decide(PREVIEW, null).skip, false);
  assert.equal(decide(PREVIEW, []).skip, false);
  assert.equal(decide(PREVIEW, Array.from({ length: 300 }, (_, i) => `tests/t${i}.test.ts`)).skip, false);
  assert.equal(decide({ ...PREVIEW, VERCEL_GIT_COMMIT_MESSAGE: "tests only [preview]" }, ["tests/a.test.ts"]).skip, false);
});

test("changedFiles: GitHub の compare から名前（改名の前の名前も）を取る。ahead 以外・失敗・SHA の欠けは null", async () => {
  const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
  const ok = { status: "ahead", files: [{ filename: "tests/a.test.ts" }, { filename: "scripts/n.mjs", previous_filename: "src/app/old.tsx" }] };
  assert.deepEqual(await changedFiles(GIT, reply(200, ok)), ["tests/a.test.ts", "scripts/n.mjs", "src/app/old.tsx"]);
  assert.equal(await changedFiles(GIT, reply(403, { message: "rate limit" })), null);
  assert.equal(await changedFiles(GIT, reply(200, { status: "diverged", files: [] })), null);
  assert.equal(await changedFiles(GIT, reply(200, { status: "ahead" })), null);
  assert.equal(await changedFiles(GIT, async () => { throw new Error("network"); }), null);
  assert.equal(await changedFiles({ ...GIT, VERCEL_GIT_PREVIOUS_SHA: "" }, reply(200, ok)), null);
  assert.equal(await changedFiles({ ...GIT, VERCEL_GIT_PREVIOUS_SHA: "main;rm" }, reply(200, ok)), null);
});

/** 本物の node でスクリプトを走らせ、終了コード（0 = 飛ばす、1 = ビルド）を返す。GitHub は手元の偽物。 */
async function runWith(files: string[] | null, env: Record<string, string>): Promise<number> {
  const server = createServer((_req, res) => {
    if (files === null) {
      res.writeHead(500).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ status: "ahead", files: files.map((filename) => ({ filename })) }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  try {
    return await new Promise<number>((resolve) => {
      const child = spawn("node", [SCRIPT], {
        env: { NODE_ENV: "test", PATH: process.env.PATH ?? "", ...GIT, ...env, VERCEL_IGNORE_GITHUB_API: `http://127.0.0.1:${port}` },
        stdio: "ignore",
      });
      child.on("exit", (code) => resolve(code ?? -1));
    });
  } finally {
    server.close();
  }
}

test("スクリプトの終了コード: 試験だけの preview は 0、頁が変われば 1、GitHub が落ちていれば 1、本番は 1", async () => {
  assert.equal(await runWith(["tests/a.test.ts"], PREVIEW), 0);
  assert.equal(await runWith(["tests/a.test.ts", "src/app/page.tsx"], PREVIEW), 1);
  assert.equal(await runWith(null, PREVIEW), 1);
  assert.equal(await runWith(["tests/a.test.ts"], { VERCEL_ENV: "production", VERCEL_GIT_COMMIT_REF: "main" }), 1);
});
