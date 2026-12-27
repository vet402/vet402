// ============================================================
// POST /api/v1/check/batch — 鍵ありの一括 check（2026-11-30 A-L3）。
// 各要素の判定欄は GET /api/v1/check（getCheckSellerCached）と同じ。terms は presign と同じ matchDeclaredPayTerms。
// ============================================================
import { z } from "zod";
import {
  applyRateLimit,
  refundRateLimitUnits,
  withRateLimitHeaders,
  type AuthenticatedContext,
} from "@/lib/api/guard";
import { getCheckSellerCached, type CheckSellerCacheTiming } from "@/lib/api/check-seller-cache";
import { batchItemTermsMatch } from "@/lib/api/check-batch-terms";
import { termsDecisionForCheckOutput } from "@/lib/api/presign-handler";
import { withNoindex } from "@/lib/api/public-read-robots";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { attachVerdictReceipt, checkCanonicalInput, receiptVerdictOf } from "@/lib/receipts/verdict-receipt";
import { isNoVerdictAnswer } from "@/lib/api/no-verdict-answer";
import { signedJson } from "@/lib/signing/response-signature";
import { mapWithConcurrency } from "@/lib/util/concurrency";
import { decisionUsageChainOfFresh200, recordBatchDecisionUsage } from "@/lib/api/decision-usage";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import { parseListingNetworkQuery } from "@/lib/answer/network-query";

export const CHECK_BATCH_DOCS = "https://vet402.com/docs/api#endpoints";
export const CHECK_BATCH_MAX_ITEMS = 100;
export const CHECK_BATCH_MAX_BODY_BYTES = 256 * 1024;
export const CHECK_BATCH_CONCURRENCY = 8;

const CHECK_BATCH_ANSWER_KEYS = [
  "canonical_url",
  "method",
  "not_in_catalog",
  "recommendation",
  "reason_codes",
  "verified_terms",
  "verified_pay_to_by_network",
  "pay_to_flags",
  "evidence_age",
  "rules_version",
  "as_of",
  "record_url",
  "network_unmatched",
  "delivered_on_network",
] as const;

export type CheckBatchAnswerFields = {
  [K in (typeof CHECK_BATCH_ANSWER_KEYS)[number]]: unknown;
};

/** 単体 check の応答本文から batch が写す欄だけ取る（試験が同じ関数を使う）。 */
export function pickCheckBatchAnswerFields(body: Record<string, unknown>): CheckBatchAnswerFields {
  const out = {} as CheckBatchAnswerFields;
  for (const k of CHECK_BATCH_ANSWER_KEYS) {
    if (Object.hasOwn(body, k)) (out as Record<string, unknown>)[k] = body[k];
  }
  return out;
}

export async function checkBatchAnswerFieldsFromSeller(
  deps: CheckSellerDeps,
  url: string,
  method: string | null,
  listingNetwork?: string,
): Promise<CheckBatchAnswerFields> {
  const out = await getCheckSellerCached(deps, {
    url,
    method: method ?? undefined,
    ...(listingNetwork ? { network: listingNetwork } : {}),
  });
  const verdict = receiptVerdictOf(out.recommendation);
  const body = await attachVerdictReceipt(
    out,
    verdict ? { canonicalInput: checkCanonicalInput(url, method), verdict, asOf: out.as_of } : null,
  );
  return pickCheckBatchAnswerFields(body as Record<string, unknown>);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function dedupeKey(url: string, method: string | null, listingNetwork: string | undefined): string {
  return `${url}\0${method ?? ""}\0${listingNetwork ?? ""}`;
}

/** 出品を選ぶ網。payment_requirements.network が要素の network より先（presign の照合と同じ）。 */
export function listingNetworkRawFromBatchItem(item: Record<string, unknown>): unknown {
  if ("payment_requirements" in item && isObj(item.payment_requirements) && Object.hasOwn(item.payment_requirements, "network")) {
    return item.payment_requirements.network;
  }
  if (Object.hasOwn(item, "network")) return item.network;
  return undefined;
}

const PAYMENT_FIELD_KEYS = ["pay_to", "amount", "asset", "network", "scheme"] as const;

function itemHasPaymentTerms(item: Record<string, unknown>): boolean {
  if ("payment_requirements" in item) return true;
  return PAYMENT_FIELD_KEYS.some((k) => Object.hasOwn(item, k) && item[k] !== undefined);
}

function acceptRawFromItem(item: Record<string, unknown>): unknown {
  if ("payment_requirements" in item) return item.payment_requirements;
  const raw: Record<string, unknown> = {};
  if (typeof item.scheme === "string") raw.scheme = item.scheme;
  if (typeof item.network === "string") raw.network = item.network;
  if (typeof item.amount === "string") raw.amount = item.amount;
  if (typeof item.asset === "string") raw.asset = item.asset;
  if (typeof item.pay_to === "string") raw.payTo = item.pay_to;
  return raw;
}

function urlFromItem(item: Record<string, unknown>): string | null {
  if (typeof item.url === "string" && isHttpsAbsoluteUrl(item.url)) return item.url;
  const pr = item.payment_requirements;
  if (isObj(pr)) {
    if (typeof pr.resource === "string" && isHttpsAbsoluteUrl(pr.resource)) return pr.resource;
    const res = pr.resource;
    if (isObj(res) && typeof res.url === "string" && isHttpsAbsoluteUrl(res.url)) return res.url;
  }
  return null;
}

export type ParsedBatchItem =
  | {
      ok: true;
      index: number;
      url: string;
      method: string | null;
      listingNetwork?: string;
      dedupeKey: string;
      wantsTerms: boolean;
      acceptRaw: unknown | null;
    }
  | { ok: false; index: number; error: string };

export function parseBatchItem(raw: unknown, index: number): ParsedBatchItem {
  if (!isObj(raw)) return { ok: false, index, error: "invalid_item" };
  const methodRaw = raw.method;
  if (methodRaw !== undefined && (typeof methodRaw !== "string" || !/^[A-Za-z]{1,10}$/.test(methodRaw))) {
    return { ok: false, index, error: "invalid_method" };
  }
  const method = methodRaw === undefined ? null : methodRaw.toUpperCase();
  const url = urlFromItem(raw);
  if (!url) return { ok: false, index, error: "invalid_url" };
  const wantsTerms = itemHasPaymentTerms(raw);
  const acceptRaw = wantsTerms ? acceptRawFromItem(raw) : null;
  const netRaw = listingNetworkRawFromBatchItem(raw);
  let listingNetwork: string | undefined;
  if (netRaw !== undefined) {
    if (typeof netRaw !== "string") return { ok: false, index, error: "invalid_network" };
    const parsed = parseListingNetworkQuery(netRaw);
    if (!parsed.ok) return { ok: false, index, error: "invalid_network" };
    if (parsed.pickOpts.network) listingNetwork = parsed.pickOpts.network;
  }
  return {
    ok: true,
    index,
    url,
    method,
    listingNetwork,
    dedupeKey: dedupeKey(url, method, listingNetwork),
    wantsTerms,
    acceptRaw,
  };
}

const itemsEnvelopeSchema = z.object({
  items: z.array(z.unknown()).min(1).max(CHECK_BATCH_MAX_ITEMS),
});

export type ParseBatchBodyResult =
  | { ok: true; parsed: ParsedBatchItem[]; billableCount: number }
  | { ok: false; status: number; body: Record<string, unknown> };

export function parseCheckBatchBody(text: string): ParseBatchBodyResult | { ok: false; status: number; body: Record<string, unknown> } {
  if (Buffer.byteLength(text, "utf8") > CHECK_BATCH_MAX_BODY_BYTES) {
    return {
      ok: false,
      status: 413,
      body: { error: "body_too_large", message: "The body is larger than 256 KB.", documentation: CHECK_BATCH_DOCS },
    };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return {
      ok: false,
      status: 400,
      body: { error: "invalid_body", message: "The body must be JSON with an items array.", documentation: CHECK_BATCH_DOCS },
    };
  }
  const envelope = itemsEnvelopeSchema.safeParse(json);
  if (!envelope.success) {
    const tooMany = isObj(json) && Array.isArray(json.items) && json.items.length > CHECK_BATCH_MAX_ITEMS;
    return {
      ok: false,
      status: 400,
      body: {
        error: tooMany ? "too_many_items" : "invalid_request",
        message: tooMany
          ? `items must have 1 to ${CHECK_BATCH_MAX_ITEMS} entries.`
          : "items must be an array with 1 to 100 entries.",
        documentation: CHECK_BATCH_DOCS,
      },
    };
  }
  const parsed = envelope.data.items.map((item, index) => parseBatchItem(item, index));
  const billableCount = parsed.filter((p) => p.ok).length;
  return { ok: true, parsed, billableCount };
}

type LoadedCheck = {
  kind: "ok";
  fields: CheckBatchAnswerFields;
  out: CheckSellerOutput;
  usageNetwork?: string;
  listWallets: readonly string[];
  cacheInput: { url: string; method?: string; network?: string };
  decision: Awaited<ReturnType<typeof termsDecisionForCheckOutput>>;
} | { kind: "fail"; error: "temporarily_unavailable" };

async function loadCheckEntry(
  deps: CheckSellerDeps,
  url: string,
  method: string | null,
  listingNetwork: string | undefined,
  needsTerms: boolean,
): Promise<LoadedCheck> {
  try {
    const cacheTiming: CheckSellerCacheTiming = {};
    let usageNetwork: string | undefined;
    const wrappedDeps: CheckSellerDeps = {
      ...deps,
      omitManualListOnCheck: true,
      captureUsageNetwork: (network) => {
        usageNetwork = network;
        deps.captureUsageNetwork?.(network);
      },
    };
    const cacheInput = {
      url,
      method: method ?? undefined,
      ...(listingNetwork ? { network: listingNetwork } : {}),
    };
    const out = await getCheckSellerCached(wrappedDeps, cacheInput, cacheTiming);
    const verdict = receiptVerdictOf(out.recommendation);
    const body = await attachVerdictReceipt(
      out,
      verdict ? { canonicalInput: checkCanonicalInput(url, method), verdict, asOf: out.as_of } : null,
    );
    const fields = pickCheckBatchAnswerFields(body as Record<string, unknown>);
    // 支払い条件を渡した要素がある URL だけ照合の材料を読む（照合を求めない要素に余分な読みと失敗の筋を足さない）。
    const decision = needsTerms ? await termsDecisionForCheckOutput(deps, url, method, out, cacheTiming) : null;
    return {
      kind: "ok",
      fields,
      out,
      usageNetwork,
      listWallets: cacheTiming.listWallets ?? [],
      cacheInput,
      decision,
    };
  } catch (error) {
    logServerErrorSafe("check_batch", error);
    return { kind: "fail", error: "temporarily_unavailable" };
  }
}

export type CheckBatchItemResult =
  | ({ index: number } & CheckBatchAnswerFields & { terms_match?: string; terms_reason_codes?: string[] })
  | { index: number; error: string };

function itemFromLoaded(
  index: number,
  loaded: LoadedCheck,
  wantsTerms: boolean,
  acceptRaw: unknown | null,
): CheckBatchItemResult {
  if (loaded.kind === "fail") return { index, error: loaded.error };
  const row: CheckBatchItemResult = { index, ...loaded.fields };
  if (wantsTerms && acceptRaw !== null) {
    const terms = batchItemTermsMatch(loaded.decision, acceptRaw);
    return { ...row, terms_match: terms.terms_match, terms_reason_codes: terms.terms_reason_codes };
  }
  return row;
}

/** 1 要求のうち、初出の URL+method だけを、数えるチェーンごとに数える。 */
export function batchDecisionUsageCounts(
  parsed: ParsedBatchItem[],
  loadedByKey: Map<string, LoadedCheck>,
): Map<string, number> {
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  for (const p of parsed) {
    if (!p.ok) continue;
    if (seen.has(p.dedupeKey)) continue;
    seen.add(p.dedupeKey);
    const loaded = loadedByKey.get(p.dedupeKey);
    if (!loaded || loaded.kind === "fail") continue;
    if (isNoVerdictAnswer(loaded.out)) continue;
    const chain = decisionUsageChainOfFresh200(loaded.fields, loaded.usageNetwork);
    if (!chain) continue;
    counts.set(chain, (counts.get(chain) ?? 0) + 1);
  }
  return counts;
}

async function applyBatchManualList(
  deps: CheckSellerDeps,
  uniqueEntries: ReadonlyArray<[string, { url: string; method: string | null; needsTerms: boolean }]>,
  loadedByKey: Map<string, LoadedCheck>,
): Promise<void> {
  const session = deps.manualListSession ?? new ManualListLookupSession();
  const allWallets: string[] = [];
  const perKey = new Map<string, readonly string[]>();
  const keysWithWallets: string[] = [];

  for (const [key] of uniqueEntries) {
    const loaded = loadedByKey.get(key);
    if (!loaded || loaded.kind === "fail") continue;
    if (loaded.out.not_in_catalog) continue;
    if (loaded.listWallets.length === 0) continue;
    perKey.set(key, loaded.listWallets);
    allWallets.push(...loaded.listWallets);
    keysWithWallets.push(key);
  }
  if (allWallets.length === 0) return;

  try {
    await session.ensurePolicies(deps.apiKeyId, allWallets);
  } catch (error) {
    logServerErrorSafe("check_batch_manual_list", error);
    for (const key of keysWithWallets) {
      loadedByKey.set(key, { kind: "fail", error: "temporarily_unavailable" });
    }
    return;
  }

  const { checkSellerBundle } = await import("@/lib/mcp/tools");
  const blockedKeys = uniqueEntries.filter(([key]) => perKey.has(key));

  await mapWithConcurrency(blockedKeys, CHECK_BATCH_CONCURRENCY, async ([key, { url, method }]) => {
    const loaded = loadedByKey.get(key);
    if (!loaded || loaded.kind === "fail") return;
    const listWallets = perKey.get(key);
    if (!listWallets || listWallets.length === 0) return;
    if (!(await session.isSellerBlacklisted(deps.apiKeyId, listWallets))) return;

    try {
      const blocked = await checkSellerBundle(
        { ...deps, checkSellerOperatorBlacklist: true },
        loaded.cacheInput,
      );
      loaded.out = blocked.seller;
      const verdict = receiptVerdictOf(loaded.out.recommendation);
      const body = await attachVerdictReceipt(
        loaded.out,
        verdict ? { canonicalInput: checkCanonicalInput(url, method), verdict, asOf: loaded.out.as_of } : null,
      );
      loaded.fields = pickCheckBatchAnswerFields(body as Record<string, unknown>);
    } catch (error) {
      logServerErrorSafe("check_batch_list_redecide", error);
      loadedByKey.set(key, { kind: "fail", error: "temporarily_unavailable" });
    }
  });
}

export async function handleCheckBatch(
  request: Request,
  ctx: AuthenticatedContext,
  deps: CheckSellerDeps,
): Promise<Response> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > CHECK_BATCH_MAX_BODY_BYTES) {
    return signedJson(
      request,
      { error: "body_too_large", message: "The body is larger than 256 KB.", documentation: CHECK_BATCH_DOCS },
      { status: 413, headers: withNoindex({ "Cache-Control": "private, no-store" }) },
    );
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    return signedJson(
      request,
      { error: "invalid_body", message: "The body could not be read.", documentation: CHECK_BATCH_DOCS },
      { status: 400, headers: withNoindex({ "Cache-Control": "private, no-store" }) },
    );
  }
  const parsedBody = parseCheckBatchBody(text);
  if (!parsedBody.ok) {
    return signedJson(request, parsedBody.body, {
      status: parsedBody.status,
      headers: withNoindex({ "Cache-Control": "private, no-store" }),
    });
  }

  const { parsed, billableCount } = parsedBody;
  let rateLimit: import("@/lib/api/rate-limit").RateLimitResult | undefined;
  if (billableCount > 0) {
    const limited = await applyRateLimit(ctx, billableCount);
    if (!limited.ok) return limited.error;
    rateLimit = limited.rateLimit;
  }

  const uniqueKeys = new Map<
    string,
    { url: string; method: string | null; listingNetwork: string | undefined; needsTerms: boolean }
  >();
  for (const p of parsed) {
    if (!p.ok) continue;
    const seen = uniqueKeys.get(p.dedupeKey);
    if (!seen) {
      uniqueKeys.set(p.dedupeKey, {
        url: p.url,
        method: p.method,
        listingNetwork: p.listingNetwork,
        needsTerms: p.wantsTerms,
      });
    } else if (p.wantsTerms) seen.needsTerms = true;
  }

  const loadedByKey = new Map<string, LoadedCheck>();
  const uniqueEntries = [...uniqueKeys.entries()];
  await mapWithConcurrency(uniqueEntries, CHECK_BATCH_CONCURRENCY, async ([key, { url, method, listingNetwork, needsTerms }]) => {
    loadedByKey.set(key, await loadCheckEntry(deps, url, method, listingNetwork, needsTerms));
  });

  await applyBatchManualList(deps, uniqueEntries, loadedByKey);

  let refundUnits = 0;
  const items: CheckBatchItemResult[] = parsed.map((p) => {
    if (!p.ok) return { index: p.index, error: p.error };
    const loaded = loadedByKey.get(p.dedupeKey)!;
    // 読めない要素と、判定の無い 200（not_in_catalog・network_unmatched）は月次単位を戻す。
    if (loaded.kind === "fail" || (loaded.kind === "ok" && isNoVerdictAnswer(loaded.out))) refundUnits++;
    return itemFromLoaded(p.index, loaded, p.wantsTerms, p.acceptRaw);
  });

  if (refundUnits > 0 && rateLimit) {
    // 応答の前に待つ。X-RateLimit-Used は戻したあとの値（予約から、判定の無かった件数を引く）。
    // prepaid の usage は月次の頭打ちで、この予約では増えていない。
    await refundRateLimitUnits(ctx, refundUnits, rateLimit);
    if (rateLimit.source !== "prepaid") {
      rateLimit = { ...rateLimit, usage: Math.max(0, rateLimit.usage - refundUnits) };
    }
  }

  const okItems = items.filter((i): i is CheckBatchItemResult & CheckBatchAnswerFields => !("error" in i));
  const rulesVersion =
    okItems.find((i) => typeof i.rules_version === "string")?.rules_version ??
    (typeof okItems[0]?.rules_version === "string" ? okItems[0].rules_version : null);
  // 応答を作った時刻。各要素の読んだ時刻は要素の as_of。
  const retrievedAt = new Date().toISOString();

  const body = {
    items,
    count: items.length,
    retrieved_at: retrievedAt,
    rules_version: rulesVersion ?? "",
    documentation: CHECK_BATCH_DOCS,
  };

  recordBatchDecisionUsage(ctx.apiKeyId, batchDecisionUsageCounts(parsed, loadedByKey));

  let res = signedJson(request, body, {
    headers: withNoindex({ "Cache-Control": "private, no-store" }),
  });
  if (rateLimit) res = withRateLimitHeaders(res, rateLimit);
  return res;
}