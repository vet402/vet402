// Research dataset bundles (F20). Read-only. Public inputs only.
import { createHash } from "node:crypto";
import { RESEARCH_DATASET_RULES_AT, rulesVersionAt } from "@/lib/decision/rules-version";
import { EXPORT_CSV_COLUMNS } from "@/lib/observatory/export-columns";
import {
  MONTHLY_FREEZE_COLUMNS_WITH_DELIVERY,
  MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET,
  monthlyFreezePublicationError,
  parseMonthlyFreezeMonth,
} from "@/lib/observatory/monthly-freeze";
import {
  assertMonthlyPackageColumns,
  assertMonthlyPackageSummary,
  fetchPublicMonthlyFreeze,
  freezeCarriesDelivery,
  headerLineOfCsv,
  splitCsvRecordsRaw,
  publishedCsvWithHeader,
  type MonthlyPackageInput,
  withholdUndeliveredSellers,
} from "@/lib/reports/package-month";
import { operatorCiteLead } from "@/lib/operator";
import {
  DATA_DICTIONARY_SCHEMA,
  buildExportColumnDictionary,
  dictionaryColumnNames,
} from "./column-dictionary";

/** 見出しなしの CSV 本文の各行を、先頭 n 個のセルだけにする（引用符の中のカンマは区切りに数えない）。 */
export function projectCsvBodyToPrefix(body: string, n: number): string {
  const lines = splitCsvRecordsRaw(body).map((cells) => {
    if (cells.length < n) throw new Error(`csv row has ${cells.length} cells, expected at least ${n}`);
    return cells.slice(0, n).join(",");
  });
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

export const RESEARCH_DATASET_SCHEMA = "vet402.research-dataset/1" as const;
export const RESEARCH_METHODOLOGY_SCHEMA = "vet402.research-methodology-ref/1" as const;
export const DEFAULT_RESEARCH_ORIGIN = "https://vet402.com";

export type ResearchPeriodKind = "half" | "quarter" | "range";

export type ResearchPeriod = {
  id: string;
  kind: ResearchPeriodKind;
  months: string[];
  periodStart: string;
  periodEndExclusive: string;
};

const HALF_YEAR_RE = /^(\d{4})-H([12])$/;
const QUARTER_RE = /^(\d{4})-Q([1-4])$/;
const RANGE_RE = /^(\d{4}-\d{2})\.\.(\d{4}-\d{2})$/;

function periodBoundsForMonths(months: readonly string[]): { periodStart: string; periodEndExclusive: string } | null {
  if (months.length === 0) return null;
  const first = parseMonthlyFreezeMonth(months[0]!);
  const last = parseMonthlyFreezeMonth(months[months.length - 1]!);
  if (!first.ok || !last.ok) return null;
  const lastMatch = /^(\d{4})-(\d{2})$/.exec(last.month);
  if (!lastMatch) return null;
  const y = Number(lastMatch[1]);
  const m = Number(lastMatch[2]);
  const endY = m === 12 ? y + 1 : y;
  const endM = m === 12 ? 1 : m + 1;
  const periodEndExclusive = `${String(endY).padStart(4, "0")}-${String(endM).padStart(2, "0")}-01T00:00:00.000Z`;
  const periodStart = `${first.month}-01T00:00:00.000Z`;
  return { periodStart, periodEndExclusive };
}

function enumerateContiguousMonths(startMonth: string, endMonth: string): string[] | null {
  const start = parseMonthlyFreezeMonth(startMonth);
  const end = parseMonthlyFreezeMonth(endMonth);
  if (!start.ok || !end.ok) return null;
  const months: string[] = [];
  let y = Number(start.month.slice(0, 4));
  let m = Number(start.month.slice(5, 7));
  const endY = Number(end.month.slice(0, 4));
  const endM = Number(end.month.slice(5, 7));
  for (;;) {
    const label = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}`;
    if (!parseMonthlyFreezeMonth(label).ok) return null;
    months.push(label);
    if (y === endY && m === endM) break;
    if (y > endY || (y === endY && m > endM)) return null;
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (y < 2026 || y > 2100) return null;
  }
  return months;
}

function calendarHalfMonths(year: number, half: 1 | 2): string[] | null {
  const startMonth = half === 1 ? 1 : 7;
  const endMonth = half === 1 ? 6 : 12;
  const start = `${year}-${String(startMonth).padStart(2, "0")}`;
  const end = `${year}-${String(endMonth).padStart(2, "0")}`;
  return enumerateContiguousMonths(start, end);
}

function calendarQuarterMonths(year: number, quarter: 1 | 2 | 3 | 4): string[] | null {
  const startMonth = (quarter - 1) * 3 + 1;
  const endMonth = quarter * 3;
  const start = `${year}-${String(startMonth).padStart(2, "0")}`;
  const end = `${year}-${String(endMonth).padStart(2, "0")}`;
  return enumerateContiguousMonths(start, end);
}

export function parseResearchPeriod(id: string | null | undefined): { ok: true; period: ResearchPeriod } | { ok: false } {
  if (!id) return { ok: false };
  const text = id.trim();

  const half = HALF_YEAR_RE.exec(text);
  if (half) {
    const year = Number(half[1]);
    const h = Number(half[2]) as 1 | 2;
    if (!Number.isInteger(year) || year < 2026 || year > 2100) return { ok: false };
    const months = calendarHalfMonths(year, h);
    if (!months) return { ok: false };
    const bounds = periodBoundsForMonths(months);
    if (!bounds) return { ok: false };
    return {
      ok: true,
      period: { id: `${year}-H${h}`, kind: "half", months, ...bounds },
    };
  }

  const quarter = QUARTER_RE.exec(text);
  if (quarter) {
    const year = Number(quarter[1]);
    const q = Number(quarter[2]) as 1 | 2 | 3 | 4;
    if (!Number.isInteger(year) || year < 2026 || year > 2100) return { ok: false };
    const months = calendarQuarterMonths(year, q);
    if (!months) return { ok: false };
    const bounds = periodBoundsForMonths(months);
    if (!bounds) return { ok: false };
    return {
      ok: true,
      period: { id: `${year}-Q${q}`, kind: "quarter", months, ...bounds },
    };
  }

  const range = RANGE_RE.exec(text);
  if (range) {
    const months = enumerateContiguousMonths(range[1]!, range[2]!);
    if (!months || months.length === 0) return { ok: false };
    const bounds = periodBoundsForMonths(months);
    if (!bounds) return { ok: false };
    return {
      ok: true,
      period: { id: `${range[1]}..${range[2]}`, kind: "range", months, ...bounds },
    };
  }

  return { ok: false };
}

/** @deprecated Use ResearchPeriod */
export type HalfYearPeriod = ResearchPeriod;

export function parseHalfYearPeriod(id: string | null | undefined): { ok: true; period: HalfYearPeriod } | { ok: false } {
  const parsed = parseResearchPeriod(id);
  if (!parsed.ok) return { ok: false };
  if (parsed.period.kind !== "half") return { ok: false };
  return parsed;
}

export function researchPeriodFromMonths(startMonth: string, endMonth: string): { ok: true; period: ResearchPeriod } | { ok: false } {
  const months = enumerateContiguousMonths(startMonth.trim(), endMonth.trim());
  if (!months || months.length === 0) return { ok: false };
  const id = `${months[0]}..${months[months.length - 1]}`;
  return parseResearchPeriod(id);
}

export function researchLedgerCsvFilename(periodId: string): string {
  return `vet402-research-ledger-${periodId}.csv`;
}

function sha256Utf8(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function sha256SumsLines(rootLabel: string, relPaths: readonly string[], digests: Record<string, string>): string {
  const sorted = [...relPaths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `${sorted.map((rel) => `${digests[rel]}  ${rootLabel}/${rel}`).join("\n")}\n`;
}

export type ResearchBuildExtras = {
  builtAt: string;
  stateAtClose?: unknown;
  retrievedAt?: string | null;
};

/** @deprecated */
export type HalfYearBuildExtras = ResearchBuildExtras;

export type ResearchMonthMeta = {
  month: string;
  contentSha256: string;
  rowCount: number;
  frozenAt: string;
  rowsWithheldResourceKey: number;
  namedSellers: number;
};

/** @deprecated */
export type HalfYearMonthMeta = ResearchMonthMeta;

export type ResearchBuildResult = {
  periodId: string;
  files: Record<string, string>;
  fileSha256: Record<string, string>;
  summary: {
    schema: typeof RESEARCH_DATASET_SCHEMA;
    period: string;
    periodStart: string;
    periodEndExclusive: string;
    months: string[];
    rowCount: number;
    ledgerContentSha256: string;
    monthlyFreezes: ResearchMonthMeta[];
    methodology: { formula_version: string; methodology_url: string };
    license: "CC-BY-4.0";
    sourceFrozenAt: string;
  };
};

/** @deprecated */
export type HalfYearBuildResult = ResearchBuildResult;

/** Written beside the bundle but left out of SHA256SUMS: build time and the live state change on every run. */
export const RESEARCH_RETRIEVAL_FILE = "retrieval.json";

function assertMonthInputsOrdered(period: ResearchPeriod, inputs: readonly MonthlyPackageInput[]): void {
  if (inputs.length !== period.months.length) {
    throw new Error(`expected ${period.months.length} months, got ${inputs.length}`);
  }
  for (let i = 0; i < period.months.length; i++) {
    const want = period.months[i]!;
    const got = inputs[i]!.summary.month;
    if (got !== want) throw new Error(`month slot ${i}: expected ${want}, got ${got}`);
  }
}

function periodBundleLabel(period: ResearchPeriod): string {
  if (period.kind === "half") return "half-year";
  if (period.kind === "quarter") return "quarter";
  return "month-range";
}

export function buildResearchBundle(
  period: ResearchPeriod,
  monthInputs: readonly MonthlyPackageInput[],
  extras: ResearchBuildExtras,
): ResearchBuildResult {
  assertMonthInputsOrdered(period, monthInputs);
  // 2026-11-30: 期間の全部の月が配達の列を持つ凍結なら、束の CSV にも配達の 3 列を残す。1 か月でも古い形が混ざれば
  // 既定の 21 列にそろえる（新しい月の行は先頭の 21 列だけを使う。末尾に足しただけなので先頭は同じ値）。
  const withDelivery = monthInputs.length > 0 && monthInputs.every((m) => freezeCarriesDelivery(m.summary.columns));
  const bundleColumns: readonly string[] = withDelivery ? MONTHLY_FREEZE_COLUMNS_WITH_DELIVERY : EXPORT_CSV_COLUMNS;
  const monthlyFreezes: ResearchMonthMeta[] = [];
  let combinedBody = "";
  let totalRows = 0;

  for (const input of monthInputs) {
    assertMonthlyPackageSummary(input.summary);
    if (typeof input.summary.frozenAt !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(input.summary.frozenAt)) {
      throw new Error(`summary.frozenAt missing for ${input.summary.month}`);
    }
    const digest = sha256Utf8(input.csvBody);
    if (digest !== input.summary.contentSha256) {
      throw new Error(`csvBody sha256 mismatch for ${input.summary.month}`);
    }
    const withheld = withholdUndeliveredSellers(input.csvBody, input.summary.columns, input.deliveredPurchaseIds);
    if (withheld.rows !== input.summary.rowCount) {
      throw new Error(`row count mismatch for ${input.summary.month}`);
    }
    combinedBody += withDelivery || !freezeCarriesDelivery(input.summary.columns)
      ? withheld.csvBody
      : projectCsvBodyToPrefix(withheld.csvBody, EXPORT_CSV_COLUMNS.length);
    totalRows += withheld.rows;
    monthlyFreezes.push({
      month: input.summary.month,
      contentSha256: input.summary.contentSha256,
      rowCount: input.summary.rowCount,
      frozenAt: input.summary.frozenAt,
      rowsWithheldResourceKey: withheld.withheldRows,
      namedSellers: withheld.namedSellers,
    });
  }

  const csvWithHeader = publishedCsvWithHeader(combinedBody, bundleColumns);
  assertMonthlyPackageColumns(headerLineOfCsv(csvWithHeader));
  const dictionary = buildExportColumnDictionary({ withDelivery });
  const dictNames = dictionaryColumnNames(dictionary);
  const headerNames = headerLineOfCsv(csvWithHeader).split(",");
  if (dictNames.length !== headerNames.length || dictNames.some((n, i) => n !== headerNames[i])) {
    throw new Error("data dictionary columns do not match CSV header");
  }

  const ledgerName = researchLedgerCsvFilename(period.id);
  const methodology = {
    schema: RESEARCH_METHODOLOGY_SCHEMA,
    formula_version: rulesVersionAt(RESEARCH_DATASET_RULES_AT),
    methodology_url: "https://vet402.com/observatory/methodology",
    export_columns: [...bundleColumns],
  };

  const summary = {
    schema: RESEARCH_DATASET_SCHEMA,
    period: period.id,
    periodStart: period.periodStart,
    periodEndExclusive: period.periodEndExclusive,
    months: [...period.months],
    rowCount: totalRows,
    ledgerContentSha256: sha256Utf8(csvWithHeader),
    monthlyFreezes,
    methodology: {
      formula_version: rulesVersionAt(RESEARCH_DATASET_RULES_AT),
      methodology_url: methodology.methodology_url,
    },
    license: "CC-BY-4.0" as const,
    sourceFrozenAt: monthlyFreezes.map((m) => m.frozenAt).sort().at(-1)!,
  };

  const monthlyFreezesJson = `${JSON.stringify({ months: monthlyFreezes }, null, 2)}\n`;
  const dataDictionaryJson = `${JSON.stringify(dictionary, null, 2)}\n`;
  const methodologyJson = `${JSON.stringify(methodology, null, 2)}\n`;
  const summaryJson = `${JSON.stringify(summary, null, 2)}\n`;
  const retrievalJson = `${JSON.stringify(
    {
      builtAt: extras.builtAt,
      retrievedAt: extras.retrievedAt ?? null,
      stateAtClose: extras.stateAtClose ?? { note: "not_fetched" },
    },
    null,
    2,
  )}\n`;

  const readme = researchReadme(period, summary, ledgerName);
  const reproduce = reproduceSteps(period, withDelivery);

  const files: Record<string, string> = {
    [ledgerName]: csvWithHeader,
    "summary.json": summaryJson,
    "data-dictionary.json": dataDictionaryJson,
    "methodology.json": methodologyJson,
    "monthly-freezes.json": monthlyFreezesJson,
    "README.md": readme,
    "REPRODUCE.md": reproduce,
  };

  const shaPaths = Object.keys(files).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const digests: Record<string, string> = {};
  for (const rel of shaPaths) digests[rel] = sha256Utf8(files[rel]!);
  files["SHA256SUMS"] = sha256SumsLines(period.id, shaPaths, digests);
  files[RESEARCH_RETRIEVAL_FILE] = retrievalJson;

  const fileSha256: Record<string, string> = {};
  for (const [rel, text] of Object.entries(files)) {
    if (rel !== RESEARCH_RETRIEVAL_FILE) fileSha256[rel] = sha256Utf8(text);
  }

  return { periodId: period.id, files, fileSha256, summary };
}

export const buildHalfYearResearchBundle = buildResearchBundle;

function researchReadme(
  period: ResearchPeriod,
  summary: ResearchBuildResult["summary"],
  ledgerName: string,
): string {
  const monthList = period.months.map((m) => `\`${m}\``).join(", ");
  const bundleKind = periodBundleLabel(period);
  return `# vet402 research dataset: ${period.id}

This directory is a versioned ${bundleKind} bundle of frozen vet402 purchase rows for research and evaluation. The measurements are CC BY 4.0. See LICENSE-DATA in the vet402 repository. Full terms: https://creativecommons.org/licenses/by/4.0/

Attribute the source as: ${operatorCiteLead()} observatory. Dataset ${period.id}, retrieved YYYY-MM-DD. https://vet402.com/api/v1/observatory/export.csv

Use the date you downloaded this bundle as the retrieval date.

## Contents

- \`${ledgerName}\` is the concatenated frozen ledger for UTC months ${monthList}, with one header row. Rows keep the same order as each monthly freeze. \`resource_key\` is left empty on rows of a seller with no delivered row in that month, matching the monthly freeze bundles.
- \`summary.json\` records the period, row count, per-month freeze digests, and the decision \`formula_version\` that applied when the bundle was built.
- \`data-dictionary.json\` lists each CSV column name with meaning and unit (${DATA_DICTIONARY_SCHEMA}).
- \`methodology.json\` links to the public methodology page and pins \`formula_version\`.
- \`monthly-freezes.json\` repeats each month's \`contentSha256\` and \`frozenAt\` from the public monthly freeze API.
- \`REPRODUCE.md\` is the step list to rebuild this bundle from public endpoints.
- \`SHA256SUMS\` is sha256 for every file above. A rebuild from the same frozen months gives the same lines.
- \`retrieval.json\` records when the bundle was built and GET /api/v1/observatory/state at that time. It changes on every build, so \`SHA256SUMS\` leaves it out.

This bundle does not include revenue, MRR, subscriber counts, or other KPI fields.

## Period

- Period: [${summary.periodStart}, ${summary.periodEndExclusive})
- Row count: ${summary.rowCount}
- Ledger sha256: ${summary.ledgerContentSha256}
- Latest monthly freeze (UTC): ${summary.sourceFrozenAt}
- Formula version: ${summary.methodology.formula_version}

Column definitions also appear in \`data-dictionary.json\` and in https://vet402.com/openapi.yaml
`;
}

export function researchRebuildDeadline(period: ResearchPeriod): string {
  const start = Date.parse(period.periodStart);
  return new Date(start + 366 * 86_400_000).toISOString().slice(0, 10);
}

export const halfYearRebuildDeadline = researchRebuildDeadline;

function reproduceSteps(period: ResearchPeriod, withDelivery: boolean): string {
  const periodId = period.id;
  return `# Reproduce the ${periodId} research bundle

These steps read public vet402 endpoints only. They do not use a database connection.

1. Install the vet402 repository at the commit that built this bundle.
2. For each UTC month in the period, confirm the month is frozen: GET https://vet402.com/api/v1/reports/{month}.json returns 200.
3. Run:

\`\`\`bash
npx tsx scripts/research/package-period.ts ${periodId} --fetch
\`\`\`

Optional flags: \`--origin https://vet402.com\` and \`--out dist/research-datasets\`.

4. Compare \`SHA256SUMS\` and \`summary.json\` \`ledgerContentSha256\` with this directory. \`retrieval.json\` is expected to differ.

${
  withDelivery
    ? "Every month in this period was frozen with its delivery columns, so a rebuild reads deliveries from the monthly freezes and does not depend on the 366-day delivery feed."
    : `Rebuild before ${researchRebuildDeadline(period)} (UTC). The public delivery feed covers 366 days, so a later rebuild can no longer see deliveries in the first month and leaves more \`resource_key\` cells empty.`
}
5. Confirm each \`monthly-freezes.json\` entry matches the public monthly freeze \`contentSha256\` and the daily anchor line \`monthly-freeze:v1:{month}:{sha256}\` when present on https://vet402.com/api/v1/observatory/export.csv?days=366.

Zenodo deposition and DOI registration need owner approval before the first upload. See docs/research-dataset.md in the repository.
`;
}

export type ResearchPublicationOutcome =
  | { status: "invalid_period" }
  | { status: typeof MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET; month: string }
  | { status: "built"; result: ResearchBuildResult };

/** @deprecated */
export type HalfYearPublicationOutcome = ResearchPublicationOutcome;

export function researchPublicationGuard(
  period: ResearchPeriod,
  now: Date = new Date(),
  trustFrozen = false,
): { ok: true } | { ok: false; status: typeof MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET; month: string } {
  if (trustFrozen) return { ok: true };
  for (const month of period.months) {
    if (monthlyFreezePublicationError(month, now) !== null) {
      return { ok: false, status: MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET, month };
    }
  }
  return { ok: true };
}

export const halfYearPublicationGuard = researchPublicationGuard;

/** Past its publication time with no public freeze. A build must stop and name the month, not report success. */
export const RESEARCH_STATUS_MISSING_FREEZE = "missing_freeze" as const;

/** @deprecated */
export const HALF_YEAR_STATUS_MISSING_FREEZE = RESEARCH_STATUS_MISSING_FREEZE;

/**
 * Months past their publication time are fetched first, in order. A missing freeze there stops the build and names
 * that month, even when a later month is still open. Only when every due month is frozen does an open month return
 * not_frozen_yet. Months that are not due yet are never fetched.
 */
export async function fetchPublicResearchMonthInputs(
  period: ResearchPeriod,
  origin: string = DEFAULT_RESEARCH_ORIGIN,
  fetchFn: typeof fetch = fetch,
  now: Date = new Date(),
  trustFrozen = false,
): Promise<
  | {
      ok: false;
      status: typeof MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET | typeof RESEARCH_STATUS_MISSING_FREEZE;
      month: string;
    }
  | { ok: true; inputs: MonthlyPackageInput[]; stateAtClose: unknown }
> {
  const inputs: MonthlyPackageInput[] = [];
  const base = origin.replace(/\/$/, "");
  let firstOpen: string | null = null;
  for (const month of period.months) {
    const due = trustFrozen || monthlyFreezePublicationError(month, now) === null;
    if (!due) {
      firstOpen ??= month;
      continue;
    }
    const fetched = await fetchPublicMonthlyFreeze(month, base, fetchFn);
    if (!fetched.ok) return { ok: false, status: RESEARCH_STATUS_MISSING_FREEZE, month };
    inputs.push(fetched.input);
  }
  if (firstOpen) return { ok: false, status: MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET, month: firstOpen };
  const stateRes = await fetchFn(`${base}/api/v1/observatory/state`);
  if (!stateRes.ok) throw new Error(`state fetch failed: HTTP ${stateRes.status}`);
  const stateAtClose = await stateRes.json();
  return { ok: true, inputs, stateAtClose };
}

export const fetchPublicHalfYearMonthInputs = fetchPublicResearchMonthInputs;