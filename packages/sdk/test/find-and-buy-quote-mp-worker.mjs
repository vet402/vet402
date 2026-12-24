import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = process.argv[2];
const child = join(fileURLToPath(new URL(".", import.meta.url)), "find-and-buy-quote-mp-child.mjs");

mkdirSync(join(root, "spend"), { recursive: true });
const qOut = spawnSync(process.execPath, [child, root, ""], { encoding: "utf8", timeout: 30_000 });
if (qOut.status !== 0) process.exit(1);
const quoteId = qOut.stdout.trim();
if (!quoteId) {
  console.error("no quote id");
  process.exit(1);
}

const a = spawnSync(process.execPath, [child, root, quoteId], { encoding: "utf8", timeout: 30_000 });
const b = spawnSync(process.execPath, [child, root, quoteId], { encoding: "utf8", timeout: 30_000 });
if (a.status !== 0 || b.status !== 0) process.exit(1);
const signs = Number(a.stdout.trim()) + Number(b.stdout.trim());
if (signs !== 1) {
  console.error(`expected 1 sign got ${signs}`);
  process.exit(1);
}