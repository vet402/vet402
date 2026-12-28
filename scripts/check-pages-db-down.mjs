#!/usr/bin/env node
/**
 * audit-screens r4: DB 落ち／生きた DB で公開ページを GET し、条件2・digest・禁止語を見る。
 * 用法:
 *   node scripts/check-pages-db-down.mjs           # build + next start、DB 落ち（TCP で接続だけ数える）
 *   node scripts/check-pages-db-down.mjs --db      # vouch_screens に対して同じ GET（条件2・digest が 0）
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
const DIGEST = "VET402_RECORDS_UNREAD";
const RATE_LIMIT_UNAVAILABLE =
  "vet402 could not check the request limit just now, so this page was not loaded.";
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

/**
 * 台帳を読みに行くが、読めなくても 200 の画面を出してよいページ。理由は、実際に読む関数と、読めない時の画面。
 * ここに無いページは、条件2・digest・制限の 503・「could not be read」のどれかが画面に要る。
 */
const DECORATIVE_OK = new Map([
  ["/memo", "ledger sections use readRecord; the sections are left out when unread"],
  ["/signup", "getCeloPublicExample only: one example line is left out"],
  ["/tokyo", "live ENS steps; the page prints the step that failed"],
  ["/usage/monthly", "loadMonthlyDecisionUsage runs only with a query"],
  ["/sellers/plan", "readSellerPlanHostStatus runs only with a host in the query"],
  ["/rwa/0xc9c7b38c0942914fc8ea12063bc92dcd3b581670", "consumeIpRateLimit only; the facts come from the chain route"],
]);
/** ページの中の節ごとに「読めなかった」と書く画面。 */
const SECTION_UNREAD = /could not be read/i;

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

function loadRevalidateRoutes() {
  const manifestPath = join(ROOT, ".next/prerender-manifest.json");
  if (!existsSync(manifestPath)) return new Set();
  const data = JSON.parse(readFileSync(manifestPath, "utf8"));
  const out = new Set();
  for (const [route, info] of Object.entries(data.routes ?? {})) {
    if (
      info &&
      typeof info.initialRevalidateSeconds === "number" &&
      info.initialRevalidateSeconds > 0
    ) {
      const path = route === "/" ? "/" : route.replace(/\/$/, "") || "/";
      out.add(path);
    }
  }
  return out;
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

function startDbTrap() {
  let hits = 0;
  const server = createServer((socket) => {
    hits++;
    socket.destroy();
  });
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        port,
        server,
        resetHits: () => {
          hits = 0;
        },
        getHits: () => hits,
        close: () =>
          new Promise((res) => {
            server.close(() => res());
          }),
      });
    });
    server.on("error", reject);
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

function markerOf(body) {
  if (body.includes(COPY)) return "copy";
  if (body.includes(DIGEST)) return "digest";
  if (body.includes(RATE_LIMIT_UNAVAILABLE)) return "rate503";
  return "";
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

  const revalidateRoutes = loadRevalidateRoutes();
  let dbTrap = null;
  if (!liveDb) {
    dbTrap = await startDbTrap();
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
    // ローカル監査は dead RPC スタブのまま。組み立てと同様に鎖読みを切る（本番では未設定）。
    childEnv.SKIP_CHAIN_READS = "1";
  } else {
    childEnv.SKIP_CHAIN_READS = "1";
    childEnv.DATABASE_URL = `postgres://audit@127.0.0.1:${dbTrap.port}/vouch`;
  }

  try {
    rmSync(join(ROOT, ".next/cache"), { recursive: true, force: true });
  } catch {
    /* optional */
  }

  console.log(`step 2: next start on :${port} (db=${liveDb ? "live" : "trap"})…`);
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
    if (dbTrap) await dbTrap.close();
    throw e;
  }

  const routes = listPublicPageRoutes();
  let failed = 0;
  let routeIndex = 0;
  console.log("route\tstatus\tdb_hits\tmarker");
  for (const path of routes) {
    if (dbTrap) dbTrap.resetHits();
    const url = `http://127.0.0.1:${port}${path}`;
    const forwardedFor = `10.200.${Math.floor(routeIndex / 256)}.${routeIndex % 256}`;
    routeIndex++;
    let status = 0;
    let body = "";
    try {
      const res = await fetch(url, {
        redirect: "follow",
        // 人の頁（HTML）を見る。Accept を書かない node の fetch には文字だけの版が返る（src/lib/front-door/tool-reader.ts）。
        headers: { "x-forwarded-for": forwardedFor, accept: "text/html" },
      });
      status = res.status;
      body = await res.text();
    } catch (e) {
      console.log(`${path}\tfetch_err\t0\t${e.message}`);
      failed++;
      continue;
    }
    const dbHits = dbTrap ? dbTrap.getHits() : -1;
    const marker = markerOf(body);
    const forb = FORBIDDEN.filter((re) => re.test(body)).map(String);
    const readsLedger =
      !liveDb && (dbHits >= 1 || revalidateRoutes.has(path));
    const decor = DECORATIVE_OK.get(path);
    const justified = Boolean(decor);

    if (liveDb) {
      const bad = body.includes(COPY) || body.includes(DIGEST);
      const line = `${path}\t${status}\t${dbHits}\t${marker || "-"}`;
      console.log(line + (forb.length ? `\tforbidden=${forb.join(";")}` : ""));
      if (bad) failed++;
    } else {
      const needsUnreadUi = readsLedger && !justified;
      const hasUnreadUi = marker === "copy" || marker === "digest" || marker === "rate503";
      const sectionUnread =
        needsUnreadUi && status >= 200 && status < 400 && !hasUnreadUi && SECTION_UNREAD.test(body);
      // 前の良いページ: DB へつなぎに行かずに返った 200 だけ。
      const cachedGood = needsUnreadUi && status === 200 && !hasUnreadUi && dbHits === 0;
      const bad404 = needsUnreadUi && status === 404;
      const badUnread = needsUnreadUi && !hasUnreadUi && !cachedGood && !sectionUnread;
      const badForb = forb.length > 0 && needsUnreadUi && !hasUnreadUi && !cachedGood && !sectionUnread;
      const bad = bad404 || badUnread || badForb;
      let note = "";
      if (justified) note += `decor:${decor}`;
      else if (readsLedger) note += "reads_db";
      if (cachedGood) note += " cached_ok";
      if (sectionUnread) note += " section_unread";
      if (bad404) note += " status_404";
      if (badUnread) note += " missing_unread_ui";
      const line = `${path}\t${status}\t${dbHits}\t${marker || "-"}${note ? `\t${note}` : ""}`;
      console.log(line + (forb.length ? `\tforbidden=${forb.join(";")}` : ""));
      if (bad) failed++;
    }
  }

  child.kill("SIGTERM");
  await new Promise((r) => setTimeout(r, 300));
  if (child.exitCode === null) child.kill("SIGKILL");
  if (dbTrap) await dbTrap.close();

  console.log("\ndecorative_ok (route → reason):");
  for (const [route, reason] of [...DECORATIVE_OK.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    console.log(`${route}\t${reason}`);
  }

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