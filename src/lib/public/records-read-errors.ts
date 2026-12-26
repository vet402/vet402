import { PUBLIC_RECORDS_UNREAD_COPY } from "@/lib/public/records-read-copy";

/** 本番の error 境界で message が伏せられても readRecord 失敗を識別する。 */
export const PUBLIC_RECORDS_UNREAD_DIGEST = "VET402_RECORDS_UNREAD";

/** 台帳が読めないときの throw 用（client-safe）。 */
export class PublicRecordsUnavailableError extends Error {
  readonly digest = PUBLIC_RECORDS_UNREAD_DIGEST;

  constructor() {
    super(PUBLIC_RECORDS_UNREAD_COPY);
    this.name = "PublicRecordsUnavailableError";
  }
}

export function isPublicRecordsUnavailableError(error: unknown): boolean {
  if (error instanceof PublicRecordsUnavailableError) return true;
  if (typeof error === "object" && error !== null && "digest" in error) {
    const digest = (error as { digest: unknown }).digest;
    if (digest === PUBLIC_RECORDS_UNREAD_DIGEST) return true;
  }
  if (!(error instanceof Error)) return false;
  // 開発時は message が届く。本番の Server Component では digest を使う。
  return (
    error.message === PUBLIC_RECORDS_UNREAD_COPY ||
    error.message === "public_records_unavailable" ||
    error.name === "PublicRecordsUnavailableError"
  );
}