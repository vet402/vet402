// ============================================================
// 鍵つき・有料の client の記帳と UTC 週の表（2026-12-07）— DB を持ち込まない側。
//  1. 鍵つきの記帳は client_usage_keyed_daily と api_key_entry に、決まった名前と鍵の内部 id だけを渡す（UA の残り・IP・鍵の値は渡らない）
//  2. resolve は応答の後に鍵を照合し、無効な鍵・MPP の Payment は数えない
//  3. 有料は X-Payment-Status: settled の 200 だけ。額は MPP なら Payment-Receipt、x402 は渡した価格
//  4. 週の表は self-monitor・crawler・site・rate_limited を落とし、client ごとに 1 行
//  5. migration の 3 つの表に UA の生の文字列・IP・鍵の値の列が無い
//  6. DB が投げても記帳は外へ投げない
// 本物の DB とルートを通す検査は tests/client-usage-weekly.pg.test.ts。
// ============================================================
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { __setDbForTests } from "@/lib/db/client";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";
import {
  recordKeyedClientUsage,
  recordKeyedClientUsageAfterAuth,
  recordPaidClientUsage,
} from "@/lib/api/client-usage-keyed";
import {
  applyWeeklyWithholding,
  buildWeeklyClients,
  parseWeeklyUsageQuery,
  isWeeklyExcludedClient,
  WEEKLY_USAGE_NOTE,
  WEEKLY_WITHHOLDING,
  type WeeklyClientRow,
} from "@/lib/api/client-usage-weekly";

afterEach(() => {
  setAfterResponseSchedulerForTest(null);
  __setDbForTests(null);
});

const KEY_ID = "11111111-2222-4333-8444-555555555555";
const RAW_UA = "elizaos-plugin-vet402-check/0.1.2 (+https://example.test/secret-path) node/22";

function capture() {
  const tasks: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  const seen: string[] = [];
  __setDbForTests({
    execute: async (q: unknown) => {
      seen.push(JSON.stringify(q));
      return { rows: [] };
    },
  });
  return { tasks, seen };
}

test("recordKeyedClientUsage: 鍵つきの日次と入口に、決まった名前と鍵の内部 id だけを書く", async () => {
  const { tasks, seen } = capture();
  recordKeyedClientUsage(
    new Headers({ "user-agent": RAW_UA, "x-forwarded-for": "198.51.100.7", authorization: "Bearer vouch_live_secretvalue" }),
    "rest:check",
    KEY_ID,
  );
  assert.equal(tasks.length, 1);
  await tasks[0]();
  assert.equal(seen.length, 2);
  assert.match(seen[0], /client_usage_keyed_daily/);
  assert.match(seen[0], /"elizaos-plugin-vet402-check\/0\.1\.2"/);
  assert.match(seen[0], /"rest:check"/);
  assert.match(seen[1], /api_key_entry/);
  assert.match(seen[1], new RegExp(KEY_ID));
  for (const q of seen) {
    assert.doesNotMatch(q, /secret-path|node\/22|198\.51\.100\.7|vouch_live_secretvalue/);
  }
});

test("recordKeyedClientUsage: uuid でない鍵 id は何も予約しない", () => {
  const { tasks } = capture();
  recordKeyedClientUsage(new Headers({ "user-agent": RAW_UA }), "decision", "not-a-uuid");
  assert.equal(tasks.length, 0);
});

test("recordKeyedClientUsage: safePay の UA は rest:safepay に数える（鍵なしと同じ規則）", async () => {
  const { tasks, seen } = capture();
  recordKeyedClientUsage(new Headers({ "user-agent": "vet402-sdk/0.9.0 safePay" }), "rest:check", KEY_ID);
  await tasks[0]();
  assert.match(seen[0], /"rest:safepay"/);
  assert.match(seen[0], /"vet402-sdk\/0\.9\.0"/);
});

test("recordKeyedClientUsageAfterAuth: 鍵なし・MPP は予約しない。無効な鍵は照合の後に何も書かない", async () => {
  const { tasks, seen } = capture();
  const req = (auth?: string) =>
    new Request("http://localhost/api/v1/resolve?q=x", { headers: { "user-agent": RAW_UA, ...(auth ? { authorization: auth } : {}) } });
  recordKeyedClientUsageAfterAuth(req(), "resolve", async () => KEY_ID);
  recordKeyedClientUsageAfterAuth(req("Payment abc"), "resolve", async () => KEY_ID);
  assert.equal(tasks.length, 0);
  recordKeyedClientUsageAfterAuth(req("Bearer junk"), "resolve", async () => null);
  assert.equal(tasks.length, 1);
  await tasks[0]();
  assert.equal(seen.length, 0);
  recordKeyedClientUsageAfterAuth(req("Bearer good"), "resolve", async () => KEY_ID);
  await tasks[1]();
  assert.equal(seen.length, 2);
  assert.match(seen[0], /client_usage_keyed_daily/);
  assert.match(seen[0], /"resolve"/);
});

function paidResponse(status: number, paymentStatus: string | null, receipt?: Record<string, string>): Response {
  const headers = new Headers();
  if (paymentStatus) headers.set("X-Payment-Status", paymentStatus);
  if (receipt) headers.set("Payment-Receipt", Buffer.from(JSON.stringify(receipt)).toString("base64url"));
  return new Response("{}", { status, headers });
}

test("recordPaidClientUsage: settled の 200 だけ。x402 は価格、MPP は Payment-Receipt の額", async () => {
  const { tasks, seen } = capture();
  const ua = { "user-agent": RAW_UA };
  recordPaidClientUsage(new Headers(ua), "paid:check", paidResponse(402, null), "2000");
  recordPaidClientUsage(new Headers(ua), "paid:check", paidResponse(200, "unknown"), "2000");
  recordPaidClientUsage(new Headers(ua), "paid:check", paidResponse(200, null), "2000");
  assert.equal(tasks.length, 0);
  recordPaidClientUsage(new Headers({ ...ua, "payment-signature": "x" }), "paid:check", paidResponse(200, "settled"), "2000");
  await tasks[0]();
  assert.match(seen[0], /client_usage_paid_daily/);
  assert.match(seen[0], /"x402"/);
  assert.match(seen[0], /"2000"/);
  assert.match(seen[0], /"elizaos-plugin-vet402-check\/0\.1\.2"/);
  recordPaidClientUsage(
    new Headers({ ...ua, authorization: "Payment cred" }),
    "overage:decision",
    paidResponse(200, "settled", { amount: "2500" }),
    "2000",
  );
  await tasks[1]();
  assert.match(seen[1], /"mpp"/);
  assert.match(seen[1], /"2500"/);
  assert.match(seen[1], /"overage:decision"/);
  for (const q of seen) assert.doesNotMatch(q, /secret-path|Payment cred/);
});

test("記帳は DB が投げても外へ投げない（同期・非同期）", async () => {
  const tasks: Array<() => Promise<void>> = [];
  setAfterResponseSchedulerForTest((task) => tasks.push(task));
  __setDbForTests({
    execute: () => {
      throw new Error("relation \"client_usage_keyed_daily\" does not exist");
    },
  });
  recordKeyedClientUsage(new Headers({ "user-agent": RAW_UA }), "decision", KEY_ID);
  await assert.doesNotReject(tasks[0]());
  __setDbForTests({ execute: async () => Promise.reject(new Error("boom")) });
  recordPaidClientUsage(new Headers(), "paid:check", paidResponse(200, "settled"), "2000");
  await assert.doesNotReject(tasks[1]());
});

test("buildWeeklyClients: 自社・crawler・site・rate_limited を落とし、client ごとに 1 行", () => {
  const out = buildWeeklyClients({
    keyless: [
      { client: "elizaos-plugin-vet402-check/0.1.2", n: 3 },
      { client: "self-monitor", n: 50 },
      { client: "crawler", n: 9 },
      { client: "site", n: 7 },
      { client: "rate_limited", n: 4 },
      { client: "other", n: "2" },
    ],
    keyed: [
      { client: "elizaos-plugin-vet402-check/0.1.2", n: 1 },
      { client: "self-monitor", n: 1 },
    ],
    newKeys: [
      { client: "elizaos-plugin-vet402-check/0.1.2", n: 1 },
      { client: "self-monitor", n: 1 },
    ],
    paid: [
      { client: "other", n: 2, amount: "4000" },
      { client: "crawler", n: 1, amount: "2000" },
    ],
  });
  assert.deepEqual(out.clients, [
    { client: "other", keyless_calls: 2, keyed_calls: 0, new_keys: 0, paid_calls: 2, paid_amount_atomic: "4000" },
    { client: "elizaos-plugin-vet402-check/0.1.2", keyless_calls: 3, keyed_calls: 1, new_keys: 1, paid_calls: 0, paid_amount_atomic: "0" },
  ]);
  assert.deepEqual(out.totals, { keyless_calls: 5, keyed_calls: 1, new_keys: 1, paid_calls: 2, paid_amount_atomic: "4000" });
  for (const c of ["self-monitor", "crawler", "site", "rate_limited", "vet402-observatory-l1", "kizuna-grant-figures"]) {
    assert.equal(isWeeklyExcludedClient(c), true, c);
  }
  assert.equal(isWeeklyExcludedClient("browser"), false);
});

// 伏せる（2026-12-07）: /stats と同じ 3 人の基準。
const raw = (client: string, keyless: number, keyed: number, newKeys: number, paid = 0, amount = "0"): WeeklyClientRow => ({
  client,
  keyless_calls: keyless,
  keyed_calls: keyed,
  new_keys: newKeys,
  paid_calls: paid,
  paid_amount_atomic: amount,
});
const ownersOf = (entries: Record<string, string[]>) => new Map(Object.entries(entries).map(([c, o]) => [c, new Set(o)]));

test("applyWeeklyWithholding: 鍵の持ち主 1・2 の client は鍵つきと初めての鍵を伏せ、3 以上は出す。鍵なしは常に出す", () => {
  const out = applyWeeklyWithholding(
    [raw("one-key", 4, 9, 1), raw("two-keys", 0, 5, 2), raw("three-keys", 1, 30, 1), raw("keyless-only", 7, 0, 0)],
    ownersOf({ "one-key": ["u1"], "two-keys": ["u2", "u3"], "three-keys": ["u4", "u5", "u6"] }),
    null,
  );
  const by = Object.fromEntries(out.clients.map((c) => [c.client, c]));
  assert.deepEqual(by["one-key"], {
    client: "one-key", keyless_calls: 4, keyed_calls: null, new_keys: null, keyed_withheld: true,
    paid_calls: 0, paid_amount_atomic: "0", paid_withheld: false,
  });
  assert.equal(by["two-keys"].keyed_calls, null);
  assert.equal(by["two-keys"].new_keys, null);
  assert.equal(by["two-keys"].keyed_withheld, true);
  assert.equal(by["three-keys"].keyed_calls, 30);
  assert.equal(by["three-keys"].new_keys, 1);
  assert.equal(by["three-keys"].keyed_withheld, false);
  assert.equal(by["keyless-only"].keyed_calls, 0, "0 は伏せない");
  assert.equal(by["keyless-only"].keyed_withheld, false);
  for (const c of out.clients) assert.equal(typeof c.keyless_calls, "number", c.client);
  assert.equal(out.totals.keyless_calls, 12);
  // 伏せた 2 client の持ち主は u1・u2・u3 の 3 人なので、まとめた分は出せる。合計は全部を含む。
  assert.deepEqual(
    { keyed: out.withheld_combined.keyed_calls, newKeys: out.withheld_combined.new_keys, n: out.withheld_combined.clients },
    { keyed: 14, newKeys: 3, n: 2 },
  );
  assert.equal(out.totals.keyed_calls, 44);
  assert.equal(out.totals.new_keys, 4);
});

test("applyWeeklyWithholding: 伏せた分のまとめも 3 人未満なら伏せ、合計も伏せる（引き算で戻せない）", () => {
  const out = applyWeeklyWithholding(
    [raw("one-key", 0, 9, 1), raw("three-keys", 0, 30, 0)],
    ownersOf({ "one-key": ["u1"], "three-keys": ["u4", "u5", "u6"] }),
    null,
  );
  assert.equal(out.withheld_combined.keyed_calls, null);
  assert.equal(out.withheld_combined.keyed_withheld, true);
  assert.equal(out.totals.keyed_calls, null);
  assert.equal(out.totals.new_keys, null);
  assert.equal(out.totals.keyed_withheld, true);
  // 公開された数字だけからは one-key の 9 も 1 も出てこない
  const published = JSON.stringify(out);
  assert.doesNotMatch(published, /"keyed_calls":(9|39)\b/);
  assert.doesNotMatch(published, /"new_keys":1\b/);
  // 同じ持ち主が 2 client にいても 1 人と数える
  const shared = applyWeeklyWithholding(
    [raw("a", 0, 2, 0), raw("b", 0, 3, 0)],
    ownersOf({ a: ["u1", "u2"], b: ["u1", "u2"] }),
    null,
  );
  assert.equal(shared.withheld_combined.keyed_calls, null);
  assert.equal(shared.totals.keyed_calls, null);
  // 持ち主が数えられない client（入口が無い等）は 0 人として伏せる
  const unknown = applyWeeklyWithholding([raw("x", 0, 5, 0)], new Map(), null);
  assert.equal(unknown.clients[0].keyed_calls, null);
});

test("applyWeeklyWithholding: 有料は件数 1・2 を伏せ、支払った財布が 3 未満の週は全部伏せる", () => {
  const rows = [raw("p1", 0, 0, 0, 1, "2000"), raw("p2", 0, 0, 0, 2, "4000"), raw("p5", 0, 0, 0, 5, "10000")];
  const byCount = applyWeeklyWithholding(rows, new Map(), null);
  const by = Object.fromEntries(byCount.clients.map((c) => [c.client, c]));
  assert.equal(by.p1.paid_calls, null);
  assert.equal(by.p1.paid_amount_atomic, null);
  assert.equal(by.p1.paid_withheld, true);
  assert.equal(by.p2.paid_calls, null);
  assert.equal(by.p5.paid_calls, 5);
  assert.equal(by.p5.paid_amount_atomic, "10000");
  // p1 + p2 = 3 件はまとめて出せる
  assert.equal(byCount.withheld_combined.paid_calls, 3);
  assert.equal(byCount.totals.paid_calls, 8);
  assert.equal(byCount.totals.paid_amount_atomic, "16000");
  // まとめても 1 件なら合計も伏せる
  const lone = applyWeeklyWithholding([raw("p1", 0, 0, 0, 1, "2000"), raw("p5", 0, 0, 0, 5, "10000")], new Map(), null);
  assert.equal(lone.withheld_combined.paid_calls, null);
  assert.equal(lone.totals.paid_calls, null);
  assert.equal(lone.totals.paid_amount_atomic, null);
  // 財布が 2 つの週は 5 件の client も伏せる
  const twoWallets = applyWeeklyWithholding(rows, new Map(), 2);
  for (const c of twoWallets.clients) assert.equal(c.paid_calls, null, c.client);
  assert.equal(twoWallets.totals.paid_calls, null);
  const threeWallets = applyWeeklyWithholding(rows, new Map(), 3);
  assert.equal(threeWallets.clients.find((c) => c.client === "p5")?.paid_calls, 5);
});

test("applyWeeklyWithholding: 並び順は公開する値だけで決まる（伏せた値の大小が順に出ない）", () => {
  const owners = ownersOf({ big: ["u1"], small: ["u2"] });
  const a = applyWeeklyWithholding([raw("big", 1, 900, 0), raw("small", 1, 1, 0)], owners, null);
  const b = applyWeeklyWithholding([raw("big", 1, 1, 0), raw("small", 1, 900, 0)], owners, null);
  assert.deepEqual(a.clients.map((c) => c.client), b.clients.map((c) => c.client));
});

test("weekly note: 伏せる基準を公開の英語で書き、/stats と同じ 3 を使う", () => {
  assert.equal(WEEKLY_WITHHOLDING.min_key_owners, 3);
  assert.match(WEEKLY_USAGE_NOTE, /fewer than 3 key owners/);
  for (const text of [WEEKLY_USAGE_NOTE, WEEKLY_WITHHOLDING.rule]) {
    assert.doesNotMatch(text, /\b(we|our|us)\b/i);
    assert.doesNotMatch(text, /—|–|;/);
    assert.doesNotMatch(text, /, not the\b/i);
  }
});

test("parseWeeklyUsageQuery: 省略は今の週、月曜でない・未来・範囲外は断る", () => {
  const now = new Date("2026-12-09T12:00:00Z");
  assert.deepEqual(parseWeeklyUsageQuery(null, now), { ok: true, weekStart: "2026-12-07", weekEnd: "2026-12-14" });
  assert.deepEqual(parseWeeklyUsageQuery("2026-11-30", now), { ok: true, weekStart: "2026-11-30", weekEnd: "2026-12-07" });
  assert.deepEqual(parseWeeklyUsageQuery("2026-12-08", now), { ok: false, error: "week_invalid" });
  assert.deepEqual(parseWeeklyUsageQuery("2026-12-14", now), { ok: false, error: "week_not_started" });
  assert.deepEqual(parseWeeklyUsageQuery("2025-12-01", now), { ok: false, error: "week_invalid" });
  assert.deepEqual(parseWeeklyUsageQuery("2026-02-30", now), { ok: false, error: "week_invalid" });
  assert.deepEqual(parseWeeklyUsageQuery("x", now), { ok: false, error: "week_invalid" });
});

test("migration: 3 つの表に UA の生の文字列・IP・鍵の値・Referer の列が無い", () => {
  const text = readFileSync(join(process.cwd(), "scripts/sql/2026-12-07-client-usage-keyed-paid.sql"), "utf8");
  const ddl = text
    .split("\n")
    .filter((l) => !l.trim().startsWith("--"))
    .join("\n");
  const tables = [...ddl.matchAll(/CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\);/g)];
  assert.deepEqual(
    tables.map((m) => m[1]),
    ["client_usage_keyed_daily", "api_key_entry", "client_usage_paid_daily"],
  );
  for (const [, , body] of tables) {
    const cols = body
      .split("\n")
      .map((l) => l.trim().split(/\s+/)[0])
      .filter((c) => c && c !== "CONSTRAINT");
    for (const c of cols) {
      assert.doesNotMatch(c, /agent|ua$|^ip|addr|referer|key_hash|^key$|raw|url|query/i, `column ${c}`);
    }
  }
});

test("privacy: the three tables and the waitlist utm_source are disclosed in public English (2026-12-07)", () => {
  const src = readFileSync(join(process.cwd(), "src/app/legal/privacy/page.tsx"), "utf8");
  const between = (from: string, to: string) => {
    const a = src.indexOf(from);
    assert.ok(a >= 0, from);
    const b = src.indexOf(to, a + from.length);
    assert.ok(b > a, to);
    return src.slice(a, b);
  };
  const prose = (chunk: string) => chunk.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\{" "\}/g, " ").replace(/\s+/g, " ");
  const tables = prose(between("Keyed and paid API call counts</strong>", "Site usage counts"));
  const retention = prose(between("Keyed and paid API call counts are kept", "</p>"));
  const waitlist = prose(between("Waitlist entries</strong>", "</li>"));
  for (const name of ["client_usage_keyed_daily", "client_usage_paid_daily", "api_key_entry", "/api/v1/usage/weekly"]) {
    assert.match(tables, new RegExp(`<code>${name.replace(/\//g, "\\/")}</code>`), name);
  }
  assert.match(tables, /does not store the User-Agent text, the IP address, the URL or query being looked up, the API key or its hash/);
  assert.match(tables, /belong to fewer than 3 key owners, the keyed call count and the new key count are withheld/);
  assert.match(tables, /paid counts are withheld for a client with 1 or 2 paid calls or when fewer than 3 wallets paid that week/);
  assert.match(retention, /kept without an expiry date/);
  assert.match(retention, /When a key or an account is deleted, vet402 deletes the <code>api_key_entry<\/code> row/);
  assert.match(waitlist, /<code>utm_source<\/code>/);
  assert.match(waitlist, /1 to 64 letters, digits, hyphens or underscores/);
  assert.match(waitlist, /holds no IP address and no full page URL/);
  for (const chunk of [tables, retention, waitlist]) {
    assert.doesNotMatch(chunk, /\b(we|our|us)\b/i);
    assert.doesNotMatch(chunk, /—|–|;/);
    assert.doesNotMatch(chunk, /, not the\b/i);
  }
});
