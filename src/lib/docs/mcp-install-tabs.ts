// ============================================================
// /docs/mcp の導入タブ（2026-11-30・正典 TEN_OUT_OF_TEN_SPEC A-L7 R4・R5）。
//
// 1 タブ = 1 つの入口。中身は github.com/vet402/vet402-plugin の README と同じ手順で、
// 2026-11-30 にきれいな HOME で実際に通した（docs/distribution/install-log-2026-11-30.md）。
// Cursor のワンクリック導入は Cursor の deeplink（cursor://anysphere.cursor-deeplink/mcp/install?name=&config=）。
// config は MCP_DOCS_CONNECT_CURSOR の vet402 の中身を JSON.stringify して base64 にしたもの（試験が同じ式で突き合わせる）。
// 公開英語: we・em-dash・セミコロンを使わない。頁（サーバ）で読み、InstallTabs には値だけを渡す。
// ============================================================
import { keylessDailyNote } from "@/lib/api/keyless-limits";
import { MCP_DOCS_CONNECT_CURSOR } from "@/lib/docs/mcp-connect-cursor-json";

export const MCP_URL = "https://vet402.com/mcp";
export const PLUGIN_REPO = "vet402/vet402-plugin";
export const PLUGIN_REPO_URL = `https://github.com/${PLUGIN_REPO}`;
export const SKILL_NAME = "check-x402-before-paying";
export const SKILL_WELL_KNOWN_PATH = `/.well-known/agent-skills/${SKILL_NAME}/SKILL.md`;

/** Cursor の mcp.json にある vet402 のサーバ定義（MCP_DOCS_CONNECT_CURSOR が正典）。 */
export function cursorServerConfig(): Record<string, unknown> {
  const parsed = JSON.parse(MCP_DOCS_CONNECT_CURSOR) as { mcpServers: { vet402: Record<string, unknown> } };
  return parsed.mcpServers.vet402;
}

/** Cursor のワンクリック導入リンク。 */
export function cursorInstallDeeplink(): string {
  const config = Buffer.from(JSON.stringify(cursorServerConfig()), "utf8").toString("base64");
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=vet402&config=${config}`;
}

export type InstallTab = {
  id: "claude-code" | "claude" | "cursor" | "gemini" | "skill";
  label: string;
  /** One or two short lines above the code. */
  intro: string;
  code: string;
  codeLabel: string;
  /** Optional link shown under the code. */
  link?: { href: string; label: string };
  after?: string;
};

const CLAUDE_CODE_MCP_ONLY = ["claude", "mcp", "add", "--transport", "http", "vet402", MCP_URL].join(" ");

export const MCP_INSTALL_TABS: readonly InstallTab[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    intro: "Install the plugin. It adds the MCP server and the skill check-x402-before-paying.",
    code: [`/plugin marketplace add ${PLUGIN_REPO}`, "/plugin install vet402@vet402"].join("\n"),
    codeLabel: "Claude Code plugin",
    after: `To add only the MCP server: ${CLAUDE_CODE_MCP_ONLY}`,
  },
  {
    id: "claude",
    label: "Claude",
    intro: "Claude Desktop and Claude.ai: open Settings, Connectors, and add a custom connector with this URL.",
    code: MCP_URL,
    codeLabel: "Connector URL",
  },
  {
    id: "cursor",
    label: "Cursor",
    intro: "Open the link to add the server in one step, or add this object to .cursor/mcp.json.",
    code: MCP_DOCS_CONNECT_CURSOR,
    codeLabel: "Cursor mcp.json",
    link: { href: cursorInstallDeeplink(), label: "Add vet402 to Cursor" },
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    intro: "Install the extension. It adds the MCP server and the skill check-x402-before-paying.",
    code: `gemini extensions install ${PLUGIN_REPO_URL}`,
    codeLabel: "Gemini CLI extension",
  },
  {
    id: "skill",
    label: "Skill",
    intro:
      "Save SKILL.md as check-x402-before-paying/SKILL.md inside the skills folder of your agent. Without the MCP server, the skill calls GET /api/v1/check, which needs no key." + keylessDailyNote(),
    // 2026-12-22: skills.sh（npx skills）の案内は外した。上位が偽スキルで埋まった（JFrog 2026-12-21）。
    code: `mkdir -p .claude/skills/${SKILL_NAME} && curl -sL https://vet402.com${SKILL_WELL_KNOWN_PATH} -o .claude/skills/${SKILL_NAME}/SKILL.md`,
    codeLabel: "Agent skill",
    link: { href: SKILL_WELL_KNOWN_PATH, label: "Read SKILL.md" },
  },
];
