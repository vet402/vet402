// D3: public read GET CORS on /api/v1/check and /api/v1/observatory/state only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { PUBLIC_READ_CORS_HEADERS } from "@/lib/api/public-read-cors";

delete process.env.DATABASE_URL;

test("GET /api/v1/check responses carry Access-Control-Allow-Origin: *", async () => {
  const { GET } = await import("@/app/api/v1/check/route");
  const res = await GET(new NextRequest("http://localhost/api/v1/check?url=https://example.com/x"));
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(res.headers.get("access-control-allow-credentials"), null);
});

test("GET /api/v1/decision does not send public-read CORS", async () => {
  const { GET } = await import("@/app/api/v1/decision/route");
  const res = await GET(new NextRequest("http://localhost/api/v1/decision?url=https://example.com/x"));
  assert.equal(res.headers.get("access-control-allow-origin"), null);
});

test("OPTIONS /api/v1/check is 204 with GET allowed", async () => {
  const { OPTIONS } = await import("@/app/api/v1/check/route");
  const res = await OPTIONS();
  assert.equal(res.status, 204);
  assert.deepEqual(
    { origin: res.headers.get("access-control-allow-origin"), methods: res.headers.get("access-control-allow-methods") },
    { origin: PUBLIC_READ_CORS_HEADERS["Access-Control-Allow-Origin"], methods: PUBLIC_READ_CORS_HEADERS["Access-Control-Allow-Methods"] },
  );
});

test("OPTIONS /api/v1/observatory/state is 204", async () => {
  const { OPTIONS } = await import("@/app/api/v1/observatory/state/route");
  const res = await OPTIONS();
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
});