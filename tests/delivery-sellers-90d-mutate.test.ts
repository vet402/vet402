// 変異: 窓・届いた規則・visible・同じ購入・キャッシュの鍵（harness が実体）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

test("90d sellers.json mutation harness", { timeout: 600_000 }, () => {
  const r = spawnSync("node", [join(__dirname, "delivery-sellers-90d-mutate.harness.mjs")], {
    cwd: join(__dirname, ".."),
    env: { ...process.env, DATABASE_URL: "", TEST_DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://takeshi@localhost:5432/cur_list90" },
    encoding: "utf8",
    timeout: 580_000,
  });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /mutation_table/);
});