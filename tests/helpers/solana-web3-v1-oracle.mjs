import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/solana-web3-v1-oracle");
const CLI = path.join(FIXTURE_DIR, "oracle-cli.mjs");

function ensureOracleDeps() {
  const nm = path.join(FIXTURE_DIR, "node_modules", "@solana", "web3.js", "package.json");
  if (existsSync(nm)) return;
  const r = spawnSync("npm", ["ci"], { cwd: FIXTURE_DIR, encoding: "utf8", stdio: "pipe" });
  if (r.status !== 0) {
    throw new Error(`solana-web3-v1-oracle npm ci failed: ${r.stderr || r.stdout}`);
  }
}

/** @param {Record<string, unknown>} cmd */
export function runSolanaWeb3V1Oracle(cmd) {
  ensureOracleDeps();
  const r = spawnSync("node", [CLI], {
    cwd: FIXTURE_DIR,
    input: JSON.stringify(cmd),
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.status !== 0) {
    throw new Error(`v1 oracle failed: ${r.stderr || r.stdout || r.error?.message}`);
  }
  return JSON.parse(r.stdout);
}