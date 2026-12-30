// ============================================================
// /connect.md の全文（2026-12-30）。/connect の頁と同じ定数だけで組み立て、手順やコードをここに書き写さない。
// 入口: renderConnectMarkdown。
// ============================================================
import { freeLimitsTable } from "@/lib/api/keyless-limits";
import { SITE_URL } from "@/lib/site-url";
import { URL_PREFIX_EXAMPLE } from "@/lib/url-prefix/answer-refusal";
import { CONNECT_CHECK_SHAPE_NOTE, CONNECT_CHOICES, CONNECT_KEYLESS_CHECK_CURL, CONNECT_KEYLESS_SDK, CONNECT_LEAD, CONNECT_MCP, CONNECT_OWN_KEY, CONNECT_WALLET, type ConnectStack } from "./snippets";

const code = (text: string) => `\`\`\`\n${text}\n\`\`\``;
const stack = (s: ConnectStack) => `### ${s.stack}\n\n${s.intro}\n\n${code(s.code)}`;
const section = (s: ConnectStack) => stack(s).replace(/^### /, "## ");

export function renderConnectMarkdown(): string {
  const sides = CONNECT_CHOICES.map((c) =>
    [`## ${c.label}`, c.summary, c.steps.map((s, i) => `${i + 1}. ${s}`).join("\n"), ...c.stacks.map(stack), ...(c.note ? [c.note] : [])].join("\n\n"),
  );
  return `${[
    "# Connect vet402",
    CONNECT_LEAD,
    section(CONNECT_WALLET),
    `Limits, backup, funding and how to stop: ${SITE_URL}/docs/wallet.md`,
    "## Without a key",
    code(CONNECT_KEYLESS_CHECK_CURL),
    `As plain text: ${URL_PREFIX_EXAMPLE}`,
    code(CONNECT_KEYLESS_SDK),
    CONNECT_CHECK_SHAPE_NOTE,
    freeLimitsTable(),
    section(CONNECT_MCP),
    ...sides,
    section(CONNECT_OWN_KEY),
    "## More",
    `Pay from code: ${SITE_URL}/docs/sdk.md\nAPI: ${SITE_URL}/docs/api.md\nMCP: ${SITE_URL}/docs/mcp.md\nAPI key: ${SITE_URL}/signup`,
  ].join("\n\n")}\n`;
}
