import { CONNECT_CHOICES, VET402_PAY_VERSION } from "@/lib/connect/snippets";
import { MCP_DOCS_CONNECT_CURSOR } from "@/lib/docs/mcp-connect-cursor-json";
import { LOCAL_MCP_JSON, WALLET_LIMITS, WALLET_SETUP_COMMAND } from "@/lib/docs/wallet-page-text";

export type GetStartedTab = { id: "pay" | "search" | "sdk" | "rest"; label: string; hint: string; lang: string; code: string };

export { LOCAL_MCP_JSON };

const REST_FIND = `curl -s 'https://vet402.com/api/v1/find?q=web%20search&call=plain_get&max_usd=0.05&pay_network=base&pay_asset=USDC'`;

/** The TypeScript snippet of /connect. tests/connect-snippet-runs-1223.test.ts runs it as written. */
function sdkSnippet(): string {
  const code = CONNECT_CHOICES.find((c) => c.id === "buy")?.stacks.find((x) => x.stack === "TypeScript")?.code;
  if (!code) throw new Error("the TypeScript snippet of /connect is missing");
  return code;
}

export const GET_STARTED_TABS: GetStartedTab[] = [
  { id: "pay", label: "Local MCP", hint: `Finds, checks, and pays. Makes a small wallet on your machine, limited to ${WALLET_LIMITS}, and adds it to Claude Code, Codex, Cursor, or Claude Desktop. macOS and Linux, Node 20 or newer. Save the recovery words, then add 1 USDC on Base. For Windows or a key of your own, open /connect.`, lang: "shell", code: WALLET_SETUP_COMMAND },
  { id: "search", label: "Hosted MCP", hint: "No key needed. Finds and checks. It never signs a payment. Cursor: add it to ~/.cursor/mcp.json and keep the servers already there. Claude: add https://vet402.com/mcp as a connector.", lang: "json", code: MCP_DOCS_CONNECT_CURSOR },
  { id: "sdk", label: "TypeScript", hint: `npm install vet402@${VET402_PAY_VERSION} viem. Set BUYER_PRIVATE_KEY to a Base wallet with USDC. This pays real USDC, at most 0.05.`, lang: "typescript", code: sdkSnippet() },
  { id: "rest", label: "REST", hint: "Find APIs that delivered, without a key. POST /api/v1/check/batch checks up to 100 URLs with an API key.", lang: "shell", code: REST_FIND },
];
