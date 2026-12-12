// Pro の週次と、鍵なし呼び手の日次分布（純粋関数）。IP は材料にしても結果に残さない。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WEEKLY_PAID_MIN_WALLETS } from "@/lib/api/client-usage-weekly";
import { isCountableCaller } from "@/lib/api/keyless-callers";
import {
  CALLER_DAILY_FULL_WEEK_DAYS,
  KEYLESS_CALLER_DAILY_NOTE,
  PRO_PUBLIC_MIN_WALLETS,
  buildWeeklyPro,
  callerDailyWindow,
  firstFullWeekStart,
  grantCoversWeekEnd,
  keylessDecisionCallerHash,
  splitUsdcProNew,
  summarizeCallerDailyCounts,
} from "@/lib/api/weekly-pro-meter";

const SALT_A = "ab".repeat(32);
const SALT_B = "cd".repeat(32);
const IP = "203.0.113.9";

test("同じ塩と IP は同じハッシュ、日が違えば結べない。ハッシュに IP の文字は無い", () => {
  const a = keylessDecisionCallerHash(SALT_A, IP);
  assert.equal(keylessDecisionCallerHash(SALT_A, IP), a);
  assert.notEqual(keylessDecisionCallerHash(SALT_B, IP), a);
  assert.equal(a.length, 64);
  assert.doesNotMatch(a, /203/);
  assert.equal(a.includes(IP), false);
});

test("上位10の p50・p90・max と、1・5・10番目、100/50/30/20 の呼び手日", () => {
  const s = summarizeCallerDailyCounts([100, 80, 50, 40, 30, 20, 10, 8, 5, 3, 1]);
  assert.deepEqual(s.top10, { n: 10, p50: 20, p90: 80, max: 100 });
  assert.deepEqual(s.rank, { "1": 100, "5": 30, "10": 3 });
  assert.deepEqual(s.callers_at_least, { "100": 1, "50": 3, "30": 5, "20": 6 });
  const short = summarizeCallerDailyCounts([10, 100, 40]);
  assert.equal(short.top10.n, 3);
  assert.equal(short.top10.p50, 40);
  assert.equal(short.top10.p90, 100);
  assert.equal(short.top10.max, 100);
  assert.equal(short.rank["1"], 100);
  assert.equal(short.rank["5"], null);
  assert.equal(short.rank["10"], null);
  assert.equal(summarizeCallerDailyCounts([]).top10.max, null);
  assert.equal(summarizeCallerDailyCounts([]).callers_at_least["100"], 0);
});

test("自社の財布または自社の鍵は外部に入れない。売上は USDC の atomic", () => {
  const split = splitUsdcProNew([
    { isOwnWallet: false, ownKey: false, amountAtomic: "49000000" },
    { isOwnWallet: true, ownKey: false, amountAtomic: "49000000" },
    { isOwnWallet: false, ownKey: true, amountAtomic: "49000000" },
  ]);
  assert.equal(split.external_new, 1);
  assert.equal(split.own_new, 2);
  assert.equal(split.external_revenue_atomic, "49000000");
  assert.equal(split.own_revenue_atomic, "98000000");
});

test("有効な Pro は週末の瞬間を期間がまたぐものだけ", () => {
  const end = new Date("2026-12-14T00:00:00.000Z");
  assert.equal(
    grantCoversWeekEnd(new Date("2026-12-10T00:00:00.000Z"), new Date("2027-01-09T00:00:00.000Z"), end),
    true,
  );
  assert.equal(
    grantCoversWeekEnd(new Date("2026-12-14T00:00:00.000Z"), new Date("2027-01-13T00:00:00.000Z"), end),
    false,
  );
  assert.equal(
    grantCoversWeekEnd(new Date("2026-11-01T00:00:00.000Z"), new Date("2026-12-14T00:00:00.000Z"), end),
    false,
  );
});

test("支払い表が無いと USDC は not_applied。Stripe の台帳は無いので Stripe は not_applied。0 は数", () => {
  const missing = buildWeeklyPro({ payments: null, active: null, usage4w: null });
  assert.equal(missing.external_new.usdc, "not_applied");
  assert.equal(missing.own_new.usdc, "not_applied");
  assert.equal(missing.external_active.usdc, "not_applied");
  assert.equal(missing.revenue_4w_atomic, "not_applied");
  assert.equal(missing.stripe, "not_applied");
  assert.equal(missing.external_new.stripe, "not_applied");

  const zero = buildWeeklyPro({
    payments: [],
    active: [],
    usage4w: { external: "0", own: "0" },
  });
  assert.equal(zero.external_new.usdc, 0);
  assert.equal(zero.own_new.usdc, 0);
  assert.equal(zero.external_active.usdc, 0);
  assert.equal(zero.revenue_atomic.usdc_external, "0");
  assert.equal(zero.revenue_4w_atomic, "0");
  assert.equal(zero.revenue_4w_own_atomic, "0");
  assert.equal(zero.stripe, "not_applied");

  const counted = buildWeeklyPro({
    payments: [
      { isOwnWallet: false, ownKey: false, amountAtomic: "49000000", payer: "0xa" },
      { isOwnWallet: false, ownKey: false, amountAtomic: "49000000", payer: "0xb" },
      { isOwnWallet: false, ownKey: false, amountAtomic: "49000000", payer: "0xc" },
      { isOwnWallet: true, ownKey: false, amountAtomic: "49000000", payer: "0xd" },
      { isOwnWallet: true, ownKey: false, amountAtomic: "49000000", payer: "0xe" },
      { isOwnWallet: true, ownKey: false, amountAtomic: "49000000", payer: "0xf" },
    ],
    active: [
      { own: false },
      { own: false },
      { own: false },
      { own: true },
      { own: true },
      { own: true },
    ],
    usage4w: { external: "8000", own: "2000", externalWallets: 3, ownWallets: 3 },
  });
  assert.equal(counted.external_new.usdc, 3);
  assert.equal(counted.own_new.usdc, 3);
  assert.equal(counted.external_active.usdc, 3);
  assert.equal(counted.own_active.usdc, 3);
  assert.equal(counted.revenue_4w_atomic, "8000");
  assert.equal(counted.revenue_4w_own_atomic, "2000");

  const noGrants = buildWeeklyPro({
    payments: [
      { isOwnWallet: false, ownKey: false, amountAtomic: "49000000", payer: "0xa" },
      { isOwnWallet: false, ownKey: false, amountAtomic: "49000000", payer: "0xb" },
      { isOwnWallet: false, ownKey: false, amountAtomic: "49000000", payer: "0xc" },
    ],
    active: null,
    usage4w: { external: "2000", own: "0", externalWallets: 3, ownWallets: 0 },
  });
  assert.equal(noGrants.external_new.usdc, 3);
  assert.equal(noGrants.external_active.usdc, "not_applied");
  assert.equal(noGrants.own_active.usdc, "not_applied");
});

test("分布は、記録を始めた日より前を 0 としない。丸い週は次の月曜から 7 日", () => {
  assert.equal(CALLER_DAILY_FULL_WEEK_DAYS, 7);
  assert.equal(firstFullWeekStart("2026-12-14"), "2026-12-14");
  assert.equal(firstFullWeekStart("2026-12-12"), "2026-12-14");
  const collecting = callerDailyWindow({
    weekStart: "2026-12-07",
    weekEnd: "2026-12-14",
    now: new Date("2026-12-12T01:00:00.000Z"),
    observedFrom: null,
  });
  assert.equal(collecting.status, "collecting");
  assert.equal(collecting.days_observed, 0);
  assert.equal(collecting.days_until_full_week, 7);

  const partial = callerDailyWindow({
    weekStart: "2026-12-07",
    weekEnd: "2026-12-14",
    now: new Date("2026-12-12T01:00:00.000Z"),
    observedFrom: "2026-12-12",
  });
  assert.equal(partial.status, "partial");
  assert.equal(partial.days_elapsed, 6);
  assert.equal(partial.days_observed, 1);
  assert.equal(partial.first_full_week_start, "2026-12-14");

  const ready = callerDailyWindow({
    weekStart: "2026-12-14",
    weekEnd: "2026-12-21",
    now: new Date("2026-12-16T01:00:00.000Z"),
    observedFrom: "2026-12-14",
  });
  assert.equal(ready.status, "ready");
  assert.equal(ready.days_observed, ready.days_elapsed);
});

test("分布の SQL に IP の列が無い", () => {
  const text = readFileSync(join(process.cwd(), "scripts/sql/2026-12-12-keyless-caller-daily.sql"), "utf8");
  const ddl = text
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");
  assert.match(ddl, /keyless_decision_caller_days/);
  assert.match(ddl, /keyless_decision_day_salts/);
  const tables = [...ddl.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\);/g)];
  assert.equal(tables.length, 2);
  for (const [, , body] of tables) {
    const cols = body
      .split("\n")
      .map((l) => l.trim().split(/\s+/)[0])
      .filter((c) => c && c !== "CONSTRAINT");
    for (const c of cols) {
      assert.doesNotMatch(c, /agent|ua$|^ip|addr|referer|raw/i, `column ${c}`);
    }
  }
});

test("自社の見張りの UA は日次の分布に入れない", () => {
  assert.equal(isCountableCaller(new Headers({ "user-agent": "vet402-surface-consistency-canary/1.0" })), false);
  assert.equal(isCountableCaller(new Headers({ "user-agent": "example-agent/1.0" })), true);
  assert.doesNotMatch(KEYLESS_CALLER_DAILY_NOTE, /\b(we|our|us)\b/i);
  assert.doesNotMatch(KEYLESS_CALLER_DAILY_NOTE, /—|–|;/);
});

test("プライバシーの頁が、日ごとの塩付きハッシュを IP を残さず持つと書いている", () => {
  const src = readFileSync(join(process.cwd(), "src/app/legal/privacy/page.tsx"), "utf8");
  const start = src.indexOf("keyless_decision_caller_days");
  assert.ok(start > 0);
  const li = src.slice(src.lastIndexOf("<li>", start), src.indexOf("</li>", start));
  assert.match(li, /sha256\(salt \+ IP address\)/);
  assert.match(li, /salt is deleted when the UTC day/);
  assert.match(li, /IP address and User-Agent are not stored/);
  assert.doesNotMatch(li, /\b(we|our|us)\b/i);
});

test("財布が2つなら Pro の件数と額は suppressed_lt3、3つなら数。0 と not_applied ではない", () => {
  assert.equal(PRO_PUBLIC_MIN_WALLETS, WEEKLY_PAID_MIN_WALLETS);
  const two = buildWeeklyPro({
    payments: [
      { isOwnWallet: false, ownKey: false, amountAtomic: "49000000", payer: "0xaaa" },
      { isOwnWallet: false, ownKey: false, amountAtomic: "49000000", payer: "0xAAA" },
      { isOwnWallet: false, ownKey: false, amountAtomic: "49000000", payer: "0xbbb" },
      { isOwnWallet: true, ownKey: false, amountAtomic: "49000000", payer: "0xown1" },
      { isOwnWallet: false, ownKey: true, amountAtomic: "49000000", payer: "0xown2" },
    ],
    active: [{ own: false }, { own: false }, { own: true }],
    usage4w: { external: "2000", own: "2000", externalWallets: 1, ownWallets: 2 },
  });
  assert.equal(two.external_new.usdc, "suppressed_lt3");
  assert.equal(two.external_active.usdc, "suppressed_lt3");
  assert.equal(two.own_new.usdc, "suppressed_lt3");
  assert.equal(two.own_active.usdc, "suppressed_lt3");
  assert.equal(two.revenue_atomic.usdc_external, "suppressed_lt3");
  assert.equal(two.revenue_atomic.usdc_own, "suppressed_lt3");
  assert.equal(two.revenue_4w_atomic, "suppressed_lt3");
  assert.equal(two.revenue_4w_own_atomic, "suppressed_lt3");
  assert.equal(two.stripe, "not_applied");
  assert.equal(two.external_new.stripe, "not_applied");
  assert.notEqual(two.external_new.usdc, 0);
  assert.notEqual(two.external_new.usdc, "not_applied");

  const three = buildWeeklyPro({
    payments: [
      { isOwnWallet: false, ownKey: false, amountAtomic: "49000000", payer: "0xa" },
      { isOwnWallet: false, ownKey: false, amountAtomic: "49000000", payer: "0xb" },
      { isOwnWallet: false, ownKey: false, amountAtomic: "49000000", payer: "0xc" },
      { isOwnWallet: true, ownKey: false, amountAtomic: "49000000", payer: "0xd" },
      { isOwnWallet: true, ownKey: false, amountAtomic: "49000000", payer: "0xe" },
      { isOwnWallet: false, ownKey: true, amountAtomic: "49000000", payer: "0xf" },
    ],
    active: [{ own: false }, { own: false }, { own: false }, { own: true }, { own: true }, { own: true }],
    usage4w: { external: "8000", own: "2000", externalWallets: 3, ownWallets: 3 },
  });
  assert.equal(three.external_new.usdc, 3);
  assert.equal(three.own_new.usdc, 3);
  assert.equal(three.external_active.usdc, 3);
  assert.equal(three.own_active.usdc, 3);
  assert.equal(three.revenue_atomic.usdc_external, "147000000");
  assert.equal(three.revenue_atomic.usdc_own, "147000000");
  assert.equal(three.revenue_4w_atomic, "8000");
  assert.equal(three.revenue_4w_own_atomic, "2000");
  assert.equal(three.stripe, "not_applied");
});

test("プライバシーの頁は、塩は日が変わると消え、回数の行は90日と書く", () => {
  const src = readFileSync(join(process.cwd(), "src/app/legal/privacy/page.tsx"), "utf8");
  const start = src.indexOf("keyless_decision_caller_days");
  assert.ok(start > 0);
  const li = src.slice(src.lastIndexOf("<li>", start), src.indexOf("</li>", start)).replace(/\s+/g, " ");
  assert.match(li, /salt is deleted when the UTC day changes/);
  assert.match(li, /Count rows older than 90 days are deleted/);
  assert.doesNotMatch(li, /salts older than 90 days/);
  assert.doesNotMatch(li, /\b(we|our|us)\b/i);
});
