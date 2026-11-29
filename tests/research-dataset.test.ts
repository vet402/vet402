// F20: half-year research dataset determinism and dictionary parity.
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
  HALF_YEAR_STATUS_MISSING_FREEZE,
  buildHalfYearResearchBundle,
  fetchPublicHalfYearMonthInputs,
  halfYearPublicationGuard,
  parseHalfYearPeriod,
} from "@/lib/research-dataset/package-half-year";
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

test("parseHalfYearPeriod accepts H1 and H2", () => {
  const h2 = parseHalfYearPeriod("2026-H2");
  assert.equal(h2.ok, true);
  if (h2.ok) {
    assert.deepEqual(h2.period.months, ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
  }
  assert.equal(parseHalfYearPeriod("2025-H1").ok, false);
  assert.equal(parseHalfYearPeriod("2100-H2").ok, true);
  assert.equal(parseHalfYearPeriod("2101-H1").ok, false);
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
  const a = buildHalfYearResearchBundle(period.period, inputs, { builtAt, retrievedAt: builtAt });
  const b = buildHalfYearResearchBundle(period.period, inputs, { builtAt, retrievedAt: builtAt });
  assert.deepEqual(a.fileSha256, b.fileSha256);
  for (const key of Object.keys(a.files)) {
    assert.equal(a.files[key], b.files[key]);
  }
});

test("CSV header matches data-dictionary.json", () => {
  const period = parseHalfYearPeriod("2026-H2");
  assert.equal(period.ok, true);
  if (!period.ok) return;
  const bundle = buildHalfYearResearchBundle(period.period, h2MiniInputs(), {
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
  const bundle = buildHalfYearResearchBundle(period.period, h2MiniInputs(), {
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
        "scripts/research/package-half-year.ts",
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
});

test("SHA256SUMS digests match file bytes", () => {
  const period = parseHalfYearPeriod("2026-H2");
  if (!period.ok) return;
  const bundle = buildHalfYearResearchBundle(period.period, h2MiniInputs(), {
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
  const a = buildHalfYearResearchBundle(period.period, inputs, {
    builtAt: "2027-01-02T00:00:00.000Z",
    retrievedAt: "2027-01-02T00:00:00.000Z",
    stateAtClose: { probes: 1 },
  });
  const b = buildHalfYearResearchBundle(period.period, inputs, {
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
  const bundle = buildHalfYearResearchBundle(period.period, inputs, { builtAt: "2027-01-02T00:00:00.000Z" });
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
  const bundle = buildHalfYearResearchBundle(period.period, h2MiniInputs(), { builtAt: "2027-01-02T00:00:00.000Z" });
  for (const [rel, text] of Object.entries(bundle.files)) {
    if (rel === "README.md") continue;
    assert.doesNotMatch(text, /revenue|mrr|subscriber|arr_/i, rel);
  }
});

test("--fetch stops on a month that is past due with no freeze, waits on one not yet due", async () => {
  const period = parseHalfYearPeriod("2026-H2");
  if (!period.ok) throw new Error("period");
  const notFound: typeof fetch = async () => new Response("not found", { status: 404 });
  const pastDue = await fetchPublicHalfYearMonthInputs(period.period, "https://example.test", notFound, new Date("2027-03-01T00:00:00Z"));
  assert.deepEqual(pastDue, { ok: false, status: HALF_YEAR_STATUS_MISSING_FREEZE, month: "2026-07" });
  const early = await fetchPublicHalfYearMonthInputs(period.period, "https://example.test", notFound, new Date("2026-07-15T00:00:00Z"));
  assert.deepEqual(early, { ok: false, status: "not_frozen_yet", month: "2026-07" });
});

test("publication guard holds while any month is open or before its publication time", () => {
  const period = parseHalfYearPeriod("2026-H2");
  if (!period.ok) throw new Error("period");
  assert.equal(halfYearPublicationGuard(period.period, new Date("2026-11-29T00:00:00Z")).ok, false);
  assert.equal(halfYearPublicationGuard(period.period, new Date("2027-03-01T00:00:00Z")).ok, true);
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
