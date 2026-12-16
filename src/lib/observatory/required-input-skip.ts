// ============================================================
// L1: 必須の入力が送れない出品は、署名の前に買わない（2026-12-16）。
//
// 読む情報源は既存の送る規則と同じ:
//   - 402 と同じ文書の extensions.bazaar（schema・info.input）
//   - フォールバックとしてカタログの declared_schema
//   - accepts[].outputSchema.input の見本値（v1 形）
// スキーマの required と、実際に送れる値（見本・既定・URL）だけを照合する。値の注入規則は変えない。
//
// 申し出に required が無くても、過去の有料 400/422 が「必須入力不足」と読めるときは買わない（保守的）。
// 判定・集計の語彙は触らない。status は no_eligible_accept のまま。
// ============================================================
import { and, eq, inArray, isNotNull, not, or, sql } from "drizzle-orm";
import type { NeonHttpDatabase } from "drizzle-orm/neon-http";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "@/lib/db/schema";
import { x402L1Purchases } from "@/lib/db/schema";

type ObservatoryDb = PostgresJsDatabase<typeof schema> | NeonHttpDatabase<typeof schema>;
import { declarationFromSchema } from "./answer-shape-sort";
import {
  declaredRequestBodyFromDoc,
  declaredRequestUrlFromDoc,
  foldQueryName,
  isTypePlaceholder,
  type PaidRequestBody,
  type DeclaredRequestUrl,
} from "./declared-input";
import { declaredInputProperty } from "./request-body";
import { paidAnswerNamesInputError } from "@/lib/sellers/seller-fixable-input";

function rec(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** 402 の文書（またはカタログの掲載）から bazaar の入力 JSON Schema を取る。 */
export function inputJsonSchemaFromDocument(document: unknown): unknown {
  const bazaar = rec(rec(document)?.extensions)?.bazaar ?? rec(document)?.bazaar;
  if (!bazaar) return null;
  const b = rec(bazaar);
  return b?.schema ?? rec(rec(b?.info)?.schema) ?? null;
}

/** 402 文書を先に、無ければカタログのスキーマ。 */
export function resolveInputJsonSchema(challengeDocument: unknown, catalogDeclaredSchema: unknown): unknown {
  return inputJsonSchemaFromDocument(challengeDocument) ?? catalogDeclaredSchema ?? null;
}

function parseQueryKeys(query: string | null): Set<string> {
  const out = new Set<string>();
  if (query === null || query === "") return out;
  for (const part of query.split("&")) {
    if (part === "") continue;
    const at = part.indexOf("=");
    const name = decodeURIComponent((at === -1 ? part : part.slice(0, at)).replace(/\+/g, " "));
    if (name !== "") out.add(foldQueryName(name));
  }
  return out;
}

function listedQueryKeys(resourceUrl: string): Set<string> {
  try {
    return new Set([...new URL(resourceUrl).searchParams.keys()].map(foldQueryName));
  } catch {
    return new Set();
  }
}

function scalarExampleValue(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  if (isTypePlaceholder(raw)) return false;
  if (typeof raw === "string" || typeof raw === "boolean") return true;
  if (typeof raw === "number" && Number.isFinite(raw)) return true;
  return false;
}

function exampleOrDefaultOnField(fieldSchema: unknown): unknown {
  const f = rec(fieldSchema);
  if (!f) return undefined;
  if ("default" in f) return f.default;
  if ("example" in f) return f.example;
  return undefined;
}

/** accepts[].outputSchema.input から見本の queryParams / body を拾う（最初に見つかったもの）。 */
function exampleInputFromAccepts(document: unknown): { queryParams: Record<string, unknown> | null; body: unknown } {
  const doc = rec(document);
  const accepts = Array.isArray(doc?.accepts) ? doc.accepts : [];
  for (const raw of accepts) {
    const a = rec(raw);
    const input = rec(rec(a?.outputSchema)?.input);
    if (!input) continue;
    const qp = rec(input.queryParams);
    const body = input.body;
    if (qp && Object.keys(qp).length > 0) return { queryParams: qp, body: body ?? null };
    if (body !== undefined && body !== null) return { queryParams: null, body };
  }
  return { queryParams: null, body: null };
}

function bodyObjectKeys(bodyText: string | null | undefined): Set<string> {
  if (!bodyText) return new Set();
  try {
    const parsed = JSON.parse(bodyText);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return new Set(Object.keys(parsed as Record<string, unknown>));
    }
  } catch {
    /* ignore */
  }
  return new Set();
}

export function hasRequiredInputDeclaration(declaredSchema: unknown): boolean {
  const decl = declarationFromSchema(declaredSchema);
  return decl.required.query.length > 0 || decl.required.body.length > 0;
}

function queryParamHasSendableValue(
  name: string,
  ctx: {
    resourceUrl: string;
    document: unknown;
    declaredSchema: unknown;
    paidRequestUrl: DeclaredRequestUrl | null;
    acceptExamples: { queryParams: Record<string, unknown> | null };
  },
): boolean {
  const folded = foldQueryName(name);
  if (listedQueryKeys(ctx.resourceUrl).has(folded)) return true;
  if (ctx.paidRequestUrl?.query) {
    const sent = parseQueryKeys(ctx.paidRequestUrl.query);
    if (sent.has(folded)) return true;
  }
  const infoQp = rec(rec(rec(rec(ctx.document)?.extensions)?.bazaar)?.info)?.input;
  const fromInfo = rec(rec(infoQp)?.queryParams)?.[name];
  if (scalarExampleValue(fromInfo)) return true;
  const fromAccept = ctx.acceptExamples.queryParams?.[name];
  if (scalarExampleValue(fromAccept)) return true;
  const fieldSchema = rec(declaredInputProperty(ctx.declaredSchema, "queryParams"));
  const props = rec(fieldSchema?.properties);
  if (scalarExampleValue(exampleOrDefaultOnField(props?.[name]))) return true;
  return false;
}

function bodyFieldHasSendableValue(
  name: string,
  ctx: {
    document: unknown;
    declaredSchema: unknown;
    paidRequestBody: PaidRequestBody | null;
    sellerRequestBody?: string | null;
    acceptExamples: { body: unknown };
  },
): boolean {
  const bodies = [
    ctx.sellerRequestBody,
    ctx.paidRequestBody && ctx.paidRequestBody.source !== "empty" ? ctx.paidRequestBody.body : null,
  ].filter((b): b is string => typeof b === "string" && b !== "");
  for (const b of bodies) {
    if (bodyObjectKeys(b).has(name)) return true;
  }
  const infoInput = rec(rec(rec(rec(ctx.document)?.extensions)?.bazaar)?.info)?.input;
  const infoBody = rec(infoInput)?.body;
  if (typeof infoBody === "object" && infoBody !== null && !Array.isArray(infoBody) && name in (infoBody as Record<string, unknown>)) {
    return true;
  }
  const fromAccept = rec(ctx.acceptExamples.body);
  if (fromAccept && name in fromAccept) return true;
  const fieldSchema = rec(declaredInputProperty(ctx.declaredSchema, "body"));
  const props = rec(fieldSchema?.properties);
  if (scalarExampleValue(exampleOrDefaultOnField(props?.[name]))) return true;
  return false;
}

export type RequiredInputSkip =
  | { kind: "required_input_unfilled"; where: "query" | "body"; missing: string[] }
  | { kind: "prior_missing_required_input" };

export function missingRequiredInputFields(input: {
  challengeDocument: unknown;
  catalogDeclaredSchema: unknown;
  resourceUrl: string;
  method: string;
  paidRequestBody: PaidRequestBody | null;
  paidRequestUrl: DeclaredRequestUrl | null;
  sellerRequestBody?: string | null;
}): { where: "query" | "body"; missing: string[] } | null {
  const declaredSchema = resolveInputJsonSchema(input.challengeDocument, input.catalogDeclaredSchema);
  const decl = declarationFromSchema(declaredSchema);
  const acceptExamples = exampleInputFromAccepts(input.challengeDocument);
  const missingQuery = decl.required.query.filter(
    (name) =>
      !queryParamHasSendableValue(name, {
        resourceUrl: input.resourceUrl,
        document: input.challengeDocument,
        declaredSchema,
        paidRequestUrl: input.paidRequestUrl,
        acceptExamples,
      }),
  );
  if (missingQuery.length > 0) return { where: "query", missing: missingQuery };
  const m = (input.method || "GET").toUpperCase();
  if (m === "POST") {
    const missingBody = decl.required.body.filter(
      (name) =>
        !bodyFieldHasSendableValue(name, {
          document: input.challengeDocument,
          declaredSchema,
          paidRequestBody: input.paidRequestBody,
          sellerRequestBody: input.sellerRequestBody,
          acceptExamples,
        }),
    );
    if (missingBody.length > 0) return { where: "body", missing: missingBody };
  }
  return null;
}

/**
 * 有料 400/422 の本文が「必須の入力が無い」系と読めるか（保守的）。
 * 構造化された pydantic/zod の missing を優先し、自由文だけでは真にしない。
 */
export function paidResponseIndicatesMissingRequiredInput(meta: unknown): boolean {
  if (!paidAnswerNamesInputError(meta)) return false;
  const head = rec(meta)?.bodyHead;
  if (typeof head !== "string") return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(head.trim());
  } catch {
    return false;
  }
  const o = rec(parsed);
  if (Array.isArray(o?.detail)) {
    for (const it of o.detail) {
      const d = rec(it);
      if (d?.type === "missing") return true;
      if (typeof d?.msg === "string" && /field required/i.test(d.msg)) return true;
    }
  }
  return false;
}

const UNSIGNED_STATUSES = [
  "no_402",
  "no_eligible_accept",
  "over_cap",
  "halted",
  "request_error",
  "price_mismatch",
  "payto_mismatch",
  "payto_operator_self",
  "budget_denied",
  "in_flight",
] as const;

export async function endpointHadPriorMissingRequiredInputFailure(
  db: ObservatoryDb,
  endpointId: string,
): Promise<boolean> {
  const rows = await db
    .select({ rawResponseMeta: x402L1Purchases.rawResponseMeta })
    .from(x402L1Purchases)
    .where(
      and(
        eq(x402L1Purchases.endpointId, endpointId),
        inArray(x402L1Purchases.httpStatusPaid, [400, 422]),
        not(inArray(x402L1Purchases.status, [...UNSIGNED_STATUSES])),
        or(isNotNull(x402L1Purchases.txHash), eq(x402L1Purchases.status, "settle_failed")),
        isNotNull(x402L1Purchases.authNonce),
        not(sql`coalesce(${x402L1Purchases.authNonce}, '') LIKE 'presign:%'`),
      ),
    )
    .limit(20);
  return rows.some((r) => paidResponseIndicatesMissingRequiredInput(r.rawResponseMeta));
}

export function requiredInputSkipDecision(input: {
  challengeDocument: unknown;
  catalogDeclaredSchema: unknown;
  resourceUrl: string;
  method: string;
  paidRequestBody: PaidRequestBody | null;
  paidRequestUrl: DeclaredRequestUrl | null;
  sellerRequestBody?: string | null;
  priorMissingRequiredFailure: boolean;
}): RequiredInputSkip | null {
  const declaredSchema = resolveInputJsonSchema(input.challengeDocument, input.catalogDeclaredSchema);
  const missing = missingRequiredInputFields(input);
  if (missing) return { kind: "required_input_unfilled", ...missing };
  if (!hasRequiredInputDeclaration(declaredSchema) && input.priorMissingRequiredFailure) {
    return { kind: "prior_missing_required_input" };
  }
  return null;
}

/** 402 文書と掲載 URL から、送る規則が実際に載せる本文・URL（ゲート用の dry-run）。 */
export function plannedRequestPayloadFromChallenge(input: {
  resourceUrl: string;
  challengeDocument: unknown;
  method: string;
  sellerRequestBody?: string | null;
  operatorExample?: string | null;
  paySkillsExample?: string | null;
}): { paidRequestBody: PaidRequestBody | null; paidRequestUrl: DeclaredRequestUrl } {
  const method = (input.method || "GET").toUpperCase();
  const declaredBody = declaredRequestBodyFromDoc(input.challengeDocument);
  const paidRequestBody =
    method === "POST"
      ? input.sellerRequestBody
        ? { body: input.sellerRequestBody, source: "declared" as const }
        : declaredBody.source === "declared"
          ? declaredBody
          : input.operatorExample
            ? { body: input.operatorExample, source: "operator_example" as const }
            : input.paySkillsExample
              ? { body: input.paySkillsExample, source: "pay_skills_example" as const }
              : declaredBody
      : null;
  const paidRequestUrl = declaredRequestUrlFromDoc({
    resourceUrl: input.resourceUrl,
    document: input.challengeDocument,
  });
  return { paidRequestBody, paidRequestUrl };
}