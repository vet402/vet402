import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isUniqueViolationError, isMissingSchemaError } from "@/lib/db/pg-errors";
import { rowsOf } from "@/lib/settlements/upsert";
import type { ProtectDeclarationRegistration } from "@/lib/protect/declaration-registration";
import { bodyForDeclarationRegistrationSignature } from "@/lib/protect/declaration-registration";
import type { DeclarationAcceptanceV2 } from "@/lib/protect/declaration-acceptance-v2";
import type { JsonSchemaDoc } from "@/lib/protect/json-schema-validate";

export type DeclarationInsertResult =
  | { ok: true; replay: boolean }
  | { ok: false; conflict: true }
  | { ok: false; unavailable: true };

export async function protectDeclarationsTableReady(): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  try {
    await db.execute(sql`SELECT 1 FROM protect_declaration_registrations LIMIT 1`);
    return true;
  } catch (error) {
    if (isMissingSchemaError(error)) return false;
    throw error;
  }
}

export async function insertProtectDeclarationRegistration(
  report: ProtectDeclarationRegistration,
): Promise<DeclarationInsertResult> {
  const db = getDb();
  if (!db) return { ok: false, unavailable: true };
  const body_jcs = bodyForDeclarationRegistrationSignature(report);
  try {
    await db.execute(sql`
      INSERT INTO protect_declaration_registrations (
        type, idempotency_key, origin, declaration_hash, acceptance, json_schema, key_id, signature, body_jcs
      ) VALUES (
        ${report.type},
        ${report.idempotencyKey},
        ${report.origin},
        ${report.declarationHash},
        ${JSON.stringify(report.acceptance)}::jsonb,
        ${JSON.stringify(report.jsonSchema)}::jsonb,
        ${report.keyId},
        ${report.signature},
        ${body_jcs}
      )
    `);
    return { ok: true, replay: false };
  } catch (error) {
    if (!isUniqueViolationError(error)) throw error;
    const existing = await db.execute(sql`
      SELECT body_jcs FROM protect_declaration_registrations WHERE idempotency_key = ${report.idempotencyKey} LIMIT 1
    `);
    const row = rowsOf<{ body_jcs?: string }>(existing)[0];
    const prev = row?.body_jcs;
    if (prev === body_jcs) return { ok: true, replay: true };
    return { ok: false, conflict: true };
  }
}

export type StoredDeclarationRegistration = {
  origin: string;
  declarationHash: string;
  acceptance: DeclarationAcceptanceV2;
  jsonSchema: JsonSchemaDoc;
};

export async function loadProtectDeclarationRegistration(
  origin: string,
  declarationHash: string,
): Promise<StoredDeclarationRegistration | null> {
  const db = getDb();
  if (!db) return null;
  const res = await db.execute(sql`
    SELECT origin, declaration_hash, acceptance, json_schema
    FROM protect_declaration_registrations
    WHERE origin = ${origin} AND declaration_hash = ${declarationHash}
    ORDER BY ingested_at DESC
    LIMIT 1
  `);
  const row = rowsOf<{
    origin?: string;
    declaration_hash?: string;
    acceptance?: DeclarationAcceptanceV2;
    json_schema?: JsonSchemaDoc;
  }>(res)[0];
  if (!row?.origin || !row.declaration_hash || !row.acceptance || !row.json_schema) return null;
  return {
    origin: row.origin,
    declarationHash: row.declaration_hash,
    acceptance: row.acceptance,
    jsonSchema: row.json_schema,
  };
}