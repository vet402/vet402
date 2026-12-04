// 2026-12-04: 遅延回収の cron の応答に、読めなかった理由を返す（本番のログが見られなくても原因が分かるように）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { unreadReasonLine } from "@/lib/settlements/recover-late";

test("unreadReasonLine: says the rows and the reason, hides an RPC URL and its key", () => {
  const line = unreadReasonLine(6, "the transfer read failed", ": HTTP request failed. URL: https://avax-mainnet.g.alchemy.com/v2/abcDEF123456secretKEY");
  assert.match(line, /^6 row\(s\): the transfer read failed: HTTP request failed\./);
  assert.ok(!line.includes("alchemy.com"));
  assert.ok(!line.includes("secretKEY"));
});

test("unreadReasonLine: a long cause is cut to 300 characters", () => {
  assert.equal(unreadReasonLine(1, "x", `: ${"a".repeat(1000)}`).length, 300);
});

test("the late-chains cron returns the summary, so chainUnreadReasons reaches its JSON answer", () => {
  const src = readFileSync("src/app/api/cron/recover-late-chains/route.ts", "utf8");
  assert.match(src, /NextResponse\.json\(\{ ok: true, lanes: RECOVER_LATE_CHAINS_LANES, lateSettlements \}\)/);
  assert.match(readFileSync("src/lib/settlements/recover-late.ts", "utf8"), /chainUnreadReasons: Object\.fromEntries\(/);
});
