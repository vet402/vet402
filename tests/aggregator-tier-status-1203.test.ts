// 2026-12-03: the page said "Active" as soon as the settings were set, while no scheduler read them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

test("aggregator tier page does not say Active while the L1 runner does not read the tier settings", () => {
  const runner = read("src/lib/observatory/l1-runner.ts") + read("src/app/api/cron/l1-purchase/route.ts");
  if (/agg-tier-config|tier-agg/.test(runner)) return;
  const page = read("src/app/commitments/aggregator-tier/page.tsx");
  assert.doesNotMatch(page, /"Active with/);
  assert.match(page, /not running yet, so this tier adds no purchases and no spend today/);
});
