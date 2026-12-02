// q06: shorten /signup → key → first keyed API call. WO-2 daily copy must stay consistent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SIGNUP_FIRST_CALL_PAYEE,
  docsKeyedScoreLookupCurl,
  signupFirstScoreLookupCurl,
} from "@/lib/docs/signup-first-call";
import { KEYLESS_DAILY_FREE_LIMIT } from "@/lib/keyless-daily/config";
import { signupKeylessDailySuccessFragment } from "@/lib/api/keyless-limits";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function assertPublicEnglish(text: string, label: string) {
  assert.doesNotMatch(text, /\b(we|our|us)\b/i, label);
  assert.doesNotMatch(text, /—/, label);
  assert.doesNotMatch(text, /;/, label);
}

test("signupFirstScoreLookupCurl embeds the issued key and hits payee score", () => {
  const key = "vouch_test_key_abc";
  const curl = signupFirstScoreLookupCurl(key, "https://vet402.com/api/v1");
  assert.match(curl, /Authorization: Bearer vouch_test_key_abc/);
  assert.match(curl, new RegExp(`/payees/${SIGNUP_FIRST_CALL_PAYEE}/score`));
  assert.doesNotMatch(curl, /\/decision\?role=payer/);
});

test("post-signup success is one copy step then run (no dashboard or docs detour)", () => {
  const client = read("src/app/signup/SignupPageClient.tsx");
  assert.match(client, /signupFirstScoreLookupCurl/);
  assert.doesNotMatch(client, /\/resources\/baad6a17/);
  assert.match(client, /Run your first score lookup/);
  const successStart = client.indexOf("if (apiKey)");
  const success = client.slice(successStart, client.indexOf("  return (\n    <main", successStart + 1));
  assert.equal(
    (success.match(/<Link href/g) ?? []).length,
    2,
    "success view links only to API reference and dashboard",
  );
  assert.match(success, /href="\/docs\/api"/);
  assert.doesNotMatch(success, /href="\/dashboard\/billing"/);
  assert.doesNotMatch(success, /href="\/dashboard\/keys"/);
  assert.doesNotMatch(success, /href=`\/payee\//);
});

test("post-signup copy still wires WO-2 success fragment and monthly score quota", () => {
  const client = read("src/app/signup/SignupPageClient.tsx");
  assert.match(client, /keylessDailySuccessFragment/);
  assert.match(client, /FREE_MONTHLY_SCORE_LOOKUPS/);
  assert.match(client, /monthly quota/);
  assert.match(client, /Seller checks need no key/);
});

test("WO-2 success fragment matches signupKeylessDailySuccessFragment when flag is on", () => {
  const saved = process.env.KEYLESS_DAILY_X402;
  process.env.KEYLESS_DAILY_X402 = "1";
  try {
    const frag = signupKeylessDailySuccessFragment();
    assert.ok(frag?.includes(String(KEYLESS_DAILY_FREE_LIMIT)));
    assertPublicEnglish(frag ?? "", "signupKeylessDailySuccessFragment");
    const client = read("src/app/signup/SignupPageClient.tsx");
    assert.match(client, /keylessDailySuccessFragment \? `\./);
  } finally {
    if (saved === undefined) delete process.env.KEYLESS_DAILY_X402;
    else process.env.KEYLESS_DAILY_X402 = saved;
  }
});

test("docs quickstart lists keyed score lookup with a signup link before resolve", () => {
  const docs = read("src/app/docs/api/page.tsx");
  const qs = docs.indexOf('id="quickstart"');
  assert.ok(qs >= 0);
  const keyed = docs.indexOf("docsKeyedScoreLookupCurl", qs);
  const resolve = docs.indexOf("ApiDocsRest", qs);
  assert.ok(keyed > qs && keyed < resolve, "keyed score block stays in page quickstart before resolve/decision section");
  assert.match(docs, /href="\/signup"/);
  const curl = docsKeyedScoreLookupCurl("https://vet402.com");
  assert.match(curl, /\$VET402_API_KEY/);
  assert.match(curl, /\/payees\/.*\/score/);
  const introEnd = docs.indexOf("1. Check an x402 seller", qs);
  const intro = docs.slice(qs, introEnd);
  assert.doesNotMatch(intro, /Both.*need no account, no key/i, "quickstart lead must not lump keyed step 2 with keyless");
  assert.match(intro, /Step 2 needs a free API key/);
});

test("funnel step budget: form needs email, terms, submit, then one curl copy", () => {
  const client = read("src/app/signup/SignupPageClient.tsx");
  const form = client.slice(client.indexOf("<form"), client.indexOf("</form>") + "</form>".length);
  assert.match(form, /name="email"/);
  assert.match(form, /name="acceptedTerms"/);
  assert.equal((form.match(/type="submit"/g) ?? []).length, 1);
  assert.match(client, /signupFirstScoreLookupCurl\(apiKey, base\)/);
  assert.equal((client.match(/<h2 className="sec-head">/g) ?? []).length, 1, "success view exposes one numbered action");
});