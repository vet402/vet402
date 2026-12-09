// ============================================================
// 202 の「届いた」の定義の残り（監査 2 回目 F5・F6・F9・2026-12-09）。
//   規則 2026-12-09.1 から、取りに行った 202 の結果は「完了の語」だけでは届いたにならず、状態の語以外の中身が要る。
//   公開の文で「found complete」「says the job is complete」と書く所は、すぐ後（400 字以内）に 12-09.1 の限定
//   （status words / something other than）を置く。置かない所は下の ALLOWED に理由つきで載せる。
// Run: npx tsx --test tests/async-result-definition-1209.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { ASYNC_RESULT_DELIVERED_NOTE, ASYNC_RESULT_SCREEN_NOTE } from "@/lib/decision/async-result-note";
import { ASYNC_RESULT_CONTENT_RULES_ROW } from "@/lib/decision/rules-version";
import { RESULT_UNSEEN_GROUP } from "@/lib/sellers/board";
import { ASYNC_FINAL_FAILURE_CONDITION_TEXT, decisionRulesTextAt } from "@/lib/decision/rules-text";

const ROOT = process.cwd();
const OLD = /found complete|found the job complete|says the job is complete/g;
const QUALIFIER = /status words|something other than/;

/** 限定を置かない所（ファイル・その場所の文の一部・理由）。 */
const ALLOWED: { file: string; near: string; why: string }[] = [
  { file: "src/app/corrections/page.tsx", near: "a result that says the job is complete counts as delivered", why: "2026-12-08 の訂正の記録。過去の記録の文は書き換えない" },
  { file: "src/lib/decision/rules-text.ts", near: "and the answer says the job is complete; only fetches made", why: "2026-12-08.2 の版の規則の文（版ごとに固定）。12-09.1 の版では直後に ASYNC_RESULT_CONTENT_RULE_TEXT が続く" },
  { file: "src/lib/docs/api-endpoints-data.tsx", near: "a 202 whose result vet402 later fetched and found complete counts as delivered on /sellers", why: "並行の担当（優先測り直し・docs/api）の持ち場。2026-12-09 の監査で申し送り" },
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(tsx?|txt|md|json)$/.test(name)) out.push(p);
  }
  return out;
}

test("F5・F6・F9: 「完了と答えた」で届いたを語る公開の文は、すぐ後に 12-09.1 の限定がある（例外は理由つき）", () => {
  const bad: string[] = [];
  for (const abs of [...walk(join(ROOT, "src")), ...walk(join(ROOT, "public"))]) {
    const file = relative(ROOT, abs);
    const s = readFileSync(abs, "utf8");
    for (const m of s.matchAll(OLD)) {
      const at = m.index ?? 0;
      if (QUALIFIER.test(s.slice(at + m[0].length, at + m[0].length + 400))) continue;
      const around = s.slice(Math.max(0, at - 120), at + 120).replace(/\s+/g, " ");
      if (ALLOWED.some((a) => a.file === file && around.includes(a.near))) continue;
      bad.push(`${file}:${s.slice(0, at).split("\n").length}: …${around}…`);
    }
  }
  assert.deepEqual(bad, []);
});

test("F5・F6: 画面に併記する 202 の 1 文は 12-09.1 の中身の条件を書く", () => {
  for (const note of [ASYNC_RESULT_SCREEN_NOTE, ASYNC_RESULT_DELIVERED_NOTE]) {
    assert.ok(note.includes(`since rules ${ASYNC_RESULT_CONTENT_RULES_ROW.version}, carries something other than status words`), note);
  }
});

test("F9: /sellers の「結果を見ていない」群と llms.txt の届いたの定義は 12-09.1 の限定を書く", () => {
  assert.match(RESULT_UNSEEN_GROUP.what, /found the job complete with a result beyond status words/);
  const llms = readFileSync(join(ROOT, "public/llms.txt"), "utf8");
  const line = llms.split("\n").find((l) => l.includes("`l1.delivered`"))!;
  assert.match(line, /found complete with a result beyond status words, the result part since rules 2026-12-09\.1/);
});

test("監査 2 回目: 202 の gone を数える条件の文は、規則の文（MCP と llms-full に書き出す）と公開の頁に入る", () => {
  assert.match(ASYNC_FINAL_FAILURE_CONDITION_TEXT, /had already seen that URL say the job was still processing/);
  assert.match(ASYNC_FINAL_FAILURE_CONDITION_TEXT, /two or more later fetches at different times/);
  assert.match(ASYNC_FINAL_FAILURE_CONDITION_TEXT, /A single 404 or 410/);
  assert.match(ASYNC_FINAL_FAILURE_CONDITION_TEXT, /which vet402 never sends/);
  assert.match(ASYNC_FINAL_FAILURE_CONDITION_TEXT, /Only purchases made on or after 2026-12-09 00:00 UTC count/);
  assert.ok(decisionRulesTextAt(new Date("2026-12-10T00:00:00Z")).includes(ASYNC_FINAL_FAILURE_CONDITION_TEXT));
  assert.ok(!decisionRulesTextAt(new Date("2026-12-08T12:00:00Z")).includes(ASYNC_FINAL_FAILURE_CONDITION_TEXT), "12-09.1 より前の版の文には入れない");
  for (const f of ["src/app/how-verdicts-work/page.tsx", "src/app/observatory/methodology/page.tsx", "src/app/legal/terms/page.tsx"]) {
    assert.match(readFileSync(join(ROOT, f), "utf8"), /\{ASYNC_FINAL_FAILURE_CONDITION_TEXT\}/, f);
  }
  const mcp = readFileSync(join(ROOT, "packages/mcp-server/src/rules-text.generated.ts"), "utf8");
  const prose = readFileSync(join(ROOT, "public/llms-full-prose.txt"), "utf8");
  for (const [name, text] of [["mcp", mcp], ["llms-full-prose", prose]] as const) {
    assert.ok(text.includes("A single 404 or 410, or one that came before vet402 saw the job processing"), name);
  }
});
