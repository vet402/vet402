// npx vet402 audit: static rules, fixtures, no network on audit-only runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { audit, auditExitCode, scanFileContent, AUDIT_RULES } from "../dist/audit.js";
import { main } from "../dist/cli.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(HERE, "fixtures", "audit");

const RULE_IDS = AUDIT_RULES.map((r) => r.id);

for (const id of RULE_IDS) {
  const dir = join(FIXTURES, id);
  for (const kind of ["bad", "good"]) {
    test(`${id} ${kind} fixture`, () => {
      const file = join(dir, `${kind}.js`);
      const text = readFileSync(file, "utf8");
      const hits = scanFileContent(`${id}/${kind}.js`, text).filter((h) => h.id === id);
      if (kind === "bad") assert.ok(hits.length > 0, `expected ${id} on bad`);
      else assert.equal(hits.length, 0, `unexpected ${id} on good: ${JSON.stringify(hits)}`);
    });
  }
}

test("audit on fixture tree makes no network calls", async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response("{}", { status: 500 });
  };
  try {
    const r = await audit({ path: FIXTURES });
    assert.ok(r.filesScanned > 0);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("audit exit code is 1 when any high finding exists", () => {
  assert.equal(auditExitCode([{ severity: "medium", id: "x" }]), 0);
  assert.equal(auditExitCode([{ severity: "high", id: "x" }]), 1);
});

test("cli audit loads audit module lazily", () => {
  const src = readFileSync(new URL("../src/cli.ts", import.meta.url), "utf8");
  assert.match(src, /cmd === "audit"/);
  assert.match(src, /await import\("\.\/audit\.js"\)/);
});

test("main audit on fixtures exits 1 and prints a table row", async () => {
  const out = { text: "", write(s) { this.text += s; return true; } };
  const code = await main(["audit", FIXTURES], out, out);
  assert.equal(code, 1);
  assert.match(out.text, /settle_before_validation/);
});

test("every fixture rule directory exists", () => {
  const dirs = new Set(readdirSync(FIXTURES));
  for (const id of RULE_IDS) assert.ok(dirs.has(id), id);
});

test("renderAuditSarif emits a valid run", async () => {
  const { audit, renderAuditSarif } = await import("../dist/audit.js");
  const result = await audit({ path: FIXTURES });
  const sarif = JSON.parse(renderAuditSarif(result, "0.1.10"));
  assert.equal(sarif.version, "2.1.0");
  assert.ok(sarif.runs[0].results.length > 0);
  assert.ok(sarif.runs[0].tool.driver.rules.some((r) => r.id === "settle_before_validation"));
});