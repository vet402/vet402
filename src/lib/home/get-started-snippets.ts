import { CONNECT_CHOICES } from "@/lib/connect/snippets";
import { MCP_DOCS_CONNECT_CURSOR } from "@/lib/docs/mcp-connect-cursor-json";

export type GetStartedTab = { id: "pay" | "search" | "sdk" | "rest"; label: string; hint: string; code: string };

/** Local MCP. viem is the library that signs, so it is installed next to the server. The two caps are the owner's. */
export const LOCAL_MCP_JSON = `{
  "mcpServers": {
    "vet402": {
      "command": "npx",
      "args": ["-y", "-p", "viem", "-p", "@vet402/mcp-server@0.4.0", "vet402-mcp"],
      "env": {
        "VOUCH_PAYER_PRIVATE_KEY": "0x...",
        "VOUCH_MAX_PER_TX_USD": "0.10",
        "VOUCH_SESSION_MAX_USD": "1"
      }
    }
  }
}`;

const REST_FIND = `curl -s "https://vet402.com/api/v1/find?q=web%20search&call=plain_get&max_usd=0.05&pay_network=base&pay_asset=USDC"`;

/** The TypeScript snippet of /connect. tests/connect-snippet-runs-1223.test.ts runs it as written. */
function sdkSnippet(): string {
  const code = CONNECT_CHOICES.find((c) => c.id === "buy")?.stacks.find((x) => x.stack === "TypeScript")?.code;
  if (!code) throw new Error("the TypeScript snippet of /connect is missing");
  return code;
}

export const GET_STARTED_TABS: GetStartedTab[] = [
  { id: "pay", label: "MCP", hint: "Finds, checks and pays. Your key stays on your machine.", code: LOCAL_MCP_JSON },
  { id: "search", label: "Hosted MCP", hint: "Finds and checks. No key.", code: MCP_DOCS_CONNECT_CURSOR },
  { id: "sdk", label: "TypeScript", hint: "npm install vet402 viem", code: sdkSnippet() },
  { id: "rest", label: "REST", hint: "No key.", code: REST_FIND },
];
