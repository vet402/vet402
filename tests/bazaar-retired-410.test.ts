import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE } from "@/lib/observatory/bazaar-retired-410";

test("catalog-sync cron は bazaarRetired410 を返す", () => {
  const src = readFileSync(join(process.cwd(), "src/app/api/cron/catalog-sync/route.ts"), "utf8");
  assert.match(src, /bazaarRetired410: result\.retired410/);
});

test("catalog-cursor は見張りのあとに bazaar retired 410 を呼ぶ", () => {
  const src = readFileSync(join(process.cwd(), "src/lib/observatory/catalog-cursor.ts"), "utf8");
  const watchdog = src.indexOf("checkCatalogPassFreshness({ now: clock() })");
  const retired = src.indexOf("delistBazaarRetired410Listings({ now: clock() })");
  assert.ok(watchdog > 0 && retired > watchdog);
});

test("L1 は購入前に必ず live 402 を fetch する（seller_well_known の manifest 迂回が無い）", () => {
  const l1 = readFileSync(join(process.cwd(), "src/lib/observatory/l1-runner.ts"), "utf8");
  assert.match(l1, /first = await fetchImpl\(unpaidUrl/);
  assert.match(l1, /if \(first\.status !== 402\)/);
  assert.equal(l1.includes("seller_well_known") && l1.includes("skip") && l1.includes("fetchImpl"), false);
  const wellKnown = readFileSync(join(process.cwd(), "src/lib/observatory/seller-well-known.ts"), "utf8");
  assert.match(wellKnown, /entry\.inline/);
  assert.match(wellKnown, /probe402\(fetchImpl, entry\.url\)/);
});

test("方法論の英文は llms.txt Freshness と同じ句を含む", () => {
  const llms = readFileSync(join(process.cwd(), "public/llms.txt"), "utf8");
  assert.ok(llms.includes(BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE));
  const page = readFileSync(join(process.cwd(), "src/app/observatory/methodology/page.tsx"), "utf8");
  assert.ok(page.includes("BAZAAR_RETIRED_410_METHODOLOGY_SENTENCE"));
});