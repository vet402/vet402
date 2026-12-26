import { mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = process.argv[2];
const child = join(fileURLToPath(new URL(".", import.meta.url)), "find-and-buy-quote-mp-child.mjs");

function startChild(roundDir, quoteId, startFile) {
  return new Promise((resolveReady, reject) => {
    const proc = spawn(process.execPath, [child, roundDir, quoteId, startFile], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let ready = false;
    proc.stdout.on("data", (c) => { stdout += c; });
    proc.stderr.on("data", (c) => {
      stderr += c;
      if (!ready && stderr.includes("ready\n")) {
        ready = true;
        resolveReady({
          wait: () => new Promise((res, rej) => {
            proc.on("error", rej);
            proc.on("close", (code) => {
              if (code !== 0) rej(new Error(stderr || stdout || `exit ${code}`));
              else res(stdout.trim());
            });
          }),
        });
      }
    });
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (!ready) reject(new Error(stderr || stdout || `exit ${code} before ready`));
    });
  });
}

for (let i = 0; i < 50; i += 1) {
  const roundDir = join(root, `round-${i}`);
  mkdirSync(join(roundDir, "spend"), { recursive: true });
  const startFile = join(roundDir, "start");
  const quoteStarter = await startChild(roundDir, "", startFile);
  writeFileSync(startFile, "0");
  const quoteId = await quoteStarter.wait();
  if (!quoteId) {
    console.error(`round ${i}: no quote id`);
    process.exit(1);
  }
  try {
    unlinkSync(startFile);
  } catch {
    /* ok */
  }
  const [a, b] = await Promise.all([
    startChild(roundDir, quoteId, startFile),
    startChild(roundDir, quoteId, startFile),
  ]);
  writeFileSync(startFile, "0");
  const [aOut, bOut] = await Promise.all([a.wait(), b.wait()]);
  const signs = Number(aOut) + Number(bOut);
  if (signs !== 1) {
    console.error(`round ${i}: expected 1 sign got ${signs}`);
    process.exit(1);
  }
}