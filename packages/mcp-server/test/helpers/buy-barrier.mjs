// Holds every process at its first step outside itself until `barrier` processes are there. A call that notes its start
// late, after that step, is seen by the tests.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

let passed = false;
export async function barrier(dir) {
  if (passed || !existsSync(join(dir, "fake.json"))) return;
  const n = JSON.parse(readFileSync(join(dir, "fake.json"), "utf8")).barrier;
  if (n === undefined) return;
  writeFileSync(join(dir, `at-barrier-${process.pid}`), "");
  for (const end = Date.now() + 20_000; readdirSync(dir).filter((f) => f.startsWith("at-barrier-")).length < n && Date.now() < end;) await wait(2);
  passed = true;
}
