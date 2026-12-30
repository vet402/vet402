// ============================================================
// /docs/wallet の文（2026-12-30）。`vet402 setup` と `vet402 wallet`（packages/vet402、npm で公開中の版）が本当にする事だけを書く。
// 上限・アプリの名前・終了コードは tests/wallet-page-1230.test.ts が packages/vet402/src の実物と突き合わせる。
// 1 行の命令は、ホーム・/connect・/docs/mcp などもここから読む。
// 入口: WALLET_SETUP_COMMAND、LOCAL_MCP_JSON、DOCS_WALLET_*。
// ============================================================
import type { DocTableData } from "@/lib/docs/safe-pay-details";

export const WALLET_SETUP_COMMAND = "cd ~ && npx -y vet402@latest setup";
export const WALLET_COMMAND = "cd ~ && npx -y vet402@latest wallet";
export const WALLET_LIMITS = "$0.50 per payment and $2 per 24 hours";

export const DOCS_WALLET_TITLE = "Give your AI app a wallet with limits";
export const DOCS_WALLET_DESCRIPTION = `One line makes a small USDC wallet on your computer, limits it to ${WALLET_LIMITS}, and adds it to Claude Code, Codex, Cursor or Claude Desktop.`;

export const WALLET_SYSTEMS = "macOS and Linux (WSL too), with Node 20 or newer. Native Windows is not supported yet.";

export const WALLET_WHAT_HAPPENS =
  "It shows a plan and asks once. Type y and press Enter. It makes the wallet, sets the limits, adds the server vet402-wallet to the AI apps it finds and starts it once, up to 3 minutes. It pays nothing. Wait for \"Wallet ready.\" and the address before you send money.";

export const WALLET_LIMITS_TEXT = `The first limits are ${WALLET_LIMITS}, counted from each payment. They apply to vet402's payment tools and do not stop another program that can read the key file. The money in this wallet can be lost, so keep it small. Above a limit you may get a link to pay up to $5 from another wallet. You sign it, and these limits do not count it.`;
export const WALLET_LIMITS_CHANGE = "For lower limits, add --per-payment 0.10 --per-day 1 to the first setup. A later setup keeps the limits it finds in ~/.vet402/spend-rules.json.";

export const WALLET_BACKUP_TEXT =
  "Do this yourself before you add money, in a terminal no AI agent can read. Type the last 4 characters of the address. Write the words on paper. The key stays in ~/.vet402/wallet on your computer. vet402 does not receive it and cannot recover it.";

export const WALLET_FUND_TEXT =
  "Send USDC on the Base network to the address from setup. Start with 1 USDC, check that it arrives, and keep up to 5. No ETH is needed to pay. Tokens sent on another network do not show up here and may be lost.";

export const WALLET_TRY_PROMPT = "Get me the weather in London with vet402. Five cents max.";
export const WALLET_TRY_TEXT = "Restart your AI app, then ask it this. It spends real USDC. To see a price and pay nothing, ask for a quote and add \"Do not buy.\"";

export const WALLET_BALANCE_TEXT = "Shows the address, the balance, the limits, what was used in the last 24 hours and what can be spent now.";

export const WALLET_STOP_STEPS = [
  { text: "Disconnect, then restart your AI apps. Until then an open app can pay. The wallet and its money stay.", code: `${WALLET_SETUP_COMMAND} --remove` },
  { text: "Take the money out. Enter your words, or the key you brought, in a wallet app that supports Base. Send the USDC from there. It needs a little ETH on Base for the network fee.", code: null },
  { text: "Delete. When the balance line shows Balance 0.00 and Unconfirmed $0.00, and you have a copy of the words or key, delete the folder ~/.vet402. It holds the key, words, limits, payment records and old app settings. Keep it if another program pays through vet402.", code: null },
] as const;

export const WALLET_AGENT_TEXT =
  "Without a terminal, setup prints the plan, writes nothing and exits with code 2. Show the plan to your user. Once they agree, run the same line with --yes. Leave backup, restore and any key to your user.";
export const WALLET_EXIT_CODES = "Exit codes of setup: 0 done, 2 nobody agreed so nothing was written, 3 refused, unfinished, or no app can use the wallet yet.";

export const WALLET_APPS: DocTableData = {
  label: "Values of --app",
  head: ["App", "Flag"],
  rows: [
    ["Claude Code", "--app claude-code"],
    ["Codex", "--app codex"],
    ["Cursor", "--app cursor"],
    ["Claude Desktop", "--app claude-desktop"],
    ["VS Code", "--app vscode (prints the text to paste)"],
  ],
};
export const WALLET_APPS_TEXT = "Without --app, setup adds the server to each of the first four it finds. To pick one, add its flag. --remove takes it too.";

export const WALLET_KEY_PRESENT_TEXT =
  "If an app already has VOUCH_PAYER_PRIVATE_KEY in its settings, setup names the app, changes nothing and exits with code 3. Do the rest without an AI agent. Save a copy of that key first. Without it, that money is lost. Then remove the key and run setup again. To keep using that wallet, if it is small, run this before setup and enter the key:";

/** Local MCP with a key of your own. Its name differs from the hosted one, so a reader can add both to one file. The two caps are the owner's. */
export const LOCAL_MCP_JSON = `{
  "mcpServers": {
    "vet402-pay": {
      "command": "/bin/sh",
      "args": ["-c", "cd ~ && exec npx -y -p @vet402/mcp-server@0.6.0 vet402-mcp"],
      "env": {
        "VOUCH_PAYER_PRIVATE_KEY": "0x...",
        "VOUCH_MAX_PER_TX_USD": "0.10",
        "VOUCH_SESSION_MAX_USD": "1"
      }
    }
  }
}`;
