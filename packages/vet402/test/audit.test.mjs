// npx vet402 audit: static rules, fixtures, no network on audit-only runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  readdirSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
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

const SARIF_SCHEMA_PATH = join(HERE, "..", "..", "..", "scratchpad", "sarif-2.1.0.json");

function schemaDef(schema, ref) {
  const name = ref.replace("#/definitions/", "");
  return schema.definitions[name];
}

/** Assert `value` has every `required` field from the JSON Schema definition (and shallow refs). */
function assertSchemaRequired(schema, def, value, label) {
  if (!def?.required) return;
  for (const key of def.required) {
    assert.ok(Object.hasOwn(value, key), `${label} missing required ${key}`);
    const prop = def.properties?.[key];
    const child = value[key];
    if (prop?.$ref && child && typeof child === "object") {
      assertSchemaRequired(schema, schemaDef(schema, prop.$ref), child, `${label}.${key}`);
    }
    if (prop?.type === "array" && prop.items?.$ref && Array.isArray(child)) {
      const itemDef = schemaDef(schema, prop.items.$ref);
      for (let i = 0; i < child.length; i++) {
        assertSchemaRequired(schema, itemDef, child[i], `${label}.${key}[${i}]`);
      }
    }
  }
}

test("renderAuditSarif satisfies SARIF 2.1.0 schema required fields", async () => {
  const schema = JSON.parse(readFileSync(SARIF_SCHEMA_PATH, "utf8"));
  const { audit, renderAuditSarif } = await import("../dist/audit.js");
  const result = await audit({ path: FIXTURES });
  const sarif = JSON.parse(renderAuditSarif(result, "0.1.10"));
  assertSchemaRequired(schema, schema, sarif, "sarif");
  assert.equal(sarif.version, "2.1.0");
  assert.ok(sarif.runs[0].results.length > 0);
  assert.ok(sarif.runs[0].tool.driver.rules.some((r) => r.id === "settle_before_validation"));
});

const BAD_SETTLE = readFileSync(join(FIXTURES, "settle_before_validation", "bad.js"), "utf8");

async function withTempAuditTree(fn) {
  const base = mkdtempSync(join(tmpdir(), "vet402-audit-"));
  try {
    return await fn(base);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

test("collect skips symlink to outside root without reading target", async () => {
  await withTempAuditTree(async (base) => {
    const outside = mkdtempSync(join(tmpdir(), "vet402-audit-out-"));
    try {
      writeFileSync(join(outside, "outside.js"), BAD_SETTLE, "utf8");
      symlinkSync(join(outside, "outside.js"), join(base, "link-out.js"));
      const { audit, collectSourceFiles } = await import("../dist/audit.js");
      const collected = collectSourceFiles(base);
      assert.ok(collected.skipped.some((s) => s.rel === "link-out.js" && s.reason === "symlink"));
      const r = await audit({ path: base });
      assert.equal(r.filesScanned, 0);
      assert.ok(r.skipped.some((s) => s.reason === "symlink"));
      assert.equal(
        r.findings.filter((f) => f.file === "link-out.js" || f.file === "outside.js").length,
        0,
      );
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

test("collect skips symlink inside root without reading target", async () => {
  await withTempAuditTree(async (base) => {
    mkdirSync(join(base, "inner"), { recursive: true });
    writeFileSync(join(base, "inner", "bad.js"), BAD_SETTLE, "utf8");
    symlinkSync(join(base, "inner", "bad.js"), join(base, "link-in.js"));
    const { audit, collectSourceFiles } = await import("../dist/audit.js");
    const collected = collectSourceFiles(base);
    assert.ok(collected.skipped.some((s) => s.rel === "link-in.js" && s.reason === "symlink"));
    assert.ok(collected.files.every((f) => !f.endsWith("link-in.js")));
    const r = await audit({ path: base });
    assert.equal(r.filesScanned, 1);
    assert.ok(r.skipped.some((s) => s.rel === "link-in.js"));
    assert.equal(r.findings.filter((f) => f.file === "link-in.js").length, 0);
    assert.ok(r.findings.some((f) => f.file === "inner/bad.js"));
  });
});

test("collect skips oversize files and reports file_too_large", async () => {
  await withTempAuditTree(async (base) => {
    writeFileSync(join(base, "huge.js"), "x".repeat(1024 * 1024 + 1), "utf8");
    const { collectSourceFiles, DEFAULT_MAX_FILE_BYTES } = await import("../dist/audit.js");
    const r = collectSourceFiles(base, { maxFileBytes: DEFAULT_MAX_FILE_BYTES });
    assert.equal(r.files.length, 0);
    assert.ok(r.skipped.some((s) => s.rel === "huge.js" && s.reason === "file_too_large"));
  });
});

test("collect enforces max file count", async () => {
  await withTempAuditTree(async (base) => {
    for (let i = 0; i < 3; i++) writeFileSync(join(base, `f${i}.js`), "// ok\n", "utf8");
    const { collectSourceFiles } = await import("../dist/audit.js");
    const r = collectSourceFiles(base, { maxFiles: 2 });
    assert.equal(r.files.length, 2);
    assert.ok(r.skipped.some((s) => s.reason === "file_count_limit"));
  });
});

test("renderAuditTable lists skipped paths", async () => {
  await withTempAuditTree(async (base) => {
    mkdirSync(join(base, "inner"), { recursive: true });
    writeFileSync(join(base, "inner", "bad.js"), BAD_SETTLE, "utf8");
    symlinkSync(join(base, "inner", "bad.js"), join(base, "link-in.js"));
    const { audit, renderAuditTable } = await import("../dist/audit.js");
    const table = renderAuditTable(await audit({ path: base }));
    assert.match(table, /link-in\.js \| symlink/);
  });
});