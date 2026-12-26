// ============================================================
// 公開頁の台帳読み: 本番は失敗で投げ、組み立てと DB 無しは unread 印だけ返す。
// ============================================================
import { isDatabaseConfigured } from "@/lib/db/client";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { PUBLIC_RECORDS_UNREAD_COPY } from "@/lib/public/records-read-copy";
import { PublicRecordsUnavailableError } from "@/lib/public/records-read-errors";

export { PUBLIC_RECORDS_UNREAD_COPY } from "@/lib/public/records-read-copy";
export { PublicRecordsUnavailableError } from "@/lib/public/records-read-errors";

/** 読めなかった（組み立て・DB 無し）。本当の 0 件・null 値と区別する印。 */
export const recordsUnread = Symbol("vet402.recordsUnread");

export type ReadRecordResult<T> = T | typeof recordsUnread;

export function isRecordsUnread<T>(v: ReadRecordResult<T>): v is typeof recordsUnread {
  return v === recordsUnread;
}

/** npm run build の production 組み立て中。 */
export function isPublicRecordsBuildPhase(): boolean {
  return process.env.NEXT_PHASE === "phase-production-build";
}

/** 組み立てまたは DB 無し: 失敗は投げず unread。本番リクエストでは失敗を投げる。 */
export function shouldSoftFailPublicRecordsRead(): boolean {
  return !isDatabaseConfigured() || isPublicRecordsBuildPhase();
}

/**
 * 主な台帳読み。本番では失敗で PublicRecordsUnavailableError。組み立てと DB 無しは recordsUnread。
 */
function softFailReads(): boolean {
  return shouldSoftFailPublicRecordsRead() || process.env.VET402_SCREEN_AUDIT === "1";
}

function rethrowNextNavigationError(error: unknown): void {
  if (
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    typeof (error as { digest: unknown }).digest === "string" &&
    (error as { digest: string }).digest.startsWith("NEXT_HTTP_ERROR_FALLBACK")
  ) {
    throw error;
  }
}

export async function readRecord<T>(load: () => Promise<T>): Promise<ReadRecordResult<T>> {
  if (!isDatabaseConfigured()) return recordsUnread;
  if (softFailReads()) {
    try {
      return await load();
    } catch (error) {
      rethrowNextNavigationError(error);
      logServerErrorSafe("public.records_read", error);
      return recordsUnread;
    }
  }
  try {
    return await load();
  } catch (error) {
    rethrowNextNavigationError(error);
    logServerErrorSafe("public.records_read", error);
    throw new PublicRecordsUnavailableError();
  }
}

/** 飾りの読み: 失敗は fallback を返す。Notice も投げもしない。呼び出し元に飾りの説明コメントを置く。 */
export async function readDecoration<T>(load: () => Promise<T>, fallback: T): Promise<T> {
  if (!isDatabaseConfigured()) return fallback;
  try {
    return await load();
  } catch (error) {
    logServerErrorSafe("public.records_decoration", error);
    return fallback;
  }
}