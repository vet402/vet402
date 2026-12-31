// 12巡目（2026-12-31）で初めて読む AI がつまずいた 3 か所: 1日の上限の付け方・500 の後・ハッシュの無い人の行き先。
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { ALREADY_PAID_LINE } from "@/lib/answer-summary/already-paid";
import { renderSdkMarkdown } from "@/lib/front-door/sdk-page";
import { X402_ERRORS } from "@/lib/x402-errors/catalog";
import { SERVER_ERROR, TIMED_OUT } from "@/lib/x402-errors/index-columns";
import { matchesX402Error } from "@/lib/x402-errors/match";
import { renderX402ErrorsMarkdown } from "@/lib/x402-errors/markdown";
import { TIMED_OUT_TEXT } from "@/lib/x402-errors/shared-text";

test("SDK の短い頁に、24時間の上限の付け方の行き先がある", () => {
  const md = renderSdkMarkdown();
  assert.match(md, /24h pay cap: `spendLedger` \/docs\/safe-pay\.md/);
});

test("/errors の表で 500 を貼った人が、ハッシュの有無の両方を書いた記事に着く", () => {
  const md = renderX402ErrorsMarkdown();
  assert.ok(md.includes(`[${SERVER_ERROR.text}](https://vet402.com${SERVER_ERROR.path}.md)`));
  assert.ok(md.indexOf(TIMED_OUT.text) < md.indexOf(SERVER_ERROR.text) && md.indexOf(SERVER_ERROR.text) < md.indexOf(X402_ERRORS[0]!.text));
  for (const q of ["500", "HTTP 500", "500 Internal Server Error", "503 Service Unavailable", "502", "bad gateway"]) assert.equal(matchesX402Error(q, SERVER_ERROR), true, q);
  // 応答の中の数にたまたま 500 があるだけの文では出さない。
  assert.equal(matchesX402Error('{"error":"insufficient_funds","amount":"500"}', SERVER_ERROR), false);
  assert.match(SERVER_ERROR.next, /With one, do not sign another payment\./);
  assert.match(SERVER_ERROR.next, /Sign again after it says EXPIRED UNUSED\.$/);
});

test("払った後の節は 500 も同じ場面と言い、答えの 1 行はハッシュの無い人の行き先を持つ", () => {
  assert.match(TIMED_OUT_TEXT.first, /HTTP 500/);
  assert.ok(ALREADY_PAID_LINE.endsWith("No hash: https://vet402.com/docs/after-payment.md"));
  assert.ok(existsSync("src/app/docs/after-payment/page.tsx"));
});
