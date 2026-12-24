import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = process.argv[2];
const worker = join(fileURLToPath(new URL(".", import.meta.url)), "find-and-buy-mp-child.mjs");

function runChild(roundDir, tag, startFile) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker, roundDir, tag, startFile], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    child.on("error", reject);
    child.on("close", (code) => {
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
  const [aOut, bOut] = await Promise.all([
    runChild(roundDir, "A", startFile),
    runChild(roundDir, "B", startFile),
  ]);
  const signs = Number(aOut) + Number(bOut);
  if (signs !== 1) {
    console.error(`round ${i}: expected 1 sign got ${signs}`);
    process.exit(1);
  }
}