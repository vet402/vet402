// ============================================================
// declarationShapeHash、declarationHashOfStored、listingCategoryKey、UseMatchKeys、keysForListing、sameUseAs を export する。
// 入口: declarationShapeHash、declarationHashOfStored、listingCategoryKey、UseMatchKeys、keysForListing、sameUseAs。
// ============================================================
import { createHash } from "node:crypto";
import { termsOfUrl } from "@/lib/find/terms";

export function declarationShapeHash(schema: unknown): string | null {
  if (schema === null || schema === undefined) return null;
  if (typeof schema !== "object") return null;
  try {
    return createHash("sha256").update(JSON.stringify(schema), "utf8").digest("hex");
  } catch {
    return null;
  }
}

/**
 * The hash seller-facts.ts puts in facts.l2.declaration_hash for a listing with a stored
 * declared_schema: sha256 of JSON.stringify of the value exactly as the DB driver returns it.
 */
export function declarationHashOfStored(declaredSchema: unknown): string {
  return createHash("sha256").update(JSON.stringify(declaredSchema), "utf8").digest("hex");
}

/** Same use category as find: primary path/host term when no bazaar category is stored. */
export function listingCategoryKey(url: string): string | null {
  const terms = termsOfUrl(url);
  return terms[0] ?? null;
}

export type UseMatchKeys = {
  schemaHash: string | null;
  categoryKey: string | null;
};

export function keysForListing(url: string, declaredSchema: unknown, declarationHash?: string | null): UseMatchKeys {
  const fromSchema = declarationShapeHash(declaredSchema);
  return {
    schemaHash: fromSchema ?? declarationHash ?? null,
    categoryKey: listingCategoryKey(url),
  };
}

export function sameUseAs(subject: UseMatchKeys, candidate: UseMatchKeys): boolean {
  if (subject.schemaHash && candidate.schemaHash && subject.schemaHash === candidate.schemaHash) return true;
  if (subject.categoryKey && candidate.categoryKey && subject.categoryKey === candidate.categoryKey) return true;
  return false;
}