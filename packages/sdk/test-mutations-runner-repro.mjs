#!/usr/bin/env node
/** Confirms mutation runners do not leave node children after a short timeout. */
import { execSync } from "node:child_process";
import { run } from "./test-mutations-runner.mjs";

const MARK = `vet402-mutation-repro-${process.pid}`;
const r = await run(process.execPath, ["-e", `process.title=${JSON.stringify(MARK)}; setTimeout(() => {}, 60000)`], {
  timeoutMs: 1500,
});
if (r.timedOut !== true) {
  console.error("expected timeout, got", r.code);
  process.exit(1);
}

await new Promise((done) => setTimeout(done, 400));

let left = 0;
try {
  left = execSync(`pgrep -f ${MARK} | wc -l`, { encoding: "utf8" }).trim();
} catch {
  left = 0;
}

console.log(`timeout exit ${r.code}, pgrep count for marker: ${left}`);
process.exit(Number(left) > 0 ? 1 : 0);