import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSpendRulesFileJson, loadSpendRulesFile } from "../dist/spend-rules-file.js";

const tmpDirs = [];
test.after(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
});

function tempRules(body) {
  const dir = mkdtempSync(join(tmpdir(), "vet402-spend-rules-"));
  tmpDirs.push(dir);
  const path = join(dir, "spend-rules.json");
  writeFileSync(path, JSON.stringify(body), { mode: 0o600 });
  chmodSync(path, 0o600);
  return path;
}

const VALID = {
  version: 1,
  rules: { maxPerDayUsd: 5, maxPerTxUsd: 0.5, requireAllow: true },
};

test("parseSpendRulesFileJson rejects unknown fields and maxPerDayUSD typo", () => {
  assert.ok(parseSpendRulesFileJson(VALID));
  assert.equal(parseSpendRulesFileJson({ ...VALID, extra: true }), null);
  assert.equal(parseSpendRulesFileJson({ version: 1, rules: { maxPerDayUSD: 5 } }), null);
  assert.equal(parseSpendRulesFileJson({ version: 1, rules: { maxPerDayUsd: -1 } }), null);
  assert.equal(parseSpendRulesFileJson({ version: 1, rules: { maxPerDayUsd: 5, perPayee: { x: { typo: 1 } } } }), null);
});

test("loadSpendRulesFile rejects group-writable files", async () => {
  const path = tempRules(VALID);
  chmodSync(path, 0o664);
  const r = await loadSpendRulesFile(path);
  assert.equal(r.ok, false);
  assert.equal(r.code, "spend_rules_invalid");
});

test("group-readable owner-only file may load (write bit on group rejected only)", async () => {
  const path = tempRules(VALID);
  chmodSync(path, 0o644);
  const r = await loadSpendRulesFile(path);
  assert.equal(r.ok, true);
});

test("parseSpendRulesFileJson rejects perPayee keys that differ only by case", () => {
  const body = {
    version: 1,
    rules: {
      maxPerDayUsd: 100,
      perPayee: {
        "0xAbC": { maxPerDayUsd: 1 },
        "0xabc": { maxPerDayUsd: 50 },
      },
    },
  };
  assert.equal(parseSpendRulesFileJson(body), null);
});

test("loadSpendRulesFile returns missing when file absent", async () => {
  const r = await loadSpendRulesFile(join(tmpdir(), `vet402-missing-${Date.now()}.json`));
  assert.equal(r.ok, false);
  assert.equal(r.code, "spend_rules_missing");
});

test("sticky parent directory still allows owner-only spend rules", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vet402-spend-rules-sticky-"));
  tmpDirs.push(dir);
  chmodSync(dir, 0o1755);
  const path = join(dir, "spend-rules.json");
  writeFileSync(path, JSON.stringify(VALID), { mode: 0o600 });
  const r = await loadSpendRulesFile(path);
  assert.equal(r.ok, true);
});