// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-p1-3-decision-table-sync.test.ts
// md と機械用の決定表が同じ行 ID・同じ欄を持つことを確かめる。実装は読まない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PROTECT_P13_DECISION_TABLE,
  PROTECT_P13_SPEC_GAPS,
  type ProtectP13DecisionRow,
  type ProtectP13SpecGap,
} from "./fixtures/protect-p1-3-decision-table";

const MD_PATH = join(dirname(fileURLToPath(import.meta.url)), "fixtures/protect-p1-3-decision-table.md");

function cellsOf(line: string): string[] {
  return line
    .split("|")
    .slice(1, -1)
    .map((c) => c.trim());
}

function parseDecisionRows(md: string): ProtectP13DecisionRow[] {
  const rows: ProtectP13DecisionRow[] = [];
  for (const line of md.split("\n")) {
    if (!/^\| R\d{2} \|/.test(line)) continue;
    const c = cellsOf(line);
    assert.equal(c.length, 13, `${c[0] ?? "?"} must have 13 columns`);
    rows.push({
      id: c[0]!,
      input_summary: c[1]!,
      available: c[2]!,
      mode: c[3]!,
      protect_reason_code: c[4]!,
      protect_error_code: c[5]!,
      retryable: c[6]!,
      action_kind: c[7]!,
      next_reason_code: c[8]!,
      sdk_call: c[9]!,
      fee_estimate_basis: c[10]!,
      fee: c[11]!,
      rationale: c[12]!,
    });
  }
  return rows;
}

function parseSpecGaps(md: string): ProtectP13SpecGap[] {
  const gaps: ProtectP13SpecGap[] = [];
  let inGaps = false;
  for (const line of md.split("\n")) {
    if (line.startsWith("## SPEC_GAP")) inGaps = true;
    else if (line.startsWith("## ") && inGaps) break;
    if (inGaps && /^\| G\d+ \|/.test(line)) {
      const c = cellsOf(line);
      assert.equal(c.length, 4, `${c[0] ?? "?"} SPEC_GAP must have 4 columns`);
      gaps.push({ id: c[0]!, missing: c[1]!, chosen: c[2]!, reason: c[3]! });
    }
  }
  return gaps;
}

test("machine decision table matches markdown row IDs and every column", () => {
  const md = readFileSync(MD_PATH, "utf8");
  const fromMd = parseDecisionRows(md);
  assert.equal(fromMd.length, 26);
  assert.equal(PROTECT_P13_DECISION_TABLE.length, fromMd.length);
  assert.deepEqual(
    PROTECT_P13_DECISION_TABLE.map((r) => r.id),
    fromMd.map((r) => r.id),
  );
  for (let i = 0; i < fromMd.length; i++) {
    assert.deepEqual(PROTECT_P13_DECISION_TABLE[i], fromMd[i], fromMd[i]!.id);
  }
});

test("machine SPEC_GAP list matches markdown including G19", () => {
  const md = readFileSync(MD_PATH, "utf8");
  const fromMd = parseSpecGaps(md);
  assert.ok(fromMd.some((g) => g.id === "G19"));
  assert.ok(fromMd.some((g) => g.id === "G22"));
  assert.ok(fromMd.some((g) => g.id === "G23"));
  assert.ok(fromMd.some((g) => g.id === "G24"));
  assert.ok(fromMd.some((g) => g.id === "G25"));
  assert.ok(fromMd.some((g) => g.id === "G26"));
  assert.deepEqual(
    PROTECT_P13_SPEC_GAPS.map((g) => g.id),
    fromMd.map((g) => g.id),
  );
  for (let i = 0; i < fromMd.length; i++) {
    assert.deepEqual(PROTECT_P13_SPEC_GAPS[i], fromMd[i], fromMd[i]!.id);
  }
});

test("R10 rationale cites the same spec lines as R09", () => {
  const r09 = PROTECT_P13_DECISION_TABLE.find((r) => r.id === "R09");
  const r10 = PROTECT_P13_DECISION_TABLE.find((r) => r.id === "R10");
  assert.ok(r09);
  assert.ok(r10);
  assert.match(r10!.rationale, /\(a\)② 360/);
  assert.match(r10!.rationale, /403/);
  assert.match(r09!.rationale, /\(a\)② 360/);
});
