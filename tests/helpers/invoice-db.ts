// 請求の試験を、自分のスキーマの中だけで回す。DB の試験は 1 つの DB を順に使い回すので、請求の行を public に残すと、
// 請求を知らない昔の SQL を流し直す別の試験が制約で落ちる（認可の表は行を消せない）。
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { assertTestDatabaseIsNotProduction } from "./pg-test-guard";

const SQL_FILES = [
  "2026-11-30-paid-check.sql",
  "2026-12-11-ledger-payment-key.sql",
  "2026-12-11-payment-core.sql",
  "2026-12-12-payment-core-released-resend.sql",
  "2026-12-12-paid-find-product.sql",
  "2027-01-01-invoices.sql",
];

const psql = (url: string, ...args: string[]) =>
  execFileSync("psql", [url, "-q", "-v", "ON_ERROR_STOP=1", ...args], { stdio: "pipe" });

/** 空のスキーマに請求の表までを作り、そこを先に見る接続文字列を返す。 */
export function createInvoiceSchema(url: string, schema: string): { url: string; drop: () => void } {
  assertTestDatabaseIsNotProduction(url);
  const drop = () => void psql(url, "-c", `DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  drop();
  psql(url, "-c", `CREATE SCHEMA ${schema}`);
  const own = `${url}${url.includes("?") ? "&" : "?"}options=-csearch_path%3D${schema}%2Cpublic`;
  for (const f of SQL_FILES) psql(own, "-f", join(process.cwd(), "scripts/sql", f));
  return { url: own, drop };
}
