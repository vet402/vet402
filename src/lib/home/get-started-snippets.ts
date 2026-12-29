import { CONNECT_CHOICES, VET402_PAY_VERSION } from "@/lib/connect/snippets";
import { MCP_DOCS_CONNECT_CURSOR } from "@/lib/docs/mcp-connect-cursor-json";

export type GetStartedTab = { id: "pay" | "search" | "sdk" | "rest"; label: string; hint: string; lang: string; code: string };

/** Local MCP. Its name differs from the hosted one, so a reader can add both to one file. viem is the library that signs, so it is installed next to the server. The two caps are the owner's. */
export const LOCAL_MCP_JSON = `{
  "mcpServers": {
    "vet402-pay": {
      "command": "/bin/sh",
      "args": ["-c", "cd ~ && exec npx -y -p viem -p @vet402/mcp-server@0.5.0 vet402-mcp"],
      "env": {
        "VOUCH_PAYER_PRIVATE_KEY": "0x...",
        "VOUCH_MAX_PER_TX_USD": "0.10",
        "VOUCH_SESSION_MAX_USD": "1"
      }
    }
  }
}`;

const REST_FIND = `curl -s 'https://vet402.com/api/v1/find?q=web%20search&call=plain_get&max_usd=0.05&pay_network=base&pay_asset=USDC'`;

/** The TypeScript snippet of /connect. tests/connect-snippet-runs-1223.test.ts runs it as written. */
function sdkSnippet(): string {
  const code = CONNECT_CHOICES.find((c) => c.id === "buy")?.stacks.find((x) => x.stack === "TypeScript")?.code;
  if (!code) throw new Error("the TypeScript snippet of /connect is missing");
  return code;
}

export const GET_STARTED_TABS: GetStartedTab[] = [
  { id: "pay", label: "Local MCP", hint: "Finds, checks, and pays. Your key stays on your machine. The wallet needs USDC on Base. Cursor: ~/.cursor/mcp.json. Claude Desktop: claude_desktop_config.json. Keep the servers already in the file. On Windows, run npm install -g @vet402/mcp-server@0.5.0 viem, set \"command\" to \"vet402-mcp\" and remove \"args\".", lang: "json", code: LOCAL_MCP_JSON },
  { id: "search", label: "Hosted MCP", hint: "No key needed. Finds and checks. It never signs a payment. Cursor: add it beside vet402-pay in ~/.cursor/mcp.json. Claude: add https://vet402.com/mcp as a connector.", lang: "json", code: MCP_DOCS_CONNECT_CURSOR },
  { id: "sdk", label: "TypeScript", hint: `npm install vet402@${VET402_PAY_VERSION} viem. Set BUYER_PRIVATE_KEY to a Base wallet with USDC. This pays real USDC, at most 0.05.`, lang: "typescript", code: sdkSnippet() },
  { id: "rest", label: "REST", hint: "Find APIs that delivered, without a key. POST /api/v1/check/batch checks up to 100 URLs with an API key.", lang: "shell", code: REST_FIND },
];
