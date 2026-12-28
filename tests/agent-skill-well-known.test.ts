// ============================================================
// /.well-known/agent-skills/check-x402-before-paying/SKILL.md と /docs/mcp の導入タブ（2026-11-30・A-L7）。
//
// 守るもの:
//   1. 公開の SKILL.md は github.com/vet402/vet402-plugin の skills/check-x402-before-paying/SKILL.md と同じバイト。
//      plugin リポは別リポなので CI からは読めない。2026-11-30 に両方の sha256 を実測して一致した値をここに固定し、
//      どちらかを変えるときは両方を同じ中身にしてからこの値を書き換える（片方だけ変えるとここで赤）。
//   2. frontmatter が Agent Skills 仕様どおり（name ≤64・[a-z0-9-]・anthropic/claude を含まない・description ≤1024・
//      "Use when" を含む・鍵は仕様の 6 つだけ）。
//   3. 中身は「払う前に check を呼ぶ・BLOCK なら払わない・WARN なら理由を人に見せる」に限る（正典 A-L7 の受け入れ基準）。
//   4. 導入タブ: Cursor の deeplink は MCP_DOCS_CONNECT_CURSOR の中身の base64、5 つの入口が揃い、公開英語の決まりを守る。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MCP_DOCS_CONNECT_CURSOR } from "../src/lib/docs/mcp-connect-cursor-json";
import {
  MCP_INSTALL_TABS,
  SKILL_WELL_KNOWN_PATH,
  cursorInstallDeeplink,
  cursorServerConfig,
} from "../src/lib/docs/mcp-install-tabs";

const ROOT = process.cwd();
const SKILL_FILE = join(ROOT, "public", SKILL_WELL_KNOWN_PATH);
/** vet402-plugin skills/check-x402-before-paying/SKILL.md。2026-12-28: BNB Chain・Stellar の額の単位と、Hedera・XRPL では払わずに聞く文を足した。
 *  plugin リポにはまだ入っていない。同じバイトの SKILL.md を plugin 側にも出してから、この変更を本番へ出す。 */
const PLUGIN_SKILL_SHA256 = "6c44c2f948c1b1cb6a3044386a38871c44c9eaa11de2d86d4835dd227e6a1565";
const SPEC_FRONTMATTER_KEYS = new Set(["name", "description", "license", "compatibility", "metadata", "allowed-tools"]);

const skill = readFileSync(SKILL_FILE, "utf8");

function frontmatter(md: string): Map<string, string> {
  const lines = md.split("\n");
  assert.equal(lines[0], "---", "1 行目が `---` ではない");
  const end = lines.indexOf("---", 1);
  assert.ok(end > 0, "frontmatter の閉じ `---` が無い");
  const keys = new Map<string, string>();
  for (const line of lines.slice(1, end)) {
    const m = /^([a-z-]+):\s*(.*)$/.exec(line);
    assert.ok(m, `frontmatter の行が鍵: 値 の形でない: ${line}`);
    keys.set(m[1], m[2]);
  }
  return keys;
}

test("公開の SKILL.md は vet402-plugin の SKILL.md と同じバイト", () => {
  const sha = createHash("sha256").update(readFileSync(SKILL_FILE)).digest("hex");
  assert.equal(sha, PLUGIN_SKILL_SHA256);
});

test("SKILL.md の frontmatter は Agent Skills 仕様どおり", () => {
  const keys = frontmatter(skill);
  const name = keys.get("name") ?? "";
  assert.equal(name, "check-x402-before-paying");
  assert.ok(name.length <= 64);
  assert.match(name, /^[a-z0-9-]+$/);
  assert.doesNotMatch(name, /anthropic|claude/);
  const description = keys.get("description") ?? "";
  assert.ok(description.length > 0 && description.length <= 1024);
  assert.match(description, /\bUse when\b/);
  assert.doesNotMatch(description, /<[a-zA-Z/][^>]*>/);
  for (const k of keys.keys()) assert.ok(SPEC_FRONTMATTER_KEYS.has(k), `仕様に無い鍵: ${k}`);
});

test("SKILL.md の中身は check・BLOCK で払わない・WARN で理由を見せる、に限る", () => {
  assert.match(skill, /check_x402_seller/);
  assert.match(skill, /https:\/\/vet402\.com\/api\/v1\/check\?url=/);
  assert.match(skill, /`BLOCK`: do not pay\./);
  assert.match(skill, /`WARN`: before paying, show the user `reason_codes`/);
  // 宣伝・料金・鍵の取得・外部への送信を持ち込まない。
  for (const banned of [/pricing/i, /signup/i, /api key/i, /subscribe/i, /\bplan\b/i]) {
    assert.doesNotMatch(skill, banned, `SKILL.md に ${banned} を書かない`);
  }
});

test("Cursor の deeplink は mcp.json の vet402 の中身を base64 にしたもの", () => {
  const link = cursorInstallDeeplink();
  const prefix = "cursor://anysphere.cursor-deeplink/mcp/install?name=vet402&config=";
  assert.ok(link.startsWith(prefix));
  const decoded = JSON.parse(Buffer.from(link.slice(prefix.length), "base64").toString("utf8"));
  assert.deepEqual(decoded, JSON.parse(MCP_DOCS_CONNECT_CURSOR).mcpServers.vet402);
  assert.deepEqual(decoded, cursorServerConfig());
  assert.equal(decoded.url, "https://vet402.com/mcp");
});

test("導入タブは Claude Code・Claude・Cursor・Gemini CLI・Skill の 5 つで、公開英語の決まりを守る", () => {
  assert.deepEqual(
    MCP_INSTALL_TABS.map((t) => t.label),
    ["Claude Code", "Claude", "Cursor", "Gemini CLI", "Skill"],
  );
  for (const t of MCP_INSTALL_TABS) {
    const text = [t.label, t.intro, t.after ?? "", t.link?.label ?? ""].join(" ");
    assert.equal(text.includes("—"), false, `${t.id}: em-dash`);
    assert.equal(text.includes(";"), false, `${t.id}: semicolon`);
    assert.doesNotMatch(text, /\b(we|our|us)\b/i, `${t.id}: we/our/us`);
    assert.ok(t.code.length > 0);
  }
  // skills.sh（npx skills）は勧めない（2026-12-22・上位が偽スキルで埋まった）。
  const CLI = /skills\.sh|skills\s+cli|\b(npx|bunx|pnpm\s+dlx|npm\s+exec|yarn\s+dlx)\b[^\n]*\bskills\b/i;
  for (const t of MCP_INSTALL_TABS) {
    const all = [t.intro, t.code, t.after ?? "", t.link?.label ?? "", t.link?.href ?? ""].join("\n");
    assert.doesNotMatch(all, CLI, `${t.id}: skills.sh`);
  }
  const src = readFileSync(join(ROOT, "src/app/docs/mcp/page.tsx"), "utf8");
  assert.match(src, /<InstallTabs tabs=\{MCP_INSTALL_TABS\} \/>/);
});

test("/.well-known/agent-skills は text/markdown で返す", () => {
  const cfg = readFileSync(join(ROOT, "next.config.ts"), "utf8");
  assert.match(cfg, /source: "\/\.well-known\/agent-skills\/:path\*"[\s\S]{0,200}text\/markdown; charset=utf-8/);
});
