// 2026-12-31: CI の unit / db の検査を分けた形を守る。main の保護は 2 つの検査の名前で効くので、
// まとめ役の sh は字面でなく実際に動かして、1 つでも success でなければ落ちる事を見る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const { load: parse } = createRequire(__filename)("js-yaml") as { load: (text: string) => unknown };

type Step = { run?: string; env?: Record<string, string>; if?: string; "continue-on-error"?: unknown };
type Job = {
  name: string;
  if?: string;
  needs?: string[];
  strategy?: { "fail-fast"?: boolean; matrix?: { shard?: number[] } };
  steps: Step[];
  "continue-on-error"?: unknown;
};

const ROOT = join(__dirname, "..");
const JOBS = (parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as { jobs: Record<string, Job> }).jobs;
const SCRIPTS = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;

/** Shell lines of a step, without comments. */
const lines = (s: Step) => (s.run ?? "").split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));
function stepThatRuns(job: Job, command: string): Step {
  const step = job.steps.find((s) => lines(s).includes(command));
  assert.ok(step, `no step runs: ${command}`);
  return step;
}

const GATES = [
  { id: "test", name: "typecheck + unit tests", needs: ["static", "unit-root", "unit-packages"] },
  { id: "db-tests", name: "db-backed integration tests", needs: ["db-shard"] },
];

for (const gate of GATES) {
  test(`${gate.name}: the required check passes only when every part succeeded`, () => {
    const job = JOBS[gate.id];
    assert.equal(job.name, gate.name);
    assert.equal(Object.values(JOBS).filter((j) => j.name === gate.name).length, 1);
    assert.equal(job.if, "always()");
    assert.deepEqual(job.needs, gate.needs);
    assert.equal(job.steps.length, 1);
    const [step] = job.steps;
    const env = Object.entries(step.env ?? {});
    assert.deepEqual(env.map(([, v]) => v).sort(), gate.needs.map((n) => `\${{ needs.${n}.result }}`).sort());

    const exit = (value: (name: string) => string) =>
      spawnSync("bash", ["-e", "-c", step.run ?? ""], { env: { PATH: process.env.PATH, ...Object.fromEntries(env.map(([k]) => [k, value(k)])) } as unknown as NodeJS.ProcessEnv }).status;
    assert.equal(exit(() => "success"), 0);
    for (const [name] of env) {
      for (const bad of ["failure", "cancelled", "skipped", ""]) {
        assert.notEqual(exit((k) => (k === name ? bad : "success")), 0, `${name}=${bad || "(empty)"}`);
      }
    }
  });
}

test("a gate or one of its parts cannot turn a failure into a pass", () => {
  for (const id of GATES.flatMap((g) => [g.id, ...g.needs])) {
    assert.equal(JOBS[id]["continue-on-error"], undefined, id);
    for (const step of JOBS[id].steps) assert.equal(step["continue-on-error"], undefined, id);
  }
});

for (const [id, script, total] of [["unit-root", "test:root-shard", 3], ["db-shard", "test:db-shard", 2]] as const) {
  test(`${id}: each shard runs its own part, and no part is missing`, () => {
    const job = JOBS[id];
    assert.deepEqual(job.strategy?.matrix?.shard, Array.from({ length: total }, (_, i) => i + 1));
    assert.equal(job.strategy?.["fail-fast"], false);
    const step = stepThatRuns(job, `npm run ${script}`);
    assert.equal(step.if, undefined);
    assert.equal(step.env?.SHARD, `\${{ matrix.shard }}/${total}`);
  });
}

test("every part of npm test runs in a job that the required check waits for", () => {
  stepThatRuns(JOBS["unit-packages"], "npm run ci:unit-packages");
  const packageParts = SCRIPTS["ci:unit-packages"].split(" && ");
  // A part added to `npm test` lands in none of these, and this fails.
  for (const part of SCRIPTS.test.split(" && ")) {
    if (part === "node scripts/report-test-gates.mjs") stepThatRuns(JOBS["unit-root"], part);
    else if (part === "env -u DATABASE_URL tsx --test tests/*.test.ts") {
      assert.equal(SCRIPTS["test:root-shard"], part.replace("--test ", "--test --test-shard=$SHARD "));
    } else assert.ok(packageParts.includes(part), `${part} is in no job of ci.yml`);
  }
});

test("the shards of the db tests run the same command as test:db", () => {
  assert.equal(SCRIPTS["test:db-shard"], SCRIPTS["test:db"].replace("--test-force-exit ", "--test-force-exit --test-shard=$SHARD "));
});

test("a red main still opens an issue when a split job fails", () => {
  for (const gate of GATES) assert.ok(JOBS["notify-red-main"].needs?.includes(gate.id), gate.id);
});
