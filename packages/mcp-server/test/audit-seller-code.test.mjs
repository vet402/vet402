import { testMkdtemp, trackMkdtemp } from "./helpers/mkdtemp-track.mjs";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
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

test("a server started with cd ~: a relative path starts at VET402_START_DIR, and at the home folder without it", { skip: process.platform === "win32" }, async (t) => {
  const base = realpathSync(testMkdtemp("vet402-audit-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, "home"), project = join(base, "project");
  cpSync(FIXTURES, join(home, "code"), { recursive: true });
  mkdirSync(join(project, "code"), { recursive: true });
  writeFileSync(join(project, "code/a.js"), "export const a = 1;\n");
  const findings = async (env) => {
    const client = new Client({ name: "t", version: "1" });
    await client.connect(new StdioClientTransport({
      command: "/bin/sh", args: ["-c", 'cd ~ && exec "$0" "$1"', process.execPath, fileURLToPath(new URL("../dist/index.js", import.meta.url))],
      cwd: project, stderr: "ignore", env: { HOME: home, VET402_PAYMENT_JOURNAL: "off", VET402_SPEND_DIR: "off", VET402_SPEND_RULES: "off", ...env },
    }));
    try {
      const { tools } = await client.listTools();
      assert.match(tools.find((x) => x.name === "audit_seller_code").inputSchema.properties.path.description, /VET402_START_DIR\. When that is not set, .* home folder/);
      return JSON.parse((await client.callTool({ name: "audit_seller_code", arguments: { path: "code" } })).content[0].text).findings.length;
    } finally {
      await client.close();
    }
  };
  assert.ok((await findings({})) > 0);
  assert.equal(await findings({ VET402_START_DIR: project }), 0);
});

test("index.ts registers audit_seller_code", () => {
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  assert.match(src, /"audit_seller_code"/);
  assert.match(src, /Reads files under path only/);
});