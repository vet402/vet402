import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/solana-web3-v1-oracle");
const CLI = path.join(FIXTURE_DIR, "oracle-cli.mjs");
const ORACLE_SPL_TOKEN_READY = path.join(
  FIXTURE_DIR,
  "node_modules",
  "@solana",
  "spl-token",
  "package.json",
);
const ORACLE_CI_LOCK = path.join(FIXTURE_DIR, ".oracle-npm-ci.lock");

function sleepMs(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    /* spin */
  }
}

function oracleDepsReady() {
  return existsSync(ORACLE_SPL_TOKEN_READY);
}

function ensureOracleDeps() {
  if (oracleDepsReady()) return;

  let ownsLock = false;
  for (let i = 0; i < 600; i++) {
    if (!existsSync(ORACLE_CI_LOCK) && oracleDepsReady()) return;
    if (existsSync(ORACLE_CI_LOCK)) {
      sleepMs(50);
      continue;
    }
    try {
      mkdirSync(ORACLE_CI_LOCK);
      ownsLock = true;
      break;
    } catch (e) {
      if (/** @type {NodeJS.ErrnoException} */ (e).code !== "EEXIST") throw e;
      sleepMs(50);
    }
  }
  if (!ownsLock) {
    if (oracleDepsReady()) return;
    throw new Error("solana-web3-v1-oracle npm ci lock timeout");
  }

  try {
    if (!oracleDepsReady()) {
      const r = spawnSync("npm", ["ci"], {
        cwd: FIXTURE_DIR,
        encoding: "utf8",
        stdio: "pipe",
        env: { ...process.env, NPM_CONFIG_IGNORE_SCRIPTS: "true" },
      });
      if (r.status !== 0) {
        throw new Error(`solana-web3-v1-oracle npm ci failed: ${r.stderr || r.stdout}`);
      }
    }
  } finally {
    try {
      rmSync(ORACLE_CI_LOCK, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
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