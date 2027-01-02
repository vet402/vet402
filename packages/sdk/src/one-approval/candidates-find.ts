import { oneApprovalRowForChain } from "./chain-row.js";
import { candidateKey, readSource, type FindAndPaySource } from "../find-and-pay.js";
import { DEFAULT_API_URL } from "../index.js";
import { decodePaymentRequired } from "../safe-pay-delivery.js";
import { assertSellerRequest, readBoundedText, readChallengeHeader, sellerRequestInit, type SellerRequest } from "../seller-request.js";
import { canonicalListingNetwork } from "../terms-match.js";
import type { Candidate } from "../until-delivered/plan.js";
import { clientIdentityHeaders } from "../user-agent.js";
import { nameOf } from "./revision-files.js";
import type { ValidatedOneApprovalTerms } from "./types.js";

const READ_MS = 5_000;
const MAX_FIND_BYTES = 1_048_576;
const MAX_SHOPS = 10;
const UNITS = /^[1-9][0-9]{0,77}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

type Row = Record<string, unknown>;
const isObject = (v: unknown): v is Row => typeof v === "object" && v !== null && !Array.isArray(v);
const same = (a: unknown, b: string): boolean => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
/** ALLOW, then WARN, then everything else. */
const caution = (verdict: string): number => (verdict === "ALLOW" ? 0 : verdict === "WARN" ? 1 : 2);

/** What vet402 says about a listed shop, or null for a row that cannot become a candidate. */
function listed(row: unknown): { url: string; verdict: string; pay_to: string } | null {
  if (!isObject(row) || typeof row.url !== "string") return null;
  const url = candidateKey(row.url);
  const verdict = isObject(row.check) ? row.check.recommendation : null;
  const accept = isObject(row.pay_with) ? row.pay_with.accept : null;
  const pay_to = isObject(accept) ? accept.pay_to : null;
  if (url === null || typeof verdict !== "string" || verdict === "" || typeof pay_to !== "string" || !ADDRESS.test(pay_to)) return null;
  return { url, verdict, pay_to };
}

/**
 * The shops for a goal: one free vet402 search, then the live 402 of each listed shop, read without paying.
 * Price and payee come from the live 402, and a shop whose payee is not the one vet402 lists is left out.
 * It throws `find_unreadable` when the search cannot be read, which is different from finding no shop.
 */
export function candidatesFromFind(input: {
  fetch: typeof globalThis.fetch;
  baseUrl?: string;
  query: FindAndPaySource;
  request: SellerRequest;
  terms: ValidatedOneApprovalTerms;
  maxPerCallUnits: string;
}): () => Promise<readonly Candidate[]> {
  const { fetch, request, maxPerCallUnits } = input;
  const { chain_id, token } = input.terms;
  if (!UNITS.test(maxPerCallUnits)) throw new Error("max_per_call_invalid");
  const row = oneApprovalRowForChain(chain_id);
  if (!row || !same(token, row.asset)) throw new Error("unsupported_token");
  assertSellerRequest(request);
  const network = row.network;
  const source = readSource(input.query);
  const search = `${(input.baseUrl ?? DEFAULT_API_URL).replace(/\/$/, "")}/find?${new URLSearchParams({ [source.kind]: source.value, pay_network: network, pay_asset: token })}`;

  /** The lowest amount within the limit that the shop asks for this payee, or null. */
  const priceOf = async (url: string, payTo: string): Promise<string | null> => {
    try {
      const probe = await fetch(url, { ...(sellerRequestInit(request) as RequestInit), redirect: "error", signal: AbortSignal.timeout(READ_MS) });
      const challenge = probe.status === 402 ? decodePaymentRequired(await readChallengeHeader(probe, READ_MS)) : null;
      if (!Array.isArray(challenge?.accepts)) return null;
      let lowest: string | null = null;
      for (const o of challenge.accepts as unknown[]) {
        if (!isObject(o) || o.scheme !== "exact" || typeof o.network !== "string" || canonicalListingNetwork(o.network) !== network) continue;
        const amount = challenge.x402Version === 1 ? o.maxAmountRequired : o.amount;
        if (!same(o.asset, token) || !same(o.payTo, payTo) || typeof amount !== "string" || !UNITS.test(amount)) continue;
        if (BigInt(amount) <= BigInt(maxPerCallUnits) && (lowest === null || BigInt(amount) < BigInt(lowest))) lowest = amount;
      }
      return lowest;
    } catch {
      // Only this shop is left out.
    }
    return null;
  };

  return async () => {
    let rows: unknown;
    try {
      const found = await fetch(search, { headers: clientIdentityHeaders(), redirect: "error", signal: AbortSignal.timeout(READ_MS) });
      const text = found.ok ? await readBoundedText(found, MAX_FIND_BYTES, READ_MS) : null;
      rows = (JSON.parse(text ?? "null") as Row | null)?.alternatives;
    } catch {
      rows = null;
    }
    if (!Array.isArray(rows)) throw new Error("find_unreadable");
    // A promised refund is not modeled here, and calling such a payment lost would be wrong. One row with a refund is enough to leave the URL out.
    const refunds = new Set<string>();
    const blocked = new Set<string>();
    for (const row of rows) {
      const key = isObject(row) && typeof row.url === "string" ? candidateKey(row.url) : null;
      if (key === null || !isObject(row)) continue;
      if (row.protect_refund === "available" || row.protectRefund === "available") refunds.add(key);
      if (isObject(row.check) && row.check.recommendation === "BLOCK") blocked.add(key);
    }
    const shops = new Map<string, NonNullable<ReturnType<typeof listed>>>();
    for (const row of rows) {
      const shop = listed(row);
      if (shop === null || refunds.has(shop.url)) continue;
      const prev = shops.get(shop.url);
      if (prev !== undefined && !same(prev.pay_to, shop.pay_to)) continue;
      const verdict = blocked.has(shop.url) ? "BLOCK" : prev !== undefined && caution(prev.verdict) >= caution(shop.verdict) ? prev.verdict : shop.verdict;
      if (prev === undefined && shops.size >= MAX_SHOPS) continue;
      shops.set(shop.url, { ...shop, verdict });
    }
    const read = await Promise.all([...shops.values()].map(async ({ url, verdict, pay_to }) => {
      const price_units = await priceOf(url, pay_to);
      return price_units === null ? [] : [{ id: nameOf(url), url, pay_to: pay_to.toLowerCase(), network, token, price_units, refundable: false, verdict }];
    }));
    return read.flat();
  };
}
