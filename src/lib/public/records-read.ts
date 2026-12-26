// ============================================================
// 公開頁の台帳読み: 成功と失敗を型で分け、失敗を 0 件・空配列に見せない。
// ============================================================
import { isDatabaseConfigured } from "@/lib/db/client";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { PUBLIC_RECORDS_UNREAD_COPY } from "@/lib/public/records-read-copy";
import { PublicRecordsUnavailableError } from "@/lib/public/records-read-errors";

export { PUBLIC_RECORDS_UNREAD_COPY } from "@/lib/public/records-read-copy";
export { PublicRecordsUnavailableError } from "@/lib/public/records-read-errors";

export type PublicRecordsRead<T> = { ok: true; value: T } | { ok: false };

/** npm run build の production 組み立て中（ISR 失敗を投げない）。 */
export function isPublicRecordsBuildPhase(): boolean {
  return process.env.NEXT_PHASE === "phase-production-build";
}

/** 組み立てまたは DB 無し: 読めなければ Notice 用の soft fail。本番リクエストでは投げる。 */
export function shouldSoftFailPublicRecordsRead(): boolean {
  return !isDatabaseConfigured() || isPublicRecordsBuildPhase();
}

/** DB が無い組み立て・読みの例外 → { ok: false }。本当の 0 件は呼び手の関数が返す値のまま。 */
export async function readPublicRecords<T>(load: () => Promise<T>): Promise<PublicRecordsRead<T>> {
  if (!isDatabaseConfigured()) return { ok: false };
  try {
    return { ok: true, value: await load() };
  } catch (error) {
    logServerErrorSafe("public.records_read", error);
    return { ok: false };
  }
}

/** ISR 再生成: 本番実行時に読めなければ投げ、前の良い Data Cache を残す。組み立てと DB 無しは soft。 */
export async function readPublicRecordsOrThrow<T>(load: () => Promise<T>): Promise<T> {
  if (shouldSoftFailPublicRecordsRead()) {
    const r = await readPublicRecords(load);
    if (!r.ok) throw new PublicRecordsUnavailableError();
    return r.value;
  }
  try {
    return await load();
  } catch (error) {
    logServerErrorSafe("public.records_read.revalidate", error);
    throw error;
  }
}

/**
 * revalidate 付き公開頁用。組み立て・DB 無しは { ok: false }。本番は失敗時 throw。
 */
export async function readPublicRecordsRevalidated<T>(load: () => Promise<T>): Promise<PublicRecordsRead<T>> {
  if (shouldSoftFailPublicRecordsRead()) {
    return readPublicRecords(load);
  }
  try {
    return { ok: true, value: await load() };
  } catch (error) {
    logServerErrorSafe("public.records_read.revalidate", error);
    throw error;
  }
}

/** @internal Migrating call sites to readPublicRecords; do not add new uses. */
export async function readPublicLedger<T>(
  load: () => Promise<T>,
): Promise<{ data: T | null; unread: boolean }> {
  const r = await readPublicRecords(load);
  return { data: r.ok ? r.value : null, unread: !r.ok };
}