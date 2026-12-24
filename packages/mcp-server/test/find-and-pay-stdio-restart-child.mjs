import { callMcpTool } from "./helpers/call-mcp-tool.mjs";
import { SPEND_DIR_ENV, SPEND_RULES_ENV } from "../dist/spend-ledger-env.js";

const spendDir = process.argv[2];
const rulesPath = process.argv[3];
const key = process.argv[4];
const q = process.argv[5] ?? "weather";

const env = {
  VOUCH_PAYER_PRIVATE_KEY: key,
  [SPEND_DIR_ENV]: spendDir,
  [SPEND_RULES_ENV]: rulesPath,
  VOUCH_SESSION_MAX_USD: "10",
  VOUCH_MAX_PER_TX_USD: "5",
};

const r = await callMcpTool(
  "find_and_pay",
  { q, mode: "buy" },
  env,
  { findPayFlow: true, sellerUsd: 0.01, timeoutMs: 60_000, unsetEnv: ["DATABASE_URL"] },
);
process.stdout.write(
  JSON.stringify({ signCount: r.signCount, reason_codes: r.payload?.reason_codes, payment_state: r.payload?.payment_state, spent_usd: r.payload?.spent_usd }),
);
