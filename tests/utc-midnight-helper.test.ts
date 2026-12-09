// 時計を UTC の日の境の直前に固定して、試験が境をまたがずに始まることを確かめる（tests/helpers/utc-midnight.ts）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { awayFromUtcMidnight, msToWaitBeforeUtcMidnight } from "./helpers/utc-midnight";

const AT = (iso: string) => Date.parse(iso);

test("境の直前（23:59:59.9Z・23:59:50Z）なら境の 1 秒後まで待つ。境の後・昼は待たない", () => {
  assert.equal(msToWaitBeforeUtcMidnight(AT("2026-12-08T23:59:59.900Z"), 15_000), 1_100);
  assert.equal(msToWaitBeforeUtcMidnight(AT("2026-12-08T23:59:50.000Z"), 15_000), 11_000);
  assert.equal(msToWaitBeforeUtcMidnight(AT("2026-12-09T00:00:00.000Z"), 15_000), 0);
  assert.equal(msToWaitBeforeUtcMidnight(AT("2026-12-09T00:13:00.000Z"), 15_000), 0);
  assert.equal(msToWaitBeforeUtcMidnight(AT("2026-12-09T12:00:00.000Z"), 15_000), 0);
  assert.equal(msToWaitBeforeUtcMidnight(AT("2026-12-08T23:59:44.999Z"), 15_000), 0);
});

test("23:59:59.9Z に呼ばれた試験は、種も実行も読みも次の UTC 日（2026-12-09）で行う", async () => {
  let clock = AT("2026-12-08T23:59:59.900Z");
  const waited = await awayFromUtcMidnight(15_000, () => clock, async (ms) => {
    clock += ms;
  });
  assert.equal(waited, 1_100);
  const seedDay = new Date(clock).toISOString().slice(0, 10);
  clock += 800; // 種・実行・読みにかかる時間（実測で 1 試験 0.1〜0.5 秒）
  const readDay = new Date(clock).toISOString().slice(0, 10);
  assert.equal(seedDay, "2026-12-09");
  assert.equal(readDay, seedDay, "種と読みが同じ UTC 日");
  // 待たなければ: 種は 12-08、読みは 12-09（00:00:00Z ちょうどに [] で落ちた形）
  const s0 = AT("2026-12-08T23:59:59.900Z");
  assert.notEqual(new Date(s0).toISOString().slice(0, 10), new Date(s0 + 800).toISOString().slice(0, 10));
});
