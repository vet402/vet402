import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LEGACY_VERDICT_WARN_PAYMENT_GUARDS_SENTENCE } from "@/lib/decision/warn-payment-guards";
import { PROMPT_EXPLAIN } from "@/lib/docs/mcp-first-prompts";
import { STALE_PURCHASE_DAYS, THIN_PURCHASE_DAYS } from "@/lib/verdict/purchase-evidence";
import { L1_FRESH_DAYS } from "@/lib/decision/rules";

const read = (rel: string) => readFileSync(join(import.meta.dirname, "..", rel), "utf8");

test("current surfaces use the new WARN guards sentence, not the legacy one", () => {
  const withNewSentence = [
    "src/components/docs/ApiDocsRest.tsx",
    "public/llms-full-prose.txt",
    "src/lib/decision/rules-text.ts",
  ];
  const needle = "vet402BeforePay stops at a WARN only when you set refuseWarn";
  const legacy = LEGACY_VERDICT_WARN_PAYMENT_GUARDS_SENTENCE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const p of withNewSentence) {
    const src = read(p);
    if (p === "src/lib/decision/rules-text.ts" || p === "src/components/docs/ApiDocsRest.tsx") {
      assert.ok(src.includes("VERDICT_WARN_PAYMENT_GUARDS_SENTENCE"), p);
    } else {
      assert.ok(src.includes(needle), p);
    }
    assert.doesNotMatch(src, new RegExp(legacy));
  }
  assert.match(read("packages/middleware/README.md"), /blocks `WARN`/);
});

test("PROMPT_EXPLAIN does not pin a verdict word", () => {
  assert.doesNotMatch(PROMPT_EXPLAIN, /\bALLOW\b/);
});

test("stale evidence uses L1_FRESH_DAYS; thin stays at 14 days", () => {
  assert.equal(STALE_PURCHASE_DAYS, L1_FRESH_DAYS);
  assert.equal(THIN_PURCHASE_DAYS, 14);
});