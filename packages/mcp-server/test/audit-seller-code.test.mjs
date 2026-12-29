import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runAuditSellerCode } from "../dist/audit-seller-code.js";

const FIXTURES = fileURLToPath(new URL("../../vet402/test/fixtures/audit/", import.meta.url));

test("runAuditSellerCode scans fixtures without fetch", async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response("{}", { status: 500 });
  };
  try {
    const out = await runAuditSellerCode({ path: FIXTURES });
    assert.equal(calls, 0);
    assert.ok(out.result.findings.length > 0);
    assert.equal(out.exitCode, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a relative path starts where the app started the server", async () => {
  const [parent, name] = [fileURLToPath(new URL("../../vet402/test/fixtures/", import.meta.url)), "audit"];
  const wanted = (await runAuditSellerCode({ path: FIXTURES })).result.findings.length;
  assert.equal((await runAuditSellerCode({ path: name, startDir: parent })).result.findings.length, wanted);
  assert.equal((await runAuditSellerCode({ path: FIXTURES, startDir: "/nowhere" })).result.findings.length, wanted);
  assert.match(readFileSync(new URL("../src/index.ts", import.meta.url), "utf8"), /startDir: process\.env\[START_DIR_ENV\]/);
});

test("index.ts registers audit_seller_code", () => {
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(src, /"audit_seller_code"/);
  assert.match(src, /Reads files under path only/);
});