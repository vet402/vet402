import { mkdtempSync, rmSync } from "node:fs";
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
        /* race */
      }
    }
  };
  process.on("exit", cleanup);
  process.once("SIGINT", () => {
    cleanup();
    process.exit(130);
  });
  process.once("SIGTERM", () => {
    cleanup();
    process.exit(143);
  });
}

/** mkdtemp under $TMPDIR; removed when this test process exits. */
export function testMkdtemp(prefix) {
  ensureExitHook();
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/** Register a directory something else created (e.g. mkdtemp under another temp root). */
export function trackMkdtemp(dir) {
  ensureExitHook();
  dirs.push(dir);
  return dir;
}