#!/usr/bin/env node
/**
 * Runs a child in its own process group so a timeout or signal does not leave test runners behind.
 */
import { spawn } from "node:child_process";

export const RUN_TIMEOUT_MS = 300_000;

export function run(cmd, args, { cwd, timeoutMs = RUN_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    const pid = child.pid;
    let out = "";
    let timedOut = false;
    let settled = false;

    const killTree = () => {
      if (pid === undefined) return;
      try {
        if (process.platform !== "win32") process.kill(-pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    };

    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: timedOut ? 124 : code ?? 1, out: timedOut ? `${out}\n# fail timeout\n` : out, timedOut });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutMs);

    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => finish(code));
    child.on("error", () => finish(1));
  });
}