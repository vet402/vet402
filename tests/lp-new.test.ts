import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BILLING_PLANS } from "@/lib/billing/plans";
import { sellerChangeAlertsLimitFor } from "@/lib/billing/plans";
import { HOME_CONNECT_BUTTON, HOME_COPY_PROMPT_BUTTON, HOME_H1, HOME_LEDE } from "@/lib/og/home-copy";
import { HOME_PROTECT_LABEL, HOME_PROTECT_LIMITS } from "@/lib/home/lp-fold-copy";

const page = readFileSync("src/app/page.tsx", "utf8");
const css = readFileSync("src/app/home-lp.module.css", "utf8");

const FORBIDDEN = /\b(DEMO|mock|Mock Review|sample-|example seller|17,731)\b/i;

test("hero uses approved H1 and lede", () => {
  assert.match(page, /HOME_H1_LINES/);
  assert.equal(HOME_H1, "All-in-one API buying for AI agents");
  assert.equal(HOME_LEDE, "Pass a task and a budget: find and check APIs, buy from your wallet, then verify the payment.");
  assert.equal(HOME_CONNECT_BUTTON, "Connect your agent");
  assert.equal(HOME_COPY_PROMPT_BUTTON, "Copy agent prompt");
  assert.match(page, /HOME_LEDE/);
  assert.match(page, /vet402 buys first\./);
  assert.match(page, /Your agent buys next\./);
});

test("Protect stays in a closed details block and does not invite or make an unconditional custody claim", () => {
  const start = page.indexOf("<summary>vet402 Protect</summary>");
  assert.ok(start > 0);
  const open = page.lastIndexOf("<details", start);
  assert.ok(open >= 0 && open < start);
  const end = page.indexOf("</details>", start);
  const block = page.slice(open, end);
  assert.doesNotMatch(block, /\sopen(?:\s|=|>)/);
  const copy = readFileSync("src/lib/home/lp-fold-copy.ts", "utf8");
  assert.match(copy, /export const HOME_PROTECT_LABEL/);
  assert.doesNotMatch(copy, /How Protect works|request access|join the beta|now open to/i);
  assert.doesNotMatch(copy, /we do not hold funds|we never hold funds|資金を預からない/i);
  const literals = [...copy.matchAll(/"([^"\\]|\\.)*"/g)].map((m) => m[0]);
  const bad = literals.filter((s) => /\b(we|our|us)\b|—|–|;/.test(s));
  assert.deepEqual(bad, []);
  assert.match(page, /HOME_PROTECT_LIMITS/);
});

test("pricing tiers read limits from BILLING_PLANS and seller host watches", () => {
  assert.match(page, /BILLING_PLANS\.free\.monthlyLimit\.toLocaleString/);
  assert.match(page, /sellerChangeAlertsLimitFor\(id\)/);
  assert.match(page, /keyed calls a month/);
  assert.equal(BILLING_PLANS.free.monthlyLimit, 3000);
  assert.equal(sellerChangeAlertsLimitFor("free"), 3);
  assert.equal(BILLING_PLANS.free.monthlyUsd, 0);
  assert.equal(BILLING_PLANS.pro.monthlyUsd, 49);
  assert.equal(BILLING_PLANS.scale.monthlyUsd, 199);
  assert.match(page, /BILLING_PLANS\[id\]\.monthlyUsd/);
  assert.match(page, /BILLING_PLANS\.pro\.monthlyUsd/);
  assert.doesNotMatch(page, /price:\s*"\$?(?:49|199)"/);
});

test("forbidden demo strings are absent from page source", () => {
  assert.doesNotMatch(page, FORBIDDEN);
});

test("verdict colours are named lp tokens from globals", () => {
  const globals = readFileSync("src/app/globals.css", "utf8");
  assert.match(globals, /--lp-allow-bg/);
  assert.match(globals, /--lp-block/);
  assert.match(css, /\.tAllow/);
});