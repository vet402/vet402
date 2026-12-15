// 社内向け（特命の集計）・読み取り専用。月の枠の通知（quota80・quota100）を受けた口座と、
// そのうち通知から 30 日以内に Pro を買った口座を、UTC の週（月曜始まり）ごとに出す。書き込みはしない。
// 公開の /api/v1/usage/weekly には出さない（口座の数そのものなので、伏せ字にせず社内だけで読む）。
//
//   DATABASE_URL=<読む DB> npx tsx scripts/quota-notice-weekly.ts [--weeks 6] [--week 2026-12-14]
import { getDb } from "@/lib/db/client";
import { addUtcWeeks, utcWeekStart } from "@/lib/api/keyless-week";
import { loadQuotaNoticeFunnel, QUOTA_NOTICE_PRO_WINDOW_DAYS, type QuotaNoticeFunnelRaw } from "@/lib/api/weekly-pro-meter";

export type QuotaNoticeWeekRow = { week_start: string; week_end: string } & (QuotaNoticeFunnelRaw | { status: "not_applied" });

export async function readQuotaNoticeWeeks(lastWeekStart: string, weeks: number): Promise<QuotaNoticeWeekRow[]> {
  const db = getDb();
  if (!db) throw new Error("DATABASE_URL is not set");
  const out: QuotaNoticeWeekRow[] = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const start = addUtcWeeks(lastWeekStart, -i);
    const end = addUtcWeeks(start, 1);
    const funnel = await loadQuotaNoticeFunnel(db, start, end);
    out.push({ week_start: start, week_end: end, ...(funnel ?? { status: "not_applied" as const }) });
  }
  return out;
}

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const week = arg("--week") ?? utcWeekStart(new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) throw new Error("--week must be YYYY-MM-DD");
  const weeks = Math.max(1, Math.min(52, Number(arg("--weeks") ?? 6) || 6));
  const rows = await readQuotaNoticeWeeks(utcWeekStart(new Date(`${week}T00:00:00Z`)), weeks);
  console.log(JSON.stringify({ window_days: QUOTA_NOTICE_PRO_WINDOW_DAYS, weeks: rows }, null, 2));
  process.exit(0);
}

const entry = process.argv[1] ?? "";
if (entry.endsWith("quota-notice-weekly.ts")) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
