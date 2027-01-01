// ============================================================
// 2027-01-01.1: 兄弟の目録掲載へ同じ本文を影で照合し、判定が読める記録を購入行に残す。
// 購入の可否・支払いには触れない。DB は目録 1 行の読み取りだけ（purchaseOne 内）。
// ============================================================
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import {
  pickRetestExampleCatalogDeclaredSchema,
  RETEST_EXAMPLE_CANDIDATE_LIMIT,
  SELLER_RETEST_REQUEST_SOURCE,
  takeRetestExampleCandidates,
  type RetestExampleCandidate,
} from "@/lib/decision/retest-example-query";
import { withDeadline } from "@/lib/util/deadline";
import {
  BODY_HEAD_CHARS,
  catalogDeclaresOutput,
  catalogDeclarationHash,
  catalogRequiredMarks,
  checkL2Detailed,
  declaredOutputOf,
  looksLikeJson,
  paidRowL2NamedNoRequiredOutputKeys,
  type L2Reason,
} from "@/lib/observatory/l2-check";

export const CATALOG_SIBLING_SCHEMA_READ_TIMEOUT_MS = 3_000;

export type CatalogSiblingL2Record = {
  declarationHash: string | null;
  status: string;
  reason: L2Reason | null;
  missing: string[];
};

const CATALOG_READ_FAILED_SIBLING: CatalogSiblingL2Record = {
  declarationHash: null,
  status: "not_checked",
  reason: "catalog_read_failed",
  missing: [],
};

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

/** 目録が出力の必須キーを 1 つでも宣言しているか（照合の対象になるか）。 */
export function catalogSiblingL2WorthRecording(catalogDeclaredSchema: unknown): boolean {
  if (!catalogDeclaresOutput(catalogDeclaredSchema)) return false;
  const marks = catalogRequiredMarks(catalogDeclaredSchema);
  if (marks === null) return false;
  return marks.length > 0;
}

export function catalogSiblingL2Shadow(
  catalogDeclaredSchema: unknown,
  paidBody: string,
  contentType: string | null,
  bodyIncomplete: string | null | undefined,
): CatalogSiblingL2Record | null {
  if (!catalogSiblingL2WorthRecording(catalogDeclaredSchema)) return null;
  try {
    const incomplete =
      bodyIncomplete === "body_over_cap" ||
      bodyIncomplete === "body_timeout" ||
      bodyIncomplete === "body_read_error" ||
      bodyIncomplete === "legacy_body_cut" ||
      bodyIncomplete === "legacy_no_evidence" ||
      bodyIncomplete === "async_result_shape_unverified"
        ? bodyIncomplete
        : null;
    const d = checkL2Detailed(catalogDeclaredSchema, paidBody, contentType, incomplete, null);
    return {
      declarationHash: d.declarationHash,
      status: d.status,
      reason: d.status === "match" ? null : d.reason,
      missing: d.status === "mismatch" ? d.missing : [],
    };
  } catch {
    return {
      declarationHash: catalogDeclarationHash(catalogDeclaredSchema),
      status: "not_checked",
      reason: null,
      missing: [],
    };
  }
}

/** bodyHead が切れず JSON として最後まで読めるときだけ本文として使う。 */
export function bodyHeadCompleteJson(bodyHead: string | null | undefined): string | null {
  if (bodyHead == null || bodyHead === "") return null;
  if (!looksLikeJson(bodyHead)) return null;
  if (bodyHead.length >= BODY_HEAD_CHARS) return null;
  try {
    JSON.parse(bodyHead);
    return bodyHead;
  } catch {
    return null;
  }
}

export type CatalogSiblingShadowReadOpts = {
  shadowEnabled?: boolean;
  bodyHead?: string | null;
  contentType?: string | null;
};

/** 購入の行に残った catalogSibling、または過去行の bodyHead から、今の目録宣言と match か。 */
export function catalogSiblingShadowMatchForCatalog(
  catalogDeclaredSchema: unknown,
  l2Detail: { catalogSibling?: Partial<CatalogSiblingL2Record> | null } | null | undefined,
  opts?: CatalogSiblingShadowReadOpts,
): boolean | null {
  if (opts?.shadowEnabled !== true) return null;
  if (!catalogDeclaresOutput(catalogDeclaredSchema)) return null;
  const { requiredKeys } = declaredOutputOf(catalogDeclaredSchema);
  if (requiredKeys.length === 0) return null;
  const catHash = catalogDeclarationHash(catalogDeclaredSchema);
  if (catHash === null) return null;
  const shadow = l2Detail?.catalogSibling;
  if (shadow && shadow.declarationHash === catHash && shadow.status === "match") return true;
  if (shadow && shadow.declarationHash === catHash && shadow.status === "mismatch") return false;
  if (shadow && shadow.declarationHash === catHash && shadow.status != null && shadow.status !== "match") return null;
  const head = bodyHeadCompleteJson(opts?.bodyHead);
  if (!head) return null;
  try {
    const d = checkL2Detailed(catalogDeclaredSchema, head, opts?.contentType ?? null, null, null);
    if (d.declarationHash !== catHash) return null;
    if (d.status === "match") return true;
    if (d.status === "mismatch") return false;
    return null;
  } catch {
    return null;
  }
}

type Db = NonNullable<ReturnType<typeof getDb>>;

/** loadCatalogSiblingDeclaredSchema の LATERAL 内の一致条件（問い合わせがこの文字列をそのまま使う）。 */
export const CATALOG_SIBLING_WHERE_SQL = `s2.id <> e.id
          AND s2.resource_key = e.resource_key
          AND e.resource_key IS NOT NULL
          AND lower(coalesce(s2.method, 'GET')) = lower(coalesce(e.method, 'GET'))
          AND s2.network IS NOT DISTINCT FROM e.network
          AND e.network IS NOT NULL
          AND e.pay_to IS NOT NULL
          AND (CASE WHEN s2.pay_to ~* '^0x' THEN lower(s2.pay_to) ELSE s2.pay_to END)
            = (CASE WHEN e.pay_to ~* '^0x' THEN lower(e.pay_to) ELSE e.pay_to END)
          AND s2.status = 'active'
          AND s2.source IS DISTINCT FROM '${SELLER_RETEST_REQUEST_SOURCE}'
          AND s2.declared_schema IS NOT NULL`;

/** loadRetestExampleCatalogDeclaredSchema の JOIN 条件（EXPLAIN 試験がこの文字列を使う）。 */
export const RETEST_EXAMPLE_CATALOG_WHERE_SQL = `s.id <> e.id
          AND s.resource_key = e.resource_key
          AND e.resource_key IS NOT NULL
          AND s.resource_id IS DISTINCT FROM e.resource_id
          AND lower(coalesce(s.method, 'GET')) = lower(coalesce(e.method, 'GET'))
          AND s.network IS NOT DISTINCT FROM e.network
          AND e.network IS NOT NULL
          AND e.pay_to IS NOT NULL
          AND (CASE WHEN s.pay_to ~* '^0x' THEN lower(s.pay_to) ELSE s.pay_to END)
            = (CASE WHEN e.pay_to ~* '^0x' THEN lower(e.pay_to) ELSE e.pay_to END)
          AND s.status = 'active'
          AND s.source IS DISTINCT FROM '${SELLER_RETEST_REQUEST_SOURCE}'
          AND s.declared_schema IS NOT NULL`;

/** 測り直し行に同じ resource_key の目録が無いとき、例クエリで対になる active な目録の宣言。 */
export async function loadRetestExampleCatalogDeclaredSchema(db: Db, endpointId: string): Promise<unknown | null> {
  const epRows = rowsOf(
    await db.execute(sql`
      SELECT source,
             coalesce(canonical_url, resource_url) AS canonical_url,
             coalesce(method, 'GET') AS method,
             network,
             pay_to
      FROM x402_endpoints
      WHERE id = ${endpointId}::uuid
      LIMIT 1
    `),
  );
  const ep = epRows[0];
  if (!ep || String(ep.source ?? "") !== SELLER_RETEST_REQUEST_SOURCE) return null;
  const retest: RetestExampleCandidate = {
    source: SELLER_RETEST_REQUEST_SOURCE,
    canonicalUrl: String(ep.canonical_url ?? ""),
    method: ep.method === null || ep.method === undefined ? null : String(ep.method),
    network: ep.network === null || ep.network === undefined ? null : String(ep.network),
    payTo: ep.pay_to === null || ep.pay_to === undefined ? null : String(ep.pay_to),
  };
  const catalogRows = rowsOf(
    await db.execute(sql`
      SELECT coalesce(s.canonical_url, s.resource_url) AS canonical_url,
             coalesce(s.method, 'GET') AS method,
             s.network,
             s.pay_to,
             s.declared_input,
             s.declared_schema
      FROM x402_endpoints e
      JOIN x402_endpoints s ON ${sql.raw(RETEST_EXAMPLE_CATALOG_WHERE_SQL)}
      WHERE e.id = ${endpointId}::uuid
      ORDER BY s.first_seen_at DESC NULLS LAST, s.id DESC
      LIMIT ${RETEST_EXAMPLE_CANDIDATE_LIMIT + 1}
    `),
  );
  const candidates = takeRetestExampleCandidates(catalogRows);
  if (candidates.length === 0) return null;
  const catalogCandidates = candidates.map((raw) => {
    const row = raw as Record<string, unknown>;
    return {
      canonicalUrl: String(row.canonical_url ?? ""),
      method: row.method === null || row.method === undefined ? null : String(row.method),
      network: row.network === null || row.network === undefined ? null : String(row.network),
      payTo: row.pay_to === null || row.pay_to === undefined ? null : String(row.pay_to),
      declaredInput: row.declared_input,
      declaredSchema: row.declared_schema,
    };
  });
  return pickRetestExampleCatalogDeclaredSchema(catalogCandidates, retest);
}

/** 同じ resource_key・method・network・pay_to の active な目録掲載（自分・測り直し行を除く）の宣言。 */
export async function loadCatalogSiblingDeclaredSchema(db: Db, endpointId: string): Promise<unknown | null> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT s.declared_schema AS declared_schema
      FROM x402_endpoints e
      JOIN LATERAL (
        SELECT s2.declared_schema
        FROM x402_endpoints s2
        WHERE ${sql.raw(CATALOG_SIBLING_WHERE_SQL)}
        ORDER BY s2.last_seen_at DESC NULLS LAST, s2.id
        LIMIT 1
      ) s ON true
      WHERE e.id = ${endpointId}::uuid
      LIMIT 1
    `),
  );
  const schema = rows[0]?.declared_schema;
  if (schema === null || schema === undefined) return null;
  return catalogSiblingL2WorthRecording(schema) ? schema : null;
}

export type AttachCatalogSiblingPaidContext = {
  declaredSchema: unknown;
  liveOutputExample?: Record<string, unknown> | null;
  liveOutputSchema?: unknown;
};

export async function attachCatalogSiblingL2ToDetail(
  db: Db,
  endpointId: string,
  paidBody: string,
  contentType: string | null,
  bodyIncomplete: string | null | undefined,
  l2Detail: Record<string, unknown> | null | undefined,
  paidContext?: AttachCatalogSiblingPaidContext | null,
): Promise<Record<string, unknown> | null | undefined> {
  if (!l2Detail) return l2Detail;
  if (
    paidContext &&
    !paidRowL2NamedNoRequiredOutputKeys(paidContext.declaredSchema, paidContext.liveOutputExample, paidContext.liveOutputSchema)
  ) {
    return l2Detail;
  }
  try {
    let schema = await withDeadline(
      loadCatalogSiblingDeclaredSchema(db, endpointId),
      CATALOG_SIBLING_SCHEMA_READ_TIMEOUT_MS,
      "catalog_sibling_schema",
    );
    if (schema === null) {
      schema = await withDeadline(
        loadRetestExampleCatalogDeclaredSchema(db, endpointId),
        CATALOG_SIBLING_SCHEMA_READ_TIMEOUT_MS,
        "retest_example_catalog_schema",
      );
    }
    if (schema === null) return l2Detail;
    const shadow = catalogSiblingL2Shadow(schema, paidBody, contentType, bodyIncomplete) ?? {
      declarationHash: catalogDeclarationHash(schema),
      status: "not_checked",
      reason: null,
      missing: [],
    };
    return { ...l2Detail, catalogSibling: shadow };
  } catch {
    return { ...l2Detail, catalogSibling: CATALOG_READ_FAILED_SIBLING };
  }
}