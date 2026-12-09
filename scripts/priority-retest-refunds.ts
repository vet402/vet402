// 有料の優先測り直しで返金の対象（expired・refused で閉じた申し込み）を一覧する（2026-12-09）。読むだけ。お金は動かさない。
// 公開の約束: 運営者が閉じてから 7 日以内に、払った財布へ同じ額の USDC を手で返す（terms §17）。返金そのものは人が送る。
// 接続は default_transaction_read_only=on で開き、読み取り専用でなければ止まる。接続先の URL は表示しない。
// 列の意味と手順は docs/operations/priority-retest-open-uq.md。
//
// 使い方:
//   ./node_modules/.bin/tsx scripts/priority-retest-refunds.ts [--db-url-file <path>]
//   接続先は --db-url-file のファイルの DATABASE_URL= 行、無ければ環境変数 DATABASE_URL。
// 出力: 1 行に 1 件の JSON（id・payer・amountAtomic・status・reason・paymentConfirmed・paymentRef・requestedAt・l1DueAt・refundBy・isOwnWallet）。
// 終了コード: 0 = 読めた（0 件を含む）、2 = 使い方・接続の誤り。
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { PRIORITY_RETEST_REFUNDS_SQL, priorityRetestRefundRow } from "@/lib/observatory/priority-retest";
import { priorityRetestPriceAtomic } from "@/lib/observatory/priority-retest-price";

const args = process.argv.slice(2);

function usage(msg: string): never {
  console.error(msg);
  console.error("usage: tsx scripts/priority-retest-refunds.ts [--db-url-file <path>]");
  process.exit(2);
}

function databaseUrl(): string {
  const i = args.indexOf("--db-url-file");
  if (i >= 0) {
    const file = args[i + 1];
    if (!file || file.startsWith("--")) usage("--db-url-file needs a path");
    const line = readFileSync(file, "utf8").split(/\r?\n/).find((l) => l.startsWith("DATABASE_URL="));
    if (!line) usage("DATABASE_URL= line not found in --db-url-file");
    return line.slice("DATABASE_URL=".length).trim().replace(/^["']|["']$/g, "");
  }
  const env = process.env.DATABASE_URL;
  if (!env) usage("DATABASE_URL is not set and --db-url-file is not given");
  return env;
}

async function main(): Promise<void> {
  // 2026-12-09 監査 4 回目: postgres() も try の中へ（形の崩れた URL で Node の TypeError が input に接続の文字列を出さない）。
  let sql: ReturnType<typeof postgres> | null = null;
  try {
    sql = postgres(databaseUrl(), { max: 1, connection: { default_transaction_read_only: "on" } as Record<string, string> });
    const rows = await sql.begin(async (tx) => {
      const ro = await tx<{ transaction_read_only: string }[]>`SHOW transaction_read_only`;
      if (ro[0]?.transaction_read_only !== "on") throw new Error("refusing: the transaction is not read-only");
      return await tx.unsafe<Record<string, unknown>[]>(PRIORITY_RETEST_REFUNDS_SQL);
    });
    for (const r of rows) console.log(JSON.stringify(priorityRetestRefundRow(r, priorityRetestPriceAtomic())));
    console.error(`priority re-measure refunds to review: ${rows.length}`);
  } catch (err) {
    // 接続の文字列を含みうる error の本文は出さない。
    console.error(`could not read: ${err instanceof Error ? err.name : "error"} ${(err as { code?: string }).code ?? ""}`.trim());
    process.exitCode = 2;
  } finally {
    await sql?.end({ timeout: 5 });
  }
}

void main();
