import { chmodSync, rmSync } from "node:fs";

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
      /* 下で権限を戻して再試行 */
    }
    try {
      chmodSync(d, 0o700);
      rmSync(d, { recursive: true, force: true });
    } catch {
      /* すでに無い */
    }
  }
}

process.on("exit", cleanup);