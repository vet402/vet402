// smoke-production.sh / uptime-cron.sh を手元サーバーに向けて走らせる（本番 URL を叩かない）。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import test from "node:test";

const ROOT = join(__dirname, "..");

function runScript(script: string, env: Record<string, string>): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn("bash", [script], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

test("monitor-health 503 は smoke-production で不合格になる", async () => {
  const server = createServer((req, res) => {
    if (req.url === "/api/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"status":"ok"}');
      return;
    }
    if (req.url === "/docs/api") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html></html>");
      return;
    }
    if (req.url === "/api/cron/monitor-health") {
      res.writeHead(503, { "content-type": "application/json" });
      res.end('{"checks":{"l1":"lagging"}}');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0);
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const { code, out } = await runScript("scripts/smoke-production.sh", {
      PROD_URL: base,
      EXPECTED_HOST: `127.0.0.1:${port}`,
      CRON_SECRET: "local-smoke-secret",
    });
    assert.notEqual(code, 0);
    assert.match(out, /monitor-health|503/);
  } finally {
    server.close();
  }
});

test("health 200 + monitor 503 の知らせは 3 回走っても 1 件だけ", async () => {
  const dir = mkdtempSync(join(tmpdir(), "audit-alerts-"));
  const alerts = join(dir, "ALERTS.md");
  writeFileSync(alerts, "# alerts\n");
  const envLocal = join(ROOT, ".env.production.local");
  let prevLocal: string | null = null;
  try {
    prevLocal = readFileSync(envLocal, "utf8");
  } catch {
    prevLocal = null;
  }
  writeFileSync(envLocal, "CRON_SECRET=local-smoke-secret\n");
  mkdirSync(join(ROOT, "logs"), { recursive: true });
  rmSync(join(ROOT, "logs/uptime-cron.FAIL"), { force: true });
  rmSync(join(ROOT, "logs/uptime-cron.DEGRADED_MONITOR"), { force: true });
  const server = createServer((req, res) => {
    if (req.url === "/api/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"status":"ok"}');
      return;
    }
    if (req.url === "/docs/api") {
      res.writeHead(200);
      res.end("ok");
      return;
    }
    if (req.url === "/api/cron/monitor-health") {
      res.writeHead(503, { "content-type": "application/json" });
      res.end('{"checks":{"l1":"lagging"}}');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(0);
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const env = {
      PROD_URL: base,
      EXPECTED_HOST: `127.0.0.1:${port}`,
      CRON_SECRET: "local-smoke-secret",
      VET402_ALERTS_FILE: alerts,
    };
    for (let i = 0; i < 3; i++) {
      await runScript("scripts/uptime-cron.sh", env);
    }
    const text = readFileSync(alerts, "utf8");
    const degraded = text.split("vet402 本番監視が失敗").length - 1;
    assert.equal(degraded, 1, `expected one alert block, got ${degraded}`);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
    if (prevLocal === null) {
      try {
        rmSync(envLocal);
      } catch {
        /* absent */
      }
    } else {
      writeFileSync(envLocal, prevLocal);
    }
  }
});