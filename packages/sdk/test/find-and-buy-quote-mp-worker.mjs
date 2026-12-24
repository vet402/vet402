import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = process.argv[2];
const child = join(fileURLToPath(new URL(".", import.meta.url)), "find-and-buy-quote-mp-child.mjs");

function runChild(roundDir, quoteId, startFile) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [child, roundDir, quoteId, startFile], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (c) => { stdout += c; });
    proc.stderr.on("data", (c) => { stderr += c; });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code !== 0) reject(new Error(stderr || stdout || `exit ${code}`));
      else resolve(stdout.trim());
    });
  });
}

for (let i = 0; i < 50; i += 1) {
  const roundDir = join(root, `round-${i}`);
  mkdirSync(join(roundDir, "spend"), { recursive: true });
  const startFile = join(roundDir, "start");
  try {
    writeFileSync(startFile, "0", { flag: "wx" });
  } catch {
    writeFileSync(startFile, "0");
  }
  const qOut = spawnSync(process.execPath, [child, roundDir, "", startFile], { encoding: "utf8", timeout: 30_000 });
  if (qOut.status !== 0) {
    console.error(`round ${i}: quote failed`, qOut.stderr || qOut.stdout);
    process.exit(1);
  }
  const quoteId = qOut.stdout.trim();
  if (!quoteId) {
    console.error(`round ${i}: no quote id`);
    process.exit(1);
  }
  const [aOut, bOut] = await Promise.all([
    runChild(roundDir, quoteId, startFile),
    runChild(roundDir, quoteId, startFile),
  ]);
  const signs = Number(aOut) + Number(bOut);
  if (signs !== 1) {
    console.error(`round ${i}: expected 1 sign got ${signs}`);
    process.exit(1);
  }
}