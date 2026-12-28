import { keylessDailyNote } from "@/lib/api/keyless-limits";

/** README「Try in 30 seconds」「Check from code before paying」、MCP 設定と同じ文字（tests/docs-quickstart.test.ts）。 */

export const QUICKSTART_BLURB = "No API key, no wallet, nothing is paid." + keylessDailyNote();

export const QUICKSTART_CURL =
  "curl -sL 'https://vet402.com/api/v1/check?url=https://llm.gedx402.com/v1/chat/code'";

export const QUICKSTART_NPM = "npm install vet402";

export const QUICKSTART_TYPESCRIPT = `import { check } from "vet402";
const r = await check("https://seller.example/api/endpoint");
if (r.recommendation !== "ALLOW") throw new Error(\`vet402: \${r.recommendation}\`); // WARN, BLOCK or no record`;

export const QUICKSTART_MCP = '{ "mcpServers": { "vet402": { "url": "https://vet402.com/mcp" } } }';