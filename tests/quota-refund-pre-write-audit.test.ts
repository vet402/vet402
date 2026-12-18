// 2026-12-18 PR #429 監査（中×2）: 書き込み前の 5xx だけ枠を返すことのソース固定。DB 不要。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function stripComments(s: string) {
  return s.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, "$1");
}

test("watch POST: insert 前の select 失敗経路は返金し、insert の catch には返金を置かない", () => {
  const src = stripComments(readFileSync("src/app/api/v1/observatory/watch/route.ts", "utf8"));
  const postStart = src.indexOf("async function handlePOST");
  const postEnd = src.indexOf("async function handleDELETE", postStart);
  assert.ok(postStart >= 0 && postEnd > postStart);
  const post = src.slice(postStart, postEnd);

  assert.match(post, /let existing: \{ id: string \}\[\]/, "select と insert を分けている");
  assert.match(
    post,
    /observatory_watch_register_select[\s\S]{0,400}refundRateLimitUnits\(auth\.ctx, 1, auth\.ctx\.rateLimit\)/,
    "select 失敗経路で返金する",
  );

  const insertIdx = post.indexOf(".insert(x402PayeeWatchers)");
  assert.ok(insertIdx >= 0);
  const afterInsert = post.slice(insertIdx);
  const insertCatch = afterInsert.match(/catch \(error\) \{([\s\S]*)\n  \}\n\}/)?.[1] ?? "";
  assert.doesNotMatch(insertCatch, /refundRateLimitUnits\(/, "insert の catch では返金しない（D-1=A）");
});

test("outcome POST: recordPartnerOutcome の null（書き込み後の見えない失敗）は返金しないが、DB 未到達は返金する", () => {
  const src = stripComments(readFileSync("src/app/api/v1/events/[trustEventId]/outcome/route.ts", "utf8"));
  const recordIdx = src.indexOf("recordPartnerOutcome(");
  assert.ok(recordIdx >= 0);

  assert.match(
    src,
    /if \(!getDb\(\)\) \{[\s\S]{0,200}refundRateLimitUnits\(auth\.ctx, 1, auth\.ctx\.rateLimit\)/,
    "recordPartnerOutcome の前に DB 未到達なら返金する",
  );

  const nullReturn = src.slice(recordIdx).match(/if \(!result\) \{([\s\S]*?)\n    \}/);
  assert.ok(nullReturn, "!result 分岐がある");
  assert.doesNotMatch(
    nullReturn[1],
    /refundRateLimitUnits\(/,
    "書き込み後に null になった経路では返金しない",
  );
});

test("watchlist/sellers POST: 503 の各分岐で refundRateLimitUnits を呼ぶ（枠は hosts 単位数）", () => {
  const src = stripComments(readFileSync("src/app/api/v1/watchlist/sellers/route.ts", "utf8"));
  const n503 = (src.match(/status:\s*503/g) ?? []).length;
  const nRefund = (src.match(/refundRateLimitUnits\(/g) ?? []).length;
  assert.ok(n503 >= 1);
  assert.ok(nRefund >= n503, `refunds=${nRefund} direct503=${n503}`);
  assert.match(src, /refundRateLimitUnits\(auth\.ctx,/);
  assert.match(src, /limited\.rateLimit\)/);
});