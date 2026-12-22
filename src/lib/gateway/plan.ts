// ============================================================
// Circle Gateway pay plan (2026-12-22, stage 1, read only).
//
// From one address's Gateway balances and the catalog accepts of sellers, says which
// sellers that balance can pay, by which route, and the fee Circle estimates.
//
//   gateway_batched   The seller accepts exact with extra.name GatewayWalletBatched on a Gateway
//                     chain. Paid from the balance on that same chain. Circle lists no per-payment fee.
//   mint_then_exact   The seller accepts the canonical USDC exact on a Gateway chain. Circle mints
//                     USDC from one source chain's balance to the same address on the seller's chain,
//                     then that address signs the usual exact payment. Fee from POST /v1/estimate.
//
// Nothing here signs, deposits, submits a transfer, or holds funds. vet402 is not a delegate.
// Unknown stays unknown: a balance or fee Circle did not return is null, never 0.
// ============================================================
import {
  GATEWAY_BATCHED_NAME,
  GATEWAY_CHAINS,
  GATEWAY_WALLET_MAINNET,
  formatUsdc,
  gatewayChainByCaip2,
  isEvmAddress,
  type GatewayChain,
} from "./chains";
import type { GatewayChainBalance, GatewayFeeQuote } from "./api";

export type GatewayRoute = "gateway_batched" | "mint_then_exact";

/** One seller listing as read from the catalog (accepts as vet402 last synced them). */
export type GatewaySellerRow = {
  observatoryId: string;
  url: string;
  method: string | null;
  rawAccepts: unknown;
  delivered30d: number;
  paidAttempts30d: number;
};

export type GatewayAccept = { route: GatewayRoute; chain: GatewayChain; amount: bigint };

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Largest price this plan looks at (USDC base units). Mirrors the 5 USDC cap of the approval flow. */
export const GATEWAY_PLAN_MAX_PRICE_UNITS = 5_000_000n;

/**
 * Accepts in raw_accepts that a Gateway balance could pay. Asset, chain and contract must match the
 * fixed table. Other assets, chains, schemes, and transfer methods are left out.
 */
export function gatewayAcceptsOf(rawAccepts: unknown): GatewayAccept[] {
  if (!Array.isArray(rawAccepts)) return [];
  const out: GatewayAccept[] = [];
  for (const raw of rawAccepts) {
    const rec = asRecord(raw);
    if (!rec || rec.scheme !== "exact") continue;
    if (typeof rec.network !== "string") continue;
    const chain = gatewayChainByCaip2(rec.network);
    if (!chain) continue;
    if (typeof rec.asset !== "string" || rec.asset.toLowerCase() !== chain.usdc) continue;
    if (typeof rec.payTo !== "string" || !isEvmAddress(rec.payTo)) continue;
    const amountRaw = typeof rec.amount === "string" ? rec.amount : typeof rec.maxAmountRequired === "string" ? rec.maxAmountRequired : null;
    if (amountRaw === null || !/^[1-9][0-9]{0,29}$/.test(amountRaw)) continue;
    const amount = BigInt(amountRaw);
    if (amount > GATEWAY_PLAN_MAX_PRICE_UNITS) continue;
    const extra = asRecord(rec.extra);
    if (extra?.name === GATEWAY_BATCHED_NAME) {
      if (extra.version !== "1") continue;
      if (typeof extra.verifyingContract !== "string" || extra.verifyingContract.toLowerCase() !== GATEWAY_WALLET_MAINNET) continue;
      out.push({ route: "gateway_batched", chain, amount });
      continue;
    }
    const method = extra?.assetTransferMethod;
    if (method !== undefined && method !== "eip3009") continue;
    if (extra?.verifyingContract !== undefined && String(extra.verifyingContract).toLowerCase() !== chain.usdc) continue;
    out.push({ route: "mint_then_exact", chain, amount });
  }
  return out;
}

export type BalancesRead = { status: "ok"; chains: GatewayChainBalance[] } | { status: "unknown"; reason: string };

export type FeeRead = { status: "ok"; quotes: GatewayFeeQuote[] } | { status: "unknown"; reason: string };

export type PlanSellerItem = {
  url: string;
  method: string | null;
  record_id: string;
  route: GatewayRoute;
  seller_chain: string;
  seller_network: string;
  price_usdc: string;
  /** Chain whose Gateway balance pays. */
  source_chain: string | null;
  fee_usdc: string | null;
  fee_basis: "circle_estimate" | "circle_lists_no_per_payment_fee" | "unknown";
  total_usdc: string | null;
  fee_exceeds_price: boolean | null;
  payable: "yes" | "unknown";
  delivered_30d: number;
  paid_attempts_30d: number;
};

export type PlanRouteSummary = {
  route: GatewayRoute;
  signatures: number;
  status: "available" | "none" | "unknown";
  sellers: number;
};

export type GatewayPayPlanCore = {
  balances_status: "ok" | "unknown";
  balances_unknown_reason: string | null;
  total_available_usdc: string | null;
  chains: { chain: string; network: string; domain: number; available_usdc: string | null; pending_batch_usdc: string | null }[];
  routes: PlanRouteSummary[];
  sellers: PlanSellerItem[];
  sellers_status: "ok" | "unknown";
  sellers_checked: number;
  can_pay: boolean | null;
  fees_status: "ok" | "unknown" | "not_needed";
};

/** Sellers returned at most. */
export const GATEWAY_PLAN_MAX_SELLERS = 20;

type Candidate = { row: GatewaySellerRow; accept: GatewayAccept };

function cheapestQuote(
  accept: GatewayAccept,
  fees: Map<number, FeeRead>,
  available: Map<number, bigint | null>,
): { kind: "yes"; quote: GatewayFeeQuote } | { kind: "unknown" } | { kind: "no" } {
  const read = fees.get(accept.chain.domain);
  if (!read || read.status !== "ok") return { kind: "unknown" };
  let best: GatewayFeeQuote | null = null;
  for (const q of read.quotes) {
    const bal = available.get(q.source.domain);
    if (bal === null || bal === undefined) continue;
    if (bal < accept.amount + q.fee) continue;
    if (!best || q.fee < best.fee) best = q;
  }
  return best ? { kind: "yes", quote: best } : { kind: "no" };
}

/** Destination chains that need a fee estimate, and the price to estimate at (highest candidate price there). */
export function feeRequestsFor(
  rows: readonly GatewaySellerRow[],
  maxDestinations: number,
): { destination: GatewayChain; value: bigint }[] {
  const byDomain = new Map<number, { destination: GatewayChain; value: bigint; count: number }>();
  for (const row of rows) {
    for (const a of gatewayAcceptsOf(row.rawAccepts)) {
      if (a.route !== "mint_then_exact") continue;
      const got = byDomain.get(a.chain.domain);
      if (got) {
        got.count += 1;
        if (a.amount > got.value) got.value = a.amount;
      } else byDomain.set(a.chain.domain, { destination: a.chain, value: a.amount, count: 1 });
    }
  }
  return [...byDomain.values()]
    .sort((a, b) => b.count - a.count || a.destination.domain - b.destination.domain)
    .slice(0, maxDestinations)
    .map(({ destination, value }) => ({ destination, value }));
}

/** Source chains for mint_then_exact: positive balance and on by default (Ethereum is off). */
export function feeSourcesFor(balances: BalancesRead): GatewayChain[] {
  if (balances.status !== "ok") return [];
  return balances.chains.filter((b) => b.chain.defaultSource && b.available !== null && b.available > 0n).map((b) => b.chain);
}

export function buildGatewayPlanCore(input: {
  balances: BalancesRead;
  sellers: { status: "ok"; rows: GatewaySellerRow[] } | { status: "unknown" };
  /** Fee reads by destination domain. Missing domain = not estimated. */
  fees: Map<number, FeeRead>;
}): GatewayPayPlanCore {
  const { balances } = input;
  const available = new Map<number, bigint | null>();
  if (balances.status === "ok") for (const b of balances.chains) available.set(b.chain.domain, b.available);

  const chains = GATEWAY_CHAINS.map((chain) => {
    const b = balances.status === "ok" ? balances.chains.find((x) => x.chain.domain === chain.domain) : undefined;
    return {
      chain: chain.label,
      network: chain.caip2,
      domain: chain.domain,
      available_usdc: b && b.available !== null ? formatUsdc(b.available) : null,
      pending_batch_usdc: b && b.pendingBatch !== null ? formatUsdc(b.pendingBatch) : null,
    };
  });
  const knownAll = balances.status === "ok" && balances.chains.every((b) => b.available !== null);
  const total =
    balances.status === "ok" && knownAll ? balances.chains.reduce((s, b) => s + (b.available ?? 0n), 0n) : null;

  const rows = input.sellers.status === "ok" ? input.sellers.rows : [];
  const candidates: Candidate[] = [];
  for (const row of rows) for (const accept of gatewayAcceptsOf(row.rawAccepts)) candidates.push({ row, accept });

  // Best route per listing: gateway_batched when the same-chain balance covers the price, else the cheapest mint.
  const picked = new Map<string, PlanSellerItem>();
  for (const { row, accept } of candidates) {
    let item: PlanSellerItem | null = null;
    const base = {
      url: row.url,
      method: row.method,
      record_id: row.observatoryId,
      route: accept.route,
      seller_chain: accept.chain.label,
      seller_network: accept.chain.caip2,
      price_usdc: formatUsdc(accept.amount),
      delivered_30d: row.delivered30d,
      paid_attempts_30d: row.paidAttempts30d,
    };
    if (balances.status !== "ok") {
      item = { ...base, source_chain: null, fee_usdc: null, fee_basis: "unknown", total_usdc: null, fee_exceeds_price: null, payable: "unknown" };
    } else if (accept.route === "gateway_batched") {
      const bal = available.get(accept.chain.domain);
      if (bal === null || bal === undefined) {
        item = { ...base, source_chain: accept.chain.label, fee_usdc: null, fee_basis: "unknown", total_usdc: null, fee_exceeds_price: null, payable: "unknown" };
      } else if (bal >= accept.amount) {
        item = {
          ...base,
          source_chain: accept.chain.label,
          fee_usdc: "0",
          fee_basis: "circle_lists_no_per_payment_fee",
          total_usdc: formatUsdc(accept.amount),
          fee_exceeds_price: false,
          payable: "yes",
        };
      }
    } else {
      const best = cheapestQuote(accept, input.fees, available);
      if (best.kind === "yes") {
        item = {
          ...base,
          source_chain: best.quote.source.label,
          fee_usdc: formatUsdc(best.quote.fee),
          fee_basis: "circle_estimate",
          total_usdc: formatUsdc(accept.amount + best.quote.fee),
          fee_exceeds_price: best.quote.fee > accept.amount,
          payable: "yes",
        };
      } else if (best.kind === "unknown" && total !== null && total >= accept.amount && feeSourcesFor(balances).length > 0) {
        item = { ...base, source_chain: null, fee_usdc: null, fee_basis: "unknown", total_usdc: null, fee_exceeds_price: null, payable: "unknown" };
      }
    }
    if (!item) continue;
    const key = row.observatoryId;
    const prev = picked.get(key);
    if (!prev || better(item, prev)) picked.set(key, item);
  }

  const items = [...picked.values()].sort(
    (a, b) =>
      (a.payable === "yes" ? 0 : 1) - (b.payable === "yes" ? 0 : 1) ||
      b.delivered_30d - a.delivered_30d ||
      cmpUsdc(a.total_usdc, b.total_usdc) ||
      a.url.localeCompare(b.url),
  );
  const sellers = items.slice(0, GATEWAY_PLAN_MAX_SELLERS);

  const routeSummary = (route: GatewayRoute, signatures: number): PlanRouteSummary => {
    const forRoute = items.filter((i) => i.route === route);
    const yes = forRoute.filter((i) => i.payable === "yes").length;
    let status: PlanRouteSummary["status"];
    if (balances.status !== "ok") status = "unknown";
    else if (yes > 0) status = "available";
    else if (forRoute.length > 0 || input.sellers.status !== "ok") status = "unknown";
    else status = "none";
    return { route, signatures, status, sellers: yes };
  };
  const routes = [routeSummary("gateway_batched", 1), routeSummary("mint_then_exact", 2)];

  const anyYes = items.some((i) => i.payable === "yes");
  let can_pay: boolean | null;
  if (anyYes) can_pay = true;
  else if (balances.status !== "ok" || input.sellers.status !== "ok" || items.length > 0 || !knownAll) can_pay = null;
  else can_pay = false;

  const feeReads = [...input.fees.values()];
  const fees_status: GatewayPayPlanCore["fees_status"] =
    feeReads.length === 0 ? "not_needed" : feeReads.every((f) => f.status === "ok") ? "ok" : "unknown";

  return {
    balances_status: balances.status,
    balances_unknown_reason: balances.status === "unknown" ? balances.reason : null,
    total_available_usdc: total === null ? null : formatUsdc(total),
    chains,
    routes,
    sellers,
    sellers_status: input.sellers.status,
    sellers_checked: rows.length,
    can_pay,
    fees_status,
  };
}

function cmpUsdc(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return Number(a) - Number(b);
}

function better(a: PlanSellerItem, b: PlanSellerItem): boolean {
  if (a.payable !== b.payable) return a.payable === "yes";
  return cmpUsdc(a.total_usdc, b.total_usdc) < 0;
}
