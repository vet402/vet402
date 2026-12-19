// T-1003b: pay_if_trusted in index.ts reads VET402_API_KEY before VOUCH_API_KEY.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");

function callPayIfTrusted(apiEnv) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.headers.authorization ?? null);
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "missing_api_key" }));
  });
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      const env = { ...process.env, VOUCH_API_URL: `http://127.0.0.1:${port}/api/v1`, ...apiEnv };
      delete env.VOUCH_PAYER_PRIVATE_KEY;
      delete env.VOUCH_SOLANA_PAYER_SECRET_KEY;
      if (!("VET402_API_KEY" in apiEnv)) delete env.VET402_API_KEY;
      if (!("VOUCH_API_KEY" in apiEnv)) delete env.VOUCH_API_KEY;
      const lines = [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "pay_if_trusted", arguments: { resourceId: "a".repeat(64) } } },
      ];
      const child = spawn(process.execPath, [join(PKG, "dist/index.js")], { env, stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { err += d; });
      child.stdin.write(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
      const timer = setTimeout(() => {
        child.kill();
        server.close();
        reject(new Error(`tools/call timed out\n${err}`));
      }, 15_000);
      child.stdout.on("data", () => {
        for (const line of out.split("\n")) {
          try {
            const msg = JSON.parse(line);
            if (msg.id === 2) {
              clearTimeout(timer);
              child.kill();
              server.close();
              resolve(seen);
            }
          } catch { /* partial line */ }
        }
      });
    });
  });
}

test("pay_if_trusted sends VET402_API_KEY when both keys are set", async () => {
  const seen = await callPayIfTrusted({ VET402_API_KEY: "preferred-test-key", VOUCH_API_KEY: "fallback-test-key" });
  assert.equal(seen[0], "Bearer preferred-test-key");
});

test("pay_if_trusted sends VOUCH_API_KEY when VET402_API_KEY is unset", async () => {
  const seen = await callPayIfTrusted({ VOUCH_API_KEY: "fallback-test-key" });
  assert.equal(seen[0], "Bearer fallback-test-key");
});

test("pay_if_trusted sends VOUCH_API_KEY when VET402_API_KEY is empty string", async () => {
  const seen = await callPayIfTrusted({ VET402_API_KEY: "", VOUCH_API_KEY: "vouch_live_real" });
  assert.equal(seen[0], "Bearer vouch_live_real");
});
