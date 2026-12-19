import type { FindListing } from "@/lib/find/reads";
import { findJudgedAttempts, wilsonLower } from "@/lib/find/rank";
import { aggregateProtectEvidence, type ProtectOutcomeRow } from "@/lib/protect/evidence";
import type { AffiliatedListsState } from "@/lib/protect/affiliated-lists";
import { protectRankingBlendEnabled } from "@/lib/protect/config";
import { affiliatedListsForRequest } from "@/lib/protect/request-evidence";
import { hostOfListingUrl, isListingProtectSupported, normalizeProtectOrigin } from "@/lib/protect/seller-origins";
import type { RegistryLoadResult } from "@/lib/protect/registry-snapshot";
import type { Db } from "@/lib/find/reads";
import { sql } from "drizzle-orm";

export type FindProtectRankMeta = {
  protect_supported: boolean;
  protect_adjusted_lower_bound: number;
};

export function vet402WilsonForListing(s: FindListing): number {
  return wilsonLower(s.delivered30d, findJudgedAttempts(s));
}

async function loadOutcomesByHost(db: Db, hosts: readonly string[]): Promise<Map<string, ProtectOutcomeRow[]>> {
  if (hosts.length === 0) return new Map();
  const hostParams = hosts.map((h) => sql`${h.toLowerCase()}`);
  const raw = await db.execute(sql`
    SELECT payment_info_hash AS "paymentInfoHash", item_index AS "itemIndex", lane, amount::text AS amount,
           verdict, reason_codes AS "reasonCodes", capture_tx_hash AS "captureTxHash", void_tx_hash AS "voidTxHash",
           decided_at::text AS "decidedAt", affiliated, origin, receiver, chain
    FROM protect_outcomes
    WHERE lane <> 'anvil' AND lower(origin) = ANY(ARRAY[${sql.join(hostParams, sql`, `)}]::text[])
  `);
  const rows = (Array.isArray(raw) ? raw : ((raw as unknown as { rows?: ProtectOutcomeRow[] }).rows ?? [])) as ProtectOutcomeRow[];
  const byHost = new Map<string, ProtectOutcomeRow[]>();
  for (const r of rows) {
    const host = normalizeProtectOrigin(r.origin);
    const list = byHost.get(host) ?? [];
    list.push(r);
    byHost.set(host, list);
  }
  return byHost;
}

export async function buildFindProtectRankMeta(
  db: Db | null,
  listings: readonly FindListing[],
  registry: RegistryLoadResult,
): Promise<Map<string, FindProtectRankMeta>> {
  const out = new Map<string, FindProtectRankMeta>();
  const hostsNeeded = new Set<string>();
  for (const s of listings) {
    if (isListingProtectSupported(registry, s.url, s.payTo ?? null)) {
      const host = hostOfListingUrl(s.url);
      if (host) hostsNeeded.add(host);
    }
  }

  let byHost = new Map<string, ProtectOutcomeRow[]>();
  let affiliatedLists: AffiliatedListsState | null = null;
  const blendRanking = protectRankingBlendEnabled();
  if (blendRanking && db && hostsNeeded.size > 0) {
    byHost = await loadOutcomesByHost(db, [...hostsNeeded]);
    affiliatedLists = await affiliatedListsForRequest();
  }

  const observedAt = new Date();
  for (const s of listings) {
    const vet402Wilson = vet402WilsonForListing(s);
    const host = hostOfListingUrl(s.url);
    const supported = isListingProtectSupported(registry, s.url, s.payTo ?? null);
    let adjusted = vet402Wilson;
    if (supported && host && byHost.has(host) && affiliatedLists) {
      const ev = aggregateProtectEvidence({
        rows: byHost.get(host) ?? [],
        payerByUnitKey: new Map(),
        observedAt,
        vet402WilsonLb: vet402Wilson,
        vet402Settled30d: findJudgedAttempts(s),
        affiliatedLists,
      });
      adjusted = ev.protect_adjusted_lower_bound ?? vet402Wilson;
    }
    out.set(s.resourceKey.toLowerCase(), { protect_supported: supported, protect_adjusted_lower_bound: adjusted });
  }
  return out;
}