import { callMcpTool } from "./helpers/call-mcp-tool.mjs";
import { PAYEE, RESOURCE_ID } from "../../sdk/test/_spend-ledger-pay-harness.mjs";

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { rulesFile } from "../../sdk/test/_spend-ledger-pay-harness.mjs";
import { SPEND_RULES_ENV } from "../dist/spend-ledger-env.js";

const tool = process.argv[2] ?? "safe_pay";
const journalDir = process.argv[3];
const key = process.argv[4];
const url = process.argv[5];
const spendDir = process.argv[6] ?? "";

const env = {
  VOUCH_PAYER_PRIVATE_KEY: key,
  VET402_PAYMENT_JOURNAL: journalDir,
  VET402_SPEND_DIR: spendDir === "" ? "off" : spendDir,
  VOUCH_SESSION_MAX_USD: spendDir === "" ? "5" : "10",
  VOUCH_MAX_PER_TX_USD: "1",
};
if (spendDir !== "") {
  mkdirSync(spendDir, { recursive: true });
  env[SPEND_RULES_ENV] = rulesFile(spendDir, 50);
}

const args =
  tool === "pay_if_trusted"
    ? { resourceId: RESOURCE_ID, resource: url, payee: PAYEE, amountUsd: 0.01 }
    : tool === "find_and_pay"
      ? { q: "weather", mode: "buy" }
      : { url, maxUsd: 0.01 };
const r = await callMcpTool(tool, args, env, {
  payFlow: true,
  findPayFlow: tool === "find_and_pay",
  findUrls: tool === "find_and_pay" ? ["https://stdio-find-seller.test/seller"] : undefined,
  sellerUsd: 0.01,
  timeoutMs: 90_000,
  unsetEnv: ["DATABASE_URL"],
  keepToolUrl: tool !== "find_and_pay",
});
process.stdout.write(JSON.stringify({ signCount: r.signCount, payload: r.payload }));