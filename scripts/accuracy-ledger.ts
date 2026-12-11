// ============================================================
// 公開データだけから accuracy-ledger JSON を書く（DB なし・鍵なし）。
//
//   npx tsx scripts/accuracy-ledger.ts --months 2026-10,2026-11 [--origin https://vet402.com] [--out <dir>]
//   npx tsx scripts/accuracy-ledger.ts --months auto --out <dir> --warn-only
//
// --months auto は public/data/accuracy-ledger.json の月に、今の UTC 月を足す。
// --warn-only は取り直しの失敗や古さを ::warning:: にして終了コード 0（定期実行が外部の一時障害で赤くならない）。
// このスクリプトは public/data を上書きしない。--out で渡したディレクトリに書く。
// ============================================================
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { buildAccuracyLedger } from "../src/lib/accuracy-ledger/build";
import { DEFAULT_REPORTS_ORIGIN } from "../src/lib/reports/package-month";

const MONTH_RE = /^\d{4}-\d{2}$/;
const STALE_MS = 7 * 24 * 60 * 60 * 1000;
const COMMITTED_LEDGER = "public/data/accuracy-ledger.json";

/** 公開ファイルに既にある月へ、now の UTC 月（未確定の月）を足す。 */
export function addOpenMonth(existing: readonly string[], now: Date): string[] {
  const current = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
  const months = new Set(existing.filter((month) => MONTH_RE.test(month)));
  months.add(current);
  return [...months].sort();
}

export function ledgerMonthsToRefresh(ledgerJson: string, now: Date): string[] {
  const doc = JSON.parse(ledgerJson) as { months?: unknown };
  const keys = doc.months && typeof doc.months === "object" ? Object.keys(doc.months as object) : [];
  return addOpenMonth(keys, now);
}

type LedgerShape = { generatedAt?: string; months?: unknown; total?: unknown };

/** コミット済み台帳が古いか、月次の数値が取り直しと違うか。生成時刻の差だけでは「数値が違う」と言わない。 */
export function ledgerFreshnessNotes(committed: LedgerShape, fresh: LedgerShape, now: Date): string[] {
  const notes: string[] = [];
  const at = committed.generatedAt ? Date.parse(committed.generatedAt) : NaN;
  if (!Number.isFinite(at) || now.getTime() - at > STALE_MS) {
    notes.push(`committed generatedAt is stale: ${committed.generatedAt ?? "missing"}`);
  }
  if (JSON.stringify(committed.months) !== JSON.stringify(fresh.months)) notes.push("months differ");
  if (JSON.stringify(committed.total) !== JSON.stringify(fresh.total)) notes.push("total differs");
  return notes;
}

function parseArgs(argv: string[]): { months: string[]; origin: string; out?: string; warnOnly: boolean } {
  let months: string[] = [];
  let origin = DEFAULT_REPORTS_ORIGIN;
  let out: string | undefined;
  let warnOnly = false;
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--months") {
      const raw = argv[++i];
      if (!raw) throw new Error("--months requires a comma-separated YYYY-MM list or auto");
      months = raw === "auto" ? ["auto"] : raw.split(",").map((m) => m.trim()).filter(Boolean);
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
    if (arg === "--warn-only") {
      warnOnly = true;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  if (months.length === 0) throw new Error("--months is required");
  return { months, origin, out, warnOnly };
}

export async function runAccuracyLedgerCli(argv: string[]): Promise<void> {
  const { months, origin, out, warnOnly } = parseArgs(argv);
  const monthList =
    months.length === 1 && months[0] === "auto"
      ? ledgerMonthsToRefresh(readFileSync(COMMITTED_LEDGER, "utf8"), new Date())
      : months;
  const doc = await buildAccuracyLedger({ months: monthList, origin });
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  if (out) {
    mkdirSync(out, { recursive: true });
    const file = join(out, "accuracy-ledger.json");
    writeFileSync(file, text, "utf8");
    process.stdout.write(`${file}\n`);
  } else {
    process.stdout.write(text);
  }
  if (warnOnly) {
    const committed = JSON.parse(readFileSync(COMMITTED_LEDGER, "utf8")) as LedgerShape;
    for (const note of ledgerFreshnessNotes(committed, doc, new Date())) {
      process.stdout.write(`::warning::${note}\n`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runAccuracyLedgerCli(process.argv).catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    if (process.argv.includes("--warn-only")) {
      process.stdout.write(`::warning::accuracy-ledger refresh failed: ${message}\n`);
      process.exit(0);
    }
    console.error(message);
    process.exit(1);
  });
}