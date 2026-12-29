// 2026-12-12 監査 F-01/F-02（code_core）と m-4: 枠（applyRateLimit / authorizeApiRequest）を消費した route が
// 5xx を返すなら、refundRateLimitUnits で枠を返す。例外は QUOTA_REFUND_EXEMPT に理由つきで載せる（返金していない 5xx の分岐が残る route だけ）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** 返金しないことをオーナーが決めた route（D-1）。キーは src からの相対パス、値は理由。 */
const QUOTA_REFUND_EXEMPT: Readonly<Record<string, string>> = {
  "src/app/api/v1/observatory/watch/route.ts": "D-1=A: 書き込み後の分岐は返金しない",
  "src/app/api/v1/events/[trustEventId]/outcome/route.ts": "D-1=A: 書き込み後の分岐は返金しない",
  "src/app/api/v1/watchlist/route.ts": "D-1=A: 書き込み後の分岐は返金しない",
  "src/app/api/v1/webhooks/route.ts": "D-1=A: 書き込み後の分岐は返金しない",
  "src/app/api/v1/payments/x402/route.ts": "D-1=A: 書き込み後の分岐は返金しない",
};

/** コメント（ブロックコメントと行コメント。URL の :// は除く）を消してから数える。コメントの中の refundRateLimitUnits( は数えない。 */
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/.*$/gm, "$1");

function routeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...routeFiles(p));
    else if (name === "route.ts") out.push(p);
  }
  return out;
}

const CONSUMES = /\b(authorizeApiRequest|authorizeDecisionRequest|applyRateLimit|applyDecisionRateLimit)\(/;
/** return NextResponse.json(..., { status: 503 }) のように、5xx を直に書く分岐。 */
const DIRECT_5XX = /status:\s*50\d/g;
/** fail(caller, 503, ...) のように、helper 経由で 5xx を返す分岐（返金は helper の中で 1 回）。 */
const HELPER_5XX = /\bfail\(\s*\w+,\s*50\d\b/g;
const REFUND_CALL = /refundRateLimitUnits\(/g;

const consuming = routeFiles("src/app/api").filter((f) => CONSUMES.test(stripComments(readFileSync(f, "utf8"))));

test("quota-refund: 枠を消費する route を 10 本以上見つけている（走査が空で緑にならない）", () => {
  assert.ok(consuming.length >= 10, "consuming=" + consuming.length);
});

test("quota-refund: 免除リストにない route は、直書きの 5xx の分岐の数以上の refundRateLimitUnits を呼ぶ", () => {
  const offenders = consuming
    .filter((f) => !(f in QUOTA_REFUND_EXEMPT))
    .map((f) => {
      const src = stripComments(readFileSync(f, "utf8"));
      return { f, direct: (src.match(DIRECT_5XX) ?? []).length, helper: (src.match(HELPER_5XX) ?? []).length, refunds: (src.match(REFUND_CALL) ?? []).length };
    })
    .filter((r) => r.refunds < r.direct || (r.helper > 0 && r.refunds < 1))
    .map((r) => r.f + " direct=" + r.direct + " helper=" + r.helper + " refunds=" + r.refunds);
  assert.deepEqual(offenders, []);
});

test("quota-refund: 例外リストの route は実在し、まだ返金していない 5xx の分岐が残っている（古い例外を残さない）", () => {
  for (const f of Object.keys(QUOTA_REFUND_EXEMPT)) {
    const src = stripComments(readFileSync(f, "utf8"));
    assert.ok(CONSUMES.test(src), f + " は枠を消費していない");
    const direct = (src.match(DIRECT_5XX) ?? []).length;
    const refunds = (src.match(REFUND_CALL) ?? []).length;
    assert.ok(refunds < direct, f + " は全部の 5xx の分岐で返金済み（refunds=" + refunds + " direct=" + direct + "）なので例外から外す");
  }
});

for (const f of [
  "src/app/api/v1/payees/[address]/verdict-fast/route.ts",
  "src/app/api/v1/payees/[address]/history-flags/route.ts",
  "src/app/api/v1/graph/payto/[address]/route.ts",
  "src/app/api/v1/guarantee/quote/route.ts",
]) {
  test("quota-refund: " + f + " は 503 の分岐ごとに返金する", () => {
    const src = stripComments(readFileSync(f, "utf8"));
    const n503 = (src.match(/status:\s*503/g) ?? []).length;
    const nRefund = (src.match(/refundRateLimitUnits\(auth\.ctx, 1, (auth\.ctx|limited)\.rateLimit\)/g) ?? []).length;
    assert.equal(nRefund, n503);
  });
}

// 書く前の 5xx の数（T-302 の分岐表）。コメントは stripComments で除いてから REFUND_CALL で数える。
for (const [f, expected] of [
  ["src/app/api/v1/observatory/watch/route.ts", 5],
  ["src/app/api/v1/events/[trustEventId]/outcome/route.ts", 2],
  ["src/app/api/v1/watchlist/route.ts", 0],
  ["src/app/api/v1/webhooks/route.ts", 0],
  ["src/app/api/v1/payments/x402/route.ts", 0],
] as const) {
  test("quota-refund: " + f + " は書き込み前の 5xx でだけ返金する", () => {
    const src = stripComments(readFileSync(f, "utf8"));
    const nRefund = (src.match(REFUND_CALL) ?? []).length;
    assert.equal(nRefund, expected, f + " refunds=" + nRefund + " expected=" + expected);
  });
}
