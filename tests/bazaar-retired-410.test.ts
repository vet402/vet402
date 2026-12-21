import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE } from "@/lib/observatory/bazaar-retired-410";

test("catalog-sync cron は bazaarRetired410 を返す", () => {
  const src = readFileSync(join(process.cwd(), "src/app/api/cron/catalog-sync/route.ts"), "utf8");
  assert.match(src, /bazaarRetired410: result\.retired410/);
});

test("方法論の英文は llms.txt Freshness と同じ句を含む", () => {
  const llms = readFileSync(join(process.cwd(), "public/llms.txt"), "utf8");
  assert.ok(llms.includes(BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE));
  const page = readFileSync(join(process.cwd(), "src/app/observatory/methodology/page.tsx"), "utf8");
  assert.ok(page.includes("BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE"));
});