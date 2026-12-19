// env -u DATABASE_URL ./node_modules/.bin/tsx --test --test-concurrency=2 tests/protect-mandate-limits.test.ts
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { buildMinimalExactMandate, buildZkRangeMandate } from "@/lib/mandate/test-build";
import { verifyMandate } from "@/lib/mandate/verify";
import {
  mandateRecoverCallCountForTests,
  resetMandateRecoverCallCountForTests,
} from "@/lib/mandate/eip712";
import { setMandateIssuerVerifierForTests } from "@/lib/mandate/issuer";
import {
  setMandateRevocationFetcherForTests,
  setMandateRevocationListVerifierForTests,
} from "@/lib/mandate/revocation";

afterEach(() => {
  setMandateIssuerVerifierForTests(null);
  setMandateRevocationFetcherForTests(null);
  setMandateRevocationListVerifierForTests(null);
  resetMandateRecoverCallCountForTests();
});

test("review r5 mid2: oversized signature is rejected before signer recovery", async () => {
  const mandate = await buildMinimalExactMandate({ amountBase: 10n });
  const oversized = {
    ...mandate,
    signature: `0x${"ab".repeat(8193)}`,
  };
  resetMandateRecoverCallCountForTests();
  const out = await verifyMandate({
    mandate: oversized,
    requested_amount_base: "10",
    target_origin: "https://seller.example",
  });
  assert.deepEqual(out, { error: "invalid_input" });
  assert.equal(mandateRecoverCallCountForTests(), 0);
});

test("review r5 mid2: signature shorter than 65 bytes is rejected before signer recovery", async () => {
  const mandate = await buildMinimalExactMandate({ amountBase: 10n });
  const short = {
    ...mandate,
    signature: `0x${"ab".repeat(64)}`,
  };
  resetMandateRecoverCallCountForTests();
  const out = await verifyMandate({
    mandate: short,
    requested_amount_base: "10",
    target_origin: "https://seller.example",
  });
  assert.deepEqual(out, { error: "invalid_input" });
  assert.equal(mandateRecoverCallCountForTests(), 0);
});

test("review r5 mid2: oversized zk_proof_hex is rejected before signer recovery", async () => {
  const mandate = await buildZkRangeMandate({ maxAmountBase: 10n });
  const oversized = {
    ...mandate,
    zk_proof_hex: `0x${"cd".repeat(4097)}`,
  };
  resetMandateRecoverCallCountForTests();
  const out = await verifyMandate({
    mandate: oversized,
    requested_amount_base: "10",
    target_origin: "https://seller.example",
  });
  assert.deepEqual(out, { error: "invalid_input" });
  assert.equal(mandateRecoverCallCountForTests(), 0);
});

test("review r5 mid2: public HTTP verify rejects a body over 64 KiB with 413", async () => {
  const { POST } = await import("@/app/api/v1/mandate/verify/route");
  const { NextRequest } = await import("next/server");
  const body = "x".repeat(64 * 1024 + 1);
  const req = new NextRequest("http://localhost:3000/api/v1/mandate/verify", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
      "x-real-ip": "198.51.100.77",
    },
    body,
  });
  const res = await POST(req);
  assert.equal(res.status, 413);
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

async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

async function flagProbeRequest() {
  const { NextRequest } = await import("next/server");
  return new NextRequest("http://localhost:3000/api/v1/mandate/verify", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": "203.0.113.11" },
    body: "{}",
  });
}

test("public HTTP verify with the flag off answers 403 before the IP limit and never touches the DB", async () => {
  const { __setDbForTests } = await import("@/lib/db/client");
  await withEnv(
    { MANDATE_VERIFY_ENABLED: undefined, DATABASE_URL: "postgres://probe:probe@127.0.0.1:1/unreachable" },
    async () => {
      const { spy, db } = makeDbSpy();
      __setDbForTests(db);
      try {
        const { POST } = await import("@/app/api/v1/mandate/verify/route");
        const res = await POST(await flagProbeRequest());
        assert.equal(res.status, 403);
        const body = (await res.json()) as { error?: string };
        assert.equal(body.error, "mandate_verify_disabled");
        assert.equal(res.headers.get("cache-control"), "no-store");
        assert.equal(spy.touches, 0);
      } finally {
        __setDbForTests(null);
      }
    },
  );
});

test("the DB spy above does see the IP limit when the flag is on (control for the flag-off case)", async () => {
  const { __setDbForTests } = await import("@/lib/db/client");
  await withEnv(
    { MANDATE_VERIFY_ENABLED: "true", DATABASE_URL: "postgres://probe:probe@127.0.0.1:1/unreachable" },
    async () => {
      const { spy, db } = makeDbSpy();
      __setDbForTests(db);
      try {
        const { POST } = await import("@/app/api/v1/mandate/verify/route");
        const res = await POST(await flagProbeRequest());
        assert.notEqual(res.status, 403);
        assert.ok(spy.touches > 0);
      } finally {
        __setDbForTests(null);
      }
    },
  );
});
