// ============================================================
// 頁の「判定なし」「値なし」の印は、監視（src/lib/surface-canary）が読む機械の文字でもある。
// 2026-11-30 #261 で文の em-dash を外したとき、この2つまで "none" と "-" になり、監視が読み違える形になった。
// 文の規則（tests/public-copy-impl-notes.test.ts）は散文だけを見る。記号はここで固定する。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EFFECT_LABEL } from "@/lib/decision/reason-codes";
import { parseDocsReasonTable, parseRecordPage } from "@/lib/surface-canary/parse";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

test("reason-code table marks a code with no verdict by the character the canary reads", () => {
  // compare.ts: an ALLOW is backed when every code's verdict is "—"; a REFUSE lists codes whose verdict is not "—".
  assert.equal(EFFECT_LABEL.none, "—");
  const html = `<tr id="reason-x"><td><code>l2_undeclared</code></td><td>${EFFECT_LABEL.none}</td><td></td><td></td><td>n/a</td></tr>`;
  assert.equal(parseDocsReasonTable(html)?.rows[0]?.verdict, "—");
});

test("record page writes a missing L2 value as the character the canary maps to null", () => {
  const src = read("src/app/observatory/e/[id]/page.tsx");
  assert.match(src, /\{" · "\}L2 \{p\.l2ReadingLabel \?\? p\.l2Reading \?\? p\.l2Schema \?\? "—"\}/);
  const html =
    `<p>Published state: pass</p><table><caption>L1 purchase history, newest first</caption>` +
    `<tr><td>2026-11-30 01:00 UTC</td><td>settled</td><td>200</td><td>-</td><td>x</td></tr>` +
    `<tr class="fact-subrow"><td colspan="5">amount $0.01 · L2 — Whose side: no failure</td></tr></table>`;
  assert.equal(parseRecordPage(html)?.rows[0]?.l2, null);
});
