// ============================================================
// 2026-12-22 費用の第2段 P3 の点検の指摘への試験（DB なし・偽の DB）。
//
//   1. 週の salt の覚え置きは今の週と次の週だけ。週が替わったら、前の週の salt はプロセスのメモリに残らない
//      （公開のプライバシーの説明「前の週の salt を持たない」）。
//   2. 鍵なしの日次の回数制限の鍵（keylessDailyIpHash）は、覚えた salt を使わず毎回 DB を読む。
// ============================================================
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { __setDbForTests } from "@/lib/db/client";
import {
  __clearKeylessWeekSaltMemoForTests,
  __keylessWeekSaltMemoKeysForTests,
  callerHashHex,
  keylessDailyIpHash,
  recordKeylessCallerVisit,
} from "@/lib/api/keyless-callers";
import { recordingDb, type ProxyRunner } from "./helpers/recording-db";

/** keyless_week_salts だけを持つ偽の DB。ほかの文は 0 行。 */
function fakeSaltStore() {
  const salts = new Map<string, string>();
  const runner: ProxyRunner = async (sqlText, params) => {
    if (/SELECT salt FROM keyless_week_salts/.test(sqlText)) {
      const s = salts.get(String(params[0]));
      return { rows: s ? [{ salt: s }] : [] };
    }
    if (/INSERT INTO keyless_week_salts/.test(sqlText)) {
      const [week, salt] = params as string[];
      if (!salts.has(week)) salts.set(week, salt);
      return { rows: [] };
    }
    return { rows: [] };
  };
  return { salts, ...recordingDb(runner) };
}

afterEach(() => {
  __setDbForTests(null);
  __clearKeylessWeekSaltMemoForTests();
});

test("P3: 週が替わったら前の週の salt はメモリに無い（今の週と次の週だけ）", async () => {
  const { db } = fakeSaltStore();
  __setDbForTests(db);
  __clearKeylessWeekSaltMemoForTests();

  await recordKeylessCallerVisit("203.0.113.7", "ua", new Date("2026-12-16T10:00:00Z")); // 週 2026-12-14
  assert.deepEqual(__keylessWeekSaltMemoKeysForTests(db).sort(), ["2026-12-14", "2026-12-21"]);

  await recordKeylessCallerVisit("203.0.113.7", "ua", new Date("2026-12-22T10:00:00Z")); // 週 2026-12-21
  const keys = __keylessWeekSaltMemoKeysForTests(db).sort();
  assert.deepEqual(keys, ["2026-12-21", "2026-12-28"]);
  assert.ok(!keys.includes("2026-12-14"), "前の週の salt が残っている");

  // 2 週先へ飛んでも、残るのは今の週と次の週だけ。
  await recordKeylessCallerVisit("203.0.113.7", "ua", new Date("2027-01-06T10:00:00Z")); // 週 2027-01-04
  assert.deepEqual(__keylessWeekSaltMemoKeysForTests(db).sort(), ["2027-01-04", "2027-01-11"]);
});

test("P3: keylessDailyIpHash は覚えた salt を使わず毎回 DB を読む", async () => {
  const { db, log, salts } = fakeSaltStore();
  __setDbForTests(db);
  __clearKeylessWeekSaltMemoForTests();
  const at = new Date("2026-12-16T10:00:00Z");

  await recordKeylessCallerVisit("203.0.113.7", "ua", at); // 週 2026-12-14 の salt を覚える
  assert.ok(__keylessWeekSaltMemoKeysForTests(db).includes("2026-12-14"));

  // DB の salt を差し替える（覚えた値と違う）。回数制限の鍵は DB の今の値で作られなければならない。
  salts.set("2026-12-14", "f".repeat(64));
  for (let i = 0; i < 2; i++) {
    const before = log.length;
    const h = await keylessDailyIpHash("203.0.113.7", at);
    assert.equal(h, callerHashHex("f".repeat(64), "203.0.113.7", ""));
    const reads = log.slice(before).filter((q) => /SELECT salt FROM keyless_week_salts/.test(q.sql));
    assert.equal(reads.length, 1, `呼び出し ${i + 1} 回目で DB を読んでいない`);
  }
});
