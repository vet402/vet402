// /docs/wallet と、1 行の案内が載る面の試験（2026-12-30）。頁の上限・アプリ・終了コードを packages/vet402 の実物と突き合わせる。
import "./helpers/css-module-stub";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderDocsMarkdown } from "@/app/docs/md/pages";
import { renderConnectMarkdown } from "@/lib/connect/connect-markdown";
import { CONNECT_MCP, CONNECT_OWN_KEY, CONNECT_WALLET } from "@/lib/connect/snippets";
import { WALLET_APPS, WALLET_LIMITS, WALLET_SETUP_COMMAND } from "@/lib/docs/wallet-page-text";
import { renderEntryMarkdown } from "@/lib/front-door/entry";
import { AGENT_SETUP_PROMPT } from "@/lib/home/agent-prompt";
import { GET_STARTED_TABS } from "@/lib/home/get-started-snippets";
import { SITE_UPDATES } from "@/lib/site/updates";

const read = (f: string) => readFileSync(f, "utf8");
const setup = read("packages/vet402/src/setup.ts");
const apps = read("packages/vet402/src/setup-apps.ts");

test("the command, the limits, the apps and the exit codes on the page are those of the package", () => {
  assert.ok(setup.includes(`"${WALLET_SETUP_COMMAND}"`));
  const [, tx, day] = /FIRST_LIMITS = \{ perPayment: "([\d.]+)", perDay: "([\d.]+)" \}/.exec(setup)!;
  assert.equal(WALLET_LIMITS, `$${tx} per payment and $${Number(day)} per 24 hours`);
  const names = /APP_NAMES[^=]*= \{([\s\S]*?)\}/.exec(apps)![1]!;
  const real = [...names.matchAll(/"?([\w-]+)"?: "([^"]+)"/g)].map((m) => [m[2], `--app ${m[1]}`]);
  assert.deepEqual(WALLET_APPS.rows.map(([n, f]) => [n, f!.replace(/ \(.*/, "")]), real);
  assert.match(setup, /Exit code: 0 done, nothing to change or --dry-run\. 2 not written because nobody agreed\. 3 refused, usage error, or not finished\./);
});

test("/docs/wallet.md is short and says each step in order", async () => {
  const md = await renderDocsMarkdown("wallet");
  assert.ok(Math.ceil(md.length / 3.3) <= 1200, `${Math.ceil(md.length / 3.3)}`);
  const at = [WALLET_SETUP_COMMAND, "asks once", "do not stop another program", "wallet backup", "No ETH is needed", "Five cents max", "## See the balance", "--remove", "delete the folder", "macOS and Linux", "exits with code 2", "--app claude-desktop", "VOUCH_PAYER_PRIVATE_KEY"].map((w) => md.indexOf(w));
  assert.ok(at.every((v, i) => v >= 0 && (i === 0 || v > at[i - 1]!)), at.join());
  assert.doesNotMatch(md, /—|;|, not |\b(?:we|our|us|guaranteed|audited|safe)\b/i);
});

test("the one line is on the pages a new reader opens", async () => {
  const faces: [string, string][] = [
    ["home", GET_STARTED_TABS[0]!.code], ["copied prompt", AGENT_SETUP_PROMPT], ["/connect.md", renderConnectMarkdown()], ["/index.md", renderEntryMarkdown()],
    ["/docs.md", await renderDocsMarkdown("index")], ["/docs/safe-pay.md", await renderDocsMarkdown("safe-pay")],
    ["/updates", SITE_UPDATES.map((u) => u.body).join("\n")], ["llms.txt", read("public/llms.txt")], ["llms-full", read("public/llms-full-prose.txt")],
  ];
  for (const [n, t] of faces) assert.ok(t.includes(WALLET_SETUP_COMMAND), n);
  assert.match(read("src/app/docs/mcp/page.tsx"), /\{MCP_TOOLS_NOTE\}/);
  assert.match(read("src/app/ja/page.tsx"), /code=\{WALLET_SETUP_COMMAND\}/);
  assert.match(read("src/app/sitemap.ts"), /\/docs\/wallet`/);
});

test("/connect puts the wallet line first, says the hosted server does not pay, and the hand-written key last", () => {
  const md = renderConnectMarkdown();
  const at = [`## ${CONNECT_WALLET.stack}`, "## Without a key", "## MCP", "## I buy", `## ${CONNECT_OWN_KEY.stack}`].map((w) => md.indexOf(w));
  assert.ok(at.every((v, i) => v >= 0 && (i === 0 || v > at[i - 1]!)), at.join());
  assert.match(CONNECT_MCP.intro, /^This connection searches and checks\. It does not pay\..*Claude Desktop/);
  assert.match(CONNECT_OWN_KEY.intro, /VOUCH_SESSION_MAX_USD caps the total of one run of the server.*no daily limit/);
});
