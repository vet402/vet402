// scripts/db-required.ts の観測と enforce。接続文字列は出さない。
// DB が要る判定は tests/db-required.pg.test.ts。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const TSX = join(process.cwd(), "node_modules/.bin/tsx");
const SCRIPT = join(process.cwd(), "scripts/db-required.ts");
const BUILD = join(process.cwd(), "scripts/db-required-build.mjs");

function runRequired(args: string[], env: Record<string, string | undefined>) {
  return spawnSync(TSX, [SCRIPT, ...args], {
    encoding: "utf8",
    env: { NODE_ENV: "test", ...env, PATH: process.env.PATH },
  });
}

test("DATABASE_URL が無いとき --enforce 無しは表示して 0", () => {
  const r = runRequired([], { PATH: process.env.PATH ?? "" });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(`${r.stdout}${r.stderr}`, /unreadable|読めない|DATABASE_URL/i);
});

test("DATABASE_URL が無いとき --enforce は 2", () => {
  const r = runRequired(["--enforce"], { PATH: process.env.PATH ?? "" });
  assert.equal(r.status, 2, r.stderr + r.stdout);
});

test("出力に接続文字列を出さない", () => {
  const secret = "postgres://gateuser:gate-secret-do-not-print@127.0.0.1:1/gate_db";
  const r = runRequired(["--enforce"], {
    PATH: process.env.PATH ?? "",
    DATABASE_URL: secret,
  });
  const text = `${r.stdout}${r.stderr}`;
  assert.equal(text.includes("gate-secret-do-not-print"), false, text);
  assert.equal(text.includes(secret), false, text);
  assert.equal(r.status, 2, text);
});

test("Vercel の buildCommand は next build の前に関門を挟む", () => {
  const vercel = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8")) as {
    buildCommand?: string;
  };
  assert.equal(vercel.buildCommand, "node scripts/db-required-build.mjs");
  const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
    scripts: { build: string };
  };
  assert.equal(pkg.scripts.build, "next build");
});

test("VERCEL_ENV=production 以外では関門を走らせない判定", async () => {
  const { shouldRunDbRequiredGate } = await import("../scripts/db-required-build.mjs");
  assert.equal(shouldRunDbRequiredGate({}), false);
  assert.equal(shouldRunDbRequiredGate({ VERCEL_ENV: "preview" }), false);
  assert.equal(shouldRunDbRequiredGate({ VERCEL_ENV: "development" }), false);
  assert.equal(shouldRunDbRequiredGate({ VERCEL_ENV: "production" }), true);
});

test("DB_REQUIRED_GATE=enforce のときだけ --enforce", async () => {
  const { dbRequiredGateArgs } = await import("../scripts/db-required-build.mjs");
  assert.deepEqual(dbRequiredGateArgs({}), []);
  assert.deepEqual(dbRequiredGateArgs({ DB_REQUIRED_GATE: "observe" }), []);
  assert.deepEqual(dbRequiredGateArgs({ DB_REQUIRED_GATE: "enforce" }), ["--enforce"]);
});

test("build 入口のファイルがある", () => {
  readFileSync(BUILD, "utf8");
});
