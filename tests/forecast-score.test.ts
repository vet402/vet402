import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { localDayWindow } from "../packages/sdk/dist/scored-buyer/local-day.js";
import { STATION_PLACES } from "../packages/sdk/dist/scored-buyer/places.js";
import { dedupePurchaseRows } from "../src/lib/forecast/dedupe-purchases.js";
import { materializePicks } from "../src/lib/forecast/build-picks.js";
import { proofFromReceiptAnchors } from "../src/lib/forecast/receipt-proof.js";
import { buildScoreReport } from "../src/lib/forecast/score-report.js";
import { sha256Utf8 } from "../src/lib/forecast/safe-json.js";
import { stableJsonStringify } from "../src/lib/forecast/stable-json.js";
import type { PurchaseRow } from "../src/lib/forecast/types.js";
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

const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace(".000Z", "Z");

function saveNamedArchive(stationDir: string, startMs: number, endMs: number, pageTexts: string[]) {
  mkdirSync(stationDir, { recursive: true });
  const body = `${pageTexts.join("\n")}\n`;
  const hash = createHash("sha256").update(body).digest("hex").slice(0, 16);
  const name = `${stamp(startMs)}_${stamp(endMs)}_${hash}.json.gz`;
  writeFileSync(join(stationDir, name), gzipSync(body));
  return join(stationDir, name);
}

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
  for (let t = end_ms - H; t >= start_ms; t -= H) {
    features.push(obsFeature(new Date(t).toISOString(), valueC));
  }
  features.push(obsFeature(new Date(start_ms - 2 * H).toISOString(), valueC));
  return nwsPage(features);
}

function writeObsArchive(archiveRoot: string, day: string, valueC = 1.7) {
  const win = localDayWindow(day, PLACE.timeZone);
  assert.ok(win);
  const graceEnd = win.end_ms + 3 * H;
  const page = hourlyObsPage(win.start_ms, win.end_ms, valueC);
  saveNamedArchive(join(archiveRoot, STATION), win.start_ms, graceEnd, [page]);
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

/** A purchase for the local day before, from the shop whose answer shape is the shortest. */
function dayBefore(): PurchaseRow {
  const row = trioPurchases()[2]!;
  const full_body = row.full_body!.replaceAll(LOCAL_DAY, "2027-01-16");
  return { ...row, seller_request_id: `forecast-2027-01-14-aex-${STATION}`, attempted_at_ms: row.attempted_at_ms - 24 * H, full_body, response_sha256: sha256Utf8(full_body) };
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

test("score report deterministic bytes and counts unscored", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-score-"));
  try {
    writeObsArchive(dir, LOCAL_DAY, 2.0);
    writeObsArchive(dir, "2027-01-16", 1.0);
    const anchors: Record<string, { anchored_at_ms: number; tx_hash: string }> = {};
    for (const row of trioPurchases()) {
      anchors[row.response_sha256!] = { anchored_at_ms: WIN.start_ms - 1, tx_hash: "0x1" };
    }
    const a = stableJsonStringify(await buildScoreReport({ purchases: trioPurchases(), anchors, dir, now_ms: NOW }));
    const b = stableJsonStringify(await buildScoreReport({ purchases: trioPurchases(), anchors, dir, now_ms: NOW }));
    assert.equal(a, b);
    const report = JSON.parse(a) as { shops: { scored_days: number; unscored_days: { total: number } }[] };
    const full = JSON.parse(a) as Awaited<ReturnType<typeof buildScoreReport>>;
    assert.ok(report.shops.every((s) => s.scored_days === 1 && s.unscored_days.total === 0));
    assert.equal(full.station_days[0]!.observed_value_dc, 20);
    for (const p of full.station_days[0]!.picks) assert.equal(p.error_dc, Math.abs(p.value_dc - 20));
    for (const s of full.shops) assert.deepEqual([s.error_dc_count, s.baseline_error_dc_count, s.baseline_error_dc_sum], [1, 1, 10]);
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

test("missing anchor yields local_only in station_days", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-score-"));
  try {
    writeObsArchive(dir, LOCAL_DAY, 2.0);
    writeObsArchive(dir, "2027-01-16", 1.0);
    const report = await buildScoreReport({ purchases: trioPurchases(), anchors: {}, dir, now_ms: NOW });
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

test("key order of the input does not change the report bytes", async () => {
  assert.equal(stableJsonStringify({ b: 1, a: [{ d: 1, c: 2 }] }), '{"a":[{"c":2,"d":1}],"b":1}');
  const dir = mkdtempSync(join(tmpdir(), "fc-order-json-"));
  try {
    writeObsArchive(dir, LOCAL_DAY, 2.0);
    writeObsArchive(dir, "2027-01-16", 1.0);
    const anchors: Record<string, { anchored_at_ms: number; tx_hash: string }> = {};
    for (const row of trioPurchases()) {
      anchors[row.response_sha256!] = { anchored_at_ms: WIN.start_ms - 1, tx_hash: "0x1" };
    }
    const forward = await buildScoreReport({ purchases: trioPurchases(), anchors, dir, now_ms: NOW });
    const backward = await buildScoreReport({ purchases: [...trioPurchases()].reverse(), anchors, dir, now_ms: NOW });
    assert.equal(stableJsonStringify(forward), stableJsonStringify(backward));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a local day with two purchase days is not mixed: the id day plus 2 is the scored day", () => {
  const rows = trioPurchases();
  rows[0]!.seller_request_id = `forecast-2027-01-14-aidata-${STATION}`;
  const { picks } = materializePicks(rows);
  assert.equal(picks.find((p) => p.seller_request_id.includes("01-14"))?.local_day ?? "2027-01-16", "2027-01-16");
  assert.equal(picks.filter((p) => p.local_day === LOCAL_DAY).length, 2);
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

test("score CLI writes same bytes twice", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-cli-"));
  const purchasesPath = join(dir, "p.json");
  const anchorsPath = join(dir, "a.json");
  const out1 = join(dir, "o1.json");
  const out2 = join(dir, "o2.json");
  try {
    writeObsArchive(dir, LOCAL_DAY, 2.0);
    writeObsArchive(dir, "2027-01-16", 1.0);
    const purchases = trioPurchases();
    const anchors: Record<string, { anchored_at_ms: number; tx_hash: string }> = {};
    for (const row of purchases) {
      anchors[row.response_sha256!] = { anchored_at_ms: WIN.start_ms - 1, tx_hash: "0x1" };
    }
    writeFileSync(purchasesPath, JSON.stringify(purchases));
    writeFileSync(anchorsPath, JSON.stringify(anchors));
    await scoreMain(["", "", "--dir", dir, "--purchases", purchasesPath, "--anchors", anchorsPath, "--out", out1, "--now", String(NOW)]);
    await scoreMain(["", "", "--dir", dir, "--purchases", purchasesPath, "--anchors", anchorsPath, "--out", out2, "--now", String(NOW)]);
    assert.equal(readFileSync(out1, "utf8"), readFileSync(out2, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("score CLI rejects a relative archive folder", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-cli-rel-"));
  try {
    await assert.rejects(
      () => scoreMain(["", "", "--dir", "relative/dir", "--purchases", join(dir, "p.json"), "--anchors", join(dir, "a.json"), "--out", join(dir, "o.json")]),
      /--dir must be an absolute path/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("archive end before window grace is incomplete, not unreadable", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-grace-"));
  try {
    const graceEnd = WIN.end_ms + 3 * H;
    const page = hourlyObsPage(WIN.start_ms, WIN.end_ms, 2.0);
    saveNamedArchive(join(dir, STATION), WIN.start_ms, graceEnd - 1, [page]);
    writeObsArchive(dir, "2027-01-16", 1.0);
    const report = await buildScoreReport({ purchases: trioPurchases(), anchors: {}, dir, now_ms: NOW });
    assert.equal(report.station_days[0]!.answer_status, "incomplete");
    assert.equal(report.station_days[0]!.answer_reason, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("unreadable shop still builds forecast for remaining shops", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-partial-"));
  try {
    writeObsArchive(dir, LOCAL_DAY, 2.0);
    writeObsArchive(dir, "2027-01-16", 1.0);
    const rows = trioPurchases();
    rows[1]!.full_body = "{}";
    rows[1]!.response_sha256 = sha256Utf8(rows[1]!.full_body);
    const report = await buildScoreReport({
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

test("a sparse archive page yields gap, not a temperature", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-gap-"));
  try {
    const graceEnd = WIN.end_ms + 3 * H;
    const sparse = nwsPage([obsFeature(new Date(WIN.start_ms).toISOString(), 0)]);
    saveNamedArchive(join(dir, STATION), WIN.start_ms, graceEnd, [sparse]);
    const report = await buildScoreReport({ purchases: trioPurchases(), anchors: {}, dir, now_ms: NOW });
    assert.equal(report.station_days.length, 1);
    assert.equal(report.station_days[0]!.observed_value_dc, null);
    assert.equal(report.station_days[0]!.answer_reason, "gap");
    assert.ok(report.shops.every((s) => s.error_dc_count === 0 && s.unscored_days.total === 1));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("corrupt gzip for a day is answer_unreadable and other days still score", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-bad-gz-"));
  try {
    writeObsArchive(dir, "2027-01-16", 1.0);
    const graceEnd = WIN.end_ms + 3 * H;
    const stationDir = join(dir, STATION);
    mkdirSync(stationDir, { recursive: true });
    const goodBody = `${hourlyObsPage(WIN.start_ms, WIN.end_ms, 2.0)}\n`;
    const hash = createHash("sha256").update(goodBody).digest("hex").slice(0, 16);
    const badName = `${stamp(WIN.start_ms)}_${stamp(graceEnd)}_${hash}.json.gz`;
    writeFileSync(join(stationDir, badName), Buffer.from("not-gzip"));
    const report = await buildScoreReport({ purchases: [...trioPurchases(), dayBefore()], anchors: {}, dir, now_ms: NOW });
    assert.deepEqual(report.station_days.map((d) => [d.local_day, d.answer_status, d.answer_reason, d.observed_value_dc]), [["2027-01-16", "scored", null, 10], [LOCAL_DAY, "answer_unreadable", "answer_unreadable", null]]);
    assert.ok(report.shops.every((s) => s.unscored_days.by_reason.answer_unreadable === 1 && s.scored_days <= 1));
    assert.ok(!JSON.stringify(report).includes(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("missing archive folder yields incomplete for every shop day", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-empty-"));
  try {
    const report = await buildScoreReport({ purchases: trioPurchases(), anchors: {}, dir, now_ms: NOW });
    assert.ok(report.station_days.every((d) => d.answer_status === "incomplete"));
    assert.ok(report.shops.every((s) => s.scored_days === 0 && s.unscored_days.total === 1));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a later archive with corrected values is not picked over the earlier fit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-pick-"));
  try {
    const graceEnd = WIN.end_ms + 3 * H;
    const page20 = hourlyObsPage(WIN.start_ms, WIN.end_ms, 2.0);
    saveNamedArchive(join(dir, STATION), WIN.start_ms, graceEnd, [page20]);
    saveNamedArchive(join(dir, STATION), WIN.start_ms, graceEnd + H, [hourlyObsPage(WIN.start_ms, WIN.end_ms, 99)]);
    writeObsArchive(dir, "2027-01-16", 1.0);
    const report = await buildScoreReport({ purchases: trioPurchases(), anchors: {}, dir, now_ms: NOW });
    assert.equal(report.station_days[0]!.observed_value_dc, 20);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("two shops are compared on a day that both were scored in all three cities", async () => {
  const cities = { KORD: "Chicago", KSEA: "Seattle", KBOS: "Boston" } as const;
  const dir = mkdtempSync(join(tmpdir(), "fc-pair-"));
  try {
    const rows: PurchaseRow[] = [];
    for (const [station, city] of Object.entries(cities) as [keyof typeof cities, string][]) {
      const place = STATION_PLACES[station];
      const win = localDayWindow(LOCAL_DAY, place.timeZone)!;
      const page = hourlyObsPage(win.start_ms, win.end_ms, 2).replaceAll(`stations/${STATION}`, `stations/${station}`);
      saveNamedArchive(join(dir, station), win.start_ms, win.end_ms + 3 * H, [page]);
      for (const row of trioPurchases().slice(1)) {
        const full_body = row.full_body!.replace(String(PLACE.latitude), String(place.latitude)).replace(String(PLACE.longitude), String(place.longitude)).replace(PLACE.timeZone, place.timeZone);
        rows.push({ ...row, full_body, response_sha256: sha256Utf8(full_body), resource_url: row.resource_url!.replace("Chicago", city), seller_request_id: row.seller_request_id.replace(STATION, station) });
      }
    }
    const anchors = Object.fromEntries(rows.map((r) => [r.response_sha256!, { anchored_at_ms: WIN.start_ms - 6 * H, tx_hash: "0x1" }]));
    const now_ms = WIN.end_ms + 12 * H;
    const report = await buildScoreReport({ purchases: rows, anchors, dir, now_ms });
    assert.deepEqual(report.skipped, []);
    assert.deepEqual(report.shops.map((s) => [new URL(s.shop).search, s.scored_days]), [["", 3], ["", 3]]);
    // 4.2 and 6.2 degrees against 2.0, in three cities.
    assert.deepEqual(report.paired.map((p) => p.days.map((d) => d.diff)), [[-60]]);
    const less = await buildScoreReport({ purchases: rows.slice(1), anchors, dir, now_ms });
    assert.deepEqual(less.paired.map((p) => p.days), [[]]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("previous local day missing leaves baseline null but scores the day", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fc-no-base-"));
  try {
    writeObsArchive(dir, LOCAL_DAY, 2.0);
    const report = await buildScoreReport({ purchases: trioPurchases(), anchors: {}, dir, now_ms: NOW });
    assert.equal(report.station_days[0]!.observed_value_dc, 20);
    for (const s of report.shops) assert.equal(s.baseline_error_dc_count, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a repeat without a time never replaces the paid row, and equal times do not depend on the order", () => {
  const real = trioPurchases()[0]!;
  const body = `${real.full_body!} `;
  const noTime = { ...real, attempted_at_ms: null as unknown as number, full_body: body, response_sha256: sha256Utf8(body), tx_hash: "0xnotime" };
  for (const rows of [[real, noTime], [noTime, real]]) {
    assert.deepEqual(dedupePurchaseRows(rows).kept.map((r) => r.tx_hash), ["0xabc"]);
  }
  assert.deepEqual(materializePicks([noTime]).skipped.map((s) => s.reason), ["attempted_at_invalid"]);
  const twin = { ...noTime, attempted_at_ms: real.attempted_at_ms };
  assert.deepEqual(dedupePurchaseRows([real, twin]).kept, dedupePurchaseRows([twin, real]).kept);
});

test("a purchase from another host never counts for the shop its id names", () => {
  const rows = trioPurchases();
  rows[1]!.resource_url = SHOP_A;
  rows[2]!.resource_url = SHOP_C.replace("https:", "http:");
  const { picks, skipped } = materializePicks(rows);
  assert.equal(picks.length, 1);
  assert.deepEqual(skipped.map((s) => s.reason), ["shop_mismatch", "shop_mismatch"]);
});

test("broken rows and a broken anchors file give reasons and a report", async () => {
  const rows = [null, 7, { seller_request_id: 1 }, { ...trioPurchases()[0]!, full_body: 1 }, trioPurchases()[2]!];
  for (const anchors of [null, [], { [trioPurchases()[2]!.response_sha256!]: null }]) {
    const report = await buildScoreReport({ purchases: rows, anchors: anchors as never, dir: "/nonexistent-archive-root", now_ms: NOW });
    assert.deepEqual(report.skipped.map((s) => s.reason), ["id_invalid", "row_invalid", "row_invalid", "body_not_kept:unknown"]);
    assert.deepEqual(report.station_days.map((d) => [d.proof, d.answer_status]), [["local_only", "incomplete"]]);
  }
});
