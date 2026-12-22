// ============================================================
// 2026-12-22 費用の第2段 P4 の点検の指摘への試験（DB なし・偽の DB）。
//
// readErc8004Match が前の数え方（ERC8004_MATCH_SQL_LEGACY_COUNT）で読み直すのは、owner_agents_count の表が無い時
// （42P01・42703）だけ。接続の失敗など、ほかの失敗では読み直さず query_failed を返す。
// ============================================================
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { __setDbForTests } from "@/lib/db/client";
import { ERC8004_MATCH_SQL, ERC8004_MATCH_SQL_LEGACY_COUNT, readErc8004Match } from "@/lib/observatory/erc8004-match";
import { recordingDb } from "./helpers/recording-db";

afterEach(() => __setDbForTests(null));

function dbFailingMatchWith(code: string) {
  return recordingDb(async (sqlText, _params, method) => {
    if (sqlText === ERC8004_MATCH_SQL) throw Object.assign(new Error(`fake ${code}`), { code });
    if (/indexer_checkpoints/.test(sqlText) && method === "all") return { rows: [["123"]] };
    return { rows: [] };
  });
}

const legacyReads = (log: { sql: string }[]) => log.filter((q) => q.sql === ERC8004_MATCH_SQL_LEGACY_COUNT).length;

for (const code of ["08006", "57P01", "53300", "XX000"]) {
  test(`P4: 表が無い以外の失敗（${code}）では前の数え方で読み直さず query_failed`, async () => {
    const { db, log } = dbFailingMatchWith(code);
    __setDbForTests(db);
    const s = await readErc8004Match();
    assert.equal(s.status, "unavailable");
    assert.equal((s as { reason?: string }).reason, "query_failed");
    assert.equal(legacyReads(log), 0);
  });
}

for (const code of ["42P01", "42703"]) {
  test(`P4: 表が無い時（${code}）だけ前の数え方で読み直す`, async () => {
    const { db, log } = dbFailingMatchWith(code);
    __setDbForTests(db);
    await readErc8004Match();
    assert.equal(legacyReads(log), 1);
  });
}
