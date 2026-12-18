// env -u DATABASE_URL ./node_modules/.bin/tsx --test tests/agent-trust-http.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

test("GET /api/v1/agent-trust requires a query identity", async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const { GET } = await import("@/app/api/v1/agent-trust/route");
    const res = await GET(new NextRequest("http://localhost/api/v1/agent-trust"));
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error: string };
    assert.equal(body.error, "missing_query");
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
  }
});

test("GET /api/v1/agent-trust rejects unknown query params", async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const { GET } = await import("@/app/api/v1/agent-trust/route");
    const res = await GET(
      new NextRequest("http://localhost/api/v1/agent-trust?origin=https://example.com&foo=bar"),
    );
    assert.equal(res.status, 400);
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
  }
});