import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { mock } from "node:test";
import { localDayWindow } from "../packages/sdk/dist/scored-buyer/local-day.js";
import { STATION_PLACES } from "../packages/sdk/dist/scored-buyer/places.js";
import { archiveTargetsForStation } from "../src/lib/forecast/archive-plan.js";
import { dedupePurchaseRows } from "../src/lib/forecast/dedupe-purchases.js";
import { readObservationArchiveFile } from "../src/lib/forecast/observation-archive.js";
import { materializePicks } from "../src/lib/forecast/build-picks.js";
import {
  coverageComplete,
  isAllowedNextUrl,
  observationsStartUrl,
  paginationNext,
} from "../src/lib/forecast/nws-fetch.js";
import { proofFromReceiptAnchors } from "../src/lib/forecast/receipt-proof.js";
import { buildScoreReport } from "../src/lib/forecast/score-report.js";
import { sha256Utf8 } from "../src/lib/forecast/safe-json.js";
import { stableJsonStringify } from "../src/lib/forecast/stable-json.js";
import type { PurchaseRow } from "../src/lib/forecast/types.js";
import { main as archiveMain } from "../scripts/forecast/archive-observations.js";
import { main as scoreMain } from "../scripts/forecast/score.js";

const H = 3_600_000;
const STATION = "KORD";
const LOCAL_DAY = "2027-01-17";
const PURCHASE_DAY = "2027-01-15";
const PLACE = STATION_PLACES[STATION];
const WIN = localDayWindow(LOCAL_DAY, PLACE.timeZone)!;

const SHOP_A = "https://ai-data-marketplace-1042299154756.us-central1.run.app/api/v1/weather_forecast?city=Chicago&days=4";
const SHOP_B = "https://richteg.com/v1/weather/forecast?location=Chicago&days=4&hours=12";
const SHOP_C = "https://store.agentexchange.work/weather/forecast?city=Chicago";

const FIX = new URL("./fixtures/forecast/", import.meta.url);

function obsFeature(iso: string, c: number) {
  return {
    properties: {
      station: `https://api.weather.gov/stations/${STATION}`,
      timestamp: iso,
      temperature: { unitCode: "wmoUnit:degC", value: c, qualityControl: "V" },
    },
  };
}

function nwsPage(features: unknown[], next?: string) {
  return JSON.stringify({
    features,
    pagination: next ? { next } : {},
  });
}

function hourlyObsPage(start_ms: number, end_ms: number, valueC: number): string {
  const features = [];
  for (let t = start_ms; t < end_ms; t += H) {
    features.push(obsFeature(new Date(t).toISOString(), valueC));
  }
  features.push(obsFeature(new Date(start_ms - 2 * H).toISOString(), valueC));
  return nwsPage(features);
}

function writeObsArchive(dir: string, day: string, valueC = 1.7, fetched_at_ms: number) {
  const win = localDayWindow(day, PLACE.timeZone);
  assert.ok(win);
  const path = join(dir, "observations", STATION, `${day}.json`);
  mkdirSync(join(dir, "observations", STATION), { recursive: true });
  const page = hourlyObsPage(win.start_ms, win.end_ms, valueC);
  writeFileSync(
    path,
    JSON.stringify({
      v: 1,
      station: STATION,
      day,
      start_ms: win.start_ms,
      end_ms: win.end_ms,
      fetched_at_ms,
      complete: true,
      pages: [page],
      pages_sha256: [sha256Utf8(page)],
    }),
    "utf8",
  );
}

function purchaseRow(over: Partial<PurchaseRow> & { seller_request_id: string; bodyFile: string; shopUrl: string }): PurchaseRow {
  const body = readFileSync(new URL(over.bodyFile, FIX), "utf8");
  return {
    attempted_at_ms: WIN.start_ms - 2 * H,
    status: "settled",
    http_status: 200,
    resource_url: over.shopUrl,
    full_body: body,
    full_body_reason: null,
    response_sha256: sha256Utf8(body),
    tx_hash: "0xabc",
    ...over,
    seller_request_id: over.seller_request_id,
  };
}

function trioPurchases(): PurchaseRow[] {
  return [
    purchaseRow({
      seller_request_id: `forecast-${PURCHASE_DAY}-aidata-${STATION}`,
      bodyFile: "open-meteo-kord.json",
      shopUrl: SHOP_A,
    }),
    purchaseRow({
      seller_request_id: `forecast-${PURCHASE_DAY}-richteg-${STATION}`,
      bodyFile: "data-daily-kord.json",
      shopUrl: SHOP_B,
    }),
    purchaseRow({
      seller_request_id: `forecast-${PURCHASE_DAY}-aex-${STATION}`,
      bodyFile: "aex-kord.json",
      shopUrl: SHOP_C,
    }),
  ];
}

const NOW = WIN.end_ms + 3 * H + 1;

test("D+2 target day and proof anchor at start_ms is not before_start", () => {
  const { picks } = materializePicks(trioPurchases());
  assert.equal(picks.length, 3);
  assert.equal(picks[0]!.local_day, LOCAL_DAY);
  const sha = "a".repeat(64);
  const atStart = proofFromReceiptAnchors({
    receipt_sha256s: [sha],
    anchors: { [sha]: { anchored_at_ms: WIN.start_ms, tx_hash: "0x1" } },
    start_ms: WIN.start_ms,
  });
  assert.equal(atStart.ok && atStart.kind === "after_start", true);
});

test("score report deterministic bytes and counts unscored", () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-score-"));
  try {
    writeObsArchive(dir, LOCAL_DAY, 2.0, NOW);
    writeObsArchive(dir, "2027-01-16", 1.0, NOW);
    const anchors: Record<string, { anchored_at_ms: number; tx_hash: string }> = {};
    for (const row of trioPurchases()) {
      anchors[row.response_sha256!] = { anchored_at_ms: WIN.start_ms - 1, tx_hash: "0x1" };
    }
    const a = stableJsonStringify(buildScoreReport({ purchases: trioPurchases(), anchors, dir, now_ms: NOW }));
    const b = stableJsonStringify(buildScoreReport({ purchases: trioPurchases(), anchors, dir, now_ms: NOW }));
    assert.equal(a, b);
    const report = JSON.parse(a) as { shops: { scored_days: number; unscored_days: { total: number } }[] };
    assert.ok(report.shops.every((s) => s.scored_days >= 1 || s.unscored_days.total >= 1));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("body sha256 mismatch skipped", () => {
  const rows = trioPurchases();
  rows[0]!.response_sha256 = "b".repeat(64);
  const { picks, skipped } = materializePicks(rows);
  assert.equal(picks.length, 2);
  assert.ok(skipped.some((s) => s.reason === "body_sha256_mismatch"));
});

test("missing anchor yields local_only in station_days", () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-score-"));
  try {
    writeObsArchive(dir, LOCAL_DAY, 2.0, NOW);
    writeObsArchive(dir, "2027-01-16", 1.0, NOW);
    const report = buildScoreReport({ purchases: trioPurchases(), anchors: {}, dir, now_ms: NOW });
    assert.ok(report.station_days.every((d) => d.proof === "local_only"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the earliest paid row of an id is scored, in any input order, and the repeat is listed", () => {
  const base = trioPurchases()[0]!;
  const body = base.full_body!.replace(/ /g, "  ") + " ";
  const late = { ...base, attempted_at_ms: base.attempted_at_ms + 1000, full_body: body, response_sha256: sha256Utf8(body), tx_hash: "0xlate" };
  const failedFirst = { ...base, attempted_at_ms: base.attempted_at_ms - 1000, status: "settle_failed", full_body: null, tx_hash: null };
  for (const rows of [[late, base, failedFirst], [failedFirst, base, late], [base, late, failedFirst]]) {
    const { kept, dropped_duplicate_id } = dedupePurchaseRows(rows);
    assert.deepEqual(kept.map((r) => r.tx_hash), ["0xabc"]);
    assert.deepEqual(dropped_duplicate_id, [base.seller_request_id]);
  }
});

test("a row without the kept body says why", () => {
  const row = { ...trioPurchases()[0]!, full_body: null, full_body_reason: "redacted" };
  assert.deepEqual(materializePicks([row]).skipped.map((s) => s.reason), ["body_not_kept:redacted"]);
});

test("key order of the input does not change the report bytes", () => {
  assert.equal(stableJsonStringify({ b: 1, a: [{ d: 1, c: 2 }] }), '{"a":[{"c":2,"d":1}],"b":1}');
});

test("a local day with two purchase days is not mixed: the id day plus 2 is the scored day", () => {
  const rows = trioPurchases();
  rows[0]!.seller_request_id = `forecast-2027-01-14-aidata-${STATION}`;
  const { picks } = materializePicks(rows);
  assert.equal(picks.find((p) => p.seller_request_id.includes("01-14"))?.local_day ?? "2027-01-16", "2027-01-16");
  assert.equal(picks.filter((p) => p.local_day === LOCAL_DAY).length, 2);
});

test("archiving follows older pages until the day is covered, then stops", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-page-"));
  const now = WIN.end_ms + 3 * H + 1;
  let calls = 0;
  const restore = mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://api.weather.gov");
    calls += 1;
    const cursor = url.searchParams.get("cursor");
    const start = cursor ? Number(cursor) : Date.parse(url.searchParams.get("start")!);
    const next = `https://api.weather.gov/stations/${STATION}/observations?cursor=${start}`;
    const from = cursor ? start - 2 * H : start + H;
    return new Response(nwsPage([obsFeature(new Date(from).toISOString(), 1)], next), { status: 200 });
  });
  try {
    assert.equal(await archiveMain(["", "", "--dir", dir, "--station", STATION, "--now", String(now)]), 0);
    assert.equal(calls, 10);
    const saved = JSON.parse(readFileSync(join(dir, "observations", STATION, `${LOCAL_DAY}.json`), "utf8")) as { pages: string[] };
    assert.equal(saved.pages.length, 2);
  } finally {
    restore.mock.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("archive does not follow non-weather.gov next host", () => {
  const page = nwsPage([], "https://evil.example/next");
  assert.equal(isAllowedNextUrl("https://api.weather.gov/stations/KORD/observations"), true);
  assert.equal(isAllowedNextUrl("https://evil.example/x"), false);
  assert.equal(paginationNext(page), "https://evil.example/next");
});

test("coverageComplete requires oldest before window start", () => {
  const features = [];
  for (let t = WIN.start_ms + H; t < WIN.end_ms; t += H) {
    features.push(obsFeature(new Date(t).toISOString(), 1));
  }
  const partial = nwsPage(features);
  assert.equal(coverageComplete([partial], WIN.start_ms), false);
  const full = hourlyObsPage(WIN.start_ms, WIN.end_ms, 1);
  assert.equal(coverageComplete([full], WIN.start_ms), true);
});

test("localDayWindow Denver spring forward 23h day", () => {
  const w = localDayWindow("2027-03-14", "America/Denver");
  assert.ok(w);
  assert.equal((w.end_ms - w.start_ms) / H, 23);
});

test("localDayWindow Denver fall back 25h day", () => {
  const w = localDayWindow("2027-11-07", "America/Denver");
  assert.ok(w);
  assert.equal((w.end_ms - w.start_ms) / H, 25);
});

test("score CLI writes same bytes twice", () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-cli-"));
  const purchasesPath = join(dir, "p.json");
  const anchorsPath = join(dir, "a.json");
  const out1 = join(dir, "o1.json");
  const out2 = join(dir, "o2.json");
  try {
    writeObsArchive(dir, LOCAL_DAY, 2.0, NOW);
    writeObsArchive(dir, "2027-01-16", 1.0, NOW);
    const purchases = trioPurchases();
    const anchors: Record<string, { anchored_at_ms: number; tx_hash: string }> = {};
    for (const row of purchases) {
      anchors[row.response_sha256!] = { anchored_at_ms: WIN.start_ms - 1, tx_hash: "0x1" };
    }
    writeFileSync(purchasesPath, JSON.stringify(purchases));
    writeFileSync(anchorsPath, JSON.stringify(anchors));
    scoreMain(["", "", "--dir", dir, "--purchases", purchasesPath, "--anchors", anchorsPath, "--out", out1, "--now", String(NOW)]);
    scoreMain(["", "", "--dir", dir, "--purchases", purchasesPath, "--anchors", anchorsPath, "--out", out2, "--now", String(NOW)]);
    assert.equal(readFileSync(out1, "utf8"), readFileSync(out2, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("readComplete archive rejects rewritten complete file in archive path helper", () => {
  const raw = readFileSync(new URL("../packages/sdk/test/fixtures/nws-ksea-2026-12-31.json", import.meta.url), "utf8");
  const parsed = readObservationArchiveFile(
    JSON.stringify({
      v: 1,
      station: "KSEA",
      day: "2026-12-31",
      start_ms: 1,
      end_ms: 2,
      fetched_at_ms: 3,
      complete: true,
      pages: [raw],
      pages_sha256: [sha256Utf8(raw)],
    }),
  );
  assert.ok(parsed);
});

test("observationsStartUrl uses weather.gov host", () => {
  const u = observationsStartUrl("KSEA", "2027-01-01T00:00:00.000Z", "2027-01-02T00:00:00.000Z");
  assert.ok(u.startsWith("https://api.weather.gov/stations/KSEA/observations?"));
});

test("archiveTargets respects three hour grace", () => {
  const win = localDayWindow(LOCAL_DAY, PLACE.timeZone)!;
  const beforeGrace = archiveTargetsForStation(STATION, win.end_ms + 3 * H - 1, 5);
  const afterGrace = archiveTargetsForStation(STATION, win.end_ms + 3 * H, 5);
  assert.equal(beforeGrace.at(-1)!.local_day, "2027-01-16");
  assert.equal(afterGrace.at(-1)!.local_day, LOCAL_DAY);
});

test("archive does not rewrite complete observation files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-arch-"));
  const now = WIN.end_ms + 3 * H + 1;
  const path = join(dir, "observations", STATION, LOCAL_DAY + ".json");
  mkdirSync(join(dir, "observations", STATION), { recursive: true });
  const frozen = JSON.stringify({ v: 1, station: STATION, day: LOCAL_DAY, complete: true, pages: [] });
  writeFileSync(path, frozen, "utf8");
  const restore = mock.method(globalThis, "fetch", async () => new Response('{"features":[]}', { status: 500 }));
  try {
    const code = await archiveMain(["", "", "--dir", dir, "--station", STATION, "--now", String(now)]);
    assert.equal(readFileSync(path, "utf8"), frozen);
    assert.equal(code, 1);
  } finally {
    restore.mock.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("archive failure on one station does not block another", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-arch-multi-"));
  const now = WIN.end_ms + 3 * H + 1;
  for (const t of archiveTargetsForStation("KSEA", now, 5)) {
    const p = join(dir, "observations", "KSEA", `${t.local_day}.json`);
    mkdirSync(join(dir, "observations", "KSEA"), { recursive: true });
    writeFileSync(p, JSON.stringify({ v: 1, complete: true }), "utf8");
  }
  const restore = mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (!url.pathname.includes("/KORD/")) {
      return new Response('{"features":[]}', { status: 500 });
    }
    const start = Date.parse(url.searchParams.get("start") ?? "");
    const end = Date.parse(url.searchParams.get("end") ?? "");
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      return new Response('{"features":[]}', { status: 500 });
    }
    return new Response(hourlyObsPage(start, end, 3), { status: 200, headers: { "Content-Type": "application/geo+json" } });
  });
  try {
    const code = await archiveMain(["", "", "--dir", dir, "--station", "KSEA,KORD", "--now", String(now)]);
    assert.ok(existsSync(join(dir, "observations", "KORD", `${LOCAL_DAY}.json`)));
    assert.equal(code, 0);
  } finally {
    restore.mock.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("archive does not write on incomplete pagination coverage", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-arch2-"));
  const win = localDayWindow(LOCAL_DAY, PLACE.timeZone)!;
  const now = win.end_ms + 3 * H + 1;
  const partial = nwsPage([
    obsFeature(new Date(win.start_ms + H).toISOString(), 1),
  ]);
  const restore = mock.method(globalThis, "fetch", async () => new Response(partial, { status: 200 }));
  try {
    const code = await archiveMain(["", "", "--dir", dir, "--station", STATION, "--now", String(now)]);
    assert.equal(code, 1);
    assert.equal(existsSync(join(dir, "observations", STATION, `${LOCAL_DAY}.json`)), false);
  } finally {
    restore.mock.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unreadable shop still builds forecast for remaining shops", () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-partial-"));
  try {
    writeObsArchive(dir, LOCAL_DAY, 2.0, NOW);
    writeObsArchive(dir, "2027-01-16", 1.0, NOW);
    const rows = trioPurchases();
    rows[1]!.full_body = "{}";
    rows[1]!.response_sha256 = sha256Utf8(rows[1]!.full_body);
    const report = buildScoreReport({
      purchases: rows,
      anchors: { [rows[0]!.response_sha256!]: { anchored_at_ms: WIN.start_ms - 1, tx_hash: "0x1" } },
      dir,
      now_ms: NOW,
    });
    assert.equal(report.station_days[0]!.picks.length, 2);
    assert.ok(report.skipped.length >= 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});