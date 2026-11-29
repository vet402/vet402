// ============================================================
// 公開データだけから accuracy-ledger JSON を書く（DB なし・鍵なし）。
//
//   npx tsx scripts/accuracy-ledger.ts --months 2026-10,2026-11 [--origin https://vet402.com] [--out <dir>]
// ============================================================
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildAccuracyLedger } from "../src/lib/accuracy-ledger/build";
import { DEFAULT_REPORTS_ORIGIN } from "../src/lib/reports/package-month";

function parseArgs(argv: string[]): { months: string[]; origin: string; out?: string } {
  let months: string[] = [];
  let origin = DEFAULT_REPORTS_ORIGIN;
  let out: string | undefined;
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--months") {
      const raw = argv[++i];
      if (!raw) throw new Error("--months requires a comma-separated YYYY-MM list");
      months = raw.split(",").map((m) => m.trim()).filter(Boolean);
      continue;
    }
    if (arg === "--origin") {
      origin = argv[++i] ?? origin;
      continue;
    }
    if (arg === "--out") {
      out = argv[++i];
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  if (months.length === 0) throw new Error("--months is required");
  return { months, origin, out };
}

export async function runAccuracyLedgerCli(argv: string[]): Promise<void> {
  const { months, origin, out } = parseArgs(argv);
  const doc = await buildAccuracyLedger({ months, origin });
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  if (out) {
    mkdirSync(out, { recursive: true });
    const file = join(out, "accuracy-ledger.json");
    writeFileSync(file, text, "utf8");
    process.stdout.write(`${file}\n`);
  } else {
    process.stdout.write(text);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runAccuracyLedgerCli(process.argv).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}