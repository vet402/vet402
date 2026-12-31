// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/dashboard-csrf-scheme-1231.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { validateDashboardOrigin } from "@/lib/dashboard/csrf";

const savedAppEnv = process.env.APP_ENV;

afterEach(() => {
  if (savedAppEnv === undefined) delete process.env.APP_ENV;
  else process.env.APP_ENV = savedAppEnv;
});

function req(origin: string | null, host: string, proto = "https"): Request {
  const headers: Record<string, string> = { host };
  if (origin !== null) headers.origin = origin;
  if (proto) headers["x-forwarded-proto"] = proto;
  return new Request("https://vet402.com/api/dashboard/session", { method: "POST", headers });
}

test("production: https origin matching host is allowed", () => {
  process.env.APP_ENV = "production";
  assert.equal(validateDashboardOrigin(req("https://vet402.com", "vet402.com")), true);
});

test("production: http with the same host is refused", () => {
  process.env.APP_ENV = "production";
  assert.equal(validateDashboardOrigin(req("http://vet402.com", "vet402.com", "https")), false);
});

test("production: same host on another port is refused", () => {
  process.env.APP_ENV = "production";
  assert.equal(validateDashboardOrigin(req("https://vet402.com:3000", "vet402.com")), false);
});

test("production: null origin is refused", () => {
  process.env.APP_ENV = "production";
  assert.equal(validateDashboardOrigin(req("null", "vet402.com")), false);
});

test("development: scheme is not enforced", () => {
  process.env.APP_ENV = "development";
  assert.equal(validateDashboardOrigin(req("http://localhost:3000", "localhost:3000", "http")), true);
});
