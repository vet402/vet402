// 2026-12-25: /signup leads with what a server caller gets from a key, and keeps the no-key facts below the form.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { signupKeylessDailyPreface } from "@/lib/api/keyless-limits";
import { CHECK_BATCH_MAX_ITEMS } from "@/lib/api/check-batch-handler";
import { KEYLESS_DAILY_FREE_LIMIT } from "@/lib/keyless-daily/config";

const page = readFileSync("src/app/signup/SignupPageClient.tsx", "utf8");

test("the batch size on the page is the size the route accepts", () => {
  assert.ok(page.includes(`checks up to ${CHECK_BATCH_MAX_ITEMS} URLs in one request`));
});

test("the daily limit in the lead is the configured one, and is left out when the limit is off", () => {
  const before = process.env.KEYLESS_DAILY_X402;
  try {
    delete process.env.KEYLESS_DAILY_X402;
    assert.equal(signupKeylessDailyPreface(), null);
    process.env.KEYLESS_DAILY_X402 = "true";
    assert.ok(signupKeylessDailyPreface()?.includes(` ${KEYLESS_DAILY_FREE_LIMIT} `));
  } finally {
    if (before === undefined) delete process.env.KEYLESS_DAILY_X402;
    else process.env.KEYLESS_DAILY_X402 = before;
  }
});

test("the no-key facts stay on the page, after the form", () => {
  assert.ok(page.indexOf("Seller checks need no key.") > page.indexOf("</form>"));
  assert.ok(page.indexOf("keylessDailyPreface ?") < page.indexOf("<form"));
});
