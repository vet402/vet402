import test from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import {
  assemblePurchasesByDay,
  parsePurchasesByDayDays,
  trailingUtcDays,
} from "@/lib/observatory/purchases-by-day";

test("parsePurchasesByDayDays: default 30, 1..90 valid, out of range or non-integer invalid", () => {
  assert.deepEqual(parsePurchasesByDayDays(null), { ok: true, days: 30 });
  assert.deepEqual(parsePurchasesByDayDays("30"), { ok: true, days: 30 });
  assert.deepEqual(parsePurchasesByDayDays("1"), { ok: true, days: 1 });
  assert.deepEqual(parsePurchasesByDayDays("90"), { ok: true, days: 90 });
  assert.deepEqual(parsePurchasesByDayDays("0"), { ok: false, error: "invalid_days" });
  assert.deepEqual(parsePurchasesByDayDays("91"), { ok: false, error: "invalid_days" });
  assert.deepEqual(parsePurchasesByDayDays("30.0"), { ok: false, error: "invalid_days" });
  assert.deepEqual(parsePurchasesByDayDays("1e2"), { ok: false, error: "invalid_days" });
});

test("trailingUtcDays returns exactly count consecutive UTC dates", () => {
  const days = trailingUtcDays(3, new Date("2026-12-16T15:00:00.000Z"));
  assert.deepEqual(days, ["2026-12-14", "2026-12-15", "2026-12-16"]);
});

test("assemblePurchasesByDay zero-fills missing days and folds network aliases", () => {
  const dayList = ["2026-12-14", "2026-12-15", "2026-12-16"];
  const body = assemblePurchasesByDay(
    [
      { day: "2026-12-15", network: "base", attempts: 2, settled: 1, delivered: 1 },
      { day: "2026-12-15", network: "eip155:8453", attempts: 1, settled: 1, delivered: 0 },
      { day: "2026-12-16", network: "eip155:42220", attempts: 1, settled: 0, delivered: 0 },
    ],
    dayList,
    null,
    "2026-12-16T00:00:00.000Z",
    3,
  );
  assert.equal(body.days, 3);
  const base = body.networks.find((n) => n.label === "Base");
  assert.ok(base, "Base row");
  assert.deepEqual(base!.daily, [
    { date: "2026-12-14", attempts: 0, settled: 0, delivered: 0 },
    { date: "2026-12-15", attempts: 3, settled: 2, delivered: 1 },
    { date: "2026-12-16", attempts: 0, settled: 0, delivered: 0 },
  ]);
  assert.equal(base!.totals.attempts, 3);
  assert.equal(base!.daysWithSettled, 1);
  const celo = body.networks.find((n) => n.label === "Celo");
  assert.ok(celo);
  assert.equal(celo!.daily[2]!.settled, 0);
});

test("assemblePurchasesByDay with network filter returns one chain and zero-filled days", () => {
  const dayList = ["2026-12-15", "2026-12-16"];
  const body = assemblePurchasesByDay(
    [{ day: "2026-12-16", network: "eip155:42220", attempts: 4, settled: 2, delivered: 1 }],
    dayList,
    "celo",
    "2026-12-16T00:00:00.000Z",
    2,
  );
  assert.equal(body.networks.length, 1);
  assert.equal(body.networks[0]!.network, "eip155:42220");
  assert.deepEqual(body.networks[0]!.daily[0], {
    date: "2026-12-15",
    attempts: 0,
    settled: 0,
    delivered: 0,
  });
});

test("assemblePurchasesByDay folds the celo alias and eip155:42220 into one chain, filtered or not", () => {
  const rows = [
    { day: "2026-12-16", network: "celo", attempts: 7, settled: 3, delivered: 3 },
    { day: "2026-12-16", network: "eip155:42220", attempts: 4, settled: 2, delivered: 1 },
  ];
  for (const filter of [null, "eip155:42220"]) {
    const body = assemblePurchasesByDay(rows, ["2026-12-16"], filter, "2026-12-16T00:00:00.000Z", 1);
    assert.equal(body.networks.length, 1);
    assert.equal(body.networks[0]!.network, "eip155:42220");
    assert.deepEqual(body.networks[0]!.daily[0], { date: "2026-12-16", attempts: 11, settled: 5, delivered: 4 });
  }
});

test("GET route: invalid network and invalid days return 400", async () => {
  const { GET } = await import("@/app/api/v1/observatory/purchases-by-day/route");
  const badNet = await GET(new NextRequest("http://localhost/api/v1/observatory/purchases-by-day?network=foo"));
  assert.equal(badNet.status, 400);
  assert.deepEqual(await badNet.json(), { error: "invalid_network" });
  const badDays = await GET(new NextRequest("http://localhost/api/v1/observatory/purchases-by-day?days=0"));
  assert.equal(badDays.status, 400);
  assert.deepEqual(await badDays.json(), { error: "invalid_days" });
});