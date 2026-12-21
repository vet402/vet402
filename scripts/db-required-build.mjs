// vercel.json の buildCommand。Vercel の本番ビルド（VERCEL_ENV=production）でだけ、
// next build の前に scripts/db-required.ts を走らせる。preview は next build だけ。
// CI と手元は package.json の "next build" のまま。
// DB_REQUIRED_GATE=enforce のときだけ --enforce。既定は observe。
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** @param {Record<string, string | undefined>} [env] */
export function shouldRunDbRequiredGate(env = process.env) {
  return env.VERCEL_ENV === "production";
}

/** @param {Record<string, string | undefined>} [env] */
export function dbRequiredGateArgs(env = process.env) {
  return env.DB_REQUIRED_GATE === "enforce" ? ["--enforce"] : [];
}

function run(command, args) {
  const r = spawnSync(command, args, { stdio: "inherit", cwd: ROOT, env: process.env });
  if (r.error) {
    console.error(r.error.message);
    process.exit(1);
  }
  return r.status ?? 1;
}

function main() {
  if (shouldRunDbRequiredGate(process.env)) {
    const tsx = join(ROOT, "node_modules/.bin/tsx");
    const gate = run(tsx, [join(ROOT, "scripts/db-required.ts"), ...dbRequiredGateArgs(process.env)]);
    if (process.env.DB_REQUIRED_GATE === "enforce" && gate !== 0) {
      process.exit(gate);
    }
  }
  const require = createRequire(import.meta.url);
  const nextBin = require.resolve("next/dist/bin/next");
  const status = run(process.execPath, [nextBin, "build", ...process.argv.slice(2)]);
  process.exit(status);
}

const invokedDirectly = Boolean(process.argv[1]?.endsWith("db-required-build.mjs"));
if (invokedDirectly) main();
