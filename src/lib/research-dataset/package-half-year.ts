// Half-year research dataset bundles (F20). Read-only. Public inputs only.
import { createHash } from "node:crypto";
import { DECISION_RULES_VERSION } from "@/lib/decision/rules";
import { EXPORT_CSV_COLUMNS } from "@/lib/observatory/export-columns";
import {
  MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET,
  monthlyFreezePublicationError,
  parseMonthlyFreezeMonth,
} from "@/lib/observatory/monthly-freeze";
import {
  assertMonthlyPackageColumns,
  assertMonthlyPackageSummary,
  fetchPublicMonthlyFreeze,
  headerLineOfCsv,
  publishedCsvWithHeader,
  type MonthlyPackageInput,
  withholdUndeliveredSellers,
} from "@/lib/reports/package-month";
import {
  DATA_DICTIONARY_SCHEMA,
  buildExportColumnDictionary,
  dictionaryColumnNames,
} from "./column-dictionary";

export const RESEARCH_DATASET_SCHEMA = "vet402.research-dataset/1" as const;
export const RESEARCH_METHODOLOGY_SCHEMA = "vet402.research-methodology-ref/1" as const;
export const DEFAULT_RESEARCH_ORIGIN = "https://vet402.com";

export type HalfYearPeriod = {
  id: string;
  year: number;
  half: 1 | 2;
  months: string[];
  periodStart: string;
  periodEndExclusive: string;
};

const HALF_YEAR_RE = /^(\d{4})-H([12])$/;

export function parseHalfYearPeriod(id: string | null | undefined): { ok: true; period: HalfYearPeriod } | { ok: false } {
  if (!id) return { ok: false };
  const match = HALF_YEAR_RE.exec(id.trim());
  if (!match) return { ok: false };
  const year = Number(match[1]);
  const half = Number(match[2]) as 1 | 2;
  if (!Number.isInteger(year) || year < 2026 || year > 2100) return { ok: false };
  const startMonth = half === 1 ? 1 : 7;
  const endMonth = half === 1 ? 6 : 12;
  const months: string[] = [];
  for (let m = startMonth; m <= endMonth; m++) {
    const month = `${year}-${String(m).padStart(2, "0")}`;
    const parsed = parseMonthlyFreezeMonth(month);
    if (!parsed.ok) return { ok: false };
    months.push(month);
  }
  const periodStart =
    half === 1 ? `${year}-01-01T00:00:00.000Z` : `${year}-07-01T00:00:00.000Z`;
  const periodEndExclusive =
    half === 1 ? `${year}-07-01T00:00:00.000Z` : `${year + 1}-01-01T00:00:00.000Z`;
  return { ok: true, period: { id: `${year}-H${half}`, year, half, months, periodStart, periodEndExclusive } };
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

export type HalfYearBuildExtras = {
  builtAt: string;
  stateAtClose?: unknown;
  retrievedAt?: string | null;
};

export type HalfYearMonthMeta = {
  month: string;
  contentSha256: string;
  rowCount: number;
  frozenAt: string;
  rowsWithheldResourceKey: number;
  namedSellers: number;
};

export type HalfYearBuildResult = {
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
    monthlyFreezes: HalfYearMonthMeta[];
    methodology: { formula_version: string; methodology_url: string };
    license: "CC-BY-4.0";
    /** Latest monthly frozenAt in the period. Fixed by the inputs, so the hashed files rebuild byte for byte. */
    sourceFrozenAt: string;
  };
};

/** Written beside the bundle but left out of SHA256SUMS: build time and the live state change on every run. */
export const RESEARCH_RETRIEVAL_FILE = "retrieval.json";

function assertMonthInputsOrdered(period: HalfYearPeriod, inputs: readonly MonthlyPackageInput[]): void {
  if (inputs.length !== period.months.length) {
    throw new Error(`expected ${period.months.length} months, got ${inputs.length}`);
  }
  for (let i = 0; i < period.months.length; i++) {
    const want = period.months[i]!;
    const got = inputs[i]!.summary.month;
    if (got !== want) throw new Error(`month slot ${i}: expected ${want}, got ${got}`);
  }
}

export function buildHalfYearResearchBundle(
  period: HalfYearPeriod,
  monthInputs: readonly MonthlyPackageInput[],
  extras: HalfYearBuildExtras,
): HalfYearBuildResult {
  assertMonthInputsOrdered(period, monthInputs);
  const monthlyFreezes: HalfYearMonthMeta[] = [];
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
    combinedBody += withheld.csvBody;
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

  const csvWithHeader = publishedCsvWithHeader(combinedBody, EXPORT_CSV_COLUMNS);
  assertMonthlyPackageColumns(headerLineOfCsv(csvWithHeader));
  const dictionary = buildExportColumnDictionary();
  const dictNames = dictionaryColumnNames(dictionary);
  const headerNames = headerLineOfCsv(csvWithHeader).split(",");
  if (dictNames.length !== headerNames.length || dictNames.some((n, i) => n !== headerNames[i])) {
    throw new Error("data dictionary columns do not match CSV header");
  }

  const ledgerName = researchLedgerCsvFilename(period.id);
  const methodology = {
    schema: RESEARCH_METHODOLOGY_SCHEMA,
    formula_version: DECISION_RULES_VERSION,
    methodology_url: "https://vet402.com/observatory/methodology",
    export_columns: [...EXPORT_CSV_COLUMNS],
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
      formula_version: DECISION_RULES_VERSION,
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
  const reproduce = reproduceSteps(period);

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

function researchReadme(
  period: HalfYearPeriod,
  summary: HalfYearBuildResult["summary"],
  ledgerName: string,
): string {
  const monthList = period.months.map((m) => `\`${m}\``).join(", ");
  return `# vet402 research dataset: ${period.id}

This directory is a versioned half-year bundle of frozen vet402 purchase rows for research and evaluation. The measurements are CC BY 4.0. See LICENSE-DATA in the vet402 repository. Full terms: https://creativecommons.org/licenses/by/4.0/

Attribute the source as: KIZUNA Creation. vet402 observatory. Dataset ${period.id}, retrieved YYYY-MM-DD. https://vet402.com/api/v1/observatory/export.csv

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

/** delivery.csv?days=366 must still reach the first month, or more rows lose resource_key and the ledger sha256 moves. */
export function halfYearRebuildDeadline(period: HalfYearPeriod): string {
  const start = Date.parse(period.periodStart);
  return new Date(start + 366 * 86_400_000).toISOString().slice(0, 10);
}

function reproduceSteps(period: HalfYearPeriod): string {
  const periodId = period.id;
  return `# Reproduce the ${periodId} research bundle

These steps read public vet402 endpoints only. They do not use a database connection.

1. Install the vet402 repository at the commit that built this bundle.
2. For each UTC month in the half-year period, confirm the month is frozen: GET https://vet402.com/api/v1/reports/{month}.json returns 200.
3. Run:

\`\`\`bash
npx tsx scripts/research/package-half-year.ts ${periodId} --fetch
\`\`\`

Optional flags: \`--origin https://vet402.com\` and \`--out dist/research-datasets\`.

4. Compare \`SHA256SUMS\` and \`summary.json\` \`ledgerContentSha256\` with this directory. \`retrieval.json\` is expected to differ.

Rebuild before ${halfYearRebuildDeadline(period)} (UTC). The public delivery feed covers 366 days, so a later rebuild can no longer see deliveries in the first month and leaves more \`resource_key\` cells empty.
5. Confirm each \`monthly-freezes.json\` entry matches the public monthly freeze \`contentSha256\` and the daily anchor line \`monthly-freeze:v1:{month}:{sha256}\` when present on https://vet402.com/api/v1/observatory/export.csv?days=366.

Zenodo deposition and DOI registration need owner approval before the first upload. See docs/research-dataset.md in the repository.
`;
}

export type HalfYearPublicationOutcome =
  | { status: "invalid_period" }
  | { status: typeof MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET; month: string }
  | { status: "built"; result: HalfYearBuildResult };

export function halfYearPublicationGuard(
  period: HalfYearPeriod,
  now: Date = new Date(),
  trustFrozen = false,
): { ok: true } | { ok: false; status: typeof MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET; month: string } {
  if (trustFrozen) return { ok: true };
  for (const month of period.months) {
    // A month not yet closed or not yet past its publication time cannot have a freeze.
    if (monthlyFreezePublicationError(month, now) !== null) {
      return { ok: false, status: MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET, month };
    }
  }
  return { ok: true };
}

/** Past its publication time with no public freeze. A build must stop and name the month, not report success. */
export const HALF_YEAR_STATUS_MISSING_FREEZE = "missing_freeze" as const;

export async function fetchPublicHalfYearMonthInputs(
  period: HalfYearPeriod,
  origin: string = DEFAULT_RESEARCH_ORIGIN,
  fetchFn: typeof fetch = fetch,
  now: Date = new Date(),
): Promise<
  | {
      ok: false;
      status: typeof MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET | typeof HALF_YEAR_STATUS_MISSING_FREEZE;
      month: string;
    }
  | { ok: true; inputs: MonthlyPackageInput[]; stateAtClose: unknown }
> {
  const inputs: MonthlyPackageInput[] = [];
  const base = origin.replace(/\/$/, "");
  for (const month of period.months) {
    const fetched = await fetchPublicMonthlyFreeze(month, base, fetchFn);
    if (!fetched.ok) {
      const due = monthlyFreezePublicationError(month, now) === null;
      return { ok: false, status: due ? HALF_YEAR_STATUS_MISSING_FREEZE : MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET, month };
    }
    inputs.push(fetched.input);
  }
  const stateRes = await fetchFn(`${base}/api/v1/observatory/state`);
  if (!stateRes.ok) throw new Error(`state fetch failed: HTTP ${stateRes.status}`);
  const stateAtClose = await stateRes.json();
  return { ok: true, inputs, stateAtClose };
}