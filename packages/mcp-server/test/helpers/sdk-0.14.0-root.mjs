import { testMkdtemp, trackMkdtemp } from "./mkdtemp-track.mjs";
import { mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

let cached;

/** Unpacked @vet402/sdk 0.14.0 dist root for hook-sdk-0.14.0.mjs (no acknowledge exports). */
export function sdk014Root() {
  if (!cached) {
    const tgz = join(import.meta.dirname, "vet402-sdk-0.14.0.tgz");
    const dir = testMkdtemp("vet402-sdk-0.14-");
    execFileSync("tar", ["xzf", tgz, "-C", dir]);
    cached = join(dir, "package");
  }
  return cached;
}