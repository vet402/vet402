// Robinhood EVM レーン定時取り込み（読み手・cron 認証・vercel 時刻）。
// Run: npx tsx --test tests/evm-lane-robinhood-cron.test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  countLeavesWithoutRecord,
  EVM_LANE_ROBINHOOD_ROOTS_MAX_BYTES,
  fetchPublicRobinhoodRoots,
  latestPublishedRecordDay,
  parseRobinhoodRootsBody,
  robinhoodIngestStillLagging,
} from "@/lib/observatory/evm-lane-robinhood-cron";
import {
  EVM_LANE_ROOTS_KIND,
  evmLaneRecordInstantMs,
  loadEvmLaneRootsJson,
  validateEvmLanePurchaseRecord,
} from "@/lib/observatory/evm-lane-ingest";
import { handleIngestEvmLaneCron } from "@/app/api/cron/ingest-evm-lane/route";

const FIXTURE = join(import.meta.dirname, "fixtures/evm-lane/robinhood-roots.json");
const ROOTS = loadEvmLaneRootsJson(FIXTURE);

function jsonResponse(status: number, body: unknown, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("parseRobinhoodRootsBody accepts fixture and rejects wrong kind", () => {
  const ok = parseRobinhoodRootsBody(JSON.parse(readFileSync(FIXTURE, "utf8")));
  assert.equal(ok.ok, true);
  const bad = parseRobinhoodRootsBody({ kind: "nope", lane: "robinhood", chain: "eip155:4663", days: [] });
  assert.equal(bad.ok, false);
  assert.deepEqual(parseRobinhoodRootsBody({ kind: EVM_LANE_ROOTS_KIND, lane: "robinhood", chain: "eip155:4663", days: [] }), {
    ok: false,
    error: "roots_shape",
  });
  assert.deepEqual(
    parseRobinhoodRootsBody({
      kind: "vet402-evm-roots",
      lane: "robinhood",
      chain: "eip155:4663",
      days: [{ day: "12-29-2026", leaves: [] }],
    }),
    { ok: false, error: "roots_shape" },
  );
});

test("fetchPublicRobinhoodRoots: failure shapes (redirect, http, too large, invalid json, roots shape)", async () => {
  const redirect = await fetchPublicRobinhoodRoots({
    url: "https://example.com/roots.json",
    fetchImpl: async () => jsonResponse(302, {}, { location: "https://evil.example/x" }),
  });
  assert.deepEqual(redirect, { ok: false, error: "redirect", detail: "HTTP 302" });

  const notOk = await fetchPublicRobinhoodRoots({
    url: "https://example.com/roots.json",
    fetchImpl: async () => jsonResponse(503, {}),
  });
  assert.deepEqual(notOk, { ok: false, error: "http_not_ok", detail: "HTTP 503" });

  const head = '{"kind":"vet402-evm-roots","lane":"robinhood","chain":"eip155:4663","days":[],"p":"';
  const tail = '"}';
  const huge = head + "a".repeat(EVM_LANE_ROBINHOOD_ROOTS_MAX_BYTES + 1 - head.length - tail.length) + tail;
  const tooLarge = await fetchPublicRobinhoodRoots({
    url: "https://example.com/roots.json",
    fetchImpl: async () => new Response(huge, { status: 200 }),
  });
  assert.equal(tooLarge.ok, false);
  if (!tooLarge.ok) assert.equal(tooLarge.error, "too_large");

  const invalidJson = await fetchPublicRobinhoodRoots({
    url: "https://example.com/roots.json",
    fetchImpl: async () => new Response("{not-json", { status: 200 }),
  });
  assert.equal(invalidJson.ok, false);
  if (!invalidJson.ok) assert.equal(invalidJson.error, "invalid_json");

  const wrongShape = await fetchPublicRobinhoodRoots({
    url: "https://example.com/roots.json",
    fetchImpl: async () => jsonResponse(200, { kind: "vet402-evm-roots", lane: "solana", chain: "eip155:4663", days: [] }),
  });
  assert.deepEqual(wrongShape, { ok: false, error: "roots_shape" });

  const ok = await fetchPublicRobinhoodRoots({
    url: "https://example.com/roots.json",
    fetchImpl: async () => jsonResponse(200, JSON.parse(readFileSync(FIXTURE, "utf8"))),
  });
  assert.equal(ok.ok, true);

  const notHttps = await fetchPublicRobinhoodRoots({ url: "http://insecure.example/roots.json" });
  assert.deepEqual(notHttps, { ok: false, error: "not_https" });

  const timeout = await fetchPublicRobinhoodRoots({
    url: "https://example.com/roots.json",
    timeoutMs: 1,
    fetchImpl: async (_url, init) => {
      await new Promise((r) => setTimeout(r, 50));
      const signal = init?.signal;
      if (signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
      return jsonResponse(200, JSON.parse(readFileSync(FIXTURE, "utf8")));
    },
  });
  assert.equal(timeout.ok, false);
  if (!timeout.ok) assert.equal(timeout.error, "timeout");

  const fetchFailed = await fetchPublicRobinhoodRoots({
    url: "https://example.com/roots.json",
    fetchImpl: async () => {
      throw new Error("socket reset");
    },
  });
  assert.equal(fetchFailed.ok, false);
  if (!fetchFailed.ok) assert.equal(fetchFailed.error, "fetch_failed");

  const readFailed = await fetchPublicRobinhoodRoots({
    url: "https://example.com/roots.json",
    fetchImpl: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error("stream broke"));
          },
        }),
        { status: 200 },
      ),
  });
  assert.equal(readFailed.ok, false);
  if (!readFailed.ok) assert.equal(readFailed.error, "read_failed");
});

test("evmLaneRecordInstantMs accepts strict Z and rejects Postgres-style timestamp text", () => {
  assert.equal(evmLaneRecordInstantMs("2026-09-01T00:00:00.000Z"), Date.parse("2026-09-01T00:00:00.000Z"));
  assert.equal(evmLaneRecordInstantMs("2026-09-01 00:00:00+00"), null);
});

test("validateEvmLanePurchaseRecord rejects broken amount and accepts fixture row", () => {
  const rec = ROOTS.days[0]!.leaves[0]!.record!;
  assert.equal(validateEvmLanePurchaseRecord(rec).ok, true);
  assert.equal(validateEvmLanePurchaseRecord({ ...rec, amountAtomic: "0" }).ok, false);
  assert.equal(validateEvmLanePurchaseRecord({ ...rec, resource: "http://insecure.example/x" }).ok, false);
});

test("latestPublishedRecordDay and leaves without record count on fixture", () => {
  assert.equal(latestPublishedRecordDay(ROOTS), "2026-11-08");
  assert.equal(countLeavesWithoutRecord(ROOTS), 13);
});

test("robinhoodIngestStillLagging compares UTC calendar days", () => {
  assert.equal(robinhoodIngestStillLagging("2026-11-08", "2026-11-08"), false);
  assert.equal(robinhoodIngestStillLagging("2026-11-09", "2026-11-08"), true);
  assert.equal(robinhoodIngestStillLagging("2026-11-08", null), true);
});

test("cron forbids without secret and returns lease_held when held", async () => {
  const saved = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "lane-ingest-unit";
  try {
    const denied = await handleIngestEvmLaneCron(new NextRequest("https://vet402.com/api/cron/ingest-evm-lane"));
    assert.equal(denied.status, 403);
    const held = await handleIngestEvmLaneCron(new NextRequest("https://vet402.com/api/cron/ingest-evm-lane", {
      headers: { authorization: "Bearer lane-ingest-unit" },
    }), {
      acquireLease: async () => ({ acquired: false, reason: "held" }),
    });
    assert.equal(held.status, 200);
    assert.deepEqual(await held.json(), { ok: true, skipped: "lease_held" });
  } finally {
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
  }
});

test("cron returns 500 on fetch failure without writing (mock roots)", async () => {
  const saved = process.env.CRON_SECRET;
  const savedDb = process.env.DATABASE_URL;
  const savedTestDb = process.env.TEST_DATABASE_URL;
  process.env.CRON_SECRET = "lane-ingest-unit";
  process.env.TEST_DATABASE_URL = "postgres://localhost/cur_lanein";
  process.env.DATABASE_URL = "postgres://localhost/cur_lanein";
  try {
    const res = await handleIngestEvmLaneCron(
      new NextRequest("https://vet402.com/api/cron/ingest-evm-lane", {
        headers: { authorization: "Bearer lane-ingest-unit" },
      }),
      {
        acquireLease: async () => ({ acquired: true, release: async () => {} }),
        fetchRoots: async () => ({ ok: false, error: "http_not_ok", detail: "HTTP 500" }),
      },
    );
    assert.equal(res.status, 500);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error, "robinhood_roots_fetch_failed");
  } finally {
    if (saved === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved;
    if (savedDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = savedDb;
    if (savedTestDb === undefined) delete process.env.TEST_DATABASE_URL;
    else process.env.TEST_DATABASE_URL = savedTestDb;
  }
});

test("vercel.json schedules ingest-evm-lane daily at 01:20 UTC", () => {
  const vercel = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8")) as {
    crons: { path: string; schedule: string }[];
  };
  const mine = vercel.crons.filter((c) => c.path === "/api/cron/ingest-evm-lane");
  assert.deepEqual(mine, [{ path: "/api/cron/ingest-evm-lane", schedule: "20 1 * * *" }]);
});

test("route exports maxDuration 300", () => {
  const src = readFileSync(join(process.cwd(), "src/app/api/cron/ingest-evm-lane/route.ts"), "utf8");
  assert.match(src, /export const maxDuration = 300;/);
});