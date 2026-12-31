import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dirs = [];
let exitHooked = false;

function ensureExitHook() {
  if (exitHooked) return;
  exitHooked = true;
  const cleanup = () => {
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
  };
  process.on("exit", cleanup);
}

export function testMkdtemp(prefix) {
  ensureExitHook();
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

export function trackMkdtemp(dir) {
  ensureExitHook();
  dirs.push(dir);
  return dir;
}