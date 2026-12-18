// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/funnel-events.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac, hkdfSync } from "node:crypto";
import { funnelCallerHash } from "@/lib/kpi/funnel-events";

const FUNNEL_HKDF_INFO = "vet402/funnel-events/v1";
const MATERIAL = "key:00000000-0000-4000-8000-000000000001";
const DAY = "2026-12-18";
const SECRET = "funnel-test-secret-32-chars-min!!";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(saved)) delete saved[k];
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

function clearFunnelSecrets() {
  setEnv("VET402_FUNNEL_HMAC_SECRET", undefined);
  setEnv("API_KEY_PEPPER", undefined);
}

function devFallbackHash(material: string, day: string): string {
  return createHash("sha256").update(`dev|${day}|${material}`).digest("hex");
}

function hmacHash(secret: string, material: string, day: string): string {
  const key = Buffer.from(hkdfSync("sha256", secret, "", FUNNEL_HKDF_INFO, 32));
  return createHmac("sha256", key).update(`${day}|${material}`).digest("hex");
}

test("without secrets in development funnelCallerHash uses dev| sha256 fallback", () => {
  clearFunnelSecrets();
  setEnv("NODE_ENV", "development");
  setEnv("VERCEL_ENV", undefined);
  const hash = funnelCallerHash(MATERIAL, DAY);
  assert.equal(hash, devFallbackHash(MATERIAL, DAY));
});

test("without secrets in production funnelCallerHash returns null (no dev fallback)", () => {
  clearFunnelSecrets();
  setEnv("NODE_ENV", "production");
  assert.equal(funnelCallerHash(MATERIAL, DAY), null);
});

test("without secrets when VERCEL_ENV is production funnelCallerHash returns null", () => {
  clearFunnelSecrets();
  setEnv("NODE_ENV", "development");
  setEnv("VERCEL_ENV", "production");
  assert.equal(funnelCallerHash(MATERIAL, DAY), null);
});

test("with VET402_FUNNEL_HMAC_SECRET funnelCallerHash is HMAC-SHA256", () => {
  clearFunnelSecrets();
  setEnv("VET402_FUNNEL_HMAC_SECRET", SECRET);
  setEnv("NODE_ENV", "production");
  const hash = funnelCallerHash(MATERIAL, DAY);
  assert.equal(hash, hmacHash(SECRET, MATERIAL, DAY));
  assert.notEqual(hash, devFallbackHash(MATERIAL, DAY));
});

test("with API_KEY_PEPPER funnelCallerHash is HMAC-SHA256", () => {
  clearFunnelSecrets();
  setEnv("API_KEY_PEPPER", SECRET);
  setEnv("NODE_ENV", "production");
  const hash = funnelCallerHash(MATERIAL, DAY);
  assert.equal(hash, hmacHash(SECRET, MATERIAL, DAY));
});