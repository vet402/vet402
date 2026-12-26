// ADVICE §5.2: same five prompts on /docs/mcp, /connect, and the home paste MCP tab.

export const MCP_READ_ONLY_LINE =
  "Two tools are not read-only: request_payment_approval opens a payment request for a human, and get_payment_approval hands your agent the payment header that human signed. The other tools read records. vet402 does not pay, sign, or move funds here." as const;

export const MCP_REFUSED_SECTION =
  "If Cursor asks you to approve a vet402 tool and you declined, the check did not run. The server does not pay either way. Re-run the prompt and approve the tool, or call GET /api/v1/check without MCP." as const;

export const MCP_CONNECT_STEPS = [
  "Add the config (JSON, claude mcp add, or Claude.ai connector).",
  "Restart or reload the client so vet402 appears in the tool list.",
  "Paste one of the prompts below. When your client asks for approval, look at the tool name first.",
] as const;

const PROMPT_EXA =
  "Using the vet402 tools, check whether https://api.exa.ai/search delivers after payment. Tell me the verdict (ALLOW, WARN, or BLOCK) and the date of the last delivered paid test.";

const PROMPT_FIND =
  "Using vet402, find x402 sellers that delivered in the last 30 days and whose listing is about web search. Name at most five URLs and their delivered counts.";

const PROMPT_HOST =
  "Using vet402, check my host llm.gedx402.com: which listings has vet402 paid, and what failed on my side if anything?";

export const PROMPT_EXPLAIN =
  "Using vet402, explain the verdict for https://api.exa.ai/search with method POST in one short paragraph. Give the reason texts instead of only the reason codes.";

const PROMPT_PROOF =
  "Using vet402, read this payment proof: network eip155:8453, transaction 0x3978fbe3b9be1f722bc3057fb1cd7600a705f8b0f5daaf28ea0d68e0a9670e6c. Report from, to, amount, and status. Compare amount and recipient to the seller record page yourself. Do not pay anyone.";

export type McpFirstPrompt = { id: string; prompt: string };

export const MCP_FIRST_PROMPTS: readonly McpFirstPrompt[] = [
  { id: "one_url", prompt: PROMPT_EXA },
  { id: "find_search", prompt: PROMPT_FIND },
  { id: "seller_host", prompt: PROMPT_HOST },
  { id: "explain_verdict", prompt: PROMPT_EXPLAIN },
  { id: "payment_proof", prompt: PROMPT_PROOF },
] as const;

export function mcpCheckPromptForUrl(url: string): string {
  const u = url.trim();
  return `Using vet402 (read-only, it does not pay), does ${u} deliver after payment? Quote the verdict and the last delivery date.`;
}