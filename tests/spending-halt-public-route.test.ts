// ============================================================
// GET /api/v1/spending-halt — 自社の見張り向けの 1 ビットの口（2026-12-14）。
//
// DB を要求しない性質をここで固定する（停止中/停止していない/鍵なしの日の枠に数えないの実測は
// tests/spending-halt-public-route.pg.test.ts）。
//   - 本文のキーは spending_halted と as_of の 2 つだけ（reason・source を出さない）
//   - DB が読めないときは spending_halted: true（止めている側）
//   - Cache-Control: no-store
//   - 61 回目は 429、本文に spending_halted が無い
//   - 制限ストアに届かないときは 503、本文に spending_halted が無い
//   - POST などは共通の 405
// ============================================================
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { __setDbForTests } from "@/lib/db/client";
import * as route from "@/app/api/v1/spending-halt/route";

// この試験は本物の DB に繋がない（isSpendingHalted は「DATABASE_URL 無し＝読めない」で true に倒れる）。
// getDb() は呼び出しの時に読むので、ここで消せば届かない。
delete process.env.DATABASE_URL;

const URL_ = "http://localhost/api/v1/spending-halt";
const get = () => route.GET(new NextRequest(URL_));

after(() => __setDbForTests(null));

test("DB が読めないときは spending_halted: true。本文のキーは2つだけ・as_of は ISO・no-store", async () => {
  const res = await get();
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ["as_of", "spending_halted"]);
  assert.equal(body.spending_halted, true, "読めないなら止めている側に倒す");
  assert.equal(typeof body.as_of, "string");
  assert.equal(new Date(body.as_of as string).toISOString(), body.as_of);
  assert.match(res.headers.get("Cache-Control") ?? "", /no-store/);
  assert.equal(res.headers.get("RateLimit-Limit"), "60");
});

test("HEAD は GET と同じ状態と見出しで、本文なし", async () => {
  const res = await route.HEAD(new NextRequest(URL_, { method: "HEAD" }));
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Cache-Control") ?? "", /no-store/);
  assert.equal(await res.text(), "");
});

test("60 回目までは 200、61 回目は 429。429 の本文に spending_halted が無い・no-store", async () => {
  // 前の試験と同じ枠を使わないよう、この試験だけ x-real-ip を読ませて別の IP にする。
  const saved = process.env.PROXY_HEADER_SOURCE;
  process.env.PROXY_HEADER_SOURCE = "generic";
  try {
    const fromIp = () => route.GET(new NextRequest(URL_, { headers: { "x-real-ip": "198.51.100.61" } }));
    for (let i = 1; i <= 60; i++) {
      const ok = await fromIp();
      assert.equal(ok.status, 200, `${i} 回目`);
    }
    const res = await fromIp();
    assert.equal(res.status, 429);
    assert.ok(res.headers.get("Retry-After"));
    assert.match(res.headers.get("Cache-Control") ?? "", /no-store/);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal("spending_halted" in body, false);
    assert.deepEqual(body, { error: "rate_limited" });
  } finally {
    if (saved === undefined) delete process.env.PROXY_HEADER_SOURCE;
    else process.env.PROXY_HEADER_SOURCE = saved;
  }
});

test("POST・PUT・PATCH・DELETE・OPTIONS は共通の 405", async () => {
  for (const m of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const) {
    const handler = route[m];
    assert.equal(typeof handler, "function", m);
    const res = await handler!();
    assert.equal(res.status, 405, m);
    assert.match(res.headers.get("Allow") ?? "", /GET/, m);
  }
});

test("鍵なしの日の枠の部品を読み込まない（数える経路が無い）", () => {
  const src = readFileSync(join(process.cwd(), "src/app/api/v1/spending-halt/route.ts"), "utf8");
  assert.doesNotMatch(src, /keyless-daily|keyless-check-route|keyless-limits|tryConsumeKeylessDaily/);
});

test("制限ストアに届かないときは 503。本文に spending_halted が無い", async () => {
  const fail = () => {
    throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), { code: "ECONNREFUSED" });
  };
  __setDbForTests(new Proxy({}, { get: (_t, prop) => (prop === "then" ? undefined : fail) }));
  const res = await get();
  assert.equal(res.status, 503);
  assert.ok(res.headers.get("Retry-After"));
  assert.match(res.headers.get("Cache-Control") ?? "", /no-store/);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal("spending_halted" in body, false);
  assert.deepEqual(body, { error: "temporarily_unavailable" });
});
