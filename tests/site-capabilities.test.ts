import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CAPABILITY_PHASES,
  SITE_CAPABILITIES,
  capabilitiesForPhase,
} from "@/lib/site/capabilities";

const BANNED = /\b(spend ledger|find_and_pay|Protect)\b/i;

test("each phase has 4 to 6 live capabilities", () => {
  for (const phase of CAPABILITY_PHASES) {
    const n = capabilitiesForPhase(phase.id).length;
    assert.ok(n >= 4 && n <= 6, `${phase.id}: ${n}`);
  }
});

test("capability copy avoids banned words and internal links resolve", () => {
  for (const row of SITE_CAPABILITIES) {
    const text = `${row.name} ${row.sentence}`;
    assert.equal(BANNED.test(text), false, row.name);
    assert.match(text, /^(?!.*\b(we|our|us)\b).*$/i);
    assert.doesNotMatch(text, /—|;/);
    assert.doesNotMatch(text, /, not /i);
    if (!row.href.startsWith("/")) continue;
    const pathOnly = row.href.split("?")[0]!.split("#")[0]!;
    if (pathOnly.startsWith("/api/")) continue;
    const page = `src/app${pathOnly}/page.tsx`;
    assert.ok(existsSync(page), row.href);
  }
});

test("home renders capabilities from the shared array", () => {
  const page = readFileSync("src/app/page.tsx", "utf8");
  assert.match(page, /HomeCapabilities/);
  assert.match(page, /HomeUpdatesTeaser/);
  const css = readFileSync("src/app/home.module.css", "utf8");
  assert.match(css, /\.capGrid/);
  assert.match(css, /@container receipt/);
});