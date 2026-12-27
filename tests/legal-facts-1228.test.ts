// 2026-12-28: the legal pages describe what the code stores, sends and charges. Each test reads the page text and
// the code value it depends on, so a change on one side fails here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { callerHashHex } from "@/lib/api/keyless-callers";
import { APPROVAL_HEADER_TTL_MS, APPROVAL_TTL_MS } from "@/lib/approve/constants";
import { lookupCallerHash, lookupCallerMaterial } from "@/lib/decision/lookup-caller";
import { KEY_ISSUANCE_MAIL_SUBJECT, buildKeyIssuanceMail } from "@/lib/onboarding/key-issuance-mail";

const page = (name: string) =>
  readFileSync(`src/app/legal/${name}/page.tsx`, "utf8")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/\{" "\}/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, " ");
const privacy = page("privacy");
const terms = page("terms");
const notice = page("notice");

test("privacy: the caller digest formula is the one the code computes", () => {
  const salt = "ab".repeat(32);
  const want = createHash("sha256")
    .update(Buffer.concat([Buffer.from(salt, "hex"), Buffer.from("203.0.113.9\nagent/1")]))
    .digest("hex");
  assert.equal(callerHashHex(salt, "203.0.113.9", "agent/1"), want);
  assert.match(privacy, /sha256\(salt \+ IP address \+ line break \+ User-Agent\)/);
  assert.equal(privacy.match(/sha256\(salt \+ IP address \+ line break\)/g)?.length, 2);
});

test("privacy: distinct decision callers are key owners, with one hash across days", () => {
  assert.equal(lookupCallerMaterial({ apiKeyId: null, ip: "203.0.113.9" }), null);
  const m = lookupCallerMaterial({ apiKeyId: "k", ownerId: "o" });
  assert.ok(m);
  assert.equal(lookupCallerHash(m, "2026-12-27"), lookupCallerHash(m, "2026-12-28"));
  assert.match(privacy, /the same account has the same hash on different days\. Calls without an API key add no row\./);
});

test("privacy: approval links name the signed header and its time limits", () => {
  assert.equal(APPROVAL_TTL_MS, 15 * 60_000);
  assert.equal(APPROVAL_HEADER_TTL_MS, 10 * 60_000);
  assert.match(privacy, /expires after 15 minutes/);
  assert.match(privacy, /cannot be given out later than 10 minutes after the approval/);
  assert.match(privacy, /Payment approval rows have no scheduled deletion/);
});

test("privacy and terms: the API key email is listed, and it does not contain the key", () => {
  const mail = buildKeyIssuanceMail({});
  assert.match(mail.text, /YOUR_KEY/);
  assert.ok(privacy.includes(`"${KEY_ISSUANCE_MAIL_SUBJECT}", with a sample call and without the key`));
  assert.match(terms, /a message with a sample call when an API key is created or replaced/);
  for (const f of ["src/lib/dashboard/signup-core.ts", "src/lib/onboarding/key-issuance-mail.ts"]) {
    assert.match(readFileSync(f, "utf8"), /omitKeyPrefix: true/);
  }
});

test("privacy: rows kept after account deletion are named, and the deletion SQL does not touch them", () => {
  const sql = readFileSync("src/lib/db/account-deletion.ts", "utf8").replace(/^\s*(\/\/|\*).*$/gm, "");
  for (const table of ["api_usage", "owner_usage", "quota_notices", "verdict_outcomes", "x402_payments"]) {
    assert.ok(privacy.includes(table), table);
    assert.ok(!sql.includes(table), table);
  }
  assert.match(privacy, /Deleting your account does not delete these records either/);
});

test("privacy: stored repeat answers name the header, the route and the 10 minutes", () => {
  assert.match(privacy, /decision_idempotency.{0,120}API key to \/api\/v1\/resources\/.{0,20}\/decision carries an Idempotency-Key header/);
  assert.match(privacy, /The same request gets that answer for 10 minutes/);
});

test("privacy: Dexter and Robinhood Chain wording follows the USDG lane flag", () => {
  assert.match(privacy, /const usdgLaneOpen = rwaUsdgLaneOpen\(\)/);
  assert.match(privacy, /usdgLaneOpen \? null : " This payment route is closed at the moment\./);
  assert.match(privacy, /usdgLaneOpen \? null : "The USDG payment route is closed at the moment/);
});

test("notice: the paid routes get their payment methods from the open rails", () => {
  assert.match(notice, /solanaOverage \? "The paid seller check at \/api\/v1\/paid\/check can also be paid in USDC on Solana over MPP\./);
  assert.match(notice, /: "Payment in USDC on Solana over MPP is closed at the moment\."/);
  assert.match(notice, /rails\.base === null/);
  assert.doesNotMatch(notice, /November 2026/);
});

test("terms: section 16 names the keyed calls that use the quota", () => {
  assert.doesNotMatch(terms, /quota on the score API/);
  assert.match(terms, /uses one lookup for each URL it accepts/);
  assert.match(readFileSync("src/app/connect/page.tsx", "utf8"), /When you need a key/);
});
