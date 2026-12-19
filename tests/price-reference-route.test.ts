import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET as bulkGET } from "@/app/api/v1/price-reference/bulk/route";
import {
  GET as priceGET,
  POST as pricePOST,
  HEAD as priceHEAD,
} from "@/app/api/v1/price-reference/route";
import { GET as unmatchedGET, POST as unmatchedPOST } from "@/app/api/[...unmatched]/route";
import { __setDbForTests } from "@/lib/db/client";

afterEach(() => {
  delete process.env.PRICE_REFERENCE_ENABLED;
  delete process.env.PRICE_REFERENCE_BULK_ENABLED;
  __setDbForTests(null);
});

function missingTagTableDb() {
  let reads = 0;
  const db = {
    select() {
      reads += 1;
      return {
        from() {
          return {
            where: async () => {
              throw Object.assign(new Error('relation "x402_endpoint_capability_tags" does not exist'), {
                code: "42P01",
              });
            },
          };
        },
      };
    },
  };
  return { db, reads: () => reads };
}

test("bulk price-reference returns 404 when flag is off", async () => {
  delete process.env.PRICE_REFERENCE_BULK_ENABLED;
  const res = await bulkGET(new NextRequest("http://localhost/api/v1/price-reference/bulk"));
  assert.equal(res.status, 404);
});

test("PRICE_REFERENCE_ENABLED defaults off and GET matches an unmatched API path", async () => {
  delete process.env.PRICE_REFERENCE_ENABLED;
  const req = new NextRequest("http://localhost/api/v1/price-reference?use_bucket=weather");
  const hidden = await priceGET(req);
  const unknown = await unmatchedGET(new NextRequest("http://localhost/api/v1/price-reference?use_bucket=weather"));
  assert.equal(hidden.status, 404);
  assert.equal(unknown.status, 404);
  assert.deepEqual(await hidden.json(), await unknown.json());
});

test("PRICE_REFERENCE_ENABLED off: POST and HEAD also match an unmatched API path", async () => {
  delete process.env.PRICE_REFERENCE_ENABLED;
  const post = await pricePOST(new NextRequest("http://localhost/api/v1/price-reference", { method: "POST" }));
  const unknownPost = await unmatchedPOST(new NextRequest("http://localhost/api/v1/price-reference", { method: "POST" }));
  assert.equal(post.status, 404);
  assert.deepEqual(await post.json(), await unknownPost.json());
  const head = await priceHEAD(new NextRequest("http://localhost/api/v1/price-reference", { method: "HEAD" }));
  assert.equal(head.status, 404);
});

test("PRICE_REFERENCE_ENABLED off does not read a missing tag table", async () => {
  delete process.env.PRICE_REFERENCE_ENABLED;
  const probe = missingTagTableDb();
  __setDbForTests(probe.db);
  const res = await priceGET(new NextRequest("http://localhost/api/v1/price-reference?use_bucket=weather"));
  assert.equal(res.status, 404);
  assert.equal(probe.reads(), 0);
});

test("PRICE_REFERENCE_ENABLED on still serves the GET handler", async () => {
  process.env.PRICE_REFERENCE_ENABLED = "true";
  const res = await priceGET(new NextRequest("http://localhost/api/v1/price-reference"));
  assert.equal(res.status, 400);
  const body = (await res.json()) as { error?: string };
  assert.equal(body.error, "missing_use_bucket");
});

test("bulk stays 404 when PRICE_REFERENCE_BULK_ENABLED is true and PRICE_REFERENCE_ENABLED is off", async () => {
  delete process.env.PRICE_REFERENCE_ENABLED;
  process.env.PRICE_REFERENCE_BULK_ENABLED = "true";
  const res = await bulkGET(new NextRequest("http://localhost/api/v1/price-reference/bulk"));
  assert.equal(res.status, 404);
});
