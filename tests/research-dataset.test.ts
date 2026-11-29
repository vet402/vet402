// F20: research dataset determinism and dictionary parity.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXPORT_CSV_COLUMNS } from "@/lib/observatory/export-columns";
import { buildMonthlyFreezeSummary, serializeMonthlyLedgerExportBody } from "@/lib/observatory/monthly-freeze";
import {
  buildExportColumnDictionary,
  dictionaryColumnNames,
} from "@/lib/research-dataset/column-dictionary";
import {
  RESEARCH_STATUS_MISSING_FREEZE,
  buildResearchBundle,
  fetchPublicResearchMonthInputs,
  parseHalfYearPeriod,
  parseResearchPeriod,
  researchPeriodFromMonths,
  researchPublicationGuard,
} from "@/lib/research-dataset/package-period";
import type { MonthlyPackageInput } from "@/lib/reports/package-month";
import { headerLineOfCsv } from "@/lib/reports/package-month";
import { assertPublicEnglishSurface } from "@/lib/v4/public-english";

const FROZEN_AT = "2026-11-01T00:10:00.000Z";

const sampleRow = {
  attempted_at: "2026-10-01T12:00:00Z",
  resource_key: "a.example/api",
  network: "eip155:8453",
  status: "settled",
  amount_units: "1000",
  spent_units: "1000",
  tx_hash: "0xaa",
  http_status_paid: 200,
  latency_ms: 80,
  l2_schema: "pass",
  held_reason: "",
  request_body: "none",
  request_body_sha256: "",
  settlement_source: "seller_claim",
  request_query: "",
  request_query_sha256: "",
  confirmed_units: "1000",
  purchase_id: "00000000-0000-4000-8000-000000000001",
  l2_reading: "pass",
  response_sha256: "abc",
  response_bytes: "12",
} as const;

function monthInput(month: string, purchaseSuffix: string): MonthlyPackageInput {
  const row = {
    ...sampleRow,
    attempted_at: `${month}-15T12:00:00Z`,
    purchase_id: `00000000-0000-4000-8000-${purchaseSuffix.padStart(12, "0")}`,
  };
  const summary = { ...buildMonthlyFreezeSummary(month, [row], EXPORT_CSV_COLUMNS), frozenAt: FROZEN_AT };
  return {
    summary,
    csvBody: serializeMonthlyLedgerExportBody([row], EXPORT_CSV_COLUMNS),
    deliveredPurchaseIds: new Set([row.purchase_id]),
  };
}

function h2MiniInputs(): MonthlyPackageInput[] {
  return ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"].map((m, i) => monthInput(m, String(i + 1)));
}

function q4MiniInputs(): MonthlyPackageInput[] {
  return ["2026-10", "2026-11", "2026-12"].map((m, i) => monthInput(m, String(10 + i)));
}

test("parseResearchPeriod accepts quarters and ranges", () => {
  const q4 = parseResearchPeriod("2026-Q4");
  assert.equal(q4.ok, true);
  if (q4.ok) assert.deepEqual(q4.period.months, ["2026-10", "2026-11", "2026-12"]);
  const range = parseResearchPeriod("2026-10..2026-12");
  assert.equal(range.ok, true);
  if (range.ok) assert.deepEqual(range.period.months, q4.ok ? q4.period.months : []);
  const fromTo = researchPeriodFromMonths("2026-10", "2026-12");
  assert.equal(fromTo.ok, true);
  if (fromTo.ok) assert.equal(fromTo.period.id, "2026-10..2026-12");
  assert.equal(parseResearchPeriod("2026-Q5").ok, false);
  assert.equal(parseResearchPeriod("2026-12..2026-10").ok, false);
});

test("parseHalfYearPeriod accepts H1 and H2 only", () => {
  const h2 = parseHalfYearPeriod("2026-H2");
  assert.equal(h2.ok, true);
  if (h2.ok) {
    assert.deepEqual(h2.period.months, ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
  }
  assert.equal(parseHalfYearPeriod("2025-H1").ok, false);
  assert.equal(parseHalfYearPeriod("2100-H2").ok, true);
  assert.equal(parseHalfYearPeriod("2101-H1").ok, false);
  assert.equal(parseHalfYearPeriod("2026-Q4").ok, false);
});

test("data dictionary columns match EXPORT_CSV_COLUMNS", () => {
  const dict = buildExportColumnDictionary();
  assert.deepEqual(dictionaryColumnNames(dict), [...EXPORT_CSV_COLUMNS]);
});

test("same inputs yield the same bundle sha256", () => {
  const period = parseHalfYearPeriod("2026-H2");
  assert.equal(period.ok, true);
  if (!period.ok) return;
  const builtAt = "2026-11-29T10:00:00.000Z";
  const inputs = h2MiniInputs();
  const a = buildResearchBundle(period.period, inputs, { builtAt, retrievedAt: builtAt });
  const b = buildResearchBundle(period.period, inputs, { builtAt, retrievedAt: builtAt });
  assert.deepEqual(a.fileSha256, b.fileSha256);
  for (const key of Object.keys(a.files)) {
    assert.equal(a.files[key], b.files[key]);
  }
});

test("CSV header matches data-dictionary.json", () => {
  const period = parseHalfYearPeriod("2026-H2");
  assert.equal(period.ok, true);
  if (!period.ok) return;
  const bundle = buildResearchBundle(period.period, h2MiniInputs(), {
    builtAt: "2026-11-29T10:00:00.000Z",
    retrievedAt: "2026-11-29T10:00:00.000Z",
  });
  const csv = bundle.files["vet402-research-ledger-2026-H2.csv"]!;
  const dict = JSON.parse(bundle.files["data-dictionary.json"]!) as { columns: { name: string }[] };
  assert.deepEqual(headerLineOfCsv(csv).split(","), dict.columns.map((c) => c.name));
});

test("README and REPRODUCE prose follow public English rules", () => {
  const period = parseHalfYearPeriod("2026-H2");
  assert.equal(period.ok, true);
  if (!period.ok) return;
  const bundle = buildResearchBundle(period.period, h2MiniInputs(), {
    builtAt: "2026-11-29T10:00:00.000Z",
    retrievedAt: "2026-11-29T10:00:00.000Z",
  });
  assert.doesNotThrow(() => assertPublicEnglishSurface(bundle.files["README.md"]!));
  assert.doesNotThrow(() => assertPublicEnglishSurface(bundle.files["REPRODUCE.md"]!));
  assert.match(bundle.files["README.md"]!, /CC BY 4\.0/);
  assert.match(bundle.files["README.md"]!, /LICENSE-DATA/);
  assert.match(bundle.files["README.md"]!, /does not include revenue/);
});

test("months-dir CLI writes a bundle with six monthly files merged", () => {
  const monthsDir = mkdtempSync(join(tmpdir(), "research-months-"));
  const outRoot = mkdtempSync(join(tmpdir(), "research-out-"));
  try {
    for (const input of h2MiniInputs()) {
      writeFileSync(
        join(monthsDir, `${input.summary.month}.json`),
        JSON.stringify({
          summary: input.summary,
          csvBody: input.csvBody,
          deliveredPurchaseIds: [...input.deliveredPurchaseIds],
        }),
      );
    }
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/research/package-period.ts",
        "2026-H2",
        "--months-dir",
        monthsDir,
        "--out",
        outRoot,
        "--trust-frozen",
      ],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: undefined, POSTGRES_URL: undefined },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const printed = JSON.parse(result.stdout) as { rowCount: number; ledgerContentSha256: string };
    assert.equal(printed.rowCount, 6);
    assert.equal(printed.ledgerContentSha256.length, 64);
    const summary = JSON.parse(readFileSync(join(outRoot, "2026-H2", "summary.json"), "utf8")) as {
      rowCount: number;
      ledgerContentSha256: string;
    };
    assert.equal(summary.rowCount, printed.rowCount);
    assert.equal(summary.ledgerContentSha256, printed.ledgerContentSha256);
    const sums = readFileSync(join(outRoot, "2026-H2", "SHA256SUMS"), "utf8");
    assert.match(sums, /^[0-9a-f]{64}  2026-H2\//m);
  } finally {
    rmSync(monthsDir, { recursive: true, force: true });
    rmSync(outRoot, { recursive: true, force: true });
  }
});

test("docs/research-dataset.md follows public English rules", () => {
  const text = readFileSync(join(process.cwd(), "docs/research-dataset.md"), "utf8");
  assert.doesNotThrow(() => assertPublicEnglishSurface(text));
  assert.match(text, /owner approval/);
  assert.match(text, /2026-Q4/);
  assert.match(text, /2026-10/);
});

test("SHA256SUMS digests match file bytes", () => {
  const period = parseHalfYearPeriod("2026-H2");
  if (!period.ok) return;
  const bundle = buildResearchBundle(period.period, h2MiniInputs(), {
    builtAt: "2026-11-29T10:00:00.000Z",
  });
  const sums = bundle.files["SHA256SUMS"]!;
  for (const line of sums.split("\n")) {
    if (!line.trim()) continue;
    const m = /^([0-9a-f]{64})  (.+)$/.exec(line);
    assert.ok(m);
    const rel = m![2]!.replace(/^2026-H2\//, "");
    const text = bundle.files[rel]!;
    const got = createHash("sha256").update(text, "utf8").digest("hex");
    assert.equal(got, m![1]);
  }
});

test("a rebuild at another time keeps every hashed file and SHA256SUMS", () => {
  const period = parseHalfYearPeriod("2026-H2");
  if (!period.ok) throw new Error("period");
  const inputs = h2MiniInputs();
  const a = buildResearchBundle(period.period, inputs, {
    builtAt: "2027-01-02T00:00:00.000Z",
    retrievedAt: "2027-01-02T00:00:00.000Z",
    stateAtClose: { probes: 1 },
  });
  const b = buildResearchBundle(period.period, inputs, {
    builtAt: "2027-03-09T12:34:56.000Z",
    retrievedAt: "2027-03-09T12:34:56.000Z",
    stateAtClose: { probes: 2 },
  });
  assert.equal(a.files["SHA256SUMS"], b.files["SHA256SUMS"]);
  assert.deepEqual(a.fileSha256, b.fileSha256);
  assert.notEqual(a.files["retrieval.json"], b.files["retrieval.json"]);
  assert.ok(!a.files["SHA256SUMS"]!.includes("retrieval.json"));
  assert.ok(!("retrieval.json" in a.fileSha256));
  assert.match(a.files["REPRODUCE.md"]!, /Rebuild before 2027-07-02/);
  assert.match(a.files["REPRODUCE.md"]!, /owner approval/);
});

test("withheld rows drop resource_key for a seller with no delivery", () => {
  const period = parseHalfYearPeriod("2026-H2");
  if (!period.ok) throw new Error("period");
  const inputs = h2MiniInputs().map((input, i) =>
    i === 0 ? { ...input, deliveredPurchaseIds: new Set<string>() } : input,
  );
  const bundle = buildResearchBundle(period.period, inputs, { builtAt: "2027-01-02T00:00:00.000Z" });
  const csv = bundle.files["vet402-research-ledger-2026-H2.csv"]!;
  const lines = csv.trim().split("\n");
  const rkIdx = lines[0]!.split(",").indexOf("resource_key");
  assert.equal(lines[1]!.split(",")[rkIdx], "");
  assert.equal(lines[2]!.split(",")[rkIdx], "a.example/api");
  assert.equal(bundle.summary.monthlyFreezes[0]!.rowsWithheldResourceKey, 1);
});

test("bundle carries no revenue or KPI fields", () => {
  const period = parseHalfYearPeriod("2026-H2");
  if (!period.ok) throw new Error("period");
  const bundle = buildResearchBundle(period.period, h2MiniInputs(), { builtAt: "2027-01-02T00:00:00.000Z" });
  for (const [rel, text] of Object.entries(bundle.files)) {
    if (rel === "README.md") continue;
    assert.doesNotMatch(text, /revenue|mrr|subscriber|arr_/i, rel);
  }
});

test("--fetch stops on a month that is past due with no freeze, waits on one not yet due", async () => {
  const period = parseHalfYearPeriod("2026-H2");
  if (!period.ok) throw new Error("period");
  const notFound: typeof fetch = async () => new Response("not found", { status: 404 });
  const pastDue = await fetchPublicResearchMonthInputs(period.period, "https://example.test", notFound, new Date("2027-03-01T00:00:00Z"));
  assert.deepEqual(pastDue, { ok: false, status: RESEARCH_STATUS_MISSING_FREEZE, month: "2026-07" });
  const early = await fetchPublicResearchMonthInputs(period.period, "https://example.test", notFound, new Date("2026-07-15T00:00:00Z"));
  assert.deepEqual(early, { ok: false, status: "not_frozen_yet", month: "2026-07" });
});

test("publication guard holds while any month is open or before its publication time", () => {
  const period = parseHalfYearPeriod("2026-H2");
  if (!period.ok) throw new Error("period");
  assert.equal(researchPublicationGuard(period.period, new Date("2026-11-29T00:00:00Z")).ok, false);
  assert.equal(researchPublicationGuard(period.period, new Date("2027-03-01T00:00:00Z")).ok, true);
});

test("Q4 bundle uses three months and package-period CLI", () => {
  const monthsDir = mkdtempSync(join(tmpdir(), "research-q4-months-"));
  const outRoot = mkdtempSync(join(tmpdir(), "research-q4-out-"));
  try {
    for (const input of q4MiniInputs()) {
      writeFileSync(
        join(monthsDir, `${input.summary.month}.json`),
        JSON.stringify({
          summary: input.summary,
          csvBody: input.csvBody,
          deliveredPurchaseIds: [...input.deliveredPurchaseIds],
        }),
      );
    }
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/research/package-period.ts",
        "2026-Q4",
        "--months-dir",
        monthsDir,
        "--out",
        outRoot,
        "--trust-frozen",
      ],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: undefined, POSTGRES_URL: undefined },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    const summary = JSON.parse(readFileSync(join(outRoot, "2026-Q4", "summary.json"), "utf8")) as { rowCount: number };
    assert.equal(summary.rowCount, 3);
  } finally {
    rmSync(monthsDir, { recursive: true, force: true });
    rmSync(outRoot, { recursive: true, force: true });
  }
});

test("CLI --fetch before the period closes writes nothing and exits 0", () => {
  const outRoot = mkdtempSync(join(tmpdir(), "research-out-"));
  try {
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/research/package-half-year.ts", "2100-H2", "--fetch", "--origin", "http://127.0.0.1:9", "--out", outRoot],
      { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, DATABASE_URL: undefined, POSTGRES_URL: undefined } },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /未凍結/);
    assert.deepEqual(readdirSync(outRoot), []);
  } finally {
    rmSync(outRoot, { recursive: true, force: true });
  }
});

test("--fetch names a past-due month with no freeze even while a later month is open", async () => {
  const period = parseHalfYearPeriod("2026-H2");
  if (!period.ok) throw new Error("period");
  const requested: string[] = [];
  const notFound: typeof fetch = async (input) => {
    requested.push(String(input));
    return new Response("not found", { status: 404 });
  };
  const result = await fetchPublicResearchMonthInputs(period.period, "https://example.test", notFound, new Date("2026-11-29T00:00:00Z"));
  assert.deepEqual(result, { ok: false, status: RESEARCH_STATUS_MISSING_FREEZE, month: "2026-07" });
  assert.deepEqual(requested, ["https://example.test/api/v1/reports/2026-07.json"]);
});

test("--fetch never requests a month before its publication time", async () => {
  const period = parseResearchPeriod("2026-Q4");
  if (!period.ok) throw new Error("period");
  const requested: string[] = [];
  const notFound: typeof fetch = async (input) => {
    requested.push(String(input));
    return new Response("not found", { status: 404 });
  };
  const result = await fetchPublicResearchMonthInputs(period.period, "https://example.test", notFound, new Date("2026-10-15T00:00:00Z"));
  assert.deepEqual(result, { ok: false, status: "not_frozen_yet", month: "2026-10" });
  assert.deepEqual(requested, []);
});

// ---- 2026-11-30: 配達の 3 列を持つ凍結 ----
import { MONTHLY_FREEZE_COLUMNS_WITH_DELIVERY } from "@/lib/observatory/monthly-freeze";
import { deliveredPurchaseIdsOfFreeze } from "@/lib/reports/package-month";

function deliveryMonthInput(month: string, purchaseSuffix: string, delivery = "delivered"): MonthlyPackageInput {
  const row = {
    ...sampleRow,
    attempted_at: `${month}-15T12:00:00Z`,
    purchase_id: `00000000-0000-4000-8000-${purchaseSuffix.padStart(12, "0")}`,
    delivery,
    delivery_reason: delivery === "delivered" ? "" : "settled_4xx",
    payload_non_empty: "true",
  };
  const summary = { ...buildMonthlyFreezeSummary(month, [row], MONTHLY_FREEZE_COLUMNS_WITH_DELIVERY), frozenAt: FROZEN_AT };
  const csvBody = serializeMonthlyLedgerExportBody([row], MONTHLY_FREEZE_COLUMNS_WITH_DELIVERY);
  return { summary, csvBody, deliveredPurchaseIds: deliveredPurchaseIdsOfFreeze(csvBody, MONTHLY_FREEZE_COLUMNS_WITH_DELIVERY) };
}

const builtAt = "2026-11-29T10:00:00.000Z";

test("all months carry delivery columns: the bundle keeps them, the dictionary names them, no rebuild deadline", () => {
  const period = parseResearchPeriod("2027-Q1");
  assert.equal(period.ok, true);
  if (!period.ok) return;
  const inputs = ["2027-01", "2027-02", "2027-03"].map((m, i) => deliveryMonthInput(m, String(30 + i), i === 1 ? "not_established" : "delivered"));
  const bundle = buildResearchBundle(period.period, inputs, { builtAt, retrievedAt: builtAt });
  const csv = bundle.files["vet402-research-ledger-2027-Q1.csv"]!;
  const header = headerLineOfCsv(csv).split(",");
  assert.deepEqual(header, [...MONTHLY_FREEZE_COLUMNS_WITH_DELIVERY]);
  const dict = JSON.parse(bundle.files["data-dictionary.json"]!) as { columns: { name: string }[] };
  assert.deepEqual(dict.columns.map((c) => c.name), header);
  assert.deepEqual(dictionaryColumnNames(buildExportColumnDictionary({ withDelivery: true })), header);
  const methodology = JSON.parse(bundle.files["methodology.json"]!) as { export_columns: string[] };
  assert.deepEqual(methodology.export_columns, header);
  // 2 か月目は凍結で not_established なので、その売り手の resource_key は空。
  const lines = csv.trimEnd().split("\n").slice(1);
  assert.equal(lines.length, 3);
  assert.equal(lines[1]!.split(",")[1], "");
  assert.equal(lines[0]!.split(",")[1], sampleRow.resource_key);
  const reproduce = bundle.files["REPRODUCE.md"]!;
  assert.match(reproduce, /does not depend on the 366-day delivery feed/);
  assert.doesNotMatch(reproduce, /Rebuild before/);
  assert.doesNotThrow(() => assertPublicEnglishSurface(reproduce));
});

test("a period that mixes old and new freezes uses the 21 export columns for every month", () => {
  const period = parseResearchPeriod("2026-Q4");
  assert.equal(period.ok, true);
  if (!period.ok) return;
  const inputs = [monthInput("2026-10", "40"), deliveryMonthInput("2026-11", "41"), deliveryMonthInput("2026-12", "42")];
  const bundle = buildResearchBundle(period.period, inputs, { builtAt, retrievedAt: builtAt });
  const csv = bundle.files["vet402-research-ledger-2026-Q4.csv"]!;
  assert.deepEqual(headerLineOfCsv(csv).split(","), [...EXPORT_CSV_COLUMNS]);
  for (const line of csv.trimEnd().split("\n").slice(1)) {
    assert.equal(line.split(",").length, EXPORT_CSV_COLUMNS.length);
  }
  // 新しい月の行は、配達の列を除けば 21 列の凍結と同じ行になる。
  const plain = monthInput("2026-11", "41");
  assert.equal(csv.split("\n")[2], plain.csvBody.trimEnd());
  assert.match(bundle.files["REPRODUCE.md"]!, /Rebuild before/);
});
