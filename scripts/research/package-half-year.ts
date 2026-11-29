// ============================================================
// Half-year research dataset bundle (F20). Public reads only.
//
//   npx tsx scripts/research/package-half-year.ts 2026-H2 --fetch
//   npx tsx scripts/research/package-half-year.ts 2026-H2 --months-dir fixtures/research/half-year-sample/months
//
// --fetch only calls https://vet402.com (or --origin). No database writes.
// Output: dist/research-datasets/{period}/
// ============================================================
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { MonthlyPackageInput } from "@/lib/reports/package-month";
import {
  DEFAULT_RESEARCH_ORIGIN,
  buildHalfYearResearchBundle,
  fetchPublicHalfYearMonthInputs,
  halfYearPublicationGuard,
  parseHalfYearPeriod,
} from "@/lib/research-dataset/package-half-year";
import { MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET } from "@/lib/observatory/monthly-freeze";

export function parseHalfYearArgv(argv: string[]): {
  period: string | null;
  fetch: boolean;
  origin: string;
  outRoot: string;
  monthsDir: string | null;
  trustFrozen: boolean;
} {
  let period: string | null = null;
  let fetch = false;
  let origin = DEFAULT_RESEARCH_ORIGIN;
  let outRoot = join(process.cwd(), "dist", "research-datasets");
  let monthsDir: string | null = null;
  let trustFrozen = false;
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--fetch") fetch = true;
    else if (arg === "--trust-frozen") trustFrozen = true;
    else if (arg === "--origin" && argv[i + 1]) origin = argv[++i]!;
    else if (arg === "--out" && argv[i + 1]) outRoot = argv[++i]!;
    else if (arg === "--months-dir" && argv[i + 1]) monthsDir = argv[++i]!;
    else if (!arg.startsWith("-") && !period) period = arg;
  }
  return { period, fetch, origin, outRoot, monthsDir, trustFrozen };
}

function loadMonthFixture(path: string): MonthlyPackageInput {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Omit<MonthlyPackageInput, "deliveredPurchaseIds"> & {
    deliveredPurchaseIds?: unknown;
  };
  if (!raw.summary || typeof raw.csvBody !== "string") {
    throw new Error(`${path}: expected { summary, csvBody, deliveredPurchaseIds }`);
  }
  if (!Array.isArray(raw.deliveredPurchaseIds)) {
    throw new Error(`${path}: deliveredPurchaseIds must be an array`);
  }
  const ids = new Set(raw.deliveredPurchaseIds.filter((v): v is string => typeof v === "string"));
  return { summary: raw.summary, csvBody: raw.csvBody, deliveredPurchaseIds: ids };
}

function loadMonthsFromDir(periodId: string, dir: string): MonthlyPackageInput[] {
  const parsed = parseHalfYearPeriod(periodId);
  if (!parsed.ok) throw new Error("invalid period");
  const inputs: MonthlyPackageInput[] = [];
  for (const month of parsed.period.months) {
    const path = join(dir, `${month}.json`);
    if (!existsSync(path)) throw new Error(`missing month fixture: ${path}`);
    inputs.push(loadMonthFixture(path));
  }
  const extras = readdirSync(dir).filter((n) => n.endsWith(".json") && !parsed.period.months.includes(n.replace(/\.json$/, "")));
  if (extras.length > 0) throw new Error(`unexpected files in months dir: ${extras.join(", ")}`);
  return inputs;
}

async function main() {
  const args = parseHalfYearArgv(process.argv);
  const parsed = parseHalfYearPeriod(args.period);
  if (!parsed.ok) {
    console.error("package-half-year: pass YYYY-H1 or YYYY-H2 from 2026 through 2100");
    process.exit(1);
  }

  const guard = halfYearPublicationGuard(parsed.period, new Date(), args.trustFrozen);
  if (!guard.ok) {
    console.error("未凍結");
    process.exit(0);
  }

  let inputs: MonthlyPackageInput[] | null = null;
  let stateAtClose: unknown = { note: "not_fetched" };
  let retrievedAt: string | null = null;

  if (args.monthsDir) {
    inputs = loadMonthsFromDir(parsed.period.id, args.monthsDir);
  } else if (args.fetch) {
    const fetched = await fetchPublicHalfYearMonthInputs(parsed.period, args.origin);
    if (!fetched.ok) {
      if (fetched.status === MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET) {
        console.error("未凍結");
        process.exit(0);
      }
      console.error(
        `package-half-year: no public monthly freeze for ${fetched.month}, which is past its publication time. Freeze that month first.`,
      );
      process.exit(1);
    }
    inputs = fetched.inputs;
    stateAtClose = fetched.stateAtClose;
    retrievedAt = new Date().toISOString();
  } else {
    console.error("package-half-year: pass --fetch or --months-dir <path>");
    process.exit(1);
  }

  const builtAt = new Date().toISOString();
  const result = buildHalfYearResearchBundle(parsed.period, inputs, {
    builtAt,
    stateAtClose,
    retrievedAt,
  });

  const rootDir = join(args.outRoot, parsed.period.id);
  for (const [rel, text] of Object.entries(result.files)) {
    const abs = join(rootDir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, text, "utf8");
  }

  console.log(
    JSON.stringify(
      {
        period: result.periodId,
        root: rootDir,
        rowCount: result.summary.rowCount,
        ledgerContentSha256: result.summary.ledgerContentSha256,
        fileSha256: result.fileSha256,
      },
      null,
      2,
    ),
  );
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().catch((error) => {
    console.error("package-half-year: fatal", error instanceof Error ? error.message : error);
    process.exit(1);
  });
}