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
import { readOffer } from "@/lib/api/terms-in-ledger-units";
import { getCheckSellerCached, type CheckSellerCacheTiming } from "@/lib/api/check-seller-cache";
import { offerFit } from "@/lib/answer-summary/offer-fit";
import { withOfferVerdict } from "@/lib/answer-summary/offer-verdict";
import { batchItemTermsMatch } from "@/lib/api/check-batch-terms";
import { termsDecisionForCheckOutput } from "@/lib/api/terms-decision";
import { withNoindex } from "@/lib/api/public-read-robots";
import { completeHttpsUrl } from "@/lib/ids/url-text";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import type { CheckSellerDeps } from "@/lib/mcp/tools";
import type { CheckSellerOutput } from "@/lib/mcp/schemas";
import { attachVerdictReceipt, checkCanonicalInput, receiptVerdictOf } from "@/lib/receipts/verdict-receipt";
import { isNoVerdictAnswer } from "@/lib/api/no-verdict-answer";
import { signedJson } from "@/lib/signing/response-signature";
import { mapWithConcurrency } from "@/lib/util/concurrency";
import { decisionUsageChainOfFresh200, recordBatchDecisionUsage, usageChainOf } from "@/lib/api/decision-usage";
import {
  decisionLogCanonicalSellerUrl,
  decisionLogPayTo,
  decisionLogVerdict,
  recordDecisionLogBatch,
  type DecisionLogWrite,
  DECISION_LOG_CHAIN,
} from "@/lib/api/decision-log";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { ethereumWalletForManualList, ManualListLookupSession } from "@/lib/decision/manual-list-enforce";
import { blockOutputWithoutDecide } from "@/lib/api/check-seller-manual-list";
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
  "listing_recommendation",
  "reason_codes",
  "verified_terms",
  "other_network_delivery",
  "verified_pay_to_by_network",
  "pay_to_flags",
  "pay_to_hosts",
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

/**
 * 要素が 1 つの offer を全部言っているか。判定を offer に合わせて下げるのはこの時だけ: payment_requirements か、平らな 5 つの欄の全部。
 * network だけ・受取先だけの要素は、これまでと同じ答えのまま。
 */
function itemStatesOffer(item: Record<string, unknown>): boolean {
  return "payment_requirements" in item || PAYMENT_FIELD_KEYS.every((k) => typeof item[k] === "string" || (k === "amount" && item[k] !== undefined));
}

/** 要素の payment 欄から名簿照合用の payTo / pay_to を読む（presign の accepts と同じ）。 */
export function payToFromBatchAcceptRaw(acceptRaw: unknown | null): string | null {
  if (!isObj(acceptRaw)) return null;
  const payTo = acceptRaw.payTo ?? acceptRaw.pay_to;
  return typeof payTo === "string" ? payTo : null;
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
  const url = typeof item.url === "string" ? item.url : null;
  if (url !== null && isHttpsAbsoluteUrl(url)) return url;
  const pr = item.payment_requirements;
  if (isObj(pr)) {
    if (typeof pr.resource === "string" && isHttpsAbsoluteUrl(pr.resource)) return pr.resource;
    const res = pr.resource;
    if (isObj(res) && typeof res.url === "string" && isHttpsAbsoluteUrl(res.url)) return res.url;
  }
  // Only when neither names an https URL: the resource of the 402 is more exact than a completed url.
  const completed = url === null ? null : completeHttpsUrl(url);
  return completed !== null && isHttpsAbsoluteUrl(completed) ? completed : null;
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
      /** 1 つの offer を全部言っている要素。判定を offer に合わせるのはこの時だけ。 */
      statesOffer?: boolean;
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
    statesOffer: itemStatesOffer(raw),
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
    const decision = needsTerms ? await termsDecisionForCheckOutput(deps, url, method, out, cacheTiming, listingNetwork) : null;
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

export type BatchItemManualListOverride = {
  fields: CheckBatchAnswerFields;
  out: CheckSellerOutput;
};

type BatchManualListApplied = {
  itemOverrides: Map<number, BatchItemManualListOverride>;
  itemErrors: Map<number, "temporarily_unavailable">;
};

function itemFromLoaded(
  index: number,
  loaded: LoadedCheck,
  wantsTerms: boolean,
  acceptRaw: unknown | null,
  manualOverride?: BatchItemManualListOverride,
  statesOffer = false,
): CheckBatchItemResult {
  if (loaded.kind === "fail") return { index, error: loaded.error };
  const basis = manualOverride?.fields ?? loaded.fields;
  const row = { index, ...basis } as { index: number } & CheckBatchAnswerFields & Pick<CheckSellerOutput, "recommendation" | "listing_recommendation" | "reason_codes" | "verified_terms" | "verified_pay_to_by_network">;
  if (wantsTerms && acceptRaw !== null) {
    const terms = batchItemTermsMatch(loaded.decision, acceptRaw, statesOffer);
    // presign・MCP check と同じ関数。名簿で BLOCK になった要素は BLOCK のまま。
    const said = statesOffer ? withOfferVerdict(row, offerFit({ ...readOffer(acceptRaw).names, reason_codes: terms.terms_reason_codes }, row)) : row;
    return { ...said, terms_match: terms.terms_match, terms_reason_codes: terms.terms_reason_codes };
  }
  return row;
}

function batchUsageChainForCount(
  fields: CheckBatchAnswerFields,
  out: CheckSellerOutput,
  usageNetwork?: string,
): string {
  const rec = out.recommendation;
  if (rec !== "ALLOW" && rec !== "WARN" && rec !== "BLOCK") return "";
  if (out.not_in_catalog !== true && out.network_unmatched !== true) {
    return decisionUsageChainOfFresh200(fields, usageNetwork);
  }
  return usageChainOf(usageNetwork ?? "") || "";
}

function hasBatchVerdictRecommendation(out: CheckSellerOutput): boolean {
  const rec = out.recommendation;
  return rec === "ALLOW" || rec === "WARN" || rec === "BLOCK";
}

function batchElementRefundsQuota(out: CheckSellerOutput | null, loadedFail: boolean): boolean {
  if (loadedFail || !out) return true;
  if (hasBatchVerdictRecommendation(out)) return false;
  return isNoVerdictAnswer(out);
}

function effectiveBatchVerdictForDedupeKey(
  dedupeKey: string,
  parsed: ParsedBatchItem[],
  loadedByKey: Map<string, LoadedCheck>,
  itemOverrides: Map<number, BatchItemManualListOverride>,
): { fields: CheckBatchAnswerFields; out: CheckSellerOutput; usageNetwork?: string } | null {
  const loaded = loadedByKey.get(dedupeKey);
  if (!loaded || loaded.kind === "fail") return null;
  if (hasBatchVerdictRecommendation(loaded.out)) {
    return { fields: loaded.fields, out: loaded.out, usageNetwork: loaded.usageNetwork };
  }
  for (const p of parsed) {
    if (!p.ok || p.dedupeKey !== dedupeKey) continue;
    const ov = itemOverrides.get(p.index);
    if (ov && hasBatchVerdictRecommendation(ov.out)) {
      return { fields: ov.fields, out: ov.out, usageNetwork: loaded.usageNetwork };
    }
  }
  return { fields: loaded.fields, out: loaded.out, usageNetwork: loaded.usageNetwork };
}

/** 1 要求のうち、初出の URL+method だけを、数えるチェーンごとに数える。 */
export function batchDecisionUsageCounts(
  parsed: ParsedBatchItem[],
  loadedByKey: Map<string, LoadedCheck>,
  itemOverrides: Map<number, BatchItemManualListOverride> = new Map(),
): Map<string, number> {
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  for (const p of parsed) {
    if (!p.ok) continue;
    if (seen.has(p.dedupeKey)) continue;
    seen.add(p.dedupeKey);
    const effective = effectiveBatchVerdictForDedupeKey(p.dedupeKey, parsed, loadedByKey, itemOverrides);
    if (!effective) continue;
    const chain = batchUsageChainForCount(effective.fields, effective.out, effective.usageNetwork);
    if (!chain) continue;
    counts.set(chain, (counts.get(chain) ?? 0) + 1);
  }
  return counts;
}

/** batch のうち Celo で数える初出 URL ごとに 1 行。decision_usage の batchDecisionUsageCounts と同じ初出規則。 */
export function batchDecisionLogWrites(
  apiKeyId: string,
  parsed: ParsedBatchItem[],
  loadedByKey: Map<string, LoadedCheck>,
  itemOverrides: Map<number, BatchItemManualListOverride> = new Map(),
  decidedAt: Date = new Date(),
): DecisionLogWrite[] {
  const seen = new Set<string>();
  const rows: DecisionLogWrite[] = [];
  for (const p of parsed) {
    if (!p.ok) continue;
    if (seen.has(p.dedupeKey)) continue;
    seen.add(p.dedupeKey);
    const effective = effectiveBatchVerdictForDedupeKey(p.dedupeKey, parsed, loadedByKey, itemOverrides);
    if (!effective) continue;
    const chain = batchUsageChainForCount(effective.fields, effective.out, effective.usageNetwork);
    if (chain !== DECISION_LOG_CHAIN) continue;
    const verdict = decisionLogVerdict(effective.out);
    if (!verdict) continue;
    const sellerCanon = decisionLogCanonicalSellerUrl(effective.out);
    if (!sellerCanon) continue;
    let callerPayTo: string | null = null;
    for (const item of parsed) {
      if (!item.ok || item.dedupeKey !== p.dedupeKey) continue;
      const fromAccept = payToFromBatchAcceptRaw(item.acceptRaw);
      if (fromAccept) {
        callerPayTo = fromAccept;
        break;
      }
    }
    const payTo = decisionLogPayTo(effective.out, callerPayTo);
    rows.push({
      apiKeyId,
      chain,
      sellerUrl: sellerCanon,
      verdict,
      entry: "batch",
      payTo,
      decidedAt,
    });
  }
  return rows;
}

async function fieldsAfterManualBlock(
  out: CheckSellerOutput,
  url: string,
  method: string | null,
): Promise<CheckBatchAnswerFields> {
  const verdict = receiptVerdictOf(out.recommendation);
  const body = await attachVerdictReceipt(
    out,
    verdict ? { canonicalInput: checkCanonicalInput(url, method), verdict, asOf: out.as_of } : null,
  );
  return pickCheckBatchAnswerFields(body as Record<string, unknown>);
}

async function applyBatchManualList(
  deps: CheckSellerDeps,
  uniqueEntries: ReadonlyArray<[string, { url: string; method: string | null; needsTerms: boolean }]>,
  loadedByKey: Map<string, LoadedCheck>,
  parsed: ParsedBatchItem[],
): Promise<BatchManualListApplied> {
  const itemOverrides = new Map<number, BatchItemManualListOverride>();
  const itemErrors = new Map<number, "temporarily_unavailable">();
  const session = deps.manualListSession ?? new ManualListLookupSession();
  const payToByIndex = new Map<number, string>();
  const payTosByKey = new Map<string, string[]>();

  for (const p of parsed) {
    if (!p.ok || !p.wantsTerms || p.acceptRaw === null) continue;
    const payTo = payToFromBatchAcceptRaw(p.acceptRaw);
    if (!payTo) continue;
    payToByIndex.set(p.index, payTo);
    const rows = payTosByKey.get(p.dedupeKey) ?? [];
    rows.push(payTo);
    payTosByKey.set(p.dedupeKey, rows);
  }

  const allWallets: string[] = [];
  const perKeyListWallets = new Map<string, readonly string[]>();
  const keysWithWallets: string[] = [];

  for (const [key] of uniqueEntries) {
    const loaded = loadedByKey.get(key);
    if (!loaded || loaded.kind === "fail") continue;
    const listWallets = loaded.listWallets;
    const itemPayTos = payTosByKey.get(key) ?? [];
    const walletsForLookup: string[] = [...listWallets];
    for (const raw of itemPayTos) {
      if (ethereumWalletForManualList(raw)) walletsForLookup.push(raw);
    }
    if (walletsForLookup.length === 0) continue;
    perKeyListWallets.set(key, listWallets);
    allWallets.push(...walletsForLookup);
    keysWithWallets.push(key);
  }
  if (allWallets.length === 0) return { itemOverrides, itemErrors };

  try {
    await session.ensurePolicies(deps.apiKeyId, allWallets);
  } catch (error) {
    logServerErrorSafe("check_batch_manual_list", error);
    for (const key of keysWithWallets) {
      const listWallets = perKeyListWallets.get(key) ?? [];
      if (listWallets.length > 0) {
        loadedByKey.set(key, { kind: "fail", error: "temporarily_unavailable" });
        continue;
      }
      for (const p of parsed) {
        if (!p.ok || p.dedupeKey !== key) continue;
        if (payToByIndex.has(p.index)) itemErrors.set(p.index, "temporarily_unavailable");
      }
    }
    return { itemOverrides, itemErrors };
  }

  const { checkSellerBundle } = await import("@/lib/mcp/tools");

  await mapWithConcurrency(keysWithWallets, CHECK_BATCH_CONCURRENCY, async (key) => {
    const entry = uniqueEntries.find(([k]) => k === key);
    if (!entry) return;
    const [, { url, method }] = entry;
    const loaded = loadedByKey.get(key);
    if (!loaded || loaded.kind === "fail") return;
    const listWallets = perKeyListWallets.get(key) ?? [];
    if (listWallets.length === 0 || loaded.out.not_in_catalog) return;
    if (!(await session.isSellerBlacklisted(deps.apiKeyId, listWallets))) return;

    try {
      const blocked = await checkSellerBundle(
        { ...deps, checkSellerOperatorBlacklist: true },
        loaded.cacheInput,
      );
      loaded.out = blocked.seller;
      loaded.fields = await fieldsAfterManualBlock(loaded.out, url, method);
    } catch (error) {
      logServerErrorSafe("check_batch_list_redecide", error);
      loadedByKey.set(key, { kind: "fail", error: "temporarily_unavailable" });
    }
  });

  await mapWithConcurrency(parsed, CHECK_BATCH_CONCURRENCY, async (p) => {
    if (!p.ok) return;
    const payTo = payToByIndex.get(p.index);
    if (!payTo) return;
    const loaded = loadedByKey.get(p.dedupeKey);
    if (!loaded || loaded.kind === "fail") return;

    try {
      if (!(await session.isSellerBlacklisted(deps.apiKeyId, [payTo]))) return;

      if (
        !loaded.out.not_in_catalog &&
        loaded.out.recommendation === "BLOCK" &&
        loaded.out.reason_codes.includes("operator_blacklist")
      ) {
        return;
      }

      let blockedOut: CheckSellerOutput;
      if (loaded.out.not_in_catalog || loaded.out.recommendation === null) {
        blockedOut = blockOutputWithoutDecide(loaded.out);
      } else {
        const blocked = await checkSellerBundle(
          { ...deps, checkSellerOperatorBlacklist: true },
          loaded.cacheInput,
        );
        blockedOut = blocked.seller;
      }
      itemOverrides.set(p.index, {
        out: blockedOut,
        fields: await fieldsAfterManualBlock(blockedOut, p.url, p.method),
      });
    } catch (error) {
      logServerErrorSafe("check_batch_item_payto_list", error);
      itemErrors.set(p.index, "temporarily_unavailable");
    }
  });

  return { itemOverrides, itemErrors };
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

  const { itemOverrides, itemErrors } = await applyBatchManualList(deps, uniqueEntries, loadedByKey, parsed);

  let refundUnits = 0;
  const items: CheckBatchItemResult[] = parsed.map((p) => {
    if (!p.ok) return { index: p.index, error: p.error };
    const loaded = loadedByKey.get(p.dedupeKey)!;
    if (loaded.kind !== "fail") {
      const forced = itemErrors.get(p.index);
      if (forced) {
        refundUnits++;
        return { index: p.index, error: forced };
      }
    }
    const override = itemOverrides.get(p.index);
    const effectiveOut = override?.out ?? (loaded.kind === "ok" ? loaded.out : null);
    // 読めない要素と、recommendation が null の要素は月次単位を戻す。BLOCK / ALLOW / WARN は not_in_catalog でも戻さない。
    if (batchElementRefundsQuota(effectiveOut, loaded.kind === "fail")) refundUnits++;
    return itemFromLoaded(p.index, loaded, p.wantsTerms, p.acceptRaw, override, p.statesOffer);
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

  recordBatchDecisionUsage(ctx.apiKeyId, batchDecisionUsageCounts(parsed, loadedByKey, itemOverrides));
  recordDecisionLogBatch(batchDecisionLogWrites(ctx.apiKeyId, parsed, loadedByKey, itemOverrides, new Date(retrievedAt)));

  let res = signedJson(request, body, {
    headers: withNoindex({ "Cache-Control": "private, no-store" }),
  });
  if (rateLimit) res = withRateLimitHeaders(res, rateLimit);
  return res;
}