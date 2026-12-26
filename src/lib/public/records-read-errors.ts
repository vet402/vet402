import { PUBLIC_RECORDS_UNREAD_COPY } from "@/lib/public/records-read-copy";

/** 台帳が読めないときの throw 用（client-safe）。本文は本番 error 境界でも識別できるよう固定文。 */
export class PublicRecordsUnavailableError extends Error {
  constructor() {
    super(PUBLIC_RECORDS_UNREAD_COPY);
    this.name = "PublicRecordsUnavailableError";
  }
}

export function isPublicRecordsUnavailableError(error: unknown): boolean {
  if (error instanceof PublicRecordsUnavailableError) return true;
  if (!(error instanceof Error)) return false;
  return (
    error.message === PUBLIC_RECORDS_UNREAD_COPY ||
    error.message === "public_records_unavailable" ||
    error.name === "PublicRecordsUnavailableError"
  );
}