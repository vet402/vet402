// 2026-12-01 entry fixes: signup daily free tier, pricing → commitments, public English.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { KEYLESS_DAILY_CHECK_LIMIT_LABEL } from "../src/lib/keyless-daily/config";
import {
  signupKeylessDailyLine,
  signupKeylessDailySuccessFragment,
} from "../src/lib/api/keyless-limits";

const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function withEnv(vars: Record<string, string | undefined>, fn: () => void) {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  try {
    fn();
  } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

function assertPublicEnglish(text: string, label: string) {
  assert.doesNotMatch(text, /\b(we|our|us)\b/i, label);
  assert.doesNotMatch(text, /—/, label);
  assert.doesNotMatch(text, /;/, label);
}

test("signup wires server daily copy from signupKeylessDailyLine", () => {
  const page = read("src/app/signup/page.tsx");
  const client = read("src/app/signup/SignupPageClient.tsx");
  assert.match(page, /signupKeylessDailyLine/);
  assert.match(page, /signupKeylessDailySuccessFragment/);
  assert.match(client, /keylessDailyNote/);
  assert.match(client, /keylessDailySuccessFragment/);
  assert.doesNotMatch(client, /KEYLESS_DAILY_(CHECK|MCP)_LIMIT/, "client must not hardcode the daily cap");
});

test("signup daily helpers use KEYLESS_DAILY_CHECK_LIMIT_LABEL and respect the flag", () => {
  withEnv({ KEYLESS_DAILY_X402: undefined }, () => {
    assert.equal(signupKeylessDailyLine(), null);
    assert.equal(signupKeylessDailySuccessFragment(), null);
  });
  withEnv({ KEYLESS_DAILY_X402: "1" }, () => {
    const line = signupKeylessDailyLine();
    const frag = signupKeylessDailySuccessFragment();
    assert.ok(line?.includes(KEYLESS_DAILY_CHECK_LIMIT_LABEL));
    assert.ok(frag?.includes(KEYLESS_DAILY_CHECK_LIMIT_LABEL));
    assertPublicEnglish(line ?? "", "signupKeylessDailyLine");
    assertPublicEnglish(frag ?? "", "signupKeylessDailySuccessFragment");
  });
});

test("pricing links to /commitments with a billing vs commitment sentence", () => {
  const details = read("src/components/site/PricingPageDetails.tsx");
  assert.match(details, /href="\/commitments"/);
  assert.match(details, /billing limits/);
  assert.match(details, /commitment documents/);
  const pricingBlurb =
    details.match(
      /The plan prices and quotas in the table above are billing limits\.[\s\S]*?what a paid tier buys\./,
    )?.[0] ?? "";
  assert.ok(pricingBlurb.length > 0);
  assertPublicEnglish(
    pricingBlurb.replace(/&apos;/g, "'").replace(/\{" "\}/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " "),
    "pricing commitments blurb",
  );
});

test("/commitments index lists aggregator tier and is in the sitemap", () => {
  const index = read("src/app/commitments/page.tsx");
  assert.match(index, /\/commitments\/aggregator-tier/);
  const prose = [
    index.match(/const DESCRIPTION =\s*\n\s*"([^"]+)"/)?.[1] ?? "",
    index.match(/summary:\s*\n\s*"([^"]+)"/)?.[1] ?? "",
    "These pages record what vet402 holds itself to on measurement cadence, fairness, and spend.",
    "Plan prices and monthly score quotas are on",
  ].join(" ");
  assertPublicEnglish(prose, "commitments index prose");
  assert.ok(read("src/app/sitemap.ts").includes("${SITE_URL}/commitments"));
});