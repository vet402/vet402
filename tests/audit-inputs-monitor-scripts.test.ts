// smoke-production.sh / uptime-cron.sh を手元サーバーに向けて走らせる（本番 URL を叩かない）。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import test from "node:test";

const ROOT = join(__dirname, "..");

function runScript(cwd: string, script: string, env: Record<string, string>): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn("bash", [script], {
      cwd,
      env: { ...process.env, HOME: cwd, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (out += c));
    child.on("close", (code) => resolve({ code: code ?? 1, out }));
  });
}

function makeSandbox(): string {
  const dir = mkdtempSync(join(tmpdir(), "audit-uptime-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "logs"), { recursive: true });
  writeFileSync(join(dir, ".env.production.local"), "CRON_SECRET=local-smoke-secret\n");
  copyFileSync(join(ROOT, "scripts/uptime-cron.sh"), join(dir, "scripts/uptime-cron.sh"));
  copyFileSync(join(ROOT, "scripts/smoke-production.sh"), join(dir, "scripts/smoke-production.sh"));
  return dir;
}

function okPage(res: ServerResponse) {
  res.writeHead(200, { "content-type": "text/plain" });
  res.end("ok");
}

function startProdServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<{ server: ReturnType<typeof createServer>; base: string; port: number }> {
  const server = createServer(handler);
  server.listen(0);
  return once(server, "listening").then(() => {
    const port = (server.address() as { port: number }).port;
    return { server, base: `http://127.0.0.1:${port}`, port };
  });
}

function countAlerts(text: string): number {
  return text.split("vet402 本番監視が失敗").length - 1;
}

function countRecovery(text: string): number {
  return text.split("vet402 本番監視が復旧").length - 1;
}

test("monitor-health 503 は smoke-production で不合格になる", async () => {
  const { server, base, port } = await startProdServer((req, res) => {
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
  okPage(res);
  });
  try {
    const { code, out } = await runScript(ROOT, "scripts/smoke-production.sh", {
      PROD_URL: base,
      EXPECTED_HOST: `127.0.0.1:${port}`,
      CRON_SECRET: "local-smoke-secret",
    });
    assert.notEqual(code, 0);
    assert.match(out, /FAILED_CHECKS: monitor-health/);
  } finally {
    server.close();
  }
});

test("表: 正常→monitor だけ 503 は知らせ 1 件", async () => {
  const sandbox = makeSandbox();
  const alerts = join(sandbox, "ALERTS.md");
  writeFileSync(alerts, "# alerts\n");
  const { server, base, port } = await startProdServer((req, res) => {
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
    okPage(res);
  });
  try {
    await runScript(sandbox, "scripts/uptime-cron.sh", {
      PROD_URL: base,
      EXPECTED_HOST: `127.0.0.1:${port}`,
      VET402_ALERTS_FILE: alerts,
    });
    assert.equal(countAlerts(readFileSync(alerts, "utf8")), 1);
    assert.match(readFileSync(join(sandbox, "logs/uptime-cron.FAIL"), "utf8"), /^[^\n]+\n[^\n]+\n[^\n]+\nmonitor\n$/m);
  } finally {
    server.close();
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("表: monitor だけ 503 が続いても知らせは重ねない（3 回で 1 件）", async () => {
  const sandbox = makeSandbox();
  const alerts = join(sandbox, "ALERTS.md");
  writeFileSync(alerts, "# alerts\n");
  const { server, base, port } = await startProdServer((req, res) => {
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
    okPage(res);
  });
  try {
    const env = { PROD_URL: base, EXPECTED_HOST: `127.0.0.1:${port}`, VET402_ALERTS_FILE: alerts };
    for (let i = 0; i < 3; i++) await runScript(sandbox, "scripts/uptime-cron.sh", env);
    assert.equal(countAlerts(readFileSync(alerts, "utf8")), 1);
    assert.match(readFileSync(join(sandbox, "logs/uptime-cron.log"), "utf8"), /page-speed/);
  } finally {
    server.close();
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("表: monitor のあと health が 500 なら必ず知らせる", async () => {
  const sandbox = makeSandbox();
  const alerts = join(sandbox, "ALERTS.md");
  writeFileSync(alerts, "# alerts\n");
  const now = Math.floor(Date.now() / 1000);
  writeFileSync(join(sandbox, "logs/uptime-cron.FAIL"), `seed\n${now}\n${now}\nmonitor\n`);
  const { server, base, port } = await startProdServer((req, res) => {
    if (req.url === "/api/health") {
      res.writeHead(500, { "content-type": "application/json" });
      res.end('{"status":"down"}');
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
    okPage(res);
  });
  try {
    await runScript(sandbox, "scripts/uptime-cron.sh", {
      PROD_URL: base,
      EXPECTED_HOST: `127.0.0.1:${port}`,
      VET402_ALERTS_FILE: alerts,
    });
    assert.equal(countAlerts(readFileSync(alerts, "utf8")), 1);
  } finally {
    server.close();
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("表: health 500 が 6 時間続けば再通知、1 時間なら重ねない", async () => {
  const sandbox = makeSandbox();
  const alerts = join(sandbox, "ALERTS.md");
  writeFileSync(alerts, "## prior fail\n");
  const now = Math.floor(Date.now() / 1000);
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    if (req.url === "/api/health") {
      res.writeHead(500, { "content-type": "application/json" });
      res.end('{"status":"down"}');
      return;
    }
    if (req.url === "/docs/api") {
      res.writeHead(200);
      res.end("ok");
      return;
    }
    okPage(res);
  };
  const { server, base, port } = await startProdServer(handler);
  try {
    writeFileSync(join(sandbox, "logs/uptime-cron.FAIL"), `seed\n${now - 3600}\n${now - 7200}\npublic\n`);
    await runScript(sandbox, "scripts/uptime-cron.sh", {
      PROD_URL: base,
      EXPECTED_HOST: `127.0.0.1:${port}`,
      VET402_ALERTS_FILE: alerts,
    });
    assert.equal(countAlerts(readFileSync(alerts, "utf8")), 0);
    writeFileSync(join(sandbox, "logs/uptime-cron.FAIL"), `seed\n${now - 22_000}\n${now - 30_000}\npublic\n`);
    await runScript(sandbox, "scripts/uptime-cron.sh", {
      PROD_URL: base,
      EXPECTED_HOST: `127.0.0.1:${port}`,
      VET402_ALERTS_FILE: alerts,
    });
    assert.equal(countAlerts(readFileSync(alerts, "utf8")), 1);
  } finally {
    server.close();
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("表: 失敗から正常なら復旧知らせ 1 件", async () => {
  const sandbox = makeSandbox();
  const alerts = join(sandbox, "ALERTS.md");
  writeFileSync(alerts, "# alerts\n");
  const now = Math.floor(Date.now() / 1000);
  writeFileSync(join(sandbox, "logs/uptime-cron.FAIL"), `seed\n${now}\n${now}\npublic\n`);
  const { server, base, port } = await startProdServer((req, res) => {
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
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"checks":{"l1":"ok"}}');
      return;
    }
    okPage(res);
  });
  try {
    await runScript(sandbox, "scripts/uptime-cron.sh", {
      PROD_URL: base,
      EXPECTED_HOST: `127.0.0.1:${port}`,
      VET402_ALERTS_FILE: alerts,
    });
    assert.equal(countRecovery(readFileSync(alerts, "utf8")), 1);
    assert.ok(!existsSync(join(sandbox, "logs/uptime-cron.FAIL")));
  } finally {
    server.close();
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("表: health 500 のあと monitor だけ 503 では知らせを重ねない", async () => {
  const sandbox = makeSandbox();
  const alerts = join(sandbox, "ALERTS.md");
  writeFileSync(alerts, "# alerts\n");
  const now = Math.floor(Date.now() / 1000);
  writeFileSync(join(sandbox, "logs/uptime-cron.FAIL"), `seed\n${now}\n${now}\npublic\n`);
  const { server, base, port } = await startProdServer((req, res) => {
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
    okPage(res);
  });
  try {
    await runScript(sandbox, "scripts/uptime-cron.sh", {
      PROD_URL: base,
      EXPECTED_HOST: `127.0.0.1:${port}`,
      VET402_ALERTS_FILE: alerts,
    });
    assert.equal(countAlerts(readFileSync(alerts, "utf8")), 0);
  } finally {
    server.close();
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("裏の検査そのものが動いていない（401・500）時は、裏の遅れと分けて、すぐ知らせ、6 時間ごとに重ねる", async () => {
  for (const status of [401, 500]) {
    const sandbox = makeSandbox();
    const alerts = join(sandbox, "ALERTS.md");
    writeFileSync(alerts, "# alerts\n");
    const { server, base, port } = await startProdServer((req, res) => {
      if (req.url === "/api/health") {
        res.writeHead(200, { "content-type": "application/json" });
        return void res.end('{"status":"ok"}');
      }
      if (req.url === "/api/cron/monitor-health") {
        res.writeHead(status, { "content-type": "application/json" });
        return void res.end("{}");
      }
      okPage(res);
    });
    try {
      const env = { PROD_URL: base, EXPECTED_HOST: `127.0.0.1:${port}`, VET402_ALERTS_FILE: alerts };
      const marker = join(sandbox, "logs/uptime-cron.FAIL");
      const now = Math.floor(Date.now() / 1000);
      writeFileSync(marker, `seed\n${now - 60}\n${now - 60}\nmonitor\n`);
      await runScript(sandbox, "scripts/uptime-cron.sh", env);
      assert.equal(countAlerts(readFileSync(alerts, "utf8")), 1, `${status}: 裏の遅れの後でも知らせる`);
      await runScript(sandbox, "scripts/uptime-cron.sh", env);
      assert.equal(countAlerts(readFileSync(alerts, "utf8")), 1, `${status}: 直後は重ねない`);
      writeFileSync(marker, `seed\n${now - 22_000}\n${now - 30_000}\npublic\n`);
      await runScript(sandbox, "scripts/uptime-cron.sh", env);
      assert.equal(countAlerts(readFileSync(alerts, "utf8")), 2, `${status}: 6 時間後にもう一度`);
    } finally {
      server.close();
      rmSync(sandbox, { recursive: true, force: true });
    }
  }
});
