// ============================================================
// Research dataset bundle (F20). Public reads only.
//
//   npx tsx scripts/research/package-period.ts 2026-Q4 --fetch
//   npx tsx scripts/research/package-period.ts 2026-10..2026-12 --fetch
//   npx tsx scripts/research/package-period.ts --from 2026-10 --to 2026-12 --fetch
//   npx tsx scripts/research/package-period.ts 2026-H2 --months-dir fixtures/research/half-year-sample/months
//
// Period ids: YYYY-Q1..Q4, YYYY-H1 or YYYY-H2 (six calendar months), or YYYY-MM..YYYY-MM.
// --fetch only calls https://vet402.com (or --origin). No database writes.
// Output: dist/research-datasets/{period}/
// ============================================================
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { deliveredPurchaseIdsOfFreeze, freezeCarriesDelivery, type MonthlyPackageInput } from "@/lib/reports/package-month";
import {
  DEFAULT_RESEARCH_ORIGIN,
  buildResearchBundle,
  fetchPublicResearchMonthInputs,
  parseResearchPeriod,
  researchPeriodFromMonths,
  researchPublicationGuard,
} from "@/lib/research-dataset/package-period";
import { MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET } from "@/lib/observatory/monthly-freeze";

export function parseResearchPeriodArgv(argv: string[]): {
  period: string | null;
  fetch: boolean;
  origin: string;
  outRoot: string;
  monthsDir: string | null;
  trustFrozen: boolean;
  fromMonth: string | null;
  toMonth: string | null;
} {
  let period: string | null = null;
  let fetch = false;
  let origin = DEFAULT_RESEARCH_ORIGIN;
  let outRoot = join(process.cwd(), "dist", "research-datasets");
  let monthsDir: string | null = null;
  let trustFrozen = false;
  let fromMonth: string | null = null;
  let toMonth: string | null = null;
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--fetch") fetch = true;
    else if (arg === "--trust-frozen") trustFrozen = true;
    else if (arg === "--origin" && argv[i + 1]) origin = argv[++i]!;
    else if (arg === "--out" && argv[i + 1]) outRoot = argv[++i]!;
    else if (arg === "--months-dir" && argv[i + 1]) monthsDir = argv[++i]!;
    else if (arg === "--from" && argv[i + 1]) fromMonth = argv[++i]!;
    else if (arg === "--to" && argv[i + 1]) toMonth = argv[++i]!;
    else if (!arg.startsWith("-") && !period) period = arg;
  }
  return { period, fetch, origin, outRoot, monthsDir, trustFrozen, fromMonth, toMonth };
}

/** @deprecated */
export const parseHalfYearArgv = parseResearchPeriodArgv;

function resolvePeriod(args: ReturnType<typeof parseResearchPeriodArgv>): ReturnType<typeof parseResearchPeriod> {
  if (args.fromMonth && args.toMonth) {
    return researchPeriodFromMonths(args.fromMonth, args.toMonth);
  }
  if (args.fromMonth || args.toMonth) {
    return { ok: false };
  }
  return parseResearchPeriod(args.period);
}

function loadMonthFixture(path: string): MonthlyPackageInput {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Omit<MonthlyPackageInput, "deliveredPurchaseIds"> & {
    deliveredPurchaseIds?: unknown;
  };
  if (!raw.summary || typeof raw.csvBody !== "string") {
    throw new Error(`${path}: expected { summary, csvBody, deliveredPurchaseIds }`);
  }
  // 配達の列を持つ凍結（2026-11-30 以降）は、凍結だけで配達が分かる。deliveredPurchaseIds が無ければ凍結から作る。
  if (!Array.isArray(raw.deliveredPurchaseIds) && Array.isArray(raw.summary.columns) && freezeCarriesDelivery(raw.summary.columns)) {
    return { summary: raw.summary, csvBody: raw.csvBody, deliveredPurchaseIds: deliveredPurchaseIdsOfFreeze(raw.csvBody, raw.summary.columns) };
  }
  if (!Array.isArray(raw.deliveredPurchaseIds)) {
    throw new Error(`${path}: deliveredPurchaseIds must be an array`);
  }
  const ids = new Set(raw.deliveredPurchaseIds.filter((v): v is string => typeof v === "string"));
  return { summary: raw.summary, csvBody: raw.csvBody, deliveredPurchaseIds: ids };
}

function loadMonthsFromDir(periodId: string, dir: string): MonthlyPackageInput[] {
  const parsed = parseResearchPeriod(periodId);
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

export async function runResearchPackageCli() {
  const args = parseResearchPeriodArgv(process.argv);
  const parsed = resolvePeriod(args);
  if (!parsed.ok) {
    console.error(
      "package-period: pass YYYY-Q1..Q4, YYYY-H1 or YYYY-H2, YYYY-MM..YYYY-MM, or --from and --to (2026 through 2100)",
    );
    process.exit(1);
  }

  // --fetch checks the clock inside the fetch so that a past-due month with no freeze is named even while a later
  // month is still open. Local fixtures have no public freeze to look up, so the clock guard runs here.
  if (!args.fetch || args.monthsDir) {
    const guard = researchPublicationGuard(parsed.period, new Date(), args.trustFrozen);
    if (!guard.ok) {
      console.error("未凍結");
      process.exit(0);
    }
  }

  let inputs: MonthlyPackageInput[] | null = null;
  let stateAtClose: unknown = { note: "not_fetched" };
  let retrievedAt: string | null = null;

  if (args.monthsDir) {
    inputs = loadMonthsFromDir(parsed.period.id, args.monthsDir);
  } else if (args.fetch) {
    const fetched = await fetchPublicResearchMonthInputs(parsed.period, args.origin, fetch, new Date(), args.trustFrozen);
    if (!fetched.ok) {
      if (fetched.status === MONTHLY_FREEZE_STATUS_NOT_FROZEN_YET) {
        console.error("未凍結");
        process.exit(0);
      }
      console.error(
        `package-period: no public monthly freeze for ${fetched.month}, which is past its publication time. Freeze that month first.`,
      );
      process.exit(1);
    }
    inputs = fetched.inputs;
    stateAtClose = fetched.stateAtClose;
    retrievedAt = new Date().toISOString();
  } else {
    console.error("package-period: pass --fetch or --months-dir <path>");
    process.exit(1);
  }

  const builtAt = new Date().toISOString();
  const result = buildResearchBundle(parsed.period, inputs, {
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
  runResearchPackageCli().catch((error) => {
    console.error("package-period: fatal", error instanceof Error ? error.message : error);
    process.exit(1);
  });
}