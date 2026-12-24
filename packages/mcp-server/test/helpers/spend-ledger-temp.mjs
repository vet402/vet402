import assert from "node:assert/strict";
import { resolve, sep } from "node:path";

/** Paths opened in a test must stay under the temp tree (never real ~/.vet402). */
export function assertPathUnderRoot(path, root) {
  const norm = resolve(path);
  const r = resolve(root);
  assert.ok(norm === r || norm.startsWith(r + sep), `path must stay under temp root: ${path}`);
}