// ============================================================
// /x402/claude-cursor-spending-limit（HTML と .md が同じ文を使う）。
// 入口: CLAUDE_CURSOR_SPENDING_LIMIT_*。上限と setup の実物は packages/vet402 と wallet-page-text。
// ============================================================
import {
  WALLET_BACKUP_TEXT,
  WALLET_BALANCE_TEXT,
  WALLET_COMMAND,
  WALLET_FUND_TEXT,
  WALLET_SETUP_COMMAND,
  WALLET_TRY_TEXT,
} from "@/lib/docs/wallet-page-text";
import { SITE_URL } from "@/lib/site-url";

export const CLAUDE_CURSOR_SPENDING_LIMIT_PUBLISHED = "2026-12-30";

const QUESTION = "How to let Claude Code or Cursor pay for x402 APIs with a spending limit";

export const CLAUDE_CURSOR_SETUP_CLAUDE = `${WALLET_SETUP_COMMAND} --app claude-code`;
export const CLAUDE_CURSOR_SETUP_CURSOR = `${WALLET_SETUP_COMMAND} --app cursor`;
export const CLAUDE_CURSOR_VERIFY_CLAUDE = "claude mcp list";
export const CLAUDE_CURSOR_VERIFY_CURSOR = "grep vet402-wallet ~/.cursor/mcp.json";

/** Default file after first setup (packages/vet402/src/setup.ts). */
export const CLAUDE_CURSOR_SPEND_RULES_EXAMPLE = `{
  "version": 1,
  "rules": {
    "maxPerTxUsd": 0.5,
    "maxPerDayUsd": 2
  }
}`;

/** Optional fields: packages/sdk/src/spend-rules.ts and spend-rules-file.ts. No seller allowlist field. */
export const CLAUDE_CURSOR_SPEND_RULES_FIELDS =
  "maxPerTxUsd, maxPerDayUsd, maxCountPerHour, perPayee, perHost, perResourceId, denyPayTo, requireAllow, minDeliveryRate, expiresAt";

export const CLAUDE_CURSOR_MCP_PER_TX_ARG = "maxPerTxUsd";

/** From packages/mcp-server/src/spend-ledger-notes.ts (spend-rules refusals). */
export const CLAUDE_CURSOR_REFUSAL_MAX_PER_TX = "Stopped by the per-payment cap in the owner's rules file.";
export const CLAUDE_CURSOR_REFUSAL_MAX_PER_DAY = "Stopped by the 24-hour spend total in the owner's rules file.";
export const CLAUDE_CURSOR_REFUSAL_MAX_COUNT = "Stopped by the hourly payment count in the owner's rules file.";

export const CLAUDE_CURSOR_SPENDING_LIMIT_PAGE = {
  path: "/x402/claude-cursor-spending-limit",
  h1: QUESTION,
  title: QUESTION,
  description:
    "Run one setup command per app to add vet402-wallet with $0.50 per payment and $2 per 24 hours on Base USDC. Check wallet_status or npx vet402 wallet before you fund.",
  lead: [
    "Run one setup command for the app you use. It registers vet402-wallet with default caps from ~/.vet402/spend-rules.json.",
    "Fund only a small amount of USDC on Base. Any local program on the same computer can read the key file.",
    "The MCP tool wallet_status and the terminal command below show address, balance, limits, and what is left to spend before any payment.",
  ] as const,
  sections: {
    apps: {
      title: "Register Claude Code or Cursor",
      body: `Claude Code: ${CLAUDE_CURSOR_SETUP_CLAUDE}. Cursor: ${CLAUDE_CURSOR_SETUP_CURSOR}. Confirm with ${CLAUDE_CURSOR_VERIFY_CLAUDE} (look for vet402-wallet) or ${CLAUDE_CURSOR_VERIFY_CURSOR}. Flags table: ${SITE_URL}/docs/wallet.`,
    },
    beforeFund: {
      title: "Check limits before you add money",
      body: `In the app, call the wallet_status MCP tool. It returns address, USDC balance on Base, per_payment_usd, per_24h_usd, used_24h_usd, and can_spend_usd. In a terminal, ${WALLET_COMMAND} prints the same figures in prose.`,
    },
    rules: {
      title: "Change limits in spend-rules.json",
      body: `Edit ~/.vet402/spend-rules.json yourself, not through an AI agent. The sample below is what first setup writes. Usable rule fields: ${CLAUDE_CURSOR_SPEND_RULES_FIELDS}. Per paid call, pay_if_trusted and check_resource_decision accept an optional ${CLAUDE_CURSOR_MCP_PER_TX_ARG} ceiling in USD (clamped by the server). After you edit the file, restart the app.`,
    },
    refused: {
      title: "What you see when a limit blocks payment",
      body: `When spend-rules refuse, the tool summary includes one of: "${CLAUDE_CURSOR_REFUSAL_MAX_PER_TX}", "${CLAUDE_CURSOR_REFUSAL_MAX_PER_DAY}", or "${CLAUDE_CURSOR_REFUSAL_MAX_COUNT}".`,
    },
    limits: {
      title: "What these limits cannot stop",
      body:
        "The caps apply only while vet402-wallet signs. Another program on the same computer can read ~/.vet402/wallet and pay with no cap. When a payment would exceed spend-rules.json (per payment, per 24 hours, hourly count, or the server per-tx ceiling), vet402-wallet may offer a browser link to approve up to $5 in Base USDC. You sign that approval in the browser from another wallet. It does not add to the totals in ~/.vet402/spend-rules.json. Keep the funded balance small.",
    },
    run: {
      title: "Finish setup and try a paid call",
      body: `Run setup once with y when asked. ${WALLET_BACKUP_TEXT} ${WALLET_FUND_TEXT} ${WALLET_TRY_TEXT} ${WALLET_BALANCE_TEXT} Removal and more detail are on the wallet doc.`,
    },
  },
} as const;

export const CLAUDE_CURSOR_SETUP_COMMAND = WALLET_SETUP_COMMAND;

/** For tests that compare apps table to the package. */
export { WALLET_APPS as CLAUDE_CURSOR_WALLET_APPS } from "@/lib/docs/wallet-page-text";