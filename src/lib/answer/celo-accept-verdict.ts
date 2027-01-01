// ============================================================
// network=eip155:42220 の名指しで、active な Celo 列の行が無く raw_accepts の L1 関門を通る Celo があるとき、
// 別網の anchor で decide した答えを Celo だけに絞る（2027-01-05.1）。
// 入口: planCeloAcceptVerdictFromAnchor、finishCeloAcceptSellerAnswer。
// ============================================================
import { sql } from "drizzle-orm";
import { usageChainOf } from "@/lib/api/decision-usage";
import { withNetworkCap, NETWORK_NOT_DELIVERED, NETWORK_NOT_DELIVERED_REASON } from "@/lib/answer-summary/network-cap";
import type { StoredTerms } from "@/lib/answer-summary/listed-terms";
import { payToFlagsOf } from "@/lib/payto-flags/ofac-sdn";
import type { NetworkScope } from "@/lib/decision/network-terms";
import type { Recommendation } from "@/lib/decision/rules";
import { canonicalNetworkId } from "@/lib/observatory/chains";
import { CELO_ACCEPT_VERDICT_RULES_ROW } from "@/lib/decision/rules-version";
import { CATALOG_SOURCE } from "@/lib/observatory/catalog-source";
import { CDP_BAZAAR_L1_FRESH_HOURS } from "@/lib/observatory/l1-runner";
import { CELO_CAIP2, CELO_CHAIN, declaredPayTosFor } from "@/lib/observatory/x402-payer";
import { getDb } from "@/lib/db/client";
import { rowsOf } from "@/lib/settlements/upsert";
import type { EndpointRef } from "@/lib/resolve/lookup";
import { alternateEndpointRowsForResourceId } from "@/lib/resolve/lookup";
import type { L1PurchaseRead } from "@/lib/mcp/reads";
import type { PayToFlag } from "@/lib/payto-flags/ofac-sdn";
import type { ReasonExplanation } from "@/lib/decision/reason-explain";

export const CELO_NAMED_NETWORK = CELO_CAIP2;

/** L1 候補 SQL と同じ cdp_bazaar の鮮度（時間）。 */
export function catalogFreshForL1Candidate(source: string, lastSeenAt: Date | string | null | undefined, nowMs: number): boolean {
  if (source !== CATALOG_SOURCE) return true;
  if (lastSeenAt == null || lastSeenAt === "") return false;
  const t = typeof lastSeenAt === "string" ? Date.parse(lastSeenAt) : lastSeenAt.getTime();
  if (!Number.isFinite(t)) return false;
  return t > nowMs - CDP_BAZAAR_L1_FRESH_HOURS * 60 * 60 * 1000;
}

export function isCeloNamedNetwork(network: string | null | undefined): boolean {
  return network != null && canonicalNetworkId(network) === CELO_NAMED_NETWORK;
}

/** L1 の Celo 関門を通った accept の payTo（写しを作らず declaredPayTosFor だけ）。 */
export function celoGateDeclaredPayTos(rawAccepts: unknown): string[] {
  return declaredPayTosFor(CELO_CHAIN, rawAccepts);
}

export function resourceRowsIncludeCeloNetworkColumn(rows: readonly { network: string | null }[]): boolean {
  return rows.some((r) => r.network != null && usageChainOf(r.network) === CELO_NAMED_NETWORK);
}

export type CeloAcceptPlan = {
  anchor: EndpointRef;
  declaredPayTos: readonly string[];
  storedTerms: StoredTerms;
  source: string;
  lastSeenAt: string | null;
};

export type CeloAcceptCatalogRow = {
  raw_accepts: unknown;
  source: string;
  last_seen_at: string | null;
  network: string | null;
};

async function readCeloAcceptCatalogRow(observatoryId: string): Promise<CeloAcceptCatalogRow | null> {
  const db = getDb();
  if (!db) return null;
  const raw = await db.execute(sql`
    SELECT e.raw_accepts,
           e.source,
           to_char(e.last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_seen_at,
           e.network
    FROM x402_endpoints e
    WHERE e.id = ${observatoryId}::uuid
    LIMIT 1`);
  const row = rowsOf(raw)[0];
  if (!row) return null;
  return {
    raw_accepts: row.raw_accepts,
    source: String(row.source ?? ""),
    last_seen_at: typeof row.last_seen_at === "string" ? row.last_seen_at : null,
    network: typeof row.network === "string" ? row.network : null,
  };
}

async function resourceHasCeloNetworkColumn(resourceId: string, primaryObservatoryId: string): Promise<boolean> {
  const siblings = await alternateEndpointRowsForResourceId(resourceId, primaryObservatoryId);
  if (resourceRowsIncludeCeloNetworkColumn(siblings)) return true;
  const row = await readCeloAcceptCatalogRow(primaryObservatoryId);
  return row?.network != null && usageChainOf(row.network) === CELO_NAMED_NETWORK;
}

/**
 * anchor の raw_accepts から Celo で verdict を返してよいか。Celo 名指し以外・関門不合格・Celo 列の行ありは null。
 */
export async function planCeloAcceptVerdictFromAnchor(
  anchor: EndpointRef,
  askedNetwork: string,
  now: Date,
): Promise<CeloAcceptPlan | null> {
  if (!isCeloNamedNetwork(askedNetwork)) return null;
  if (now.getTime() < Date.parse(CELO_ACCEPT_VERDICT_RULES_ROW.effectiveAtUtc)) return null;
  if (!anchor.resource_id) return null;
  const catalog = await readCeloAcceptCatalogRow(anchor.observatory_id);
  if (!catalog) return null;
  const declaredPayTos = celoGateDeclaredPayTos(catalog.raw_accepts);
  if (declaredPayTos.length === 0) return null;
  if (!catalogFreshForL1Candidate(catalog.source, catalog.last_seen_at, now.getTime())) return null;
  if (await resourceHasCeloNetworkColumn(anchor.resource_id, anchor.observatory_id)) return null;
  const storedTerms: StoredTerms = {
    network: catalog.network,
    asset: null,
    amount: null,
    pay_to: null,
    raw_accepts: catalog.raw_accepts,
    last_seen: catalog.last_seen_at?.slice(0, 10) ?? null,
  };
  return {
    anchor,
    declaredPayTos,
    storedTerms,
    source: catalog.source,
    lastSeenAt: catalog.last_seen_at,
  };
}

export function celoNetworkPurchases(purchases: readonly L1PurchaseRead[], askedNetwork: string): L1PurchaseRead[] {
  const net = canonicalNetworkId(askedNetwork);
  return purchases.filter((p) => p.network != null && canonicalNetworkId(p.network) === net);
}

export function countCeloDelivered(purchases: readonly L1PurchaseRead[], askedNetwork: string): number {
  return celoNetworkPurchases(purchases, askedNetwork).filter((p) => p.delivered === true).length;
}

function samePayee(a: string, b: string): boolean {
  return /^0x/i.test(a) ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function celoVerifiedPayTosMismatch(
  declaredPayTos: readonly string[],
  verifiedOnCelo: readonly { pay_to: string }[],
): boolean {
  if (verifiedOnCelo.length === 0) return false;
  const allowed = new Set(declaredPayTos.map((p) => p.toLowerCase()));
  return verifiedOnCelo.some((v) => !allowed.has(v.pay_to.toLowerCase()) && ! [...allowed].some((d) => samePayee(d, v.pay_to)));
}

export function payToFlagsIncludingDeclared(
  flags: readonly PayToFlag[],
  declaredPayTos: readonly string[],
): PayToFlag[] {
  const known = new Set(flags.map((f) => f.pay_to.toLowerCase()));
  return [...flags, ...payToFlagsOf([...declaredPayTos]).filter((f) => !known.has(f.pay_to.toLowerCase()))];
}

type VerdictSlice = {
  recommendation: Recommendation | null;
  reason_codes: string[];
  reasons: ReasonExplanation[];
};

function stripAllowWhenNoCeloDelivery<T extends VerdictSlice>(
  out: T,
  scope: NetworkScope,
  celoDelivered: number,
  namedNetwork: string,
  scoredAt: string,
): T {
  if (out.recommendation !== "ALLOW" || celoDelivered > 0) return out;
  if (scope.other !== null) {
    return withNetworkCap(out, scope, namedNetwork, scoredAt) as T;
  }
  if (out.reason_codes.includes(NETWORK_NOT_DELIVERED)) return out;
  return {
    ...out,
    recommendation: "WARN",
    reason_codes: [...out.reason_codes, NETWORK_NOT_DELIVERED],
    reasons: [...out.reasons, NETWORK_NOT_DELIVERED_REASON],
  };
}

function stripAllowWhenVerifiedPayToOutsideDeclared<T extends VerdictSlice>(out: T, mismatch: boolean): T {
  if (!mismatch || out.recommendation !== "ALLOW") return out;
  return {
    ...out,
    recommendation: "WARN",
    reason_codes: [...out.reason_codes, NETWORK_NOT_DELIVERED],
    reasons: [...out.reasons, NETWORK_NOT_DELIVERED_REASON],
  };
}

/** Celo accept 経路の答えに、購入の絞り込み・ALLOW の止め・宣言 pay_to の名簿を足す。decision キャッシュは書き換えない。 */
export function finishCeloAcceptSellerAnswer<
  T extends VerdictSlice & {
    delivery?: { paid_attempts?: number; delivered?: number; delivered_on_asked_network?: number } | null;
    l1_purchases?: L1PurchaseRead[];
    verified_pay_to_by_network?: readonly { network: string; pay_to: string }[];
    pay_to_flags?: PayToFlag[];
  },
>(
  answer: T,
  ctx: {
    askedNetwork: string;
    declaredPayTos: readonly string[];
    purchases: readonly L1PurchaseRead[];
    scope: NetworkScope;
    scoredAt: string;
    flaggedBeforeCap: boolean;
  },
): T {
  const celoPurchases = celoNetworkPurchases(ctx.purchases, ctx.askedNetwork);
  const celoDelivered = countCeloDelivered(ctx.purchases, ctx.askedNetwork);
  const verifiedCelo =
    answer.verified_pay_to_by_network?.filter((v) => canonicalNetworkId(v.network) === CELO_NAMED_NETWORK) ?? [];
  const mismatch = celoVerifiedPayTosMismatch(ctx.declaredPayTos, verifiedCelo);

  let out: T = {
    ...answer,
    pay_to_flags: payToFlagsIncludingDeclared(answer.pay_to_flags ?? [], ctx.declaredPayTos),
  };
  if (out.delivery) {
    out = {
      ...out,
      delivery: {
        ...out.delivery,
        paid_attempts: celoPurchases.length,
        delivered: celoDelivered,
        ...(out.delivery.delivered_on_asked_network !== undefined ? { delivered_on_asked_network: celoDelivered } : {}),
      },
    };
  }
  if (out.l1_purchases) {
    out = { ...out, l1_purchases: celoPurchases.slice(0, 5) };
  }
  if (!ctx.flaggedBeforeCap) {
    out = stripAllowWhenVerifiedPayToOutsideDeclared(out, mismatch);
    out = stripAllowWhenNoCeloDelivery(out, ctx.scope, celoDelivered, ctx.askedNetwork, ctx.scoredAt);
  }
  return out;
}