import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET as bulkGET } from "@/app/api/v1/price-reference/bulk/route";

test("bulk price-reference returns 404 when flag is off", async () => {
  delete process.env.PRICE_REFERENCE_BULK_ENABLED;
  const res = await bulkGET(new NextRequest("http://localhost/api/v1/price-reference/bulk"));
  assert.equal(res.status, 404);
});