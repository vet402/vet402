// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/agent-trust-http.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

const savedEnv: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  for (const k of Object.keys(savedEnv)) delete savedEnv[k];
});

function setEnv(key: string, value: string | undefined) {
  if (!(key in savedEnv)) savedEnv[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

test("GET /api/v1/agent-trust returns agent_trust_profile_disabled when rollout flag is off", async () => {
  setEnv("DATABASE_URL", undefined);
  setEnv("AGENT_TRUST_PROFILE_ENABLED", undefined);
  const { GET } = await import("@/app/api/v1/agent-trust/route");
  const res = await GET(
    new NextRequest("http://localhost/api/v1/agent-trust?origin=https://example.com"),
  );
  assert.equal(res.status, 403);
  const body = (await res.json()) as { error: string };
  assert.equal(body.error, "agent_trust_profile_disabled");
});

test("GET /api/v1/agent-trust requires a query identity when enabled", async () => {
  setEnv("DATABASE_URL", undefined);
  setEnv("AGENT_TRUST_PROFILE_ENABLED", "true");
  const { GET } = await import("@/app/api/v1/agent-trust/route");
  const res = await GET(new NextRequest("http://localhost/api/v1/agent-trust"));
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error: string };
  assert.equal(body.error, "missing_query");
});

test("GET /api/v1/agent-trust rejects unknown query params when enabled", async () => {
  setEnv("DATABASE_URL", undefined);
  setEnv("AGENT_TRUST_PROFILE_ENABLED", "true");
  const { GET } = await import("@/app/api/v1/agent-trust/route");
  const res = await GET(
    new NextRequest("http://localhost/api/v1/agent-trust?origin=https://example.com&foo=bar"),
  );
  assert.equal(res.status, 400);
});