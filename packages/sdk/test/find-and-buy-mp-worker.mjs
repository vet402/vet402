import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = process.argv[2];
const worker = join(fileURLToPath(new URL(".", import.meta.url)), "find-and-buy-mp-child.mjs");

for (let i = 0; i < 50; i += 1) {
  const roundDir = join(root, `round-${i}`);
  mkdirSync(join(roundDir, "spend"), { recursive: true });
  const a = spawnSync(process.execPath, [worker, roundDir, "A"], { encoding: "utf8", timeout: 30_000 });
  const b = spawnSync(process.execPath, [worker, roundDir, "B"], { encoding: "utf8", timeout: 30_000 });
  if (a.status !== 0 || b.status !== 0) process.exit(1);
  const signs = Number(a.stdout.trim()) + Number(b.stdout.trim());
  if (signs !== 1) {
    console.error(`round ${i}: expected 1 sign got ${signs}`);
    process.exit(1);
  }
}