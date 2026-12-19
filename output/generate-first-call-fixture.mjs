import { writeFileSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  keyedFirstCallDecisionCurl,
  keyedFirstCallHostedMcpJson,
} from "../src/lib/docs/signup-first-call.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const base = (process.env.SHOTS_BASE ?? "https://vet402.com").replace(/\/$/, "");
const demoKey = "vouch_live_demo_for_screenshot_only_not_a_real_secret_key_00000000";

const curl = keyedFirstCallDecisionCurl(demoKey, base);
const mcp = keyedFirstCallHostedMcpJson(demoKey, base);

const html = `<!DOCTYPE html><html lang="en"><head>
<meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>API key</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; background: #f5f4f0; color: #1c2233; }
  .sheet { max-width: 52rem; margin: 0 auto; padding: 2rem 1rem; }
  code, pre { font-family: ui-monospace, monospace; font-size: 12px; }
  .block { border: 1px dashed #55688c; padding: 0.75rem; word-break: break-all; margin: 1rem 0; }
  .label { font-size: 11px; text-transform: uppercase; color: #55688c; margin-top: 1rem; }
  pre { background: #111; color: #f5f5f5; padding: 1rem; overflow-x: auto; border-radius: 2px; }
  input { width: 100%; padding: 0.5rem; font-size: 1rem; border: 1px solid #55688c; }
</style></head><body>
<main class="sheet">
  <h1>Your API key</h1>
  <p><strong>Shown once.</strong> Copy this key now.</p>
  <code class="block">${demoKey}</code>
  <h2>1. Make a first keyed call</h2>
  <label class="label">Payee URL for the example call (optional)</label>
  <input type="url" placeholder="https://api.exa.ai/search" />
  <p class="label">curl: resolve a URL, then read the decision (keyed)</p>
  <pre>${curl.replace(/</g, "&lt;")}</pre>
  <p class="label">Cursor / Claude Desktop mcp.json (hosted MCP with your key)</p>
  <pre>${mcp.replace(/</g, "&lt;")}</pre>
</main></body></html>`;

writeFileSync(path.join(__dirname, "_fixture.html"), html);
console.log("wrote", path.join(__dirname, "_fixture.html"));