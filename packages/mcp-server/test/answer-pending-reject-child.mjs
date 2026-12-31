import { trackMkdtempChild } from "./helpers/mkdtemp-track-child.mjs";
// One paying tool call with rejected stdio send (answerPending stays; answer saved to disk).
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { spawn, execSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { SPEND_TEST_HOME_ENV, SPEND_RULES_ENV } from "../dist/spend-ledger-env.js";
import { RESOURCE_ID, PAYEE, PAYER_ADDR, okAccept, allowDecision, rulesFile } from "../../sdk/test/_spend-ledger-pay-harness.mjs";

const tool = process.argv[2] ?? "safe_pay";
const key = process.argv[3];
const journalDir = process.argv[4];
const spendDir = process.argv[5] ?? "";
mkdirSync(journalDir, { recursive: true });
const HOOK = join(dirname(fileURLToPath(import.meta.url)), "helpers/hook-stall-stdio-send.mjs");
const REMAP_HOOK = join(dirname(fileURLToPath(import.meta.url)), "helpers/remap-seller-fetch.mjs");
const PUBLIC_SELLER = "https://stdio-find-seller.test";
const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const ANSWER_SNIPPET = "seller-answer-for-reject-test";

const tlsDir = trackMkdtempChild(mkdtempSync(join(tmpdir(), "ap-reject-tls-")));
execSync(
  `openssl req -x509 -newkey rsa:2048 -keyout "${tlsDir}/key.pem" -out "${tlsDir}/cert.pem" -days 1 -nodes -subj /CN=localhost`,
  { stdio: "ignore" },
);
const tls = { key: readFileSync(join(tlsDir, "key.pem")), cert: readFileSync(join(tlsDir, "cert.pem")) };

const signs = [];
let sellerUrl = "";

const sellerHandler = (req, res) => {
  const paid = req.headers["payment-signature"];
  if (!paid) {
    res.writeHead(402, {
      "payment-required": b64({ x402Version: 2, resource: { url: sellerUrl }, accepts: [{ ...okAccept, amount: "10000" }] }),
    });
    res.end("");
    return;
  }
  signs.push(1);
  res.writeHead(200, {
    "payment-response": b64({ success: true, transaction: `0x${"11".repeat(32)}`, network: "eip155:8453", payer: PAYER_ADDR }),
  });
  res.end(JSON.stringify({ ok: true, note: ANSWER_SNIPPET }));
};

const apiServer = createServer(async (req, res) => {
  const url = req.url ?? "";
  if (url.startsWith("/rpc")) {
    for await (const _c of req) {
      /* drain */
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x0" }));
    return;
  }
  if (tool === "find_and_pay" && url.includes("/find")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        call: "plain_get",
        alternatives: [{ url: `${PUBLIC_SELLER}/seller`, host: "stdio-find-seller.test" }],
        protect_refund: "available",
      }),
    );
    return;
  }
  if (url.includes("/resolve")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ resource: { resource_id: RESOURCE_ID, canonical_url: sellerUrl, method: "GET" } }));
    return;
  }
  if (url.includes("/payees/") && url.includes("/score")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        recommendation: "ALLOW",
        reason_codes: ["l0_pass"],
        facts: { l1: { n_delivered: 3, n_attempts: 3 } },
      }),
    );
    return;
  }
  if (url.includes("/resources/") && url.includes("/decision")) {
    const decision = await allowDecision(PAYEE, "10000").json();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ...decision, inputShapeHash: "c".repeat(64) }));
    return;
  }
  const decision = await allowDecision(PAYEE, "10000").json();
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(decision));
});

await new Promise((resolve) => apiServer.listen(0, "127.0.0.1", resolve));
const sellerServer = createHttpsServer(tls, sellerHandler);
await new Promise((resolve) =>
  sellerServer.listen(0, "127.0.0.1", () => {
    sellerUrl = `https://127.0.0.1:${sellerServer.address().port}/seller`;
    resolve();
  }),
);

const home = trackMkdtempChild(mkdtempSync(join(tmpdir(), "ap-reject-home-")));
mkdirSync(home, { recursive: true });
const env = {
  ...process.env,
  HOME: home,
  [SPEND_TEST_HOME_ENV]: home,
  VOUCH_PAYER_PRIVATE_KEY: key,
  VET402_PAYMENT_JOURNAL: journalDir,
  VET402_SPEND_DIR: spendDir === "" ? "off" : spendDir,
  VOUCH_API_URL: `http://127.0.0.1:${apiServer.address().port}/api/v1`,
  VET402_PAYMENT_RPC_URL: `http://127.0.0.1:${apiServer.address().port}/rpc`,
  VOUCH_SESSION_MAX_USD: "5",
  VOUCH_MAX_PER_TX_USD: "1",
  VET402_TEST_STDIO_SEND_MODE: "reject",
  NODE_TLS_REJECT_UNAUTHORIZED: "0",
};
if (spendDir !== "") {
  mkdirSync(spendDir, { recursive: true });
  env[SPEND_RULES_ENV] = rulesFile(spendDir, 50);
  env.VOUCH_SESSION_MAX_USD = "10";
}
delete env.DATABASE_URL;
if (tool === "find_and_pay") {
  env.VOUCH_TEST_SELLER_REMAP = `${PUBLIC_SELLER}->${sellerUrl.replace(/\/seller$/, "")}`;
}

const toolArgs =
  tool === "pay_if_trusted"
    ? { resourceId: RESOURCE_ID, resource: sellerUrl, payee: PAYEE, amountUsd: 0.01 }
    : tool === "find_and_pay"
      ? { q: "weather", mode: "buy" }
      : { url: sellerUrl, maxUsd: 0.01 };

const lines = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: toolArgs } },
];

const importHooks = tool === "find_and_pay" ? ["--import", REMAP_HOOK, "--import", HOOK] : ["--import", HOOK];
const child = spawn(process.execPath, [...importHooks, join(PKG, "dist/index.js")], {
  env,
  stdio: ["pipe", "pipe", "pipe"],
});
child.stdin.write(`${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
await new Promise((resolve) => {
  const hardStop = setTimeout(() => {
    clearInterval(waitSign);
    try {
      child.kill("SIGKILL");
    } catch {
      /* */
    }
    resolve();
  }, 90_000);
  // Stop the server once every record of the undelivered answer says where the answer was saved.
  const waitSign = setInterval(() => {
    if (signs.length >= 1 && savedPathIsOnEveryRecord()) {
      clearInterval(waitSign);
      child.once("close", () => {
        clearTimeout(hardStop);
        resolve();
      });
      try {
        child.kill("SIGKILL");
      } catch {
        /* */
      }
    }
  }, 25);
});
apiServer.close();
sellerServer.close();

function journalRow() {
  try {
    for (const name of readdirSync(journalDir)) {
      if (!name.endsWith(".json")) continue;
      const row = JSON.parse(readFileSync(join(journalDir, name), "utf8"));
      if (row.answerPending === true || typeof row.answerSavedPath === "string") return row;
    }
  } catch {
    /* */
  }
  return null;
}

function ledgerRows() {
  try {
    return JSON.parse(readFileSync(join(spendDir, "ledger-v1.json"), "utf8")).rows ?? [];
  } catch {
    return [];
  }
}

function savedPathIsOnEveryRecord() {
  const open = [journalRow(), ...(spendDir === "" ? [] : ledgerRows())].filter((r) => r?.answerPending === true);
  return open.length > 0 && open.every((r) => typeof r.answerSavedPath === "string");
}

function answerSavedPathFromStores() {
  const row = journalRow();
  if (typeof row?.answerSavedPath === "string") return row.answerSavedPath;
  if (spendDir !== "") {
    const ledgerPath = join(spendDir, "ledger-v1.json");
    if (existsSync(ledgerPath)) {
      const ledger = JSON.parse(readFileSync(ledgerPath, "utf8"));
      for (const r of ledger.rows ?? []) {
        if (typeof r.answerSavedPath === "string") return r.answerSavedPath;
      }
    }
  }
  return null;
}

process.stdout.write(
  JSON.stringify({
    sellerUrl,
    signCount: signs.length,
    tool,
    answerSavedPath: answerSavedPathFromStores(),
    snippet: ANSWER_SNIPPET,
  }),
);