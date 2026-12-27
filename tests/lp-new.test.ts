import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BILLING_PLANS } from "@/lib/billing/plans";
import { sellerChangeAlertsLimitFor } from "@/lib/billing/plans";
import { HOME_H1, HOME_LEDE } from "@/lib/og/home-copy";
import { HOME_PROTECT_LABEL, HOME_PROTECT_LIMITS } from "@/lib/home/lp-fold-copy";
import { l1PartitionSumsToSettled } from "@/lib/home/evidence-partition";

const page = readFileSync("src/app/page.tsx", "utf8");
const css = readFileSync("src/app/home.module.css", "utf8");

const FORBIDDEN = /\b(DEMO|mock|Mock Review|sample-|example seller|17,731)\b/i;

test("hero uses approved H1 and lede", () => {
  assert.match(page, /HOME_H1_LINES/);
  assert.match(page, /HOME_LEDE/);
  assert.equal(HOME_H1, "All-in-one API buying for AI agents");
  assert.ok(HOME_LEDE.length > 20);
});

test("Protect stays inside a closed details block with the testing label", () => {
  const protect = page.slice(page.indexOf("vet402 Protect"));
  assert.match(protect, /details/);
  assert.match(page, /HOME_PROTECT_LABEL/);
  assert.doesNotMatch(page, /How Protect works/);
  assert.match(page, /HOME_PROTECT_LIMITS/);
});

test("pricing tiers read limits from BILLING_PLANS and seller host watches", () => {
  assert.match(page, /BILLING_PLANS\.free\.monthlyLimit\.toLocaleString/);
  assert.match(page, /sellerChangeAlertsLimitFor\("free"\)/);
  assert.match(page, /keyed calls a month/);
  assert.equal(BILLING_PLANS.free.monthlyLimit, 3000);
  assert.equal(sellerChangeAlertsLimitFor("free"), 3);
});

test("partition helper matches state API identity when DB is present", async () => {
  const { GET } = await import("@/app/api/v1/observatory/state/route");
  const { NextRequest } = await import("next/server");
  const res = await GET(new NextRequest("http://localhost/api/v1/observatory/state"));
  if (res.status !== 200) return;
  const body = await res.json();
  assert.equal(l1PartitionSumsToSettled(body.l1), true);
});

test("forbidden demo strings are absent from page source", () => {
  assert.doesNotMatch(page, FORBIDDEN);
});

test("verdict colours are named tokens and scoped to paste marks", () => {
  assert.match(css, /--lp-verdict-allow-bg/);
  assert.match(css, /--lp-verdict-block-ink/);
  assert.match(css, /\.pasteVerdictMarkAllow/);
});