import assert from "node:assert/strict";
import { sep } from "node:path";

/** Paths opened in a test must stay under the temp tree (never real ~/.vet402). */
export function assertPathUnderRoot(path, root) {
  const norm = path.split(sep).join(sep);
  const r = root.endsWith(sep) ? root.slice(0, -1) : root;
  assert.ok(norm === r || norm.startsWith(r + sep), `path must stay under temp root: ${path}`);
}