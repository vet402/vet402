import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runProtectTermsFetch } from "@/lib/protect-terms/fetch";
import { loadProtectTermsSnapshot } from "@/lib/protect-terms/store";

test("FETCH off: snapshot load is null and cron fetch skips without calling URL", async () => {
  delete process.env.PROTECT_TERMS_FETCH_ENABLED;
  delete process.env.PROTECT_SELLER_TERMS_URL;
  let hit = 0;
  const result = await runProtectTermsFetch({
    fetchImpl: async () => {
      hit++;
      return new Response("{}");
    },
  });
  assert.equal("skipped" in result && result.skipped, true);
  assert.equal(hit, 0);
  assert.equal(await loadProtectTermsSnapshot(), null);
});

test("cron protect-terms: alerted failure returns HTTP 503", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/cron/protect-terms/route.ts"), "utf8");
  assert.match(route, /fail\.alerted \|\| fail\.status === 503 \? 503 : 500/);
});

test("reprobe SQL: class 4 requires valid_until in the future", () => {
  const sql = readFileSync(join(process.cwd(), "src/lib/observatory/reprobe-priority.ts"), "utf8");
  const block = sql.slice(sql.indexOf("function protectTermsPrioritySql"), sql.indexOf("export function reprobePrioritySql"));
  assert.match(block, /pts\.valid_until >= floor\(extract\(epoch FROM now\(\)\)\)/);
  assert.match(block, /pts\.accepting_new = true/);
  assert.match(block, /jsonb_typeof\(pts\.items\) = 'array'/);
});