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
import { RESOLVE_KEYLESS_LIMIT } from "@/lib/api/keyless-limits";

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
          const fail = async () => {
            throw Object.assign(new Error('relation "x402_endpoint_capability_tags" does not exist'), {
              code: "42P01",
            });
          };
          return { innerJoin: () => ({ where: fail }), where: fail };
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

/** Any property read on the injected DB counts as a touch, and any call fails as an unreachable DB would. */
function makeDbSpy() {
  const spy = { touches: 0 };
  const fail = () => {
    throw new Error("db spy: unreachable");
  };
  const handler: ProxyHandler<object> = {
    get() {
      spy.touches += 1;
      return new Proxy(fail, handler);
    },
    apply() {
      spy.touches += 1;
      throw new Error("db spy: unreachable");
    },
  };
  return { spy, db: new Proxy(fail, handler) };
}

function withUnreachableDatabaseUrl<T>(fn: () => Promise<T>): Promise<T> {
  const prev = process.env.DATABASE_URL;
  process.env.DATABASE_URL = "postgres://probe:probe@127.0.0.1:1/unreachable";
  return fn().finally(() => {
    if (prev === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prev;
  });
}

function probeRequest(method = "GET"): NextRequest {
  return new NextRequest("http://localhost/api/v1/price-reference?use_bucket=weather", {
    method,
    headers: { "x-real-ip": "203.0.113.10" },
  });
}

test("PRICE_REFERENCE_ENABLED off: GET, HEAD and POST answer 404 before the IP limit and never touch the DB", async () => {
  delete process.env.PRICE_REFERENCE_ENABLED;
  await withUnreachableDatabaseUrl(async () => {
    const { spy, db } = makeDbSpy();
    __setDbForTests(db);
    const get = await priceGET(probeRequest());
    const head = await priceHEAD(probeRequest("HEAD"));
    const post = await pricePOST(probeRequest("POST"));
    const bulk = await bulkGET(new NextRequest("http://localhost/api/v1/price-reference/bulk"));
    assert.equal(get.status, 404);
    assert.equal(head.status, 404);
    assert.equal(post.status, 404);
    assert.equal(bulk.status, 404);
    assert.equal(get.headers.get("x-ratelimit-limit"), null);
    assert.equal(spy.touches, 0);
  });
});

test("the DB spy above does see the IP limit when the flag is on (control for the flag-off case)", async () => {
  process.env.PRICE_REFERENCE_ENABLED = "true";
  await withUnreachableDatabaseUrl(async () => {
    const { spy, db } = makeDbSpy();
    __setDbForTests(db);
    const res = await priceGET(probeRequest());
    assert.notEqual(res.status, 404);
    assert.ok(spy.touches > 0);
  });
});

test("rate-limited GET adds x-robots-tag noindex", async () => {
  process.env.PRICE_REFERENCE_ENABLED = "true";
  const ip = "203.0.113.44";
  let last: Response | null = null;
  for (let i = 0; i <= RESOLVE_KEYLESS_LIMIT; i++) {
    last = await priceGET(
      new NextRequest("http://localhost/api/v1/price-reference?use_bucket=weather", {
        headers: { "x-real-ip": ip },
      }),
    );
  }
  assert.ok(last);
  assert.equal(last!.status, 429);
  assert.equal(last!.headers.get("x-robots-tag"), "noindex");
});
