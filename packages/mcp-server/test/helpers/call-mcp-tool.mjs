import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SPEND_DIR_ENV, SPEND_TEST_HOME_ENV } from "../../dist/spend-ledger-env.js";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "../..");

/**
 * @returns {{ text: string, stderr: string, payload: unknown }}
 */
export function callMcpTool(toolName, toolArgs, envExtra, { nodeArgs = [], timeoutMs = 20_000 } = {}) {
  const seen = [];
  const server = createServer((req, res) => {
    if (req.url?.includes("/resolve")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          resource: {
            resource_id: "d".repeat(64),
            canonical_url: "https://ledger-pay.test/api/resource",
            method: "GET",
          },
        }),
      );
      return;
    }
    seen.push(req.headers.authorization ?? null);
    const now = Date.now();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        recommendation: "ALLOW",
        scoredAt: new Date(now).toISOString(),
        cacheExpiresAt: new Date(now + 300_000).toISOString(),
        reason_codes: ["l0_pass"],
        facts: { l1: { n_delivered: 3, n_attempts: 3 } },
        evidence: [{ level: "L1", source: "vet402" }],
        measurement: { reason_codes: ["l0_pass"], facts: { l1: { n_delivered: 3, n_attempts: 3 } } },
      }),
    );
  });
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      const tempHome = mkdtempSync(join(tmpdir(), "mcp-call-home-"));
      const defaultSpendDir = join(tempHome, "spend");
      mkdirSync(defaultSpendDir, { recursive: true });
      const env = {
        ...process.env,
        HOME: tempHome,
        [SPEND_TEST_HOME_ENV]: tempHome,
        VOUCH_API_URL: `http://127.0.0.1:${port}/api/v1`,
        VET402_PAYMENT_JOURNAL: "off",
        [SPEND_DIR_ENV]: defaultSpendDir,
        ...envExtra,
      };
      if (!("VOUCH_PAYER_PRIVATE_KEY" in envExtra)) delete env.VOUCH_PAYER_PRIVATE_KEY;
      if (!("VOUCH_SOLANA_PAYER_SECRET_KEY" in envExtra)) delete env.VOUCH_SOLANA_PAYER_SECRET_KEY;
      const lines = [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } },
        },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: toolName, arguments: toolArgs } },
      ];
      const child = spawn(process.execPath, [...nodeArgs, join(PKG, "dist/index.js")], {
        env,
        stdio: ["pipe", "pipe", "pipe"],
      });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => {
        out += d;
      });
      child.stderr.on("data", (d) => {
        err += d;
      });
      child.stdin.write(`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
      const timer = setTimeout(() => {
        child.kill();
        server.close();
        reject(new Error(`tools/call timed out\n${err}`));
      }, timeoutMs);
      const finish = (text) => {
        clearTimeout(timer);
        child.kill();
        server.close();
        let payload = null;
        try {
          const outer = JSON.parse(text);
          const inner = JSON.parse(outer.result?.content?.[0]?.text ?? "{}");
          payload = inner;
        } catch {
          payload = null;
        }
        resolve({ text, stderr: err, payload });
      };
      child.stdout.on("data", () => {
        for (const line of out.split("\n")) {
          if (!line.trim()) continue;
          try {
            const msg = JSON.parse(line);
            if (msg.id === 2) finish(line);
          } catch {
            /* partial */
          }
        }
      });
    });
  });
}