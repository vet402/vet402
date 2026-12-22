// vercel.json の buildCommand。Vercel の本番ビルド（VERCEL_ENV=production）でだけ、
// next build の前に scripts/db-required.ts を走らせる。preview は next build だけ。
// CI と手元は package.json の "next build" のまま。
// DB_REQUIRED_GATE=enforce のときだけ --enforce。既定は observe。
// observe では、関門の起動そのものに失敗しても（tsx が無い・起動できない・時間切れ）1行出して next build に進む。
// enforce のときだけ止める。node を起動できない・時間切れ・シグナルで終わったときは 2。
// 起動したあとの失敗は子の終了コードのまま（tsx が無いと node が 1 で終わる）。関門の 1/2 もそのまま。
// 関門の子プロセスは全体で 60 秒まで。
// next build 自体の起動失敗は今どおり止める。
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

export const GATE_TIMEOUT_MS = 60_000;

/**
 * 関門を1回走らせ、next build に進むかを返す。
 * @param {{ env?: Record<string, string | undefined>, command?: string, preArgs?: string[], script?: string, timeoutMs?: number }} [opts]
 * @returns {{ proceed: boolean, exitCode: number, line: string | null }}
 */
export function runDbRequiredGate(opts = {}) {
  const env = opts.env ?? process.env;
  // tsx の CLI は本体を孫の node で動かすので、時間切れの SIGKILL が親にしか届かず、孫が標準出力を握って残る。
  // node --import tsx で本体を直接の子にし、強制終了が本体に届くようにする。
  const command = opts.command ?? process.execPath;
  const preArgs = opts.preArgs ?? ["--import", "tsx"];
  const script = opts.script ?? join(ROOT, "scripts/db-required.ts");
  const timeoutMs = opts.timeoutMs ?? GATE_TIMEOUT_MS;
  const enforce = env.DB_REQUIRED_GATE === "enforce";
  const r = spawnSync(command, [...preArgs, script, ...dbRequiredGateArgs(env)], {
    stdio: "inherit",
    cwd: ROOT,
    env,
    timeout: timeoutMs,
    killSignal: "SIGKILL",
  });
  let failure = null;
  if (r.error) {
    const code = /** @type {NodeJS.ErrnoException} */ (r.error).code;
    failure = code === "ETIMEDOUT" ? `timed out after ${timeoutMs}ms` : `could not start (${code ?? "error"})`;
  } else if (r.signal) {
    failure = `killed by ${r.signal}`;
  }
  if (failure) {
    if (enforce) return { proceed: false, exitCode: 2, line: `db-required: gate ${failure} — stopping (enforce)` };
    return { proceed: true, exitCode: 0, line: `db-required: gate ${failure} — continuing to next build (observe)` };
  }
  const status = r.status ?? 1;
  if (enforce && status !== 0) return { proceed: false, exitCode: status, line: null };
  return { proceed: true, exitCode: 0, line: null };
}

function runNextBuild() {
  const require = createRequire(import.meta.url);
  const nextBin = require.resolve("next/dist/bin/next");
  const r = spawnSync(process.execPath, [nextBin, "build", ...process.argv.slice(2)], {
    stdio: "inherit",
    cwd: ROOT,
    env: process.env,
  });
  if (r.error) {
    console.error(r.error.message);
    return 1;
  }
  return r.status ?? 1;
}

function main() {
  if (shouldRunDbRequiredGate(process.env)) {
    const gate = runDbRequiredGate();
    if (gate.line) console.error(gate.line);
    if (!gate.proceed) process.exit(gate.exitCode);
  }
  process.exit(runNextBuild());
}

const invokedDirectly = Boolean(process.argv[1]?.endsWith("db-required-build.mjs"));
if (invokedDirectly) main();
