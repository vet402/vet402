// 2026-12-03: the page must not say Active unless L1_AGG_SCHEDULER is on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

test("aggregator tier page says Active only when tierAggSchedulerEnabled is true", () => {
  const page = read("src/app/commitments/aggregator-tier/page.tsx");
  assert.match(page, /tierAggSchedulerEnabled/);
  assert.match(page, /schedulerOn/);
  assert.match(
    page,
    /schedulerOn\s*\?\s*"Active with the settings below\."/,
    "Active must be gated on the scheduler flag",
  );
  assert.match(
    page,
    /not running yet, so this tier adds no purchases and no spend today/,
    "when the scheduler flag is off, the page must say the tier is not running",
  );
  const statusBlock = page.slice(page.indexOf("<h2"), page.indexOf("TableScroll"));
  assert.doesNotMatch(statusBlock, /off\s*\?\s*[^?]*"Active with/, "settings-off path must not show Active");
});