// A child process that takes the ledger lock signals it by the lock file itself. Tests wait for that file, because
// a fixed delay also measured how long a busy machine takes to start node.
import { readFileSync } from "node:fs";

/** Resolves once `path` holds complete JSON. Throws after `limitMs`, so a child that never starts fails by name. */
export async function waitForLockFile(path, limitMs = 30_000) {
  const until = Date.now() + limitMs;
  for (;;) {
    try {
      return JSON.parse(readFileSync(path, "utf8"));
    } catch (err) {
      if (Date.now() > until) throw new Error(`lock file not written within ${limitMs}ms: ${path}`, { cause: err });
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
