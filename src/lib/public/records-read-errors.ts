/** 台帳が読めないときの throw 用（client-safe）。 */
export class PublicRecordsUnavailableError extends Error {
  constructor() {
    super("public_records_unavailable");
    this.name = "PublicRecordsUnavailableError";
  }
}

export function isPublicRecordsUnavailableError(error: unknown): boolean {
  return (
    error instanceof PublicRecordsUnavailableError ||
    (error instanceof Error && error.message === "public_records_unavailable")
  );
}