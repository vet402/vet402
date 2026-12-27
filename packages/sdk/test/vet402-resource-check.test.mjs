import "./_fresh-guard.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { checkVet402Resource } from "../dist/vet402-resource-check.js";
import { API, json } from "./_safe-pay-harness.mjs";

const RESOURCE = "https://seller-a.test/api/data";
const RESOURCE_ID = createHash("sha256").update(`GET ${RESOURCE}`).digest("hex");

function vet402OnlyFetch(handlers) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = new Headers(init.headers);
    const auth = headers.get("authorization");
    calls.push({ url, auth });
    if (url.includes("/resolve?q=")) {
      return (handlers.resolve ?? (() => json(200, { resource: { resource_id: RESOURCE_ID } })))(url, auth);
    }
    if (url.startsWith(`${API}/resources/`)) {
      return (handlers.decision ?? (() => json(200, { recommendation: "ALLOW" })))(url, auth);
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  return { fetch: fetchImpl, calls };
}

test("quote-key vet402 decision 429 keyless_daily_limit", async () => {
  const { fetch } = vet402OnlyFetch({
    decision: () => json(429, { error: "keyless_daily_limit", limit: 100 }),
  });
  const r = await checkVet402Resource(RESOURCE, { fetch, apiBase: API, recordSpan: false });
  assert.equal(r.reasonCode, "keyless_daily_limit");
  assert.equal(r.recommendation, null);
  assert.equal(r.blockedByPolicy, true);
});

test("quote-key vet402 decision 402 keyless_daily_limit", async () => {
  const { fetch } = vet402OnlyFetch({
    decision: () => json(402, { error: "keyless_daily_limit", limit: 100 }),
  });
  const r = await checkVet402Resource(RESOURCE, { fetch, apiBase: API, recordSpan: false });
  assert.equal(r.reasonCode, "keyless_daily_limit");
});

test("quote-key vet402 resolve 429 rate_limited", async () => {
  const { fetch } = vet402OnlyFetch({
    resolve: () => json(429, { error: "rate_limited" }),
  });
  const r = await checkVet402Resource(RESOURCE, { fetch, apiBase: API, recordSpan: false });
  assert.equal(r.reasonCode, "rate_limited");
});

test("quote-key vet402 keyed Authorization on resolve and decision", async () => {
  const { fetch, calls } = vet402OnlyFetch({});
  await checkVet402Resource(RESOURCE, { fetch, apiBase: API, apiKey: "  vet-key-1  ", recordSpan: false });
  assert.equal(calls.length, 2);
  for (const c of calls) assert.equal(c.auth, "Bearer vet-key-1");
});

test("quote-key vet402 429 other error stays evidence_unavailable", async () => {
  const { fetch } = vet402OnlyFetch({
    decision: () => json(429, { error: "missing_api_key" }),
  });
  const r = await checkVet402Resource(RESOURCE, { fetch, apiBase: API, recordSpan: false });
  assert.equal(r.reasonCode, "evidence_unavailable");
});

test("quote-key vet402 5xx stays evidence_unavailable", async () => {
  const { fetch } = vet402OnlyFetch({
    decision: () => json(503, { error: "temporarily_unavailable" }),
  });
  const r = await checkVet402Resource(RESOURCE, { fetch, apiBase: API, recordSpan: false });
  assert.equal(r.reasonCode, "evidence_unavailable");
});

test("quote-key vet402 200 ALLOW unchanged", async () => {
  const { fetch } = vet402OnlyFetch({
    decision: () => json(200, { recommendation: "ALLOW", reason_codes: [] }),
  });
  const r = await checkVet402Resource(RESOURCE, { fetch, apiBase: API, recordSpan: false });
  assert.equal(r.recommendation, "ALLOW");
  assert.equal(r.blockedByPolicy, false);
});