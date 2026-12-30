// 2026-12-31: CI の unit / db の検査を分けた形を守る。main の保護は 2 つの検査の名前で効くので、
// まとめ役の sh は字面でなく実際に動かして、1 つでも success でなければ落ちる事を見る。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const { load: parse } = createRequire(__filename)("js-yaml") as { load: (text: string) => unknown };

type Step = { uses?: string; with?: Record<string, unknown>; run?: string; env?: Record<string, string>; if?: string; shell?: string; "working-directory"?: string; "continue-on-error"?: unknown };
type Job = {
  name: string;
  if?: string;
  needs?: string[];
  strategy?: unknown;
  steps: Step[];
  defaults?: unknown;
  env?: unknown;
  container?: unknown;
  "continue-on-error"?: unknown;
};

const ROOT = join(__dirname, "..");
const CI = parse(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8")) as { defaults?: unknown; env?: unknown; jobs: Record<string, Job> };
const JOBS = CI.jobs;
const SCRIPTS = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;

/** Shell lines of a job in order, without comments. */
const linesOf = (job: Job) => job.steps.flatMap((s) => (s.run ?? "").split("\n")).map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));

const PACKAGE_INSTALLS = ["sdk", "middleware", "mcp-server", "vet402"].map((p) => `npm ci --prefix packages/${p}`);
/** Everything the parts of a required check run. A line taken out, skipped or moved elsewhere has to be changed here too. */
const RUNS: Record<string, string[]> = {
  static: [
    "npm ci",
    "./node_modules/.bin/tsx --test tests/ci-split-1231.test.ts",
    `node -e "require.resolve('@typescript/typescript-linux-x64/package.json')"`,
    "(npm audit --omit=dev --audit-level=high --json || true) | node scripts/ci-audit-gate.mjs",
    "npm run typecheck",
    "npm run lint",
    "node scripts/refresh-numbers.mjs --check",
    "npm run listings:check -- --observe",
  ],
  "unit-root": ["npm ci", ...PACKAGE_INSTALLS, "node scripts/report-test-gates.mjs", "npm run test:root-shard"],
  "unit-packages": ["npm ci", ...PACKAGE_INSTALLS, "npm run ci:unit-packages"],
  "db-shard": ["npm ci", "npm run db:push -- --force", "npm run test:db-shard"],
};
const PG = "postgres://postgres:postgres@localhost:5432/vet402test";
/** The only settings these jobs may have. One like npm_config_script_shell would turn every `npm run` into nothing. */
const ENV: Record<string, Record<string, string>> = {
  "npm run test:root-shard": { SHARD: "${{ matrix.shard }}/3" },
  "npm run db:push -- --force": { DATABASE_URL: PG },
  "npm run test:db-shard": { SHARD: "${{ matrix.shard }}/2", TEST_DATABASE_URL: PG },
};
const SHARDS: Record<string, number> = { "unit-root": 3, "db-shard": 2 };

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

test("no part of a required check is skipped, and none can turn a failure into a pass", () => {
  assert.equal(CI.defaults, undefined);
  assert.deepEqual(CI.env, { NPM_CONFIG_IGNORE_SCRIPTS: "true" });
  assert.deepEqual(GATES.flatMap((g) => g.needs).sort(), Object.keys(RUNS).sort());
  for (const id of [...GATES.map((g) => g.id), ...Object.keys(RUNS)]) {
    const job = JOBS[id];
    if (id in RUNS) assert.equal(job.if, undefined, id);
    assert.deepEqual([job.defaults, job.env, job.container], [undefined, undefined, undefined], id);
    assert.equal(job["continue-on-error"], undefined, id);
    for (const step of job.steps) assert.deepEqual([step.if, step.shell, step["continue-on-error"], step["working-directory"]], [undefined, undefined, undefined, undefined], id);
    if (id in RUNS) for (const step of job.steps) assert.deepEqual(step.env, ENV[step.run?.trim().split("\n").at(-1)?.trim() ?? ""], `${id}: ${step.run}`);
  }
});

for (const [id, runs] of Object.entries(RUNS)) {
  test(`${id}: runs all of its commands, in every shard`, () => {
    const job = JOBS[id];
    assert.deepEqual(linesOf(job), runs);
    const total = SHARDS[id];
    if (total === undefined) return assert.equal(job.strategy, undefined);
    assert.deepEqual(job.strategy, { "fail-fast": false, matrix: { shard: Array.from({ length: total }, (_, i) => i + 1) } });
    assert.equal(ENV[runs.at(-1) ?? ""].SHARD, `\${{ matrix.shard }}/${total}`);
  });
}

test("the jobs that read the git history check all of it out", () => {
  for (const id of ["static", "unit-root"]) {
    assert.equal(JOBS[id].steps.find((s) => s.uses?.startsWith("actions/checkout@"))?.with?.["fetch-depth"], 0, id);
  }
});

test("npm test is the gates, the root tests and the package tests, and all three are in RUNS", () => {
  // A part added to `npm test` breaks this equality until a job of ci.yml runs it.
  assert.equal(
    SCRIPTS.test,
    ["node scripts/report-test-gates.mjs", SCRIPTS["test:root-shard"].replace(" --test-shard=$SHARD", ""), SCRIPTS["ci:unit-packages"]].join(" && "),
  );
  assert.match(SCRIPTS["test:root-shard"], / --test-shard=\$SHARD /);
});

test("the shards of the db tests run the same command as test:db", () => {
  assert.equal(SCRIPTS["test:db-shard"], SCRIPTS["test:db"].replace("--test-force-exit ", "--test-force-exit --test-shard=$SHARD "));
});

test("the job that reports a red main waits for both required checks", () => {
  const needs = JOBS["notify-red-main"].needs;
  assert.ok(Array.isArray(needs));
  for (const gate of GATES) assert.ok(needs.includes(gate.id), gate.id);
});
