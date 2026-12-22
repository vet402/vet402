import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import {
  BAZAAR_RETIRED_410_DELIST_DRY_RUN_ENV,
  BAZAAR_RETIRED_410_DELIST_ENV,
  BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE,
  bazaarRetired410L0EvidenceSql,
  delistBazaarRetired410Listings,
} from "@/lib/observatory/bazaar-retired-410";
import { delistRetired410WithoutFailingSync } from "@/lib/observatory/catalog-cursor";
import { __setDbForTests } from "@/lib/db/client";

const dialect = new PgDialect();

function withEnv<T>(pairs: Record<string, string | undefined>, fn: () => Promise<T> | T): Promise<T> {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(pairs)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });
}

test("catalog-sync cron は bazaarRetired410 を返す", () => {
  const src = readFileSync(join(process.cwd(), "src/app/api/cron/catalog-sync/route.ts"), "utf8");
  assert.match(src, /bazaarRetired410: result\.retired410/);
});

test("catalog-cursor は closeCatalogListings → checkCatalogPassFreshness → delist の順", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/catalog-cursor.ts"), "utf8");
  const close = src.indexOf("closeCatalogListings({ now: clock() })");
  const watchdog = src.indexOf("checkCatalogPassFreshness({ now: clock() })");
  const retired = src.indexOf("delistRetired410WithoutFailingSync(clock())");
  assert.ok(close > 0 && watchdog > close && retired > watchdog);
});

test("catalog-cursor は 410 処理を try/catch で囲む", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/catalog-cursor.ts"), "utf8");
  assert.match(src, /export async function delistRetired410WithoutFailingSync/);
  assert.match(src, /try \{\s*return await delistBazaarRetired410Listings/);
  assert.match(src, /catch \(error\) \{\s*logServerErrorSafe/);
});

test("L1 は購入前に必ず live 402 を fetch する", () => {
  const l1 = readFileSync(join(process.cwd(), "src/lib/observatory/l1-runner.ts"), "utf8");
  assert.match(l1, /first = await fetchImpl\(unpaidUrl/);
  assert.match(l1, /if \(first\.status !== 402\)/);
  assert.equal(
    /source\s*===?\s*["']seller_well_known["'][\s\S]{0,400}skip[\s\S]{0,200}fetchImpl/i.test(l1),
    false,
    "L1 must not branch to skip live 402 fetch for seller_well_known",
  );
});

test("方法論の英文は llms.txt Freshness と同じ句を含む", () => {
  const llms = readFileSync(join(process.cwd(), "public/llms.txt"), "utf8");
  assert.ok(llms.includes(BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE));
  const page = readFileSync(join(process.cwd(), "src/app/observatory/methodology/page.tsx"), "utf8");
  assert.ok(page.includes("BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE"));
  assert.equal(BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE.includes("once per UTC day"), false);
  assert.equal(BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE.includes("logs how many rows"), false);
  assert.equal(/\b(we|our|us)\b/i.test(BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE), false);
  assert.equal(BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE.includes("—"), false);
  assert.equal(BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE.includes(";"), false);
});

test("証拠 SQL は直近2時刻を取る前に非 410 を捨てない", () => {
  const text = dialect.sqlToQuery(bazaarRetired410L0EvidenceSql("e")).sql.replace(/\s+/g, " ");
  assert.match(text, /bool_and\(.*http_status = 410.*\)/i);
  assert.match(text, /ORDER BY probed_at DESC LIMIT 2/i);
  const limitAt = text.search(/ORDER BY probed_at DESC LIMIT 2/i);
  const discardAt = text.search(/WHERE\s+all_?410/i);
  assert.ok(limitAt > 0, "LIMIT 2 が無い");
  assert.equal(discardAt === -1 || discardAt > limitAt, true, "非 410 の時刻を LIMIT 2 より先に捨てている");
  assert.match(text, /count\(\*\)/);
});

test("旗 off かつ dry-run off なら DB を1回も読まない", async () => {
  let reads = 0;
  __setDbForTests({
    execute: async () => {
      reads += 1;
      throw new Error("retired 410 must not read the database when flag and dry-run are off");
    },
  });
  try {
    await withEnv(
      { [BAZAAR_RETIRED_410_DELIST_ENV]: undefined, [BAZAAR_RETIRED_410_DELIST_DRY_RUN_ENV]: undefined },
      async () => {
        const r = await delistBazaarRetired410Listings({ now: new Date("2031-08-10T12:00:00.000Z") });
        assert.equal(r.enabled, false);
        assert.equal(r.dryRun, false);
        assert.equal(r.candidates, 0);
        assert.equal(r.closedIds.length, 0);
        assert.equal(reads, 0);
      },
    );
  } finally {
    __setDbForTests(null);
  }
});

test("410 処理が落ちても同期用の戻りは投げない", async () => {
  await withEnv({ [BAZAAR_RETIRED_410_DELIST_ENV]: "on", [BAZAAR_RETIRED_410_DELIST_DRY_RUN_ENV]: undefined }, async () => {
    __setDbForTests(null);
    const prevUrl = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      const r = await delistRetired410WithoutFailingSync(new Date("2031-08-10T12:00:00.000Z"));
      assert.equal(r.closedIds.length, 0);
      assert.equal(r.skipReason, "retired_410_failed");
    } finally {
      if (prevUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevUrl;
    }
  });
});

test("閉鎖 SQL は UPDATE と delisted 出来事を1文にする", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/bazaar-retired-410.ts"), "utf8");
  assert.match(src, /WITH closed AS \(\s*UPDATE x402_endpoints/);
  assert.match(src, /INSERT INTO x402_delisting_events/);
  assert.match(src, /RETURNING e\.id/);
  const start = src.indexOf("WITH closed AS");
  const end = src.indexOf("RETURNING e.id");
  assert.ok(start > 0 && end > start);
  const updateSql = src.slice(start, end);
  assert.match(updateSql, /bazaarRetired410CandidateWhereSql\(input\.now, "e"\)/);
});

test("本番の閉鎖関数に試験用の壊し口が無い", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/bazaar-retired-410.ts"), "utf8");
  assert.equal(src.includes("breakBeforeDelistEvents"), false);
  assert.equal(src.includes("bazaar_retired_410_test_break"), false);
});

test("判定履歴の書き込みは1行ごとに失敗を残りの行から切り離す", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/bazaar-retired-410.ts"), "utf8");
  const loop = src.slice(src.indexOf("for (const endpointId of closedIds)"));
  assert.match(loop, /try \{/);
  assert.match(loop, /recordVerdictChangeOnCatalogStatus/);
  assert.match(loop, /catch \(error\)/);
  assert.match(loop, /logServerErrorSafe/);
  assert.match(loop, /endpointId/);
});

test("catalog-cursor の retired410 コメントは旗 off で DB を読まず flag_off と書く", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/catalog-cursor.ts"), "utf8");
  assert.match(src, /旗 off なら DB を読まず flag_off/);
  assert.equal(src.includes("旗 off なら件数だけ"), false);
});
