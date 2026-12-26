// ============================================================
// F19 review fixes (2026-11-29): the request path never waits for the index,
// the checked seller's host is not its own alternative, one row per host, and
// a row is shown only after the full decision confirmed ALLOW.
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import { keysForListing } from "@/lib/alternatives/match";
import { verdictAlternativesOf } from "@/lib/alternatives/pick";
import {
  getVerdictAlternativesIndexCached,
  resetVerdictAlternativesCacheForTest,
  seedVerdictAlternativesCacheForTest,
  setVerdictAlternativesLoaderForTest,
  verdictAlternativesRefreshForTest,
  VERDICT_ALTERNATIVES_CACHE_MS,
  VERDICT_ALTERNATIVES_MAX_STALE_MS,
} from "@/lib/alternatives/cache";
import { productionAlternativeGate, resetAlternativeConfirmForTest } from "@/lib/alternatives/confirm";
import type { AlternativeGate } from "@/lib/alternatives/confirm";
import type { VerdictAlternativesIndex, VerdictAlternativesIndexRow } from "@/lib/alternatives/types";
import { setAfterResponseSchedulerForTest } from "@/lib/util/after-response";

const SCHEMA = { type: "object", properties: { q: { type: "string" } } };
const FAKE_DB = {} as never;

function row(endpointId: string, resourceUrl: string, host: string, deliveredCount: number): VerdictAlternativesIndexRow {
  const { schemaHash, categoryKey } = keysForListing(resourceUrl, SCHEMA);
  return {
    endpointId,
    host,
    resourceUrl,
    network: "eip155:8453",
    deliveredCount,
    lastDeliveredAt: "2026-11-25T00:00:00.000Z",
    recommendation: "ALLOW",
    schemaHash,
    categoryKey,
    inputShapeHash: null,
    payTo: null,
  };
}

function index(rows: VerdictAlternativesIndexRow[]): VerdictAlternativesIndex {
  return { asOf: "2026-11-29T00:00:00.000Z", windowDays: 30, rows };
}

const ALL_CONFIRMED: AlternativeGate = { isConfirmed: () => true, request: () => {} };

test("other listings on the checked seller's host are left out, and one row per host", () => {
  const idx = index([
    row("same-host", "https://bad.example/weather/other", "bad.example", 9),
    row("a1", "https://a.example/weather", "a.example", 8),
    row("a2", "https://a.example/weather/v2", "a.example", 7),
    row("b1", "https://b.example/weather", "b.example", 5),
  ]);
  const alts = verdictAlternativesOf(
    { recommendation: "BLOCK", observatoryId: "subject", resourceUrl: "https://bad.example/weather", declaredSchema: SCHEMA },
    idx,
    ALL_CONFIRMED,
  );
  assert.deepEqual(
    alts.map((a) => a.host),
    ["a.example", "b.example"],
  );
});

test("a row is shown only after the full decision confirmed ALLOW; unconfirmed rows are sent for confirmation", () => {
  const idx = index([row("u1", "https://u.example/weather", "u.example", 9), row("c1", "https://c.example/weather", "c.example", 2)]);
  const requested: string[] = [];
  const gate: AlternativeGate = {
    isConfirmed: (r) => r.endpointId === "c1",
    request: (rows) => requested.push(...rows.map((r) => r.endpointId)),
  };
  const alts = verdictAlternativesOf(
    { recommendation: "WARN", observatoryId: "subject", resourceUrl: "https://s.example/weather", declaredSchema: SCHEMA },
    idx,
    gate,
  );
  assert.deepEqual(
    alts.map((a) => a.host),
    ["c.example"],
  );
  assert.deepEqual(requested, ["u1"]);
});

test("production gate: decided after the response, then shown only when the decision is ALLOW", async () => {
  const tasks: (() => Promise<void>)[] = [];
  setAfterResponseSchedulerForTest((t) => tasks.push(t));
  resetAlternativeConfirmForTest(async (id) => id === "ok");
  try {
    const idx = index([row("ok", "https://ok.example/weather", "ok.example", 3), row("no", "https://no.example/weather", "no.example", 9)]);
    const subject = {
      recommendation: "BLOCK" as const,
      observatoryId: "subject",
      resourceUrl: "https://s.example/weather",
      declaredSchema: SCHEMA,
    };
    assert.deepEqual(verdictAlternativesOf(subject, idx, productionAlternativeGate), []);
    assert.equal(tasks.length, 1);
    await tasks[0]!();
    const after = verdictAlternativesOf(subject, idx, productionAlternativeGate);
    assert.deepEqual(
      after.map((a) => a.host),
      ["ok.example"],
    );
  } finally {
    setAfterResponseSchedulerForTest(null);
    resetAlternativeConfirmForTest();
  }
});

test("cold cache answers null at once and refreshes after the response (no wait on the request path)", async () => {
  resetVerdictAlternativesCacheForTest();
  setAfterResponseSchedulerForTest(() => {});
  let release!: (v: VerdictAlternativesIndex) => void;
  setVerdictAlternativesLoaderForTest(() => new Promise((resolve) => (release = resolve)));
  try {
    const first = await getVerdictAlternativesIndexCached(FAKE_DB);
    assert.equal(first, null);
    const refresh = verdictAlternativesRefreshForTest();
    assert.ok(refresh, "a refresh started");
    release(index([row("x", "https://x.example/weather", "x.example", 1)]));
    await refresh;
    const second = await getVerdictAlternativesIndexCached(FAKE_DB);
    assert.equal(second?.rows.length, 1);
  } finally {
    setAfterResponseSchedulerForTest(null);
    resetVerdictAlternativesCacheForTest();
  }
});

test("stale cache is served while it refreshes, and not served past the stale limit", async () => {
  resetVerdictAlternativesCacheForTest();
  setAfterResponseSchedulerForTest(() => {});
  setVerdictAlternativesLoaderForTest(() => new Promise(() => {}));
  try {
    const idx = index([row("x", "https://x.example/weather", "x.example", 1)]);
    seedVerdictAlternativesCacheForTest(idx, VERDICT_ALTERNATIVES_CACHE_MS + 1);
    assert.equal(await getVerdictAlternativesIndexCached(FAKE_DB), idx);
    seedVerdictAlternativesCacheForTest(idx, VERDICT_ALTERNATIVES_MAX_STALE_MS + 1);
    assert.equal(await getVerdictAlternativesIndexCached(FAKE_DB), null);
  } finally {
    setAfterResponseSchedulerForTest(null);
    resetVerdictAlternativesCacheForTest();
  }
});

test("index schema hash equals facts.l2.declaration_hash of the checked listing (full declared_schema, not the summary)", async () => {
  const { assembleSellerFacts } = await import("@/lib/decision/seller-facts");
  const { declarationHashOfStored } = await import("@/lib/alternatives/match");
  const full = {
    type: "object",
    properties: { input: { properties: { queryParams: { required: ["city"] } } }, output: { properties: { temp: { type: "number" } } } },
  };
  const facts = assembleSellerFacts({
    probes: [],
    l0VerdictsBeforeWindow: [],
    purchases: [],
    settlements30d: { raw: 0, real: 0, test: 0, uniquePayersReal: 0 },
    payees: [],
    declaredSchema: full,
    method: "GET",
    declaredInput: null,
    lastAttemptAt: null,
    lastSignedAttemptAt: null,
    lastDeliveredAt: null,
    lastDeliveryOutsideWindow: null,
  });
  assert.ok(facts.l2.declaration_hash);
  assert.equal(declarationHashOfStored(full), facts.l2.declaration_hash);

  // Different use terms in the URLs, so only the schema can match.
  const candidate = { ...row("s1", "https://other.example/forecast-api", "other.example", 4), schemaHash: declarationHashOfStored(full) };
  const alts = verdictAlternativesOf(
    { recommendation: "BLOCK", observatoryId: "subject", resourceUrl: "https://bad.example/zzz-unrelated", declarationHash: facts.l2.declaration_hash },
    index([candidate]),
    ALL_CONFIRMED,
  );
  assert.deepEqual(
    alts.map((a) => a.host),
    ["other.example"],
  );

  // The lossy summary hash would not match the subject.
  const summary = { properties: { input: { properties: { queryParams: { required: ["city"] } } } } };
  assert.notEqual(declarationHashOfStored(summary), facts.l2.declaration_hash);
});
