/**
 * Postgres "undefined_column" / "undefined_table" SQLSTATE codes — thrown
 * when a migration (new column or new table) hasn't been applied to this
 * database yet. Used to fail safe instead of crashing: see
 * scripts/backfill-payee.ts and getPayeeStats/recordX402Payment in
 * src/lib/db/x402-payments.ts.
 *
 * drizzle-orm wraps the underlying driver error rather than re-throwing it
 * directly, and the wrapping shape differs by driver:
 *  - postgres-js (local/dev, "postgres" package): DrizzleQueryError with the
 *    real PostgresError on `.cause`, which carries `.code`.
 *  - neon-http (production, "@neondatabase/serverless"): may attach `.code`
 *    directly or on `.cause` depending on version.
 * So this walks a short `.cause` chain rather than assuming one shape.
 */
const UNIQUE_VIOLATION = "23505";
const UNDEFINED_COLUMN = "42703";
const UNDEFINED_TABLE = "42P01";
const QUERY_CANCELED = "57014";
const MAX_CAUSE_DEPTH = 5;

function readCode(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || !("code" in value)) return undefined;
  const code = (value as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export function isUniqueViolationError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current; depth++) {
    const code = readCode(current);
    if (code === UNIQUE_VIOLATION) return true;
    current =
      typeof current === "object" && current !== null && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return false;
}

export function isMissingSchemaError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current; depth++) {
    const code = readCode(current);
    if (code === UNDEFINED_COLUMN || code === UNDEFINED_TABLE) return true;
    current =
      typeof current === "object" && current !== null && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return false;
}

/** その一意の索引にぶつかった（23505）。索引の名前まで見る。 */
export function isUniqueViolationOf(error: unknown, constraint: string): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current; depth++) {
    if (readCode(current) === UNIQUE_VIOLATION) {
      const e = current as { message?: unknown; constraint_name?: unknown; constraint?: unknown };
      return [e.message, e.constraint_name, e.constraint].some((x) => typeof x === "string" && x.includes(constraint));
    }
    current =
      typeof current === "object" && current !== null && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return false;
}

/** Postgres canceled the statement (statement_timeout, cancel request, etc.). */
export function isQueryCanceledError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current; depth++) {
    const code = readCode(current);
    if (code === QUERY_CANCELED) return true;
    current =
      typeof current === "object" && current !== null && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return false;
}
