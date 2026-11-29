import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { verdictWordsFromProbeRows } from "@/lib/observatory/public-change";

test("single fail stays unverified", () => {
  assert.equal(verdictWordsFromProbeRows("active", ["fail"]), "unverified");
});

test("two fails publish fail", () => {
  assert.equal(verdictWordsFromProbeRows("active", ["fail", "fail"]), "fail");
});

test("delisted fail streak is withdrawn", () => {
  assert.equal(verdictWordsFromProbeRows("delisted", ["fail", "fail"]), "withdrawn");
});

test("pass is pass on delisted", () => {
  assert.equal(verdictWordsFromProbeRows("delisted", ["pass"]), "pass");
});

test("insert(x402L0Probes) and INSERT INTO x402_l0_probes only in probe-transition", () => {
  const root = join(import.meta.dirname, "../src");
  let insertDrizzle = 0;
  let insertSql = 0;
  for (const file of walkTs(root)) {
    const base = file.split("/").pop() ?? "";
    if (base === "probe-transition.ts" || base === "schema.ts") continue;
    const text = readFileSync(file, "utf8");
    insertDrizzle += (text.match(/\.insert\s*\(\s*x402L0Probes\s*\)/g) ?? []).length;
    insertSql += (text.match(/INSERT INTO x402_l0_probes/gi) ?? []).length;
  }
  assert.equal(insertDrizzle, 0);
  assert.equal(insertSql, 1);
});

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, name.name);
    if (name.isDirectory()) out.push(...walkTs(p));
    else if (name.name.endsWith(".ts")) out.push(p);
  }
  return out;
}