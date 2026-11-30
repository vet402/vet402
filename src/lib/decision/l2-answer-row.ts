// ============================================================
// F16: Last delivered purchase row with enough fields to verify answer offline.
// Read-only. Same delivered predicate as L2 evidence.
// ============================================================
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { rowsOf } from "@/lib/settlements/upsert";
import { deliveredPredicate } from "@/lib/observatory/delivery";
import { l2AnswerRecipeOf } from "@/lib/observatory/l2-answer/recipe";

type Db = NonNullable<ReturnType<typeof getDb>>;

export type L2AnswerPurchaseRow = {
  purchaseId: string;
  endpointKey: string;
  attemptedAt: string;
  status: string;
  httpStatusPaid: number | null;
  l2Schema: string | null;
  rawResponseMeta: unknown;
  challengeDocument: unknown;
  catalogDeclaredSchema: unknown;
  resourceUrl: string | null;
};

/**
 * challenge_402 is the purchase-evidence envelope (purchase-evidence.ts: v, source, protocol, httpStatus,
 * x402Version, acceptsCount, selectedAccept, document). The seller's 402 body, with `extensions`, is under
 * `document`. A bare 402 body (older rows, tests) is passed through as is.
 */
export function challengeDocumentOf(challenge402: unknown): unknown {
  if (typeof challenge402 !== "object" || challenge402 === null || Array.isArray(challenge402)) return {};
  const env = challenge402 as Record<string, unknown>;
  const doc = env.document;
  if (typeof doc === "object" && doc !== null && !Array.isArray(doc)) return doc;
  return env;
}

export async function fetchL2AnswerPurchaseRow(
  db: Db,
  endpointId: string,
  catalogDeclaredSchema: unknown,
): Promise<L2AnswerPurchaseRow | null> {
  // Most listings declare no answer recipe. The stored body and 402 document are only sent back
  // when the catalog or that row's 402 carries extensions.vet402.answer, so the decision path
  // reads one indexed row (endpoint_id, attempted_at) and no large JSON for everyone else.
  const catalogHasRecipe = l2AnswerRecipeOf(null, catalogDeclaredSchema) !== null;
  const raw = await db.execute(sql`
    SELECT id::text AS purchase_id, endpoint_id::text AS endpoint_key,
           attempted_at::text AS attempted_at, status,
           http_status_paid, l2_schema,
           CASE WHEN ${catalogHasRecipe}::boolean
                  OR (coalesce(challenge_402->'document', challenge_402) #> '{extensions,vet402,answer}') IS NOT NULL
                THEN raw_response_meta END AS raw_response_meta,
           CASE WHEN ${catalogHasRecipe}::boolean
                  OR (coalesce(challenge_402->'document', challenge_402) #> '{extensions,vet402,answer}') IS NOT NULL
                THEN challenge_402 END AS challenge_402,
           (SELECT e.resource_url FROM x402_endpoints e WHERE e.id = p.endpoint_id) AS resource_url
    FROM x402_l1_purchases p
    WHERE p.endpoint_id = ${endpointId}::uuid AND ${sql.raw(deliveredPredicate("p"))}
    ORDER BY p.attempted_at DESC, p.id DESC LIMIT 1
  `);
  const r = rowsOf<Record<string, unknown>>(raw)[0];
  if (!r) return null;
  return {
    purchaseId: String(r.purchase_id),
    endpointKey: String(r.endpoint_key),
    attemptedAt: String(r.attempted_at),
    status: String(r.status),
    httpStatusPaid:
      r.http_status_paid === null || r.http_status_paid === undefined ? null : Number(r.http_status_paid),
    l2Schema: r.l2_schema === null || r.l2_schema === undefined ? null : String(r.l2_schema),
    rawResponseMeta: r.raw_response_meta ?? null,
    challengeDocument: challengeDocumentOf(r.challenge_402),
    catalogDeclaredSchema,
    resourceUrl: typeof r.resource_url === "string" ? r.resource_url : null,
  };
}