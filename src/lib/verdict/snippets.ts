import { MCP_DOCS_CONNECT_CURSOR } from "@/lib/docs/mcp-connect-cursor-json";
import { SITE_URL } from "@/lib/site-url";

export function verdictCurlLine(httpsUrl: string): string {
  return `curl -sS "${SITE_URL}/api/v1/check?url=${encodeURIComponent(httpsUrl)}"`;
}

export const VERDICT_MCP_CURSOR_JSON = MCP_DOCS_CONNECT_CURSOR;

export const VERDICT_MCP_CLAUDE_LINE =
  "claude mcp add --transport http vet402 https://vet402.com/mcp";

export function hostBadgeMarkdown(host: string): string {
  return `[![vet402 record for ${host}](${SITE_URL}/api/badge/host/${host}.svg)](${SITE_URL}/sellers/${host})`;
}

export function hostBadgeHtml(host: string): string {
  return `<a href="${SITE_URL}/sellers/${host}"><img src="${SITE_URL}/api/badge/host/${host}.svg" alt="vet402 record for ${host}" height="38"></a>`;
}