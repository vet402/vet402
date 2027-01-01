#!/usr/bin/env node
/**
 * Runs a child in its own process group so a timeout or signal does not leave test runners behind.
 */
import { spawn, spawnSync } from "node:child_process";

export const RUN_TIMEOUT_MS = 300_000;

/** Test files still running in the group. Read before the group is killed, so a timeout can say what was stuck. */
function unfinishedTestFiles(pgid) {
  if (pgid === undefined || process.platform === "win32") return [];
  const ps = spawnSync("ps", ["-A", "-o", "pgid=,args="], { encoding: "utf8", timeout: 5_000 });
  const names = new Set();
  for (const line of (ps.stdout ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m || Number(m[1]) !== pgid) continue;
    const files = m[2].match(/\S+\.test\.mjs/g) ?? [];
    // The parent names every file. A child that runs one file names only that one.
    if (files.length === 1) names.add(files[0].split("/").pop());
  }
  return [...names].sort();
}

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
    let unfinished = [];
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
      resolve({ code: timedOut ? 124 : code ?? 1, out: timedOut ? `${out}\n# fail timeout\n` : out, timedOut, unfinished });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      unfinished = unfinishedTestFiles(pid);
      killTree();
    }, timeoutMs);

    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => finish(code));
    child.on("error", () => finish(1));
  });
}