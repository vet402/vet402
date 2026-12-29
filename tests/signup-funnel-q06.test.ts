// q06: shorten /signup → key → first keyed API call. WO-2 daily copy must stay consistent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SIGNUP_FIRST_CALL_SAMPLE_URL,
  docsKeyedDecisionCurl,
  keyedFirstCallDecisionCurl,
} from "@/lib/docs/signup-first-call";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL } from "@/lib/keyless-daily/config";
import { signupKeylessDailySuccessFragment } from "@/lib/api/keyless-limits";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function assertPublicEnglish(text: string, label: string) {
  assert.doesNotMatch(text, /\b(we|our|us)\b/i, label);
  assert.doesNotMatch(text, /—/, label);
  assert.doesNotMatch(text, /;/, label);
}

test("keyedFirstCallDecisionCurl embeds the issued key and hits decision?url=", () => {
  const key = "vouch_test_key_abc";
  const curl = keyedFirstCallDecisionCurl(key, "https://vet402.com");
  assert.match(curl, /Authorization: Bearer vouch_test_key_abc/);
  assert.match(curl, /\/api\/v1\/decision\?url=/);
  assert.ok(curl.includes(encodeURIComponent(SIGNUP_FIRST_CALL_SAMPLE_URL)));
  assert.doesNotMatch(curl, /\/payees\/.*\/score/);
  assert.doesNotMatch(curl, /\/resources\//);
});

test("post-signup success wires FirstCallSnippets and billing and keys links", () => {
  const client = read("src/app/signup/SignupPageClient.tsx");
  assert.match(client, /FirstCallSnippets apiKey=\{apiKey\}/);
  assert.match(client, /Make a first keyed call/);
  const successStart = client.indexOf("if (apiKey)");
  const success = client.slice(successStart, client.indexOf("  return (\n    <main", successStart + 1));
  assert.match(success, /href="\/docs\/api"/);
  assert.match(success, /href="\/dashboard\/billing"/);
  assert.match(success, /href="\/dashboard\/keys"/);
  assert.match(success, /\/payee\/\$\{SAMPLE_WALLET\}/);
  assert.match(success, /the secret is not recoverable later/);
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
    assert.ok(frag?.includes(KEYLESS_DAILY_CHECK_LIMIT_LABEL));
    assertPublicEnglish(frag ?? "", "signupKeylessDailySuccessFragment");
    const client = read("src/app/signup/SignupPageClient.tsx");
    assert.match(client, /keylessDailySuccessFragment \? `\./);
  } finally {
    if (saved === undefined) delete process.env.KEYLESS_DAILY_X402;
    else process.env.KEYLESS_DAILY_X402 = saved;
  }
});

test("docs quickstart lists a keyed decision with a signup link before resolve", () => {
  const docs = read("src/app/docs/api/page.tsx");
  const qs = docs.indexOf('id="quickstart"');
  assert.ok(qs >= 0);
  const keyed = docs.indexOf("docsKeyedDecisionCurl", qs);
  const resolve = docs.indexOf("ApiDocsRest", qs);
  assert.ok(keyed > qs && keyed < resolve, "keyed decision block stays in page quickstart before resolve/decision section");
  assert.match(docs, /href="\/signup"/);
  const curl = docsKeyedDecisionCurl("https://vet402.com");
  assert.match(curl, /\$VET402_API_KEY/);
  assert.match(curl, /\/api\/v1\/decision\?url=/);
  assert.doesNotMatch(curl, /\/payees\/.*\/score/);
  const introEnd = docs.indexOf("1. Check an x402 seller", qs);
  const intro = docs.slice(qs, introEnd);
  assert.doesNotMatch(intro, /Both.*need no account, no key/i, "quickstart lead must not lump keyed step 2 with keyless");
  assert.match(intro, /Step 2 needs a free API key/);
});

test("funnel step budget: form needs email, terms, submit, then first-call snippets", () => {
  const client = read("src/app/signup/SignupPageClient.tsx");
  const form = client.slice(client.indexOf("<form"), client.indexOf("</form>") + "</form>".length);
  assert.match(form, /name="email"/);
  assert.match(form, /name="acceptedTerms"/);
  assert.equal((form.match(/type="submit"/g) ?? []).length, 1);
  assert.match(client, /FirstCallSnippets/);
  assert.equal((client.match(/<h2 className="sec-head">/g) ?? []).length, 1, "success view exposes one numbered action");
});