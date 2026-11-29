// ============================================================
// F15: per-purchase evidence pack for third-party dispute surfaces
// (Kleros evidence JSON, ERC-8183 evaluation attachment — draft shapes).
// Public fields only. `ledger` is projected onto the export.csv columns (EXPORT_CSV_COLUMNS),
// so the classifier inputs the query also reads (auth_nonce, l2_body_head, challenge_min,
// declared_pay_to, receipt_error_reason, ...) never reach the body. The one field beyond the CSV
// is pay_to, which the record page already shows and the tx carries on-chain.
// challenge_402 and payment_payload are never read.
// ============================================================
import { sql } from "drizzle-orm";
import type { getDb } from "@/lib/db/client";
import { DECISION_RULES_VERSION } from "@/lib/decision/rules";
import { heldReasonSql } from "@/lib/observatory/delivery";
import { EXPORT_CSV_COLUMNS, confirmedUnitsSql } from "@/lib/observatory/export-columns";
import { mapLedgerExportRow } from "@/lib/observatory/ledger-export";
import { l2ReadingColumnsSql } from "@/lib/observatory/l2-check";
import {
  monthlyFreezeAnchorLine,
  readMonthlyFreezePublic,
  type MonthlyFreezePublic,
} from "@/lib/observatory/monthly-freeze";
import { purchaseStageOf } from "@/lib/observatory/purchase-stage";
import { responseBytesSql, responseSha256Sql } from "@/lib/observatory/paid-response-fingerprint";
import { requestBodySha256Sql, requestBodyKindSql } from "@/lib/observatory/request-body";
import { requestQuerySha256Sql, requestQueryKindSql } from "@/lib/observatory/request-query";
import { settlementSourceSql } from "@/lib/observatory/settlement-source";
import { sellerRowColumnsSql, toRowFacts } from "@/lib/sellers/reader";
import { classifyRow, classifySellerRow, sideLabelOf } from "@/lib/sellers/fix-modes";
import { SITE_URL } from "@/lib/site-url";

type AppDb = NonNullable<ReturnType<typeof getDb>>;

export const EVIDENCE_PACK_SCHEMA = "vet402-evidence-pack/0.1" as const;

/** Kleros evidence JSON, ERC-1497 Evidence Standard (draft mapping). */
export const KLEROS_EVIDENCE_SPEC_URL = "https://github.com/ethereum/EIPs/issues/1497";
export const KLEROS_EVIDENCE_DRAFT = true;

/**
 * ERC-8183 Agentic Commerce (Draft ERC). The standard defines no off-chain JSON: `deliverable` and
 * the evaluator's `reason` are bytes32 hashes. This attachment is a vet402 draft an evaluator can
 * hash and cite.
 */
export const ERC8183_SPEC_URL = "https://eips.ethereum.org/EIPS/eip-8183";
export const ERC8183_EVALUATION_DRAFT = true;

export const FORBIDDEN_EVIDENCE_KEYS = [
  "challenge_402",
  "payment_payload",
  "paymentPayload",
  "raw_response_meta",
  "raw_settlement",
] as const;

const PURCHASE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function rowsOf(raw: unknown): Record<string, unknown>[] {
  return (Array.isArray(raw) ? raw : ((raw as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[];
}

export type EvidencePackLedgerRow = Record<string, unknown>;

export type EvidencePackJudgment = {
  purchase_stage: string;
  fix_mode: string | null;
  side_label: string | null;
  side_bucket: string;
  held_reason: string | null;
  money_moved: string;
  reason_codes: string[];
};

export type EvidencePackMonthlyFreezeRef = {
  month: string;
  status: MonthlyFreezePublic["status"];
  summary_url: string;
  csv_url: string;
  content_sha256?: string;
  anchor_line?: string;
};

export type EvidencePackBody = {
  schema: typeof EVIDENCE_PACK_SCHEMA;
  purchase_id: string;
  issued_at: string;
  rules_version: string;
  methodology_url: string;
  record_url: string;
  evidence_api_url: string;
  ledger: EvidencePackLedgerRow;
  pay_to: string | null;
  observatory_endpoint_id: string;
  host: string;
  judgment: EvidencePackJudgment;
  monthly_freeze: EvidencePackMonthlyFreezeRef;
  references: {
    export_csv: string;
    response_signing_keys: string;
    documentation: string;
  };
};

export function parseEvidencePurchaseId(raw: string): string | null {
  const id = raw.trim().toLowerCase();
  return PURCHASE_ID_RE.test(id) ? id : null;
}

export function utcMonthOfAttempt(isoAttemptedAt: string): string | null {
  const m = /^(\d{4})-(\d{2})-\d{2}T/.exec(isoAttemptedAt);
  return m ? `${m[1]}-${m[2]}` : null;
}

export function buildMonthlyFreezeRef(month: string, pub: MonthlyFreezePublic): EvidencePackMonthlyFreezeRef {
  const base = `${SITE_URL}/api/v1/reports/${month}`;
  const row: EvidencePackMonthlyFreezeRef = {
    month,
    status: pub.status,
    summary_url: `${base}.json`,
    csv_url: `${base}.csv`,
  };
  if (pub.status === "frozen") {
    row.content_sha256 = pub.summary.contentSha256;
    row.anchor_line = monthlyFreezeAnchorLine(pub.summary.month, pub.summary.contentSha256);
  }
  return row;
}

function judgmentOf(facts: ReturnType<typeof toRowFacts>): EvidencePackJudgment {
  const base = classifyRow(facts);
  const full = classifySellerRow(facts);
  const reason_codes = [base.mode?.key, base.held].filter((x): x is string => typeof x === "string" && x !== "");
  return {
    purchase_stage: purchaseStageOf({
      status: facts.status,
      httpStatusPaid: facts.httpStatusPaid,
      txHash: facts.txHash,
      attemptedAt: facts.attemptedAt,
      network: facts.network,
      authNonce: facts.authNonce,
      payloadNonEmpty: facts.payloadNonEmpty,
    }),
    fix_mode: base.mode?.key ?? null,
    side_label: base.mode ? sideLabelOf(base.mode) : null,
    side_bucket: full.bucket,
    held_reason: base.held,
    money_moved: full.money,
    reason_codes,
  };
}

/** Only the export.csv columns, in CSV order. Anything else the query read stays server-side. */
function ledgerSubset(mapped: Record<string, unknown>): EvidencePackLedgerRow {
  const out: EvidencePackLedgerRow = {};
  for (const k of EXPORT_CSV_COLUMNS) out[k] = mapped[k] ?? null;
  return out;
}

export function buildEvidencePack(input: {
  purchaseId: string;
  issuedAt: string;
  row: Record<string, unknown>;
  monthlyFreeze: EvidencePackMonthlyFreezeRef;
}): EvidencePackBody {
  const mapped = mapLedgerExportRow(input.row);
  const facts = toRowFacts(input.row);
  const attemptedAt = String(mapped.attempted_at ?? facts.attemptedAt);
  const observatoryId = String(input.row.observatory_endpoint_id ?? facts.endpointId);
  const host = String(mapped.resource_key ?? "");

  return {
    schema: EVIDENCE_PACK_SCHEMA,
    purchase_id: input.purchaseId,
    issued_at: input.issuedAt,
    rules_version: DECISION_RULES_VERSION,
    methodology_url: `${SITE_URL}/observatory/methodology`,
    record_url: `${SITE_URL}/observatory/e/${observatoryId}`,
    evidence_api_url: `${SITE_URL}/api/v1/evidence/${input.purchaseId}`,
    ledger: ledgerSubset(mapped),
    pay_to: facts.payTo ?? null,
    observatory_endpoint_id: observatoryId,
    host,
    judgment: judgmentOf(facts),
    monthly_freeze: input.monthlyFreeze,
    references: {
      export_csv: `${SITE_URL}/api/v1/observatory/export.csv`,
      response_signing_keys: `${SITE_URL}/.well-known/vet402-keys.json`,
      documentation: "https://github.com/vet402/vet402/blob/main/docs/evidence-pack.md",
    },
  };
}

/** Kleros evidence item shape (draft). */
export type KlerosEvidenceJson = {
  draft: true;
  spec_url: string;
  name: string;
  description: string;
  fileURI: string;
  fileTypeExtension: "json";
};

export function klerosDescriptionForPack(pack: EvidencePackBody): string {
  const id = pack.purchase_id;
  const stage = pack.judgment.purchase_stage;
  const status = String(pack.ledger.status ?? "");
  return (
    `vet402 L1 purchase evidence pack (purchase_id ${id}). ` +
    `Recorded status ${status}, lifecycle stage ${stage}. ` +
    `Machine-readable facts and a Vet402-Signature are at fileURI. ` +
    `Host and pay_to appear only in the JSON fields, not in this sentence.`
  );
}

export function buildKlerosEvidence(pack: EvidencePackBody, fileUri: string): KlerosEvidenceJson {
  return {
    draft: true,
    spec_url: KLEROS_EVIDENCE_SPEC_URL,
    name: `vet402 purchase ${pack.purchase_id}`,
    description: klerosDescriptionForPack(pack),
    fileURI: fileUri,
    fileTypeExtension: "json",
  };
}

/** ERC-8183 evaluation attachment (draft). */
export type Erc8183EvaluationJson = {
  draft: true;
  spec_url: string;
  schema: "vet402-erc8183-agentic-commerce-attachment/draft";
  workEvidenceUri: string;
  purchase_id: string;
  attempted_at: string | null;
  network: string | null;
  tx_hash: string | null;
  vet402: {
    rules_version: string;
    purchase_stage: string;
    side_bucket: string;
    reason_codes: string[];
  };
};

export function buildErc8183Evaluation(pack: EvidencePackBody, workEvidenceUri: string): Erc8183EvaluationJson {
  return {
    draft: true,
    spec_url: ERC8183_SPEC_URL,
    schema: "vet402-erc8183-agentic-commerce-attachment/draft",
    workEvidenceUri,
    purchase_id: pack.purchase_id,
    attempted_at: typeof pack.ledger.attempted_at === "string" ? pack.ledger.attempted_at : null,
    network: typeof pack.ledger.network === "string" ? pack.ledger.network : null,
    tx_hash: typeof pack.ledger.tx_hash === "string" ? pack.ledger.tx_hash : null,
    vet402: {
      rules_version: pack.rules_version,
      purchase_stage: pack.judgment.purchase_stage,
      side_bucket: pack.judgment.side_bucket,
      reason_codes: pack.judgment.reason_codes,
    },
  };
}

export async function readPurchaseForEvidencePack(
  db: Pick<AppDb, "execute">,
  purchaseId: string,
  now: Date = new Date(),
): Promise<EvidencePackBody | null> {
  const raw = await db.execute(sql`
    SELECT e.resource_key,
           e.id::text AS observatory_endpoint_id,
           pu.l2_schema,
           (${sql.raw(heldReasonSql("pu"))}) AS held_reason,
           (${sql.raw(requestBodyKindSql("pu"))}) AS request_body,
           (${sql.raw(requestBodySha256Sql("pu"))}) AS request_body_sha256,
           (${sql.raw(settlementSourceSql("pu"))}) AS settlement_source,
           (${sql.raw(requestQueryKindSql("pu"))}) AS request_query,
           (${sql.raw(requestQuerySha256Sql("pu"))}) AS request_query_sha256,
           (${sql.raw(confirmedUnitsSql("pu"))}) AS confirmed_units,
           pu.id::text AS purchase_id,
           ${sql.raw(l2ReadingColumnsSql("pu"))},
           (${sql.raw(responseSha256Sql("pu"))}) AS response_sha256,
           (${sql.raw(responseBytesSql("pu"))}) AS response_bytes,
           ${sellerRowColumnsSql},
           CASE WHEN pu.l2_schema = 'mismatch' THEN e.declared_schema END AS l2_declared_schema
    FROM x402_l1_purchases pu
    JOIN x402_endpoints e ON e.id = pu.endpoint_id
    WHERE pu.id = ${purchaseId}::uuid
      AND pu.status NOT IN ('budget_denied', 'halted', 'request_error', 'in_flight')
    LIMIT 1
  `);
  const row = rowsOf(raw)[0];
  if (!row) return null;

  const attemptedAt = String(row.attempted_at ?? "");
  const month = utcMonthOfAttempt(attemptedAt);
  const monthlyFreeze =
    month === null
      ? {
          month: "",
          status: "month_not_closed" as const,
          summary_url: `${SITE_URL}/reports`,
          csv_url: `${SITE_URL}/reports`,
        }
      : buildMonthlyFreezeRef(month, await readMonthlyFreezePublic(db, month, now));

  return buildEvidencePack({
    purchaseId,
    issuedAt: now.toISOString(),
    row,
    monthlyFreeze,
  });
}

/** Depth-first scan for forbidden keys (tests). */
export function collectForbiddenKeys(value: unknown, found = new Set<string>()): Set<string> {
  if (value === null || typeof value !== "object") return found;
  if (Array.isArray(value)) {
    for (const v of value) collectForbiddenKeys(v, found);
    return found;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if ((FORBIDDEN_EVIDENCE_KEYS as readonly string[]).includes(k)) found.add(k);
    collectForbiddenKeys(v, found);
  }
  return found;
}