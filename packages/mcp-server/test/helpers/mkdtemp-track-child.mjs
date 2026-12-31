import { rmSync } from "node:fs";

const dirs = [];

export function trackMkdtempChild(dir) {
  dirs.push(dir);
  return dir;
}

function cleanup() {
  for (const d of dirs) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* race */
    }
  }
}

process.on("exit", cleanup);
process.once("SIGINT", () => {
  cleanup();
  process.exit(130);
});
process.once("SIGTERM", () => {
  cleanup();
  process.exit(143);
});