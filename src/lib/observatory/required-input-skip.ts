// ============================================================
// L1: 必須の入力が送れない出品は、署名の前に買わない（2026-12-16）。
//
// ルール1（宣言された必須の入力が埋められない）:
//   - required の宣言は 402 申し出だけ（extensions.bazaar の schema、または accepts[].outputSchema.input の見本）。
//   - カタログだけの required では止めない。
//   - 送れる値の照合は既存の送る規則と同じ源（掲載 URL・paidRequestUrl・売り手の無償要求・402 の info.input・見本・既定）。
//   - 売り手の無償 POST 本文が JSON オブジェクトでないときは body の required では止めない。
//
// ルール2: 402 に required 宣言が無くても、直近 30 日の有料 missing 422/400 のあと届いた購入が無ければ買わない（retest 含む全列）。
// 見送りは購入行を書かない（公開の売り手記録に載せない）。件数と理由は L1 batch summary にだけ残す。
// ============================================================
import { and, desc, eq, gte, inArray, isNotNull, not, or, sql } from "drizzle-orm";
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

/** 402 申し出だけの入力スキーマ（ルール1用。カタログは含めない）。 */
export function inputJsonSchemaFromOffer(challengeDocument: unknown): unknown {
  return inputJsonSchemaFromDocument(challengeDocument);
}

/** 402 文書を先に、無ければカタログのスキーマ（仕分け・L2 など既存のフォールバック）。 */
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

function isJsonObjectBodyText(bodyText: string | null | undefined): boolean {
  if (!bodyText) return false;
  return bodyObjectKeys(bodyText).size > 0 || (bodyText.trim() === "{}");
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
  const offerSchema = inputJsonSchemaFromOffer(input.challengeDocument);
  if (!hasRequiredInputDeclaration(offerSchema)) return null;
  const decl = declarationFromSchema(offerSchema);
  const acceptExamples = exampleInputFromAccepts(input.challengeDocument);
  const missingQuery = decl.required.query.filter(
    (name) =>
      !queryParamHasSendableValue(name, {
        resourceUrl: input.resourceUrl,
        document: input.challengeDocument,
        declaredSchema: offerSchema,
        paidRequestUrl: input.paidRequestUrl,
        acceptExamples,
      }),
  );
  if (missingQuery.length > 0) return { where: "query", missing: missingQuery };
  const m = (input.method || "GET").toUpperCase();
  if (m === "POST") {
    const sellerBody = input.sellerRequestBody;
    if (typeof sellerBody === "string" && sellerBody !== "" && !isJsonObjectBodyText(sellerBody)) {
      return null;
    }
    const missingBody = decl.required.body.filter(
      (name) =>
        !bodyFieldHasSendableValue(name, {
          document: input.challengeDocument,
          declaredSchema: offerSchema,
          paidRequestBody: input.paidRequestBody,
          sellerRequestBody: input.sellerRequestBody,
          acceptExamples,
        }),
    );
    if (missingBody.length > 0) return { where: "body", missing: missingBody };
  }
  return null;
}

const INPUT_BAD_ROOT = new Set(["header", "headers", "cookie", "cookies", "payment", "x402", "signature", "authorization"]);
const INPUT_SEG_OK = /^[A-Za-z0-9_]+$/;
const INPUT_AUTH_SEG = /auth|secret|password|credential|bearer|jwt|session|key$/i;
const MISSING_REQUIRED_MSG = /field required|missing required/i;

function inputLocOk(segments: string[]): boolean {
  if (segments.length < 2) return false;
  const first = segments[0].toLowerCase();
  if (first !== "body" && first !== "query" && first !== "path") return false;
  return segments.every((seg) => {
    if (!INPUT_SEG_OK.test(seg)) return false;
    const lower = seg.toLowerCase();
    if (INPUT_BAD_ROOT.has(lower)) return false;
    if (INPUT_AUTH_SEG.test(lower)) return false;
    return true;
  });
}

function pydanticDetailItemMissingInput(d: Record<string, unknown>): boolean {
  if (!Array.isArray(d.loc) || typeof d.msg !== "string") return false;
  const segments = d.loc.map(String);
  if (!inputLocOk(segments)) return false;
  if (d.type === "missing") return true;
  if (MISSING_REQUIRED_MSG.test(d.msg)) return true;
  return false;
}

function zodIssuesMissingInput(arr: unknown[]): boolean {
  for (const it of arr) {
    const z = rec(it);
    if (!z || !Array.isArray(z.path) || typeof z.code !== "string") continue;
    const segments = z.path.map(String);
    if (!inputLocOk(segments)) continue;
    if (z.code === "invalid_type" && z.received === "undefined") return true;
    if (typeof z.message === "string" && MISSING_REQUIRED_MSG.test(z.message)) return true;
  }
  return false;
}

function genericErrorsMissingInput(arr: unknown[]): boolean {
  for (const it of arr) {
    const e = rec(it);
    if (!e) continue;
    let scope: string | null = null;
    if (typeof e.in === "string") scope = e.in.toLowerCase();
    else if (typeof e.location === "string") scope = e.location.toLowerCase();
    if (scope !== "body" && scope !== "query") continue;
    let tail: string[] | null = null;
    if (Array.isArray(e.path)) tail = e.path.map(String);
    else if (typeof e.path === "string") tail = [e.path];
    else if (typeof e.field === "string") tail = [e.field];
    else if (typeof e.param === "string") tail = [e.param];
    if (!tail) continue;
    const segments = [scope, ...tail];
    if (!inputLocOk(segments)) continue;
    const msg = typeof e.msg === "string" ? e.msg : typeof e.message === "string" ? e.message : "";
    if (e.type === "missing" || MISSING_REQUIRED_MSG.test(msg)) return true;
  }
  return false;
}

/**
 * 有料 400/422 の本文が「入力（query/body/path）の必須不足」と読めるか。
 * header・認証の欠落は数えない。
 */
export function paidResponseIndicatesMissingRequiredInput(meta: unknown): boolean {
  const head = rec(meta)?.bodyHead;
  if (typeof head !== "string") return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(head.trim());
  } catch {
    return false;
  }
  const o = rec(parsed);
  if (!o) return false;
  if (Array.isArray(o.detail) && o.detail.length > 0) {
    for (const it of o.detail) {
      const d = rec(it);
      if (d && pydanticDetailItemMissingInput(d)) return true;
    }
    return false;
  }
  if (Array.isArray(o.issues) && o.issues.length > 0) {
    return zodIssuesMissingInput(o.issues);
  }
  const nestedIssues = rec(o.error)?.issues;
  if (Array.isArray(nestedIssues) && nestedIssues.length > 0) {
    return zodIssuesMissingInput(nestedIssues);
  }
  if (Array.isArray(o.errors) && o.errors.length > 0) {
    return genericErrorsMissingInput(o.errors);
  }
  return false;
}

export function paidAttempt400422Row(r: {
  httpStatusPaid: number | null;
  status: string;
  rawResponseMeta: unknown;
  authNonce?: string | null;
}): boolean {
  if (r.httpStatusPaid !== 400 && r.httpStatusPaid !== 422) return false;
  if ((UNSIGNED_STATUSES as readonly string[]).includes(r.status)) return false;
  const nonce = r.authNonce ?? null;
  if (nonce === null || nonce === "" || nonce.startsWith("presign:")) return false;
  return true;
}

/** 直近の missing 失敗のあとに settled かつ 2xx（202 以外）が無ければ買わない。 */
export function endpointShouldBlockForPriorMissingInput(
  rows: readonly {
    attemptedAt: Date | null;
    httpStatusPaid: number | null;
    status: string;
    rawResponseMeta: unknown;
    authNonce?: string | null;
  }[],
): boolean {
  let latestMissingAt: Date | null = null;
  for (const r of rows) {
    if (!paidAttempt400422Row(r)) continue;
    if (!paidResponseIndicatesMissingRequiredInput(r.rawResponseMeta)) continue;
    const at = r.attemptedAt;
    if (!at) continue;
    if (latestMissingAt === null || at > latestMissingAt) latestMissingAt = at;
  }
  if (latestMissingAt === null) return false;
  for (const r of rows) {
    if (r.status !== "settled") continue;
    const http = r.httpStatusPaid;
    if (http === null || http === 202 || http < 200 || http >= 300) continue;
    const at = r.attemptedAt;
    if (!at || at <= latestMissingAt) continue;
    return false;
  }
  return true;
}

export type RequiredInputSignSkipRecord = {
  host: string;
  reason: "required_input_unfilled" | "prior_missing_required_input";
  missingWhere?: "query" | "body";
  missingFields?: string[];
};

export type RequiredInputSignSkipSummaryFields = {
  requiredInputSignSkipped: number;
  requiredInputSignSkippedByHost: Record<string, number>;
  requiredInputSignSkips: RequiredInputSignSkipRecord[];
};

export function emptyRequiredInputSkipSummary(): RequiredInputSignSkipSummaryFields {
  return { requiredInputSignSkipped: 0, requiredInputSignSkippedByHost: {}, requiredInputSignSkips: [] };
}

export function bumpRequiredInputSkipSummary(
  summary: RequiredInputSignSkipSummaryFields,
  host: string,
  skip: RequiredInputSkip,
): void {
  summary.requiredInputSignSkipped++;
  summary.requiredInputSignSkippedByHost[host] = (summary.requiredInputSignSkippedByHost[host] ?? 0) + 1;
  if (skip.kind === "required_input_unfilled") {
    summary.requiredInputSignSkips.push({
      host,
      reason: "required_input_unfilled",
      missingWhere: skip.where,
      missingFields: skip.missing,
    });
  } else {
    summary.requiredInputSignSkips.push({ host, reason: "prior_missing_required_input" });
  }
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
    .select({
      attemptedAt: x402L1Purchases.attemptedAt,
      httpStatusPaid: x402L1Purchases.httpStatusPaid,
      status: x402L1Purchases.status,
      rawResponseMeta: x402L1Purchases.rawResponseMeta,
      authNonce: x402L1Purchases.authNonce,
    })
    .from(x402L1Purchases)
    .where(
      and(
        eq(x402L1Purchases.endpointId, endpointId),
        gte(x402L1Purchases.attemptedAt, sql`now() - interval '30 days'`),
        isNotNull(x402L1Purchases.authNonce),
        not(sql`coalesce(${x402L1Purchases.authNonce}, '') LIKE 'presign:%'`),
        or(
          and(
            inArray(x402L1Purchases.httpStatusPaid, [400, 422]),
            not(inArray(x402L1Purchases.status, [...UNSIGNED_STATUSES])),
            or(isNotNull(x402L1Purchases.txHash), eq(x402L1Purchases.status, "settle_failed")),
          ),
          and(
            eq(x402L1Purchases.status, "settled"),
            sql`${x402L1Purchases.httpStatusPaid} >= 200 AND ${x402L1Purchases.httpStatusPaid} < 300`,
            not(eq(x402L1Purchases.httpStatusPaid, 202)),
          ),
        ),
      ),
    )
    .orderBy(desc(x402L1Purchases.attemptedAt));
  return endpointShouldBlockForPriorMissingInput(rows);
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
  const missing = missingRequiredInputFields(input);
  if (missing) return { kind: "required_input_unfilled", ...missing };
  const offerSchema = inputJsonSchemaFromOffer(input.challengeDocument);
  if (!hasRequiredInputDeclaration(offerSchema) && input.priorMissingRequiredFailure) {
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