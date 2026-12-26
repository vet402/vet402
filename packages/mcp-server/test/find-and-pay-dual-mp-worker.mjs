import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = process.argv[2];
const rounds = Number(process.argv[3] ?? "10");
const worker = join(fileURLToPath(new URL(".", import.meta.url)), "find-and-pay-mp-child.mjs");

function startChild(roundDir, startFile) {
  return new Promise((resolveReady, reject) => {
    const child = spawn(process.execPath, [worker, roundDir, startFile], { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let ready = false;
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => {
      stderr += c;
      if (!ready && stderr.includes("ready\n")) {
        ready = true;
        resolveReady({
          wait: () => new Promise((res, rej) => {
            child.on("error", rej);
            child.on("close", (code) => {
              if (code !== 0) rej(new Error(stderr || stdout || `exit ${code}`));
              else res(stdout.trim());
            });
          }),
        });
      }
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (!ready) reject(new Error(stderr || stdout || `exit ${code} before ready`));
    });
  });
}

for (let i = 0; i < rounds; i += 1) {
  const roundDir = join(root, `round-${i}`);
  mkdirSync(roundDir, { recursive: true });
  const startFile = join(roundDir, "start");
  const [a, b] = await Promise.all([startChild(roundDir, startFile), startChild(roundDir, startFile)]);
  writeFileSync(startFile, "0");
  const [aOut, bOut] = await Promise.all([a.wait(), b.wait()]);
  const signs = Number(aOut) + Number(bOut);
  if (signs !== 1) {
    console.error(`round ${i}: expected 1 sign got ${signs}`);
    process.exit(1);
  }
}