// Public lists must not shuffle when scores tie (sort-order-0101).
import { test } from "node:test";
import assert from "node:assert/strict";
import { compareLeaderboardRows, type LeaderboardRow } from "@/lib/db/leaderboard";
import { rankVerdictAlternativeRows } from "@/lib/alternatives/rank";
import type { VerdictAlternativesIndexRow } from "@/lib/alternatives/types";
import { capIndexRows } from "@/lib/alternatives/index-read";
import { verifiedPayToByNetworkOf } from "@/lib/decision/seller-facts";
import { byCloseness, rankNearListings, type NearListingRow } from "@/lib/resolve/related-listings";
import { compareLookalikeRows } from "@/lib/lookalike/reader";
import { cmpListing } from "@/lib/find/rank";
import type { FindListing } from "@/lib/find/reads";

const lb = (identity: string, score: number): LeaderboardRow => ({
  identity,
  agentId: identity.startsWith("agent") ? identity : null,
  wallet: identity.startsWith("0x") ? identity : null,
  trustScore: score,
  recommendation: "ALLOW",
  scoredAt: "2026-12-30T00:00:00Z",
  seeded: false,
  benchmarkLabel: null,
});

test("leaderboard: equal trust scores sort by identity, not input order", () => {
  const a = lb("agent-2", 80);
  const b = lb("agent-1", 80);
  const sorted = [a, b].sort(compareLeaderboardRows);
  assert.deepEqual(
    sorted.map((r) => r.identity),
    ["agent-1", "agent-2"],
  );
  assert.deepEqual([b, a].sort(compareLeaderboardRows).map((r) => r.identity), ["agent-1", "agent-2"]);
});

function altRow(id: string, url: string, host: string, at: string): VerdictAlternativesIndexRow {
  return {
    endpointId: id,
    host,
    resourceUrl: url,
    network: null,
    deliveredCount: 2,
    lastDeliveredAt: at,
    inputShapeHash: null,
    recommendation: "ALLOW",
    schemaHash: null,
    categoryKey: "markdown",
    payTo: null,
  };
}

test("verdict alternatives: same url and time order by endpoint id in either input order", () => {
  const rows = [
    altRow("b", "https://same.example/x", "b.example", "2026-12-01T00:00:00Z"),
    altRow("a", "https://same.example/x", "a.example", "2026-12-01T00:00:00Z"),
  ];
  const input = {
    recommendation: "WARN" as const,
    observatoryId: "self",
    resourceUrl: "https://checked.example/x",
    host: "checked.example",
    match: { schemaHash: null, categoryKey: "markdown" },
  };
  const pick = (list: VerdictAlternativesIndexRow[]) =>
    rankVerdictAlternativeRows(input, { rows: list }).map((r) => r.endpointId);
  assert.deepEqual(pick(rows), ["a", "b"]);
  assert.deepEqual(pick([...rows].reverse()), ["a", "b"]);
});

test("verdict alternatives: non-finite deliveredCount sorts as 0", () => {
  const rows = [
    { ...altRow("b", "https://b.example/x", "b.example", "2026-12-01T00:00:00Z"), deliveredCount: Number.NaN },
    { ...altRow("a", "https://a.example/x", "a.example", "2026-12-01T00:00:00Z"), deliveredCount: 3 },
  ];
  const input = {
    recommendation: "WARN" as const,
    observatoryId: "self",
    resourceUrl: "https://checked.example/x",
    host: "checked.example",
    match: { schemaHash: null, categoryKey: "markdown" },
  };
  const pick = (list: VerdictAlternativesIndexRow[]) =>
    rankVerdictAlternativeRows(input, { rows: list }).map((r) => r.endpointId);
  assert.deepEqual(pick(rows), ["a", "b"]);
  assert.deepEqual(pick([...rows].reverse()), ["a", "b"]);
});

test("capIndexRows: same count, time, and url keep endpoint id in either input order", () => {
  const rows = [
    altRow("z-id", "https://same.example/x", "same.example", "2026-12-01T00:00:00Z"),
    altRow("a-id", "https://same.example/x", "same.example", "2026-12-01T00:00:00Z"),
  ];
  assert.equal(capIndexRows(rows, 1)[0]?.endpointId, "a-id");
  assert.equal(capIndexRows([...rows].reverse(), 1)[0]?.endpointId, "a-id");
});

test("capIndexRows: non-finite deliveredCount sorts as 0", () => {
  const bad = { ...altRow("b", "https://b.example/x", "b.example", "2026-12-01T00:00:00Z"), deliveredCount: Number.NaN };
  const one = { ...altRow("a", "https://a.example/x", "a.example", "2026-12-01T00:00:00Z"), deliveredCount: 1 };
  assert.equal(capIndexRows([bad, one], 1)[0]?.endpointId, "a");
  assert.equal(capIndexRows([one, bad], 1)[0]?.endpointId, "a");
});

test("related listings: equal template scores order by observatory id in either input order", () => {
  const near: NearListingRow[] = [
    {
      observatory_id: "bbb",
      resource_key: "api.example/v1/:id",
      url: "https://api.example/v1/zzz",
      method: "GET",
      network: null,
    },
    {
      observatory_id: "aaa",
      resource_key: "api.example/v1/:id",
      url: "https://api.example/v1/aaa",
      method: "GET",
      network: null,
    },
  ];
  const ids = (rows: NearListingRow[]) =>
    rankNearListings("https://api.example/v1/tokens", "GET", rows)
      .filter((x) => x.relation === "path_template")
      .map((x) => x.row.observatory_id);
  assert.deepEqual(ids(near), ["aaa", "bbb"]);
  assert.deepEqual(ids([...near].reverse()), ["aaa", "bbb"]);
});

test("leaderboard: non-finite trustScore sorts as 0, then identity", () => {
  const nan = lb("agent-z", Number.NaN);
  const zero = lb("agent-a", 0);
  const high = lb("agent-m", 10);
  const order = (rows: LeaderboardRow[]) => [...rows].sort(compareLeaderboardRows).map((r) => r.identity);
  assert.deepEqual(order([nan, high, zero]), ["agent-m", "agent-a", "agent-z"]);
  assert.deepEqual(order([zero, nan, high]), ["agent-m", "agent-a", "agent-z"]);
});

test("lookalike: same similarity, time, and url keep id order in either input order", () => {
  const rows = [
    { similarity: 1, first_seen_at: "2026-12-01T00:00:00Z", resource_url: "https://same.example/x", id: "b" },
    { similarity: 1, first_seen_at: "2026-12-01T00:00:00Z", resource_url: "https://same.example/x", id: "a" },
  ];
  const top = (list: typeof rows) => [...list].sort(compareLookalikeRows).slice(0, 1)[0]?.id;
  assert.equal(top(rows), "a");
  assert.equal(top([...rows].reverse()), "a");
});

test("lookalike: non-finite similarity sorts as 0", () => {
  const rows = [
    { similarity: Number.NaN, first_seen_at: "2026-12-01T00:00:00Z", resource_url: "https://a.example/x", id: "a" },
    { similarity: 1, first_seen_at: "2020-01-01T00:00:00Z", resource_url: "https://z.example/x", id: "z" },
  ];
  const top = (list: typeof rows) => [...list].sort(compareLookalikeRows).slice(0, 1)[0]?.id;
  assert.equal(top(rows), "z");
  assert.equal(top([...rows].reverse()), "z");
});

test("byCloseness: equal scores order by observatory id in either input order", () => {
  const rows = [
    { observatory_id: "b", url: "https://host.example/same-path" },
    { observatory_id: "a", url: "https://host.example/same-path" },
  ];
  const ids = (list: typeof rows) => byCloseness("https://host.example/asked", list).map((r) => r.observatory_id);
  assert.deepEqual(ids(rows), ["a", "b"]);
  assert.deepEqual(ids([...rows].reverse()), ["a", "b"]);
});

test("capIndexRows: invalid delivery time sorts as epoch, not as a string", () => {
  const bad = altRow("z", "https://z.example/x", "z.example", "nope");
  const newer = altRow("a", "https://a.example/x", "a.example", "2026-12-01T00:00:00Z");
  assert.equal(capIndexRows([bad, newer], 1)[0]?.endpointId, "a");
  assert.equal(capIndexRows([newer, bad], 1)[0]?.endpointId, "a");
});

test("verified payee: verified_at alone is not a delivery", () => {
  const onlyVerified = { verified_at: "2026-12-01T00:00:00.000Z", network: "z", pay_to: "0x2" };
  assert.equal(verifiedPayToByNetworkOf([onlyVerified], 1).length, 0);
});

test("verified payee: same attempted_at keeps the larger purchase id, not the earlier chain name or address", () => {
  const low = { attempted_at: "2026-12-01T00:00:00.000Z", network: "a", pay_to: "0x1", purchase_row_id: "00000000-0000-4000-8000-000000000001" };
  const high = { attempted_at: "2026-12-01T00:00:00.000Z", network: "z", pay_to: "0x2", purchase_row_id: "00000000-0000-4000-8000-000000000002" };
  const top = (rows: (typeof low)[]) => verifiedPayToByNetworkOf(rows, 1);
  assert.equal(top([low, high])[0]?.pay_to, "0x2");
  assert.equal(top([high, low])[0]?.pay_to, "0x2");
  assert.deepEqual(Object.keys(top([low, high])[0]!).sort(), ["network", "pay_to", "purchase_id", "verified_at"]);
});

const listing = (resourceKey: string, delivered30d: number, lastAttemptAt: string | null) =>
  ({
    resourceKey,
    delivered30d,
    lastAttemptAt,
    observatoryId: resourceKey,
    paidAttempts30d: 1,
    resultUnseen30d: 0,
  }) as FindListing;

test("find listing: non-finite delivered30d sorts as 0 in either input order", () => {
  const nan = { ...listing("b", Number.NaN, "2026-12-01T00:00:00Z"), paidAttempts30d: 0 };
  const one = { ...listing("a", 1, "2026-12-01T00:00:00Z"), paidAttempts30d: 0 };
  const keys = (rows: FindListing[]) => [...rows].sort((a, b) => cmpListing(a, b)).map((r) => r.resourceKey);
  assert.deepEqual(keys([nan, one]), ["a", "b"]);
  assert.deepEqual(keys([one, nan]), ["a", "b"]);
});

test("find listing: non-finite lastAttemptAt sorts as epoch 0", () => {
  const bad = listing("m", 1, "nope");
  const epoch = listing("a", 1, "1970-01-01T00:00:00.000Z");
  const keys = (rows: FindListing[]) => [...rows].sort((a, b) => cmpListing(a, b)).map((r) => r.resourceKey);
  assert.deepEqual(keys([bad, epoch]), ["a", "m"]);
  assert.deepEqual(keys([epoch, bad]), ["a", "m"]);
});
