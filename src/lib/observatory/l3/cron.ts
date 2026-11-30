import { getDb } from "@/lib/db/client";
import { sql } from "drizzle-orm";
import { checkL3FromPurchaseRow } from "./check";
import type { L3CorrectnessResult, L3FetchFn } from "./types";
import { L3_CORRECTNESS_PAYLOAD_VERSION } from "./types";

const DEFAULT_BATCH = 80;
const DEFAULT_BUDGET_MS = 40_000;

export function l3CorrectnessEnabled(): boolean {
  return process.env.L3_CORRECTNESS_ENABLED === "1";
}

export type L3CronResult = {
  processed: number;
  written: number;
  skipped: number;
  budgetExceeded: boolean;
  disabled: boolean;
};

type PurchaseRow = {
  id: string;
  endpoint_id: string;
  attempted_at: string;
  status: string;
  http_status_paid: number | null;
  l2_schema: string | null;
  raw_response_meta: unknown;
  challenge_document: unknown;
  declared_schema: unknown;
  resource_url: string | null;
  description: string | null;
};

function rowsOf(raw: unknown): PurchaseRow[] {
  if (Array.isArray(raw)) return raw as PurchaseRow[];
  const rows = (raw as { rows?: unknown[] }).rows;
  return Array.isArray(rows) ? (rows as PurchaseRow[]) : [];
}

export function l3CorrectnessPayloadOf(result: L3CorrectnessResult): Record<string, unknown> {
  return { ...result };
}

/** Merge l3Correctness into raw_response_meta without dropping sibling keys. */
export async function writeL3CorrectnessMeta(
  db: NonNullable<ReturnType<typeof getDb>>,
  purchaseId: string,
  payload: Record<string, unknown>,
): Promise<boolean> {
  const raw = await db.execute(sql`
    UPDATE x402_l1_purchases
    SET raw_response_meta = coalesce(raw_response_meta, '{}'::jsonb) || jsonb_build_object('l3Correctness', ${JSON.stringify(payload)}::jsonb)
    WHERE id = ${purchaseId}::uuid
      AND (raw_response_meta IS NULL OR jsonb_typeof(raw_response_meta) = 'object')
      AND (raw_response_meta->'l3Correctness' IS NULL OR raw_response_meta->'l3Correctness' = 'null'::jsonb)
    RETURNING id
  `);
  return rowsOf(raw).length > 0;
}

export async function runL3CorrectnessCron(opts?: {
  batchSize?: number;
  budgetMs?: number;
  windowDays?: number;
  fetchFn?: L3FetchFn;
  now?: Date;
}): Promise<L3CronResult> {
  if (!l3CorrectnessEnabled()) {
    return { processed: 0, written: 0, skipped: 0, budgetExceeded: false, disabled: true };
  }

  const db = getDb();
  if (!db) return { processed: 0, written: 0, skipped: 0, budgetExceeded: false, disabled: false };

  const batchSize = opts?.batchSize ?? DEFAULT_BATCH;
  const budgetMs = opts?.budgetMs ?? DEFAULT_BUDGET_MS;
  const windowDays = opts?.windowDays ?? 30;
  const fetchFn: L3FetchFn = opts?.fetchFn ?? ((url, init) => fetch(url, init));
  const started = Date.now();

  const raw = await db.execute(sql`
    SELECT pu.id::text AS id,
           pu.endpoint_id::text AS endpoint_id,
           to_char(pu.attempted_at AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS attempted_at,
           pu.status,
           pu.http_status_paid,
           pu.l2_schema,
           pu.raw_response_meta,
           pu.challenge_402 AS challenge_document,
           e.declared_schema,
           e.resource_url,
           e.description
    FROM x402_l1_purchases pu
    JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE pu.status = 'settled'
      AND pu.attempted_at >= now() - make_interval(days => ${windowDays}::int)
      AND jsonb_typeof(pu.raw_response_meta) = 'object'
      AND (
        pu.raw_response_meta->'l3Correctness' IS NULL
        OR pu.raw_response_meta->'l3Correctness' = 'null'::jsonb
        OR coalesce((pu.raw_response_meta->'l3Correctness'->>'version')::int, 0) < ${L3_CORRECTNESS_PAYLOAD_VERSION}::int
      )
    ORDER BY pu.attempted_at ASC
    LIMIT ${batchSize}::int
  `);
  const rows = rowsOf(raw);

  let processed = 0;
  let written = 0;
  let skipped = 0;
  let budgetExceeded = false;

  for (const row of rows) {
    if (Date.now() - started > budgetMs) {
      budgetExceeded = true;
      break;
    }
    processed++;
    try {
      const result = await checkL3FromPurchaseRow(
        {
          purchaseId: row.id,
          endpointKey: row.endpoint_id,
          attemptedAt: row.attempted_at,
          status: row.status,
          httpStatusPaid: row.http_status_paid,
          l2Schema: row.l2_schema,
          rawResponseMeta: row.raw_response_meta,
          challengeDocument: row.challenge_document,
          catalogDeclaredSchema: row.declared_schema,
          resourceUrl: row.resource_url,
          description: row.description,
        },
        fetchFn,
      );
      const payload = l3CorrectnessPayloadOf(result);
      const ok = await writeL3CorrectnessMeta(db, row.id, payload);
      if (ok) written++;
      else skipped++;
    } catch {
      skipped++;
    }
  }

  return { processed, written, skipped, budgetExceeded, disabled: false };
}