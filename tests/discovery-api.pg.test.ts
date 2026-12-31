// createdb -T vouch_test cur_disc && env -u DATABASE_URL TEST_DATABASE_URL=postgres://localhost/cur_disc ./node_modules/.bin/tsx --test --test-concurrency=2 tests/discovery-api.pg.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { GET } from "@/app/discovery/resources/route";
import { NextRequest } from "next/server";

const TEST_DB = process.env.TEST_DATABASE_URL;

if (!TEST_DB) {
  test("discovery resources route (skipped: TEST_DATABASE_URL not set)", { skip: true }, () => {});
} else {
  process.env.DATABASE_URL = TEST_DB;

  test("GET /discovery/resources returns DiscoveryResourcesResponse on template DB", async () => {
    const req = new NextRequest("http://localhost/discovery/resources?limit=5&offset=0");
    const res = await GET(req);
    assert.ok(res.status === 200 || res.status === 503);
    const body = await res.json();
    if (res.status === 503) {
      assert.ok(body.error);
      return;
    }
    assert.equal(typeof body.x402Version, "number");
    assert.ok(Array.isArray(body.items));
    assert.equal(typeof body.pagination.total, "number");
    assert.equal(body.pagination.limit, 5);
  });
}