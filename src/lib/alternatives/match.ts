// ============================================================
// declarationShapeHash、declarationHashOfStored、listingCategoryKey、UseMatchKeys、keysForListing、sameUseAs を export する。
// 入口: declarationShapeHash、declarationHashOfStored、listingCategoryKey、UseMatchKeys、keysForListing、sameUseAs。
// ============================================================
import { createHash } from "node:crypto";
import { foldUseToken, pathWords, termsOfUrl } from "@/lib/find/terms";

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

/** URL の経路とホストの語。版（v1）と、それだけでは仕事が分からない語は pathWords が落とす。 */
const wordsOf = (url: string): Set<string> => {
  const host = URL.canParse(url) ? new URL(url).hostname.split(".").slice(0, -1).flatMap((l) => l.split("-")) : [];
  return new Set([...pathWords(url), ...host].map(foldUseToken));
};

/** 仕事でなく、答えの形や渡し方を言う語。候補にだけあっても別の仕事とみなさない（invoice と invoice.pdf）。 */
const FORM_WORDS = new Set(["pdf", "csv", "auto", "tracker", "latest"]);
/** それだけでは、何についての仕事か分からない動作の語。 */
const BARE_WORDS = new Set([
  "search", "fetch", "read", "list", "check", "verify", "extract", "scrape", "parse", "text", "data", "web", "watch", "generate", "detect", "merge", "run", "call", "create", "validate",
  "analyze", "score",
]);

/**
 * check の候補に出してよいか。sameUseAs は最後の 1 語（quote）だけで合うので、為替の quote に株の quote が並んだ。
 *   - 候補の経路に、聞かれた URL のどこにも無い語（stock）があれば、別の仕事とみなす。
 *   - 候補の経路が動作の語だけ（/fetch、/search）で、聞かれた経路に候補が言わない物の名（video）があれば、同じ仕事とは言えない。
 */
export function sameJobPath(subjectUrl: string, candidateUrl: string): boolean {
  const has = wordsOf(subjectUrl);
  const words = pathWords(candidateUrl).map(foldUseToken);
  if (!words.every((w) => has.has(w) || FORM_WORDS.has(w))) return false;
  if (!words.every((w) => BARE_WORDS.has(w))) return true;
  const said = wordsOf(candidateUrl);
  return pathWords(subjectUrl).map(foldUseToken).every((w) => BARE_WORDS.has(w) || FORM_WORDS.has(w) || said.has(w));
}
