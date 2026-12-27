import { beforePaySnippets } from "@/lib/find/snippets";
import { MCP_DOCS_CONNECT_CURSOR } from "@/lib/docs/mcp-connect-cursor-json";
import { HOME_PASTE_PLACEHOLDER } from "@/lib/site/paste-example-url";

const REST_CHECK_CURL =
  beforePaySnippets(HOME_PASTE_PLACEHOLDER).find((s) => s.id === "curl")?.code ??
  `curl -s "https://vet402.com/api/v1/check?url=${encodeURIComponent(HOME_PASTE_PLACEHOLDER)}"`;

export type GetStartedTab = "agent-mcp" | "hosted-mcp" | "sdk" | "rest";

export const GET_STARTED_TAB_LABEL: Record<GetStartedTab, string> = {
  "agent-mcp": "Pay from your agent",
  "hosted-mcp": "Search and check",
  sdk: "SDK",
  rest: "REST",
};

export const GET_STARTED_TAB_HINT: Record<GetStartedTab, string> = {
  "agent-mcp": "Runs on your machine. Your wallet key stays there.",
  "hosted-mcp": "No key needed. It searches and checks. It does not pay.",
  sdk: "TypeScript client on npm at @vet402/sdk 0.14.0.",
  rest: "curl against vet402.com with no key for a 200 JSON body.",
};

const SAMPLE = HOME_PASTE_PLACEHOLDER;

export const LOCAL_MCP_JSON = `{
  "mcpServers": {
    "vet402": {
      "command": "npx",
      "args": ["-y", "@vet402/mcp-server@0.4.0"],
      "env": {
        "VOUCH_API_URL": "https://vet402.com/api/v1",
        "VOUCH_PAYER_PRIVATE_KEY": "0x…"
      }
    }
  }
}`;

const SDK_SNIPPET = `import { createVouchClient } from "@vet402/sdk";
import { payOrRefuse } from "@vet402/sdk/buyer";
import { privateKeyToAccount } from "viem/accounts";

const vouch = createVouchClient();
const url = ${JSON.stringify(SAMPLE)};
const found = await vouch.resolve(url);
const resourceId = found.resource?.resource_id;
if (!resourceId) throw new Error("no listing");
const d = await vouch.getDecision(resourceId, { role: "payer" });
if (d.recommendation !== "ALLOW" || !d.verifiedTerms) throw new Error("not ALLOW");
const account = privateKeyToAccount(process.env.BUYER_PRIVATE_KEY as \`0x\${string}\`);
const paid = await payOrRefuse({
  payee: d.verifiedTerms.pay_to,
  resource: url,
  amountUsd: 0.05,
  fetch,
  account,
  rules: { maxPerTxUsd: 1, dailyBudgetUsd: 5 },
});
if (paid.status !== "paid") throw new Error(paid.status);`;

export function getStartedCode(tab: GetStartedTab): string {
  switch (tab) {
    case "agent-mcp":
      return LOCAL_MCP_JSON;
    case "hosted-mcp":
      return MCP_DOCS_CONNECT_CURSOR;
    case "sdk":
      return SDK_SNIPPET;
    case "rest":
      return REST_CHECK_CURL;
    default:
      return LOCAL_MCP_JSON;
  }
}