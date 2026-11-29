import { keylessRatesSentence } from "@/lib/api/keyless-limits";

export const DOCS_API_OG_TITLE = "Decision API for x402 agent payments";
export const DOCS_API_OG_DESCRIPTION = `Decision API for x402 agent payments. ${keylessRatesSentence()}`;

export const DOCS_MCP_OG_TITLE = "x402 MCP server: check a seller before paying";
export const DOCS_MCP_OG_DESCRIPTION =
  "Streamable HTTP at https://vet402.com/mcp. Tool check_x402_seller reads what vet402 recorded when it paid an x402 listing. Keyless reads.";