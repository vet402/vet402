// ============================================================
// 公開頁の台帳読み: 成功と失敗を型で分け、失敗を 0 件・空配列に見せない。
// briefs/audit-screens.design.md 条件 1–2。
// ============================================================
import { isDatabaseConfigured } from "@/lib/db/client";
import { logServerError } from "@/lib/util/log";

/** 公開面で失敗のときだけ出す 1 文（件数・No …・404 と一緒に出さない）。 */
export const PUBLIC_RECORDS_UNREAD_COPY =
  "vet402 could not read its records just now. Reload this page in a minute." as const;

export type PublicRecordsRead<T> = { ok: true; value: T } | { ok: false };

/** DB が無い組み立て・読みの例外 → { ok: false }。本当の 0 件は呼び手の関数が返す値のまま。 */
export async function readPublicRecords<T>(load: () => Promise<T>): Promise<PublicRecordsRead<T>> {
  if (!isDatabaseConfigured()) return { ok: false };
  try {
    return { ok: true, value: await load() };
  } catch (error) {
    logServerError("public.records_read", error);
    return { ok: false };
  }
}

/** ISR 再生成: 読めなければ投げ、前の良い Data Cache を残す（条件 4）。 */
export async function readPublicRecordsOrThrow<T>(load: () => Promise<T>): Promise<T> {
  if (!isDatabaseConfigured()) throw new PublicRecordsUnavailableError();
  try {
    return await load();
  } catch (error) {
    logServerError("public.records_read.revalidate", error);
    throw error;
  }
}

/** 読み取り結果と unread フラグ（既存の `null` 代入と置き換えやすい形）。 */
export async function readPublicLedger<T>(
  load: () => Promise<T>,
): Promise<{ data: T | null; unread: boolean }> {
  const r = await readPublicRecords(load);
  return { data: r.ok ? r.value : null, unread: !r.ok };
}

export class PublicRecordsUnavailableError extends Error {
  constructor() {
    super("public_records_unavailable");
    this.name = "PublicRecordsUnavailableError";
  }
}