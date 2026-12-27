// EVAL_FIX_SPEC P0-5: three L1 delivered-share denominators on /, /observatory/state, state API, llms.txt.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { deliveredRates } from "@/lib/observatory/delivered-rates";
import { formatPct1 } from "@/lib/util/pct";
import {
  L1_DELIVERED_RATE_ROWS,
  LLMS_KEY_FIGURES_L1_RATES,
} from "@/lib/observatory/l1-delivered-rates-copy";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

test("l1-delivered-rates-copy has three rows in API field order", () => {
  assert.equal(L1_DELIVERED_RATE_ROWS.length, 3);
  assert.deepEqual(
    L1_DELIVERED_RATE_ROWS.map((r) => r.pctField),
    ["deliveredOfAttemptsPct", "deliveredOfNotHeldPct", "deliveredOfFinalOutcomePct"],
  );
});

test("public pages render the shared table component and deliveredRates", () => {
  const state = read("src/app/observatory/state/page.tsx");
  assert.match(state, /L1DeliveredRatesTable/);
  assert.match(state, /deliveredRates\(/);
  const home = read("src/app/page.tsx");
  assert.doesNotMatch(home, /L1DeliveredRatesTable/);
  assert.match(home, /l1PartitionSumsToSettled/);
});

test("the table component imports row copy only from l1-delivered-rates-copy", () => {
  const table = read("src/components/observatory/L1DeliveredRatesTable.tsx");
  assert.match(table, /from "@\/lib\/observatory\/l1-delivered-rates-copy"/);
  assert.doesNotMatch(table, /deliveredOfAttemptsPct.*Delivered of attempts/);
});

test("llms.txt Key figures carries the same l1Rates bullet as the shared constant", () => {
  const llms = read("public/llms.txt");
  assert.ok(llms.includes(LLMS_KEY_FIGURES_L1_RATES), "llms.txt must include LLMS_KEY_FIGURES_L1_RATES verbatim");
  assert.ok(llms.includes("deliveredOfFinalOutcomePct"));
  assert.ok(llms.includes("l1.awaitingReread"));
});

test("table percentages match l1Rates from deliveredRates (same function as state API)", () => {
  const l1 = { attempts: 24_088, delivered: 15_356, inconclusive: 6_420, awaitingReread: 2, settledResultUnseen: 0 };
  const rates = deliveredRates(l1);
  for (const row of L1_DELIVERED_RATE_ROWS) {
    const denom = rates.denominators[row.denominatorField];
    const pct = rates[row.pctField];
    assert.ok(denom > 0);
    assert.notEqual(pct, null);
    assert.equal(pct, Math.round((l1.delivered / denom) * 1000) / 10);
    // The HTML cell (formatPct1 over the same numerator/denominator) shows the API value.
    assert.equal(formatPct1(l1.delivered, denom), `${(pct as number).toFixed(1)}%`);
  }
});

test("X draft points at state JSON fields and is marked draft-only", () => {
  const draft = read("docs/drafts/x-l1-delivery-rates-post.md");
  assert.match(draft, /do not post/i);
  assert.ok(draft.includes("l1Rates.deliveredOfAttemptsPct"));
  assert.ok(draft.includes("l1Rates.denominators"));
});