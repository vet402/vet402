import { testMkdtemp, trackMkdtemp } from "./mkdtemp-track.mjs";
import { createServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { spawn, execSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SPEND_DIR_ENV, SPEND_TEST_HOME_ENV } from "../../dist/spend-ledger-env.js";
import { RESOURCE_ID, PAYEE, PAYER_ADDR, okAccept, allowDecision } from "../../../sdk/test/_spend-ledger-pay-harness.mjs";

const PKG = join(dirname(fileURLToPath(import.meta.url)), "../..");
const REMAP_HOOK = join(dirname(fileURLToPath(import.meta.url)), "remap-seller-fetch.mjs");
const PUBLIC_SELLER_PREFIX = "https://stdio-find-seller.test";
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");

function tlsSelfSigned() {
  const dir = testMkdtemp("mcp-tls-");
  execSync(
    `openssl req -x509 -newkey rsa:2048 -keyout "${dir}/key.pem" -out "${dir}/cert.pem" -days 1 -nodes -subj /CN=localhost`,
    { stdio: "ignore" },
  );
  return {
    key: readFileSync(join(dir, "key.pem")),
    cert: readFileSync(join(dir, "cert.pem")),
    dir,
  };
}

/**
 * @returns {Promise<{ text: string, stderr: string, payload: unknown, sellerUrl: string, signCount: number }>}
 */
function localSellerUrlWithRequestQuery(localBase, originalUrl) {
  if (typeof originalUrl !== "string" || originalUrl === "") return localBase;
  try {
    const search = new URL(originalUrl).search;
    return search !== "" ? `${localBase}${search}` : localBase;
  } catch {
    return localBase;
  }
}

async function vet402DecisionBody(profile, micros) {
  const base = await allowDecision(PAYEE, micros).json();
  if (profile === "block") {
    return { ...base, recommendation: "WARN", reason_codes: ["payee_recommendation_warn"] };
  }
  if (profile === "low_delivery") {
    return {
      ...base,
      facts: { ...base.facts, l1: { n_delivered: 1, n_attempts: 10, n_inconclusive: 0 } },
    };
  }
  return base;
}

export function callMcpTool(
  toolName,
  toolArgs,
  envExtra,
  {
    nodeArgs = [],
    timeoutMs = 20_000,
    unsetEnv = [],
    payFlow = false,
    findPayFlow = false,
    findUrls,
    sellerUsd,
    sellerAmountMicros,
    sellerAnswersFree = false,
    carryRequestQuery = false,
    decisionProfile,
    sellerAccept,
    mcpEntry,
    mcpCwd,
    keepToolUrl = false,
    // Kill the server as soon as it answers. Only for a test that reads no file this call writes.
    stopAtAnswer = false,
  } = {},
) {
  const signs = [];
  const sellerStats = { unpaidGets: 0, paymentHeaders: 0 };
  const apiCalls = [];
  let capturedPaymentHeader = null;
  const flowPay = payFlow || findPayFlow;
  const activeArgs = { ...toolArgs, ...(sellerUsd != null ? { __sellerUsd: sellerUsd } : {}) };
  const mcpScript = typeof mcpEntry === "string" ? mcpEntry : join(PKG, "dist/index.js");
  return new Promise((resolve, reject) => {
    let sellerUrl = "";
    let apiServer;
    let sellerServer;

    const sellerHandler = async (req, res) => {
      const url = req.url ?? "";
      if (!url.startsWith("/seller")) {
        res.writeHead(404);
        res.end("");
        return;
      }
      const paid = req.headers["payment-signature"] ?? req.headers["PAYMENT-SIGNATURE"] ?? req.headers["x-payment"];
      if (paid) sellerStats.paymentHeaders += 1;
      if (!paid) {
        if (req.method === "GET") sellerStats.unpaidGets += 1;
        if (sellerAnswersFree) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end("{}");
          return;
        }
        const usd =
          activeArgs.__sellerUsd != null
            ? activeArgs.__sellerUsd
            : activeArgs.amountUsd != null
              ? activeArgs.amountUsd
              : activeArgs.maxUsd != null
                ? activeArgs.maxUsd
                : 0.06;
        const amountAtomic =
          sellerAmountMicros != null
            ? String(sellerAmountMicros)
            : String(Math.round(usd * 1_000_000));
        const accept = {
          ...(sellerAccept ?? okAccept),
          amount: amountAtomic,
        };
        res.writeHead(402, {
          "payment-required": b64({
            x402Version: 2,
            resource: { url: sellerUrl },
            accepts: [accept],
          }),
        });
        res.end("");
        return;
      }
      signs.push(1);
      capturedPaymentHeader = typeof paid === "string" ? paid : Array.isArray(paid) ? paid[0] : String(paid ?? "");
      res.writeHead(200, {
        "payment-response": b64({
          success: true,
          transaction: `0x${"11".repeat(32)}`,
          network: "eip155:8453",
          payer: PAYER_ADDR,
        }),
      });
      res.end(JSON.stringify({ ok: true }));
    };

    const apiHandler = async (req, res) => {
      const url = req.url ?? "";
      apiCalls.push(url);
      if (findPayFlow && url.includes("/find")) {
        const publicSeller = sellerUrl !== "" ? `${PUBLIC_SELLER_PREFIX}/seller` : "";
        const list = findUrls ?? (publicSeller !== "" ? [publicSeller] : []);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            call: "plain_get",
            alternatives: list.map((u) => ({ url: u, host: new URL(u).hostname })),
            protect_refund: "available",
          }),
        );
        return;
      }
      if (url.includes("/resolve")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            resource: {
              resource_id: RESOURCE_ID,
              canonical_url: sellerUrl,
              method: "GET",
            },
          }),
        );
        return;
      }
      if (flowPay && url.startsWith("/rpc")) {
        for await (const _chunk of req) {
          /* drain */
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x0" }));
        return;
      }
      if (payFlow && toolName === "pay_if_trusted" && url.startsWith("/seller")) {
        await sellerHandler(req, res);
        return;
      }
      if (url.includes("/resources/") && url.includes("/decision")) {
        const usd =
          activeArgs.__sellerUsd != null
            ? activeArgs.__sellerUsd
            : activeArgs.maxUsd != null
              ? activeArgs.maxUsd
              : 0.06;
        const micros =
          sellerAmountMicros != null ? String(sellerAmountMicros) : String(Math.round(usd * 1_000_000));
        const decision = await vet402DecisionBody(decisionProfile, micros);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ...decision, inputShapeHash: "c".repeat(64) }));
        return;
      }
      if (url.includes("/decision") || url.includes("/check")) {
        const micros = activeArgs.amountUsd != null ? String(Math.round(activeArgs.amountUsd * 1_000_000)) : "60000";
        const decision = await vet402DecisionBody(decisionProfile, micros);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(decision));
        return;
      }
      if (url.includes("/payees/") && url.includes("/score")) {
        const now = Date.now();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            recommendation: "ALLOW",
            scoredAt: new Date(now).toISOString(),
            cacheExpiresAt: new Date(now + 300_000).toISOString(),
            reason_codes: ["l0_pass"],
            facts: { l1: { n_delivered: 3, n_attempts: 3 } },
          }),
        );
        return;
      }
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
    };

    const startChild = () => {
      const apiPort = apiServer.address().port;
      const remapPair =
        findPayFlow && sellerUrl !== ""
          ? `${PUBLIC_SELLER_PREFIX}->${sellerUrl.replace(/\/seller$/, "")}`
          : "";
      const findPayNodeArgs = remapPair !== "" ? ["--import", REMAP_HOOK] : [];
      const tempHome = testMkdtemp("mcp-call-home-");
      const defaultSpendDir = join(tempHome, "spend");
      mkdirSync(defaultSpendDir, { recursive: true });
      const pitResource =
        carryRequestQuery && typeof toolArgs.resource === "string"
          ? localSellerUrlWithRequestQuery(sellerUrl, toolArgs.resource)
          : sellerUrl;
      const spUrl =
        carryRequestQuery && typeof toolArgs.url === "string"
          ? localSellerUrlWithRequestQuery(sellerUrl, toolArgs.url)
          : sellerUrl;
      const resolvedArgs =
        payFlow && toolName === "pay_if_trusted"
          ? {
              ...toolArgs,
              resource: keepToolUrl && typeof toolArgs.resource === "string" ? toolArgs.resource : pitResource,
              resourceId: toolArgs.resourceId ?? RESOURCE_ID,
            }
          : payFlow && toolName === "safe_pay"
            ? {
                ...toolArgs,
                url: keepToolUrl && typeof toolArgs.url === "string" ? toolArgs.url : spUrl,
                maxUsd: toolArgs.maxUsd ?? 1,
              }
            : toolArgs;
      Object.assign(activeArgs, resolvedArgs);
      const env = {
        ...process.env,
        HOME: tempHome,
        [SPEND_TEST_HOME_ENV]: tempHome,
        VOUCH_API_URL: `http://127.0.0.1:${apiPort}/api/v1`,
        // An approval request must not reach the public server. Nothing listens on this port.
        VET402_APPROVAL_MCP_URL: "http://127.0.0.1:9/mcp",
        VET402_PAYMENT_JOURNAL: "off",
        [SPEND_DIR_ENV]: defaultSpendDir,
        ...(flowPay ? { VET402_PAYMENT_RPC_URL: `http://127.0.0.1:${apiPort}/rpc`, NODE_TLS_REJECT_UNAUTHORIZED: "0" } : {}),
        ...(remapPair !== "" ? { VOUCH_TEST_SELLER_REMAP: remapPair } : {}),
        ...envExtra,
      };
      if (!("VOUCH_PAYER_PRIVATE_KEY" in envExtra)) delete env.VOUCH_PAYER_PRIVATE_KEY;
      if (!("VOUCH_SOLANA_PAYER_SECRET_KEY" in envExtra)) delete env.VOUCH_SOLANA_PAYER_SECRET_KEY;
      for (const key of unsetEnv) delete env[key];
      const lines = [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } },
        },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: toolName, arguments: resolvedArgs } },
      ];
      const child = spawn(process.execPath, [...findPayNodeArgs, ...nodeArgs, mcpScript], {
        env,
        stdio: ["pipe", "pipe", "pipe"],
        ...(typeof mcpCwd === "string" ? { cwd: mcpCwd } : {}),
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
      let answered = false;
      const timer = setTimeout(() => {
        child.kill();
        apiServer.close();
        sellerServer?.close();
        reject(new Error(`${answered ? "the server answered but did not end" : "tools/call timed out"}\n${err}`));
      }, timeoutMs);
      const finish = (text) => {
        if (answered) return;
        answered = true;
        let payload = null;
        try {
          const outer = JSON.parse(text);
          const inner = JSON.parse(outer.result?.content?.[0]?.text ?? "{}");
          payload = inner;
        } catch {
          payload = null;
        }
        const result = {
          text,
          stderr: err,
          payload,
          sellerUrl,
          signCount: signs.length,
          capturedPaymentHeader,
          sellerStats: { ...sellerStats },
          apiCalls: [...apiCalls],
        };
        // The server still writes to disk after its answer: it clears `answerPending` once the answer is out. Killing it
        // here made those files depend on which came first. Close stdin instead and wait for it to end by itself, so
        // every write is done when a test reads the files. The timer above still fails a server that does not end.
        child.once("close", () => {
          clearTimeout(timer);
          apiServer.close();
          sellerServer?.close();
          resolve({ ...result, stderr: err });
        });
        if (stopAtAnswer) child.kill();
        else child.stdin.end();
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
    };

    apiServer = createServer(apiHandler);
    apiServer.listen(0, "127.0.0.1", () => {
      const apiPort = apiServer.address().port;
      const pinnedSeller = typeof envExtra.VOUCH_TEST_CANONICAL_SELLER_URL === "string" ? envExtra.VOUCH_TEST_CANONICAL_SELLER_URL : "";
      if (flowPay && pinnedSeller !== "") {
        sellerUrl = pinnedSeller;
        startChild();
        return;
      }
      if (flowPay && (toolName === "safe_pay" || findPayFlow)) {
        const tls = tlsSelfSigned();
        sellerServer = createHttpsServer({ key: tls.key, cert: tls.cert }, sellerHandler);
        sellerServer.listen(0, "127.0.0.1", () => {
          const base = `https://127.0.0.1:${sellerServer.address().port}/seller`;
          sellerUrl =
            carryRequestQuery && typeof toolArgs.url === "string"
              ? localSellerUrlWithRequestQuery(base, toolArgs.url)
              : base;
          startChild();
        });
        return;
      }
      if (payFlow) {
        sellerUrl = `http://127.0.0.1:${apiPort}/seller`;
        if (carryRequestQuery && toolName === "pay_if_trusted" && typeof toolArgs.resource === "string") {
          sellerUrl = localSellerUrlWithRequestQuery(sellerUrl, toolArgs.resource);
        }
      }
      startChild();
    });
  });
}

/**
 * Several tools/call requests in one MCP process and one seller (stable URL / request key).
 * @param {{ name: string, arguments: Record<string, unknown> }[]} toolCalls
 */
export function callMcpToolSequence(
  toolCalls,
  envExtra,
  {
    nodeArgs = [],
    timeoutMs = 30_000,
    unsetEnv = [],
    payFlow = false,
    findPayFlow = false,
    findUrls,
    sellerUsd,
    sellerAmountMicros,
    sellerAnswersFree = false,
    decisionProfile,
    sellerAccept,
    // Send each call only after the answer to the one before. By default all are sent at once.
    oneAtATime = false,
    mcpEntry,
    mcpCwd,
    keepToolUrl = false,
  } = {},
) {
  const signs = [];
  const sellerStats = { unpaidGets: 0, paymentHeaders: 0 };
  const apiCalls = [];
  let capturedPaymentHeader = null;
  const flowPay = payFlow || findPayFlow;
  const activeArgs = { ...(sellerUsd != null ? { __sellerUsd: sellerUsd } : {}) };
  const mcpScript = typeof mcpEntry === "string" ? mcpEntry : join(PKG, "dist/index.js");
  return new Promise((resolve, reject) => {
    let sellerUrl = "";
    let apiServer;
    let sellerServer;

    const sellerHandler = async (req, res) => {
      const url = req.url ?? "";
      if (!url.startsWith("/seller")) {
        res.writeHead(404);
        res.end("");
        return;
      }
      const paid = req.headers["payment-signature"] ?? req.headers["PAYMENT-SIGNATURE"] ?? req.headers["x-payment"];
      if (paid) sellerStats.paymentHeaders += 1;
      if (!paid) {
        if (req.method === "GET") sellerStats.unpaidGets += 1;
        if (sellerAnswersFree) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end("{}");
          return;
        }
        const usd =
          activeArgs.__sellerUsd != null
            ? activeArgs.__sellerUsd
            : activeArgs.amountUsd != null
              ? activeArgs.amountUsd
              : activeArgs.maxUsd != null
                ? activeArgs.maxUsd
                : 0.06;
        const amountAtomic =
          sellerAmountMicros != null
            ? String(Array.isArray(sellerAmountMicros) ? sellerAmountMicros[Math.min(signs.length, sellerAmountMicros.length - 1)] : sellerAmountMicros)
            : String(Math.round(usd * 1_000_000));
        const accept = {
          ...(sellerAccept ?? okAccept),
          amount: amountAtomic,
        };
        res.writeHead(402, {
          "payment-required": b64({
            x402Version: 2,
            resource: { url: sellerUrl },
            accepts: [accept],
          }),
        });
        res.end("");
        return;
      }
      signs.push(1);
      capturedPaymentHeader = typeof paid === "string" ? paid : Array.isArray(paid) ? paid[0] : String(paid ?? "");
      res.writeHead(200, {
        "payment-response": b64({
          success: true,
          transaction: `0x${"11".repeat(32)}`,
          network: "eip155:8453",
          payer: PAYER_ADDR,
        }),
      });
      res.end(JSON.stringify({ ok: true }));
    };

    const apiHandler = async (req, res) => {
      const url = req.url ?? "";
      apiCalls.push(url);
      if (findPayFlow && url.includes("/find")) {
        const publicSeller = sellerUrl !== "" ? `${PUBLIC_SELLER_PREFIX}/seller` : "";
        const list = findUrls ?? (publicSeller !== "" ? [publicSeller] : []);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            call: "plain_get",
            alternatives: list.map((u) => ({ url: u, host: new URL(u).hostname })),
            protect_refund: "available",
          }),
        );
        return;
      }
      if (url.includes("/resolve")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            resource: {
              resource_id: RESOURCE_ID,
              canonical_url: sellerUrl,
              method: "GET",
            },
          }),
        );
        return;
      }
      if (flowPay && url.startsWith("/rpc")) {
        for await (const _chunk of req) {
          /* drain */
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x0" }));
        return;
      }
      if (payFlow && url.startsWith("/seller")) {
        await sellerHandler(req, res);
        return;
      }
      if (url.includes("/resources/") && url.includes("/decision")) {
        const usd =
          activeArgs.__sellerUsd != null
            ? activeArgs.__sellerUsd
            : activeArgs.maxUsd != null
              ? activeArgs.maxUsd
              : 0.06;
        const micros =
          sellerAmountMicros != null ? String(Array.isArray(sellerAmountMicros) ? sellerAmountMicros[Math.min(signs.length, sellerAmountMicros.length - 1)] : sellerAmountMicros) : String(Math.round(usd * 1_000_000));
        const decision = await vet402DecisionBody(decisionProfile, micros);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ...decision, inputShapeHash: "c".repeat(64) }));
        return;
      }
      if (url.includes("/decision") || url.includes("/check")) {
        const usd =
          activeArgs.__sellerUsd != null
            ? activeArgs.__sellerUsd
            : activeArgs.maxUsd != null
              ? activeArgs.maxUsd
              : 0.06;
        const micros =
          sellerAmountMicros != null ? String(Array.isArray(sellerAmountMicros) ? sellerAmountMicros[Math.min(signs.length, sellerAmountMicros.length - 1)] : sellerAmountMicros) : String(Math.round(usd * 1_000_000));
        const decision = await vet402DecisionBody(decisionProfile, micros);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(decision));
        return;
      }
      if (url.includes("/payees/") && url.includes("/score")) {
        const now = Date.now();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            recommendation: "ALLOW",
            scoredAt: new Date(now).toISOString(),
            cacheExpiresAt: new Date(now + 300_000).toISOString(),
            reason_codes: ["l0_pass"],
            facts: { l1: { n_delivered: 3, n_attempts: 3 } },
          }),
        );
        return;
      }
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
    };

    const resolveArgs = (name, toolArgs) => {
      if (payFlow && name === "pay_if_trusted") {
        return {
          ...toolArgs,
          resource: keepToolUrl && typeof toolArgs.resource === "string" ? toolArgs.resource : sellerUrl,
          resourceId: toolArgs.resourceId ?? RESOURCE_ID,
        };
      }
      if (payFlow && name === "safe_pay") {
        return {
          ...toolArgs,
          url: keepToolUrl && typeof toolArgs.url === "string" ? toolArgs.url : sellerUrl,
          maxUsd: toolArgs.maxUsd ?? 1,
        };
      }
      return toolArgs;
    };

    const startChild = () => {
      const apiPort = apiServer.address().port;
      const remapPair =
        findPayFlow && sellerUrl !== ""
          ? `${PUBLIC_SELLER_PREFIX}->${sellerUrl.replace(/\/seller$/, "")}`
          : "";
      const findPayNodeArgs = remapPair !== "" ? ["--import", REMAP_HOOK] : [];
      const tempHome = testMkdtemp("mcp-call-home-");
      const defaultSpendDir = join(tempHome, "spend");
      mkdirSync(defaultSpendDir, { recursive: true });
      const env = {
        ...process.env,
        HOME: tempHome,
        [SPEND_TEST_HOME_ENV]: tempHome,
        VOUCH_API_URL: `http://127.0.0.1:${apiPort}/api/v1`,
        // An approval request must not reach the public server. Nothing listens on this port.
        VET402_APPROVAL_MCP_URL: "http://127.0.0.1:9/mcp",
        VET402_PAYMENT_JOURNAL: "off",
        [SPEND_DIR_ENV]: defaultSpendDir,
        ...(flowPay ? { VET402_PAYMENT_RPC_URL: `http://127.0.0.1:${apiPort}/rpc`, NODE_TLS_REJECT_UNAUTHORIZED: "0" } : {}),
        ...(remapPair !== "" ? { VOUCH_TEST_SELLER_REMAP: remapPair } : {}),
        ...envExtra,
      };
      if (!("VOUCH_PAYER_PRIVATE_KEY" in envExtra)) delete env.VOUCH_PAYER_PRIVATE_KEY;
      for (const key of unsetEnv) delete env[key];
      const resolved = toolCalls.map((c) => ({ name: c.name, arguments: resolveArgs(c.name, c.arguments) }));
      if (sellerUsd != null) activeArgs.__sellerUsd = sellerUsd;
      Object.assign(activeArgs, resolved[resolved.length - 1]?.arguments ?? {});
      const lines = [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "0" } },
        },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        ...resolved.map((c, i) => ({
          jsonrpc: "2.0",
          id: i + 2,
          method: "tools/call",
          params: { name: c.name, arguments: c.arguments },
        })),
      ];
      const child = spawn(process.execPath, [...findPayNodeArgs, ...nodeArgs, mcpScript], {
        env,
        stdio: ["pipe", "pipe", "pipe"],
        ...(typeof mcpCwd === "string" ? { cwd: mcpCwd } : {}),
      });
      let out = "";
      let err = "";
      const signCountAt = [];
      child.stdout.on("data", (d) => {
        out += d;
        const whole = out.slice(0, out.lastIndexOf("\n") + 1).split("\n").filter((l) => l.trim());
        for (const line of whole) {
          let id;
          try {
            id = JSON.parse(line).id;
          } catch {
            continue;
          }
          if (typeof id !== "number" || id < 2 || signCountAt[id - 2] !== undefined) continue;
          signCountAt[id - 2] = signs.length;
          if (!oneAtATime) continue;
          if (id - 1 < resolved.length) child.stdin.write(`${JSON.stringify(lines[id + 1])}\n`);
          else child.stdin.end();
        }
      });
      child.stderr.on("data", (d) => {
        err += d;
      });
      child.stdin.write(`${(oneAtATime ? lines.slice(0, 3) : lines).map((l) => JSON.stringify(l)).join("\n")}\n`);
      if (!oneAtATime) child.stdin.end();
      const timer = setTimeout(() => {
        child.kill();
        apiServer.close();
        sellerServer?.close();
        reject(new Error(`tools/call sequence timed out\n${err}`));
      }, timeoutMs);
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (child.exitCode === null && !child.killed) child.kill();
        apiServer.close();
        sellerServer?.close();
        const payloads = [];
        for (const line of out.split("\n")) {
          if (!line.trim()) continue;
          try {
            const msg = JSON.parse(line);
            if (typeof msg.id === "number" && msg.id >= 2 && msg.result) {
              const inner = JSON.parse(msg.result?.content?.[0]?.text ?? "{}");
              payloads[msg.id - 2] = inner;
            }
          } catch {
            /* partial */
          }
        }
        resolve({
          results: toolCalls.map((_, i) => {
            const payload = payloads[i] ?? null;
            return { payload, stderr: err, signCount: signs.length, signCountAtAnswer: signCountAt[i] };
          }),
          sellerUrl,
          stderr: err,
        });
      };
      child.on("close", finish);
    };

    apiServer = createServer(apiHandler);
    apiServer.listen(0, "127.0.0.1", () => {
      const pinnedSeller = typeof envExtra.VOUCH_TEST_CANONICAL_SELLER_URL === "string" ? envExtra.VOUCH_TEST_CANONICAL_SELLER_URL : "";
      if (flowPay && pinnedSeller !== "") {
        sellerUrl = pinnedSeller;
        startChild();
        return;
      }
      if (flowPay) {
        const tls = tlsSelfSigned();
        sellerServer = createHttpsServer({ key: tls.key, cert: tls.cert }, sellerHandler);
        sellerServer.listen(0, "127.0.0.1", () => {
          sellerUrl = `https://127.0.0.1:${sellerServer.address().port}/seller`;
          startChild();
        });
        return;
      }
      startChild();
    });
  });
}