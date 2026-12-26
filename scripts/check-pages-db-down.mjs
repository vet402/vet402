#!/usr/bin/env node
/**
 * audit-screens r3 §25–26: DB 落ち／生きた DB で公開ページを GET し、条件2と禁止語を見る。
 * 用法:
 *   node scripts/check-pages-db-down.mjs           # build + next start、DB 落ち
 *   node scripts/check-pages-db-down.mjs --db      # vouch_screens に対して同じ GET（条件2が0）
 */
import { spawn } from "node:child_process";
import { readFileSync, existsSync, rmSync, openSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:net";

const ROOT = process.cwd();
const PROD_STUB_ENV = {
  APP_ENV: "production",
  API_KEY_PEPPER: "k7Qm9pL2vNw4xR8sT1uY3zA5bC6dE0fG",
  DASHBOARD_SESSION_SECRET: "h4Jn8kM1pQ3rS5tU7vW9xY2zA4bC6dE8f",
  ADMIN_SECRET: "m2Lp6nQ9rT3vX7yZ1aB4cD8eF0gH5jK6l",
  CRON_SECRET: "p5Qr8sT2vW6xZ0aC4eG8iK1mO3qS7uY9z",
  BASE_RPC_URL: "http://127.0.0.1:9",
};
const COPY = "vet402 could not read its records just now. Reload this page in a minute.";
const FORBIDDEN = [
  /has not registered/i,
  /\bNo records\b/i,
  /\bNo purchases\b/i,
  /\bnot listed\b/i,
  /\bno listing\b/i,
  /\b0 of 0\b/i,
  /\bnever\b/i,
  /Reading the ledger failed/i,
];

/** DB を読まない公開ルート（理由は短く）。 */
const NO_DB_READ = new Map([
  ["/legal/terms", "static legal"],
  ["/legal/privacy", "static legal"],
  ["/legal/notice", "static legal"],
  ["/faq", "static"],
  ["/docs", "static docs shell"],
  ["/docs/api", "static"],
  ["/docs/catalogs", "static"],
  ["/docs/after-payment", "static"],
  ["/docs/receipts", "static"],
  ["/docs/safe-pay", "static"],
  ["/connect", "static"],
  ["/connect/trade-dispute", "static"],
  ["/commitments", "static"],
  ["/commitments/aggregator-tier", "static"],
  ["/demo", "static"],
  ["/playground", "static"],
  ["/security", "static"],
  ["/integrity", "static"],
  ["/trust", "static"],
  ["/impact", "static"],
  ["/integrations", "static"],
  ["/for/agent-developers", "static"],
  ["/for/operators", "static"],
  ["/for/wallets", "static"],
  ["/how-verdicts-work", "static"],
  ["/live", "static"],
  ["/operations", "static"],
  ["/operator-log", "static"],
  ["/partners", "static"],
  ["/pricing", "static"],
  ["/reliability", "static"],
  ["/signup", "static"],
  ["/status", "static"],
  ["/tokyo", "static"],
  ["/updates", "static"],
  ["/wallets", "static"],
  ["/watch", "static"],
  ["/ethonline", "static"],
  ["/data/risk", "static"],
  ["/usage/monthly", "static"],
  ["/observatory/unsubscribe", "form only"],
  ["/observatory/confirm", "form only"],
  ["/blog", "static posts index"],
  ["/blog/x402-payment-safety", "static post"],
  ["/check", "paste-check UI"],
  ["/stats", "redirect or static"],
  ["/playground", "static"],
  ["/pricing", "static tiers"],
  ["/research/paying-sellers", "static"],
  ["/reports", "static"],
  ["/reports/2026-11", "static report"],
  ["/rwa", "static"],
  ["/rwa/0xc9c7b38c0942914fc8ea12063bc92dcd3b581670", "CDP external read"],
  ["/memo", "home-ledger: unread hides sections, not condition2"],
  ["/payee", "static hub"],
  ["/observatory/erc8004", "erc8004 table"],
  ["/observatory/nearai", "static nearai note"],
  ["/sellers/plan", "plan form"],
  ["/x402/agent-payment-safety", "static explainer"],
  ["/x402/glossary", "static glossary"],
  ["/x402/report/2026-11", "static report"],
  ["/x402/report/solana/2026-11", "static report"],
  ["/x402/stablecoin-payments", "static explainer"],
]);

const PARAMS = {
  "[agentId]": "94639",
  "[address]": "0xc9c7b38c0942914fc8ea12063bc92dcd3b581670",
  "[host]": "api.example.com",
  "[id]": "00000000-0000-4000-8000-000000000001",
  "[chain]": "base",
  "[month]": "2026-11",
};

function expandRoute(routeKey) {
  let p = routeKey.replace(/\/page$/, "") || "/";
  if (p.includes("/erc-8004/agents/")) {
    p = p.replace("[chain]", "base").replace("[agentId]", PARAMS["[agentId]"]);
  }
  if (p.includes("[slug]")) {
    p = p.replace("[slug]", p.startsWith("/x402/chains") ? "base" : "x402-payment-safety");
  }
  for (const [k, v] of Object.entries(PARAMS)) {
    p = p.replaceAll(k, encodeURIComponent(v));
  }
  return p;
}

function listPublicPageRoutes() {
  const manifestPath = join(ROOT, ".next/app-path-routes-manifest.json");
  if (!existsSync(manifestPath)) {
    console.error("missing .next/app-path-routes-manifest.json — run build first");
    process.exit(2);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  return Object.keys(manifest)
    .filter(
      (k) =>
        k.endsWith("/page") &&
        !k.startsWith("/api/") &&
        !k.includes("/dashboard") &&
        !k.includes("/protect/") &&
        !k.startsWith("/_"),
    )
    .map(expandRoute)
    .sort();
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });
}

function run(cmd, args, env, timeoutMs = 600_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    const t = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`timeout: ${cmd} ${args.join(" ")}`));
    }, timeoutMs);
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      err += d;
    });
    child.on("close", (code) => {
      clearTimeout(t);
      resolve({ code, out, err });
    });
  });
}

async function waitReady(port, child) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error("next start exited early");
    try {
      await fetch(`http://127.0.0.1:${port}/`);
      return;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("next start not ready");
}

async function main() {
  const liveDb = process.argv.includes("--db");
  const skipBuild = process.argv.includes("--skip-build");
  if (!liveDb && !skipBuild) {
    console.log("step 1: build without DATABASE_URL…");
    const build = await run("npm", ["run", "build"], {
      DATABASE_URL: undefined,
      SKIP_CHAIN_READS: "1",
      ...PROD_STUB_ENV,
    });
    if (build.code !== 0) {
      console.error(build.err || build.out);
      process.exit(build.code ?? 1);
    }
  }

  const port = await freePort();
  const childEnv = {
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    NODE_ENV: "production",
    ...PROD_STUB_ENV,
  };
  if (liveDb) {
    childEnv.DATABASE_URL =
      process.env.DATABASE_URL || "postgres://localhost:5432/vouch_screens";
  } else {
    childEnv.SKIP_CHAIN_READS = "1";
    childEnv.VET402_SCREEN_AUDIT = "1";
    childEnv.DATABASE_URL = "postgres://nobody@127.0.0.1:9/none";
  }

  try {
    rmSync(join(ROOT, ".next/cache"), { recursive: true, force: true });
  } catch {
    /* optional */
  }

  console.log(`step 2: next start on :${port} (db=${liveDb ? "live" : "down"})…`);
  const serverLog = openSync(join(ROOT, ".next/check-pages-server.log"), "w");
  const child = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: ROOT,
    env: { ...process.env, ...childEnv },
    stdio: ["ignore", "ignore", serverLog],
  });

  try {
    await waitReady(port, child);
  } catch (e) {
    child.kill("SIGTERM");
    throw e;
  }

  const routes = listPublicPageRoutes();
  let failed = 0;
  for (const path of routes) {
    const url = `http://127.0.0.1:${port}${path}`;
    let status = 0;
    let body = "";
    try {
      const res = await fetch(url, { redirect: "follow" });
      status = res.status;
      body = await res.text();
    } catch (e) {
      console.log(`${path}\tfetch_err\t${e.message}`);
      failed++;
      continue;
    }
    const hasCopy = body.includes(COPY);
    const forb = FORBIDDEN.filter((re) => re.test(body)).map(String);
    const noDb = NO_DB_READ.get(path);
    const forbDb = noDb ? [] : forb;
  if (liveDb) {
      // §26: live vouch_screens — condition2 copy must be absent (forbidden words may appear in static copy).
      const bad = hasCopy;
      const line = `${path}\t${status}\tcopy=${hasCopy ? 1 : 0}\tforbidden=${forb.length}`;
      console.log(line + (forb.length ? `\t${forb.join(";")}` : ""));
      if (bad) failed++;
    } else {
      const needCopy = !noDb;
      const bad404 = needCopy && status === 404;
      const badCopy = needCopy && !hasCopy;
      const badForb = forbDb.length > 0;
      const bad = bad404 || badCopy || badForb;
      let note = noDb ? `no_db_read:${noDb}` : "";
      if (bad404) note += " status_404";
      if (badCopy) note += " missing_copy";
      const line = `${path}\t${status}\tcopy=${hasCopy ? 1 : 0}\tforbidden=${forb.length}${note ? `\t${note}` : ""}`;
      console.log(line + (forb.length ? `\t${forb.join(";")}` : ""));
      if (bad) failed++;
    }
  }

  child.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 300));
  if (child.exitCode === null) child.kill("SIGKILL");

  if (failed > 0) {
    console.error(`FAILED ${failed} route(s)`);
    process.exit(1);
  }
  console.log(`OK ${routes.length} routes`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});