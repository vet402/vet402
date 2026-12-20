// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-p1-4-decision-table-sync.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PROTECT_P14_DECISION_TABLE,
  PROTECT_P14_INVARIANT_TABLE,
  PROTECT_P14_SPEC_GAPS,
  type ProtectP14DecisionRow,
  type ProtectP14InvariantRow,
  type ProtectP14SpecGap,
} from "./fixtures/protect-p1-4-decision-table";

const MD_PATH = join(dirname(fileURLToPath(import.meta.url)), "fixtures/protect-p1-4-decision-table.md");

function cellsOf(line: string): string[] {
  return line
    .split("|")
    .slice(1, -1)
    .map((c) => c.trim());
}

function parseDecisionRows(md: string): ProtectP14DecisionRow[] {
  const rows: ProtectP14DecisionRow[] = [];
  for (const line of md.split("\n")) {
    if (!/^\| D\d{2}(?:_[A-Z0-9]+)? \|/.test(line)) continue;
    const c = cellsOf(line);
    assert.equal(c.length, 9, `${c[0] ?? "?"} must have 9 columns`);
    rows.push({
      id: c[0]!,
      input_summary: c[1]!,
      find_ranking: c[2]!,
      find_filter: c[3]!,
      find_response: c[4]!,
      next_action: c[5]!,
      alt_mcp_args: c[6]!,
      agent_card: c[7]!,
      rationale: c[8]!,
    });
  }
  return rows;
}

function parseInvariantRows(md: string): ProtectP14InvariantRow[] {
  const rows: ProtectP14InvariantRow[] = [];
  for (const line of md.split("\n")) {
    if (!/^\| I\d{2} \|/.test(line)) continue;
    const c = cellsOf(line);
    assert.equal(c.length, 4, `${c[0] ?? "?"} invariant must have 4 columns`);
    rows.push({
      id: c[0]!,
      action_kind: c[1]!,
      pay_original: c[2]!,
      body_sdk_call: c[3]!,
    });
  }
  return rows;
}

function parseSpecGaps(md: string): ProtectP14SpecGap[] {
  const gaps: ProtectP14SpecGap[] = [];
  let inGaps = false;
  for (const line of md.split("\n")) {
    if (line.startsWith("## SPEC_GAP")) inGaps = true;
    else if (line.startsWith("## ") && inGaps && line.includes("p14_r_s")) break;
    if (inGaps && /^\| G\d+ \|/.test(line)) {
      const c = cellsOf(line);
      assert.equal(c.length, 4, `${c[0] ?? "?"} SPEC_GAP must have 4 columns`);
      gaps.push({ id: c[0]!, missing: c[1]!, chosen: c[2]!, reason: c[3]! });
    }
  }
  return gaps;
}

test("machine P1-4 decision table matches markdown", () => {
  const md = readFileSync(MD_PATH, "utf8");
  const fromMd = parseDecisionRows(md);
  assert.equal(PROTECT_P14_DECISION_TABLE.length, fromMd.length);
  for (let i = 0; i < fromMd.length; i++) {
    assert.deepEqual(PROTECT_P14_DECISION_TABLE[i], fromMd[i], fromMd[i]!.id);
  }
});

test("machine invariant table matches markdown", () => {
  const md = readFileSync(MD_PATH, "utf8");
  const fromMd = parseInvariantRows(md);
  assert.equal(PROTECT_P14_INVARIANT_TABLE.length, fromMd.length);
  for (let i = 0; i < fromMd.length; i++) {
    assert.deepEqual(PROTECT_P14_INVARIANT_TABLE[i], fromMd[i], fromMd[i]!.id);
  }
});

test("machine SPEC_GAP list matches markdown", () => {
  const md = readFileSync(MD_PATH, "utf8");
  const fromMd = parseSpecGaps(md);
  assert.deepEqual(
    PROTECT_P14_SPEC_GAPS.map((g) => g.id),
    fromMd.map((g) => g.id),
  );
  for (let i = 0; i < fromMd.length; i++) {
    assert.deepEqual(PROTECT_P14_SPEC_GAPS[i], fromMd[i], fromMd[i]!.id);
  }
});