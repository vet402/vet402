// ============================================================
// /x402/claude-cursor-spending-limit（HTML と .md が同じ文を使う）。
// 入口: CLAUDE_CURSOR_SPENDING_LIMIT_*。上限と setup の実物は packages/vet402 と wallet-page-text。
// ============================================================
import {
  WALLET_APPS,
  WALLET_APPS_TEXT,
  WALLET_EXIT_CODES,
  WALLET_KEY_PRESENT_TEXT,
  WALLET_LIMITS,
  WALLET_LIMITS_CHANGE,
  WALLET_LIMITS_TEXT,
  WALLET_SETUP_COMMAND,
  WALLET_WHAT_HAPPENS,
} from "@/lib/docs/wallet-page-text";
import { SITE_URL } from "@/lib/site-url";

export const CLAUDE_CURSOR_SPENDING_LIMIT_PUBLISHED = "2026-12-30";

const QUESTION = "How to let Claude or Cursor buy x402 APIs with a spending limit";

export const CLAUDE_CURSOR_SPENDING_LIMIT_PAGE = {
  path: "/x402/claude-cursor-spending-limit",
  h1: QUESTION,
  title: QUESTION,
  description: `Run one command to add a small USDC wallet with a ${WALLET_LIMITS} cap to Claude Code, Codex, Cursor or Claude Desktop. The key stays on your computer.`,
  lead: [
    `Run ${WALLET_SETUP_COMMAND} in a terminal on your Mac or Linux machine. It creates a wallet, sets ${WALLET_LIMITS}, and registers the vet402-wallet MCP server in the AI apps it finds.`,
    "Claude or Cursor can then call paid x402 URLs through that server. vet402 signs only inside those limits. The private key never leaves ~/.vet402/wallet on your computer.",
  ] as const,
  sections: {
    run: {
      title: "Run setup once",
      body: WALLET_WHAT_HAPPENS,
    },
    limits: {
      title: "Default limits and when a call stops",
      body: `${WALLET_LIMITS_TEXT} ${WALLET_LIMITS_CHANGE} When a call would cross a limit, the server refuses before it signs. The tool answer says it stopped at the per-payment or per-24-hours limit from the rules file or the env cap.`,
    },
    apps: {
      title: "Pick Claude Code or Cursor",
      body: `${WALLET_APPS_TEXT} Full table: ${SITE_URL}/docs/wallet.`,
    },
    key: {
      title: "Where the key lives",
      body: `Setup writes the signing key to ~/.vet402/wallet and spending rules to ~/.vet402/spend-rules.json. ${WALLET_KEY_PRESENT_TEXT}`,
    },
    more: {
      title: "More detail",
      body: `Step-by-step backup, funding and removal live on the wallet doc at ${SITE_URL}/docs/wallet. ${WALLET_EXIT_CODES}`,
    },
  },
} as const;

export const CLAUDE_CURSOR_SETUP_COMMAND = WALLET_SETUP_COMMAND;

/** For tests that compare apps table to the package. */
export const CLAUDE_CURSOR_WALLET_APPS = WALLET_APPS;