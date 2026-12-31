// What the acceptance tests do not reach: the flag, the mark file, and the tool in a real server process.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ensureProtectUsedMark } from "../dist/buy-journal.js";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

async function server(t, env) {
  const home = mkdtempSync(join(tmpdir(), "buy-tool-"));
  mkdirSync(join(home, "spend"), { mode: 0o700 });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [here("../dist/index.js")],
    env: { PATH: process.env["PATH"], HOME: home, VOUCH_API_URL: "http://127.0.0.1:9", VET402_SPEND_DIR: join(home, "spend"), VET402_SPEND_RULES: "off", ...env },
    stderr: "ignore",
  }));
  t.after(async () => { await client.close(); rmSync(home, { recursive: true, force: true }); });
  return { client, home, names: (await client.listTools()).tools.map((x) => x.name) };
}

test("the tool is listed only with VET402_BUY_ENTRY=on", async (t) => {
  const off = await server(t, {});
  const on = await server(t, { VET402_BUY_ENTRY: "on" });
  assert.deepEqual(on.names.filter((x) => !off.names.includes(x)), ["buy"]);
  assert.equal(on.names.length, off.names.length + 1);
});

test("a server that cannot pay answers with the state of the money, and only wrong input is an error", async (t) => {
  const { client, home } = await server(t, { VET402_BUY_ENTRY: "on" });
  const buy = async (more) => client.callTool({ name: "buy", arguments: { url: "https://seller.test/api/data", max_usd: 0.05, ...more } });
  const noWallet = await buy({});
  assert.notEqual(noWallet.isError, true);
  const a = JSON.parse(noWallet.content[0].text);
  assert.deepEqual([a.payment_state, a.route, a.spent_usd, a.response], ["not_paid", "none", 0, null]);
  mkdirSync(join(home, ".vet402/protect"), { recursive: true });
  writeFileSync(join(home, ".vet402/protect/config.json"), "{}");
  assert.equal(JSON.parse((await buy({})).content[0].text).route, "none");
  const wrong = await buy({ body: "{}" });
  assert.equal(wrong.isError, true);
  assert.match(wrong.content[0].text, /GET must not include body/);
});

test("the mark is not made when its folder is not a folder", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "buy-mark-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, ".vet402"));
  writeFileSync(join(dir, ".vet402/buy"), "");
  assert.equal(await ensureProtectUsedMark({ HOME: dir }), false);
});

test("index.ts hands the entry to buy-entry.ts", () => {
  assert.doesNotMatch(readFileSync(here("../src/index.ts"), "utf8"), /protect-child|buy-route|VET402_BUY_ENTRY/);
});
