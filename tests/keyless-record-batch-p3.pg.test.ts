// ============================================================
// 2026-12-22 費用の第2段 P3: /api/v1/check・decision の応答後の記録（鍵なしの呼び手の数え）をまとめても、
// 表の中身は前と同じで、2 回目以降の文は 4 本（前は 11 本）になる。
//
//   - 週の salt・日の salt をプロセスの中で覚える（DB から読んだ値だけ・鍵は db ごと）
//   - 古い日の salt の DELETE は、その日の salt を初めて読むときだけ
//   - 次の週へ運ぶ bit の INSERT 4 本を 1 本に
//
// 前と後の比較: 前の実装（2026-12-22 以前の文の並び）をこの試験の中に書き、同じ salt を先に入れた表で
// 同じ呼び出し（同じ ip・UA で 3 回、週と日をまたぐ呼び出しも）を流し、5 つの表の中身を deepEqual で比べる。
// 数: pg-proxy の記録で数える。
//
// Run（専用の手元 DB。終わったら dropdb）:
//   createdb -h localhost vt_cost2_1222 && npx drizzle-kit push --dialect=postgresql --schema=./src/lib/db/schema.ts --url=postgres://localhost/vt_cost2_1222 --force
//   env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/vt_cost2_1222 npx tsx --test --test-concurrency=1 --test-force-exit tests/keyless-record-batch-p3.pg.test.ts
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { assertTestDatabaseIsNotProduction } from "./helpers/pg-test-guard";

const TEST_DB = process.env.TEST_DATABASE_URL;

const TABLES = [
  "keyless_week_salts",
  "keyless_carry_bits",
  "keyless_caller_days",
  "keyless_decision_day_salts",
  "keyless_decision_caller_days",
] as const;

if (!TEST_DB) {
  test("keyless record batch P3 (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  assertTestDatabaseIsNotProduction(TEST_DB);
  process.env.DATABASE_URL = TEST_DB;

  test("P3: 鍵なしの呼び手の記録は前と同じ表の中身で、2 回目以降は 4 本", async () => {
    const { getDb, __setDbForTests } = await import("@/lib/db/client");
    const { sql } = await import("drizzle-orm");
    const { randomBytes } = await import("node:crypto");
    const postgres = (await import("postgres")).default;
    const { recordingDb, postgresRunner } = await import("./helpers/recording-db");
    const { recordKeylessCallerVisit, callerHashHex, bloomBits, __clearKeylessWeekSaltMemoForTests } = await import(
      "@/lib/api/keyless-callers"
    );
    const { recordKeylessDecisionCaller, keylessDecisionCallerHash, __clearKeylessDaySaltMemoForTests } = await import(
      "@/lib/api/weekly-pro-meter"
    );
    const { addUtcWeeks, utcDay, utcWeekStart } = await import("@/lib/api/keyless-week");
    const { rowsOf } = await import("@/lib/settlements/upsert");
    const db = getDb()!;
    type Db = typeof db;
    const client = postgres(TEST_DB, { max: 2, onnotice: () => {} });
    (await import("drizzle-orm/postgres-js")).drizzle(client);

    // ---- 2026-12-22 以前の実装（文の並びをそのまま） ----
    async function oldEnsureWeekSalt(d: Db, weekStart: string): Promise<string | null> {
      const rows = rowsOf<{ salt: string }>(await d.execute(sql`SELECT salt FROM keyless_week_salts WHERE week_start = ${weekStart}::date`));
      if (rows[0]?.salt) return rows[0].salt;
      const salt = randomBytes(32).toString("hex");
      await d.execute(sql`INSERT INTO keyless_week_salts (week_start, salt) VALUES (${weekStart}::date, ${salt}::text) ON CONFLICT (week_start) DO NOTHING`);
      const again = rowsOf<{ salt: string }>(await d.execute(sql`SELECT salt FROM keyless_week_salts WHERE week_start = ${weekStart}::date`));
      return again[0]?.salt ?? null;
    }
    async function oldRecordVisit(d: Db, ip: string, ua: string, now: Date) {
      const weekStart = utcWeekStart(now);
      const day = utcDay(now);
      const nextWeek = addUtcWeeks(weekStart, 1);
      const saltNow = await oldEnsureWeekSalt(d, weekStart);
      const saltNext = await oldEnsureWeekSalt(d, nextWeek);
      if (!saltNow || !saltNext) return;
      const callerHash = callerHashHex(saltNow, ip, ua);
      const bitsNow = bloomBits(Buffer.from(callerHash, "hex"));
      const needed = [...new Set(bitsNow)];
      const have = new Set(
        rowsOf<{ bit: number }>(
          await d.execute(
            sql`SELECT bit FROM keyless_carry_bits WHERE week_start = ${weekStart}::date AND bit IN (${sql.join(needed.map((b) => sql`${b}::int`), sql`, `)})`,
          ),
        ).map((r) => r.bit),
      );
      const isReturning = needed.every((b) => have.has(b));
      const bitsNext = bloomBits(Buffer.from(callerHashHex(saltNext, ip, ua), "hex"));
      for (const bit of bitsNext) {
        await d.execute(sql`INSERT INTO keyless_carry_bits (week_start, bit) VALUES (${nextWeek}::date, ${bit}::int) ON CONFLICT DO NOTHING`);
      }
      await d.execute(
        sql`INSERT INTO keyless_caller_days (week_start, caller_hash, day, is_returning, calls)
            VALUES (${weekStart}::date, ${callerHash}::text, ${day}::date, ${isReturning}::boolean, 1)
            ON CONFLICT (week_start, caller_hash, day)
            DO UPDATE SET is_returning = keyless_caller_days.is_returning OR EXCLUDED.is_returning, calls = keyless_caller_days.calls + 1`,
      );
    }
    async function oldRecordDecision(d: Db, ip: string, now: Date) {
      const day = utcDay(now);
      await d.execute(sql`DELETE FROM keyless_decision_day_salts WHERE day < ${day}::date`);
      let salt = rowsOf<{ salt: string }>(await d.execute(sql`SELECT salt FROM keyless_decision_day_salts WHERE day = ${day}::date`))[0]?.salt;
      if (!salt) {
        await d.execute(sql`INSERT INTO keyless_decision_day_salts (day, salt) VALUES (${day}::date, ${randomBytes(32).toString("hex")}) ON CONFLICT (day) DO NOTHING`);
        salt = rowsOf<{ salt: string }>(await d.execute(sql`SELECT salt FROM keyless_decision_day_salts WHERE day = ${day}::date`))[0]?.salt;
      }
      if (!salt) return;
      await d.execute(sql`
        INSERT INTO keyless_decision_caller_days (day, caller_hash, calls) VALUES (${day}::date, ${keylessDecisionCallerHash(salt, ip)}, 1)
        ON CONFLICT (day, caller_hash) DO UPDATE SET calls = keyless_decision_caller_days.calls + 1`);
    }

    // 日曜の 23:58 UTC から月曜の 00:02 UTC へ（週も日もまたぐ）。
    const T = [
      new Date("2026-12-20T23:58:00Z"),
      new Date("2026-12-20T23:59:00Z"),
      new Date("2026-12-20T23:59:30Z"),
      new Date("2026-12-21T00:01:00Z"),
      new Date("2026-12-21T00:02:00Z"),
    ];
    const CALLERS: Array<[string, string]> = [
      ["203.0.113.7", "agent/1.0"],
      ["203.0.113.7", "agent/1.0"],
      ["198.51.100.9", "other/2.0"],
    ];
    const weeks = [...new Set(T.flatMap((t) => [utcWeekStart(t), addUtcWeeks(utcWeekStart(t), 1)]))];
    const days = [...new Set(T.map((t) => utcDay(t)))];

    async function reset() {
      await client.unsafe(`TRUNCATE ${TABLES.join(", ")}`);
      __clearKeylessWeekSaltMemoForTests();
      __clearKeylessDaySaltMemoForTests();
    }
    /** 両方の回で同じ salt を使うよう、先に入れる。前日より古い日の salt も 1 行（DELETE が効くこと）。 */
    async function seedSalts() {
      for (const [i, w] of weeks.entries()) await client.unsafe(`INSERT INTO keyless_week_salts (week_start, salt) VALUES ($1::date, $2)`, [w, `${i}`.repeat(64)]);
      for (const [i, d] of days.entries()) await client.unsafe(`INSERT INTO keyless_decision_day_salts (day, salt) VALUES ($1::date, $2)`, [d, `${i + 5}`.repeat(64)]);
      await client.unsafe(`INSERT INTO keyless_decision_day_salts (day, salt) VALUES ('2026-12-01'::date, $1)`, ["e".repeat(64)]);
      // 前の週から運ばれた bit（1 人目は returning になる）。
      const bits = bloomBits(Buffer.from(callerHashHex("0".repeat(64), CALLERS[0]![0], CALLERS[0]![1]), "hex"));
      for (const b of bits) await client.unsafe(`INSERT INTO keyless_carry_bits (week_start, bit) VALUES ($1::date, $2::int) ON CONFLICT DO NOTHING`, [weeks[0]!, b]);
    }
    async function snapshot() {
      const out: Record<string, unknown[]> = {};
      for (const t of TABLES) out[t] = [...(await client.unsafe(`SELECT * FROM ${t} ORDER BY 1, 2${t === "keyless_caller_days" ? ", 3" : ""}`))];
      return out;
    }
    async function runAll(visit: (ip: string, ua: string, now: Date) => Promise<void>, decision: (ip: string, now: Date) => Promise<void>) {
      for (const now of T) for (const [ip, ua] of CALLERS) {
        await visit(ip, ua, now);
        await decision(ip, now);
      }
    }

    try {
      // ---- 1. 表の中身（前 = 試験の中の前の実装、後 = 今の実装） ----
      await reset();
      await seedSalts();
      await runAll((ip, ua, now) => oldRecordVisit(db, ip, ua, now), (ip, now) => oldRecordDecision(db, ip, now));
      const before = await snapshot();
      await reset();
      await seedSalts();
      await runAll(recordKeylessCallerVisit, recordKeylessDecisionCaller);
      const after = await snapshot();
      assert.deepEqual(after, before);
      assert.ok(before.keyless_caller_days!.length >= 4, "週をまたいだ呼び手の行がある（比較が空振りしていない）");
      assert.ok((before.keyless_caller_days as Array<{ is_returning: boolean }>).some((r) => r.is_returning), "returning の行がある");
      assert.ok(!(before.keyless_decision_day_salts as Array<{ day: string }>).some((r) => String(r.day).startsWith("2026-12-01")), "古い日の salt は消えている");

      // salt が無い表から始めても、覚えるのは DB の値（caller_hash が表の salt から作った値と一致する）。
      await reset();
      await recordKeylessCallerVisit(CALLERS[0]![0], CALLERS[0]![1], T[0]!);
      await recordKeylessCallerVisit(CALLERS[0]![0], CALLERS[0]![1], T[1]!);
      await recordKeylessDecisionCaller(CALLERS[0]![0], T[0]!);
      await recordKeylessDecisionCaller(CALLERS[0]![0], T[1]!);
      const ws = (await client.unsafe(`SELECT salt FROM keyless_week_salts WHERE week_start = $1::date`, [weeks[0]!]))[0]!.salt as string;
      const ds = (await client.unsafe(`SELECT salt FROM keyless_decision_day_salts WHERE day = $1::date`, [days[0]!]))[0]!.salt as string;
      const cd = await client.unsafe(`SELECT caller_hash, calls FROM keyless_caller_days`);
      assert.deepEqual([...cd].map((r) => [r.caller_hash, r.calls]), [[callerHashHex(ws, CALLERS[0]![0], CALLERS[0]![1]), 2]]);
      const dd = await client.unsafe(`SELECT caller_hash, calls FROM keyless_decision_caller_days`);
      assert.deepEqual([...dd].map((r) => [r.caller_hash, r.calls]), [[keylessDecisionCallerHash(ds, CALLERS[0]![0]), 2]]);

      // ---- 2. 文の数 ----
      await reset();
      await seedSalts();
      const rec = recordingDb(postgresRunner(client));
      __setDbForTests(rec.db);
      const counts: number[] = [];
      for (let i = 0; i < 3; i++) {
        const from = rec.log.length;
        await recordKeylessCallerVisit(CALLERS[0]![0], CALLERS[0]![1], T[i]!);
        await recordKeylessDecisionCaller(CALLERS[0]![0], T[i]!);
        counts.push(rec.log.length - from);
      }
      __setDbForTests(null);
      // 1 回目: 週の salt 2 本＋carry の確認＋bit 1 本＋caller_day＋（DELETE＋日の salt）＋decision の caller_day = 8（前は 11）。
      // 2 回目以降: carry の確認＋bit 1 本＋caller_day＋decision の caller_day = 4（前は 11）。
      assert.deepEqual(counts, [8, 4, 4]);
      const second = rec.log.slice(-4).map((q) => q.sql.replace(/\s+/g, " ").trim().slice(0, 40));
      assert.match(second[0]!, /^SELECT bit FROM keyless_carry_bits/);
      assert.match(second[1]!, /^INSERT INTO keyless_carry_bits/);
      assert.match(second[2]!, /^INSERT INTO keyless_caller_days/);
      assert.match(second[3]!, /^INSERT INTO keyless_decision_caller_days/);
    } finally {
      __setDbForTests(null);
      await client.unsafe(`TRUNCATE ${TABLES.join(", ")}`);
      __clearKeylessWeekSaltMemoForTests();
      __clearKeylessDaySaltMemoForTests();
      await client.end();
    }
  });
}
