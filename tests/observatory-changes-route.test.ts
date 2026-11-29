import assert from "node:assert/strict";
import { test } from "node:test";
import { NextRequest } from "next/server";
import { consumeIpRateLimit } from "@/lib/api/ip-rate-limit";

test("GET /api/v1/observatory/changes returns 200 without API key", async () => {
  const savedDb = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const { GET } = await import("@/app/api/v1/observatory/changes/route");
    const res = await GET(
      new NextRequest("http://localhost/api/v1/observatory/changes", {
        headers: { "x-real-ip": "198.51.100.50" },
      }),
    );
    assert.notEqual(res.status, 401);
    assert.ok(res.status === 200 || res.status === 503);
    if (res.status === 200) {
      const body = (await res.json()) as { changes: unknown[] };
      assert.ok(Array.isArray(body.changes));
    }
  } finally {
    if (savedDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedDb;
  }
});

test("changes route: invalid limit is 400; host filter and since are accepted", async () => {
  const savedDb = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const { GET } = await import("@/app/api/v1/observatory/changes/route");
    const ip = "198.51.100.51";
    const badLimit = await GET(
      new NextRequest("http://localhost/api/v1/observatory/changes?limit=0", {
        headers: { "x-real-ip": ip },
      }),
    );
    assert.equal(badLimit.status, 400);
    const ok = await GET(
      new NextRequest(
        "http://localhost/api/v1/observatory/changes?since=11111111-1111-1111-1111-111111111111&host=api.example.com&limit=1",
        { headers: { "x-real-ip": ip } },
      ),
    );
    assert.notEqual(ok.status, 400);
    assert.notEqual(ok.status, 401);
  } finally {
    if (savedDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedDb;
  }
});

test("changes route shares history-style IP bucket (30 per minute)", async () => {
  const key = "observatory-changes:198.51.100.52";
  for (let i = 0; i < 30; i++) {
    const r = await consumeIpRateLimit(key, 30, 60_000);
    assert.equal(r.allowed, true, `request ${i + 1}`);
  }
  const blocked = await consumeIpRateLimit(key, 30, 60_000);
  assert.equal(blocked.allowed, false);
});
test("changes route: a since that is not a change id is 400, not 503", async () => {
  const { GET } = await import("@/app/api/v1/observatory/changes/route");
  const res = await GET(
    new NextRequest("http://localhost/api/v1/observatory/changes?since=not-a-uuid", {
      headers: { "x-real-ip": "198.51.100.77" },
    }),
  );
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "invalid_since");
});
