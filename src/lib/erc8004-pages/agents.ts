// ============================================================
// ERC-8004 agent record pages (2026-11-24 SEO proposal).
// One indexable page per registered agent that vet402's own purchase rows matched
// (exact payTo equality with owner or agentWallet). Data is the same cached read as
// /observatory/erc8004 (getErc8004MatchCached, top 200 by purchase count). No new query.
// ============================================================
import type { Erc8004Match } from "@/lib/observatory/erc8004-match";

export const ERC8004_CHAIN_SLUGS = {
  base: "eip155:8453",
  ethereum: "eip155:1",
  "bnb-chain": "eip155:56",
} as const;

export type Erc8004ChainSlug = keyof typeof ERC8004_CHAIN_SLUGS;

export const ERC8004_CHAIN_NAMES: Record<Erc8004ChainSlug, string> = {
  base: "Base",
  ethereum: "Ethereum",
  "bnb-chain": "BNB Chain",
};

export function chainSlugFor(chainId: string): Erc8004ChainSlug | null {
  for (const [slug, id] of Object.entries(ERC8004_CHAIN_SLUGS)) if (id === chainId) return slug as Erc8004ChainSlug;
  return null;
}

export function agentPagePath(m: Pick<Erc8004Match, "chainId" | "agentId">): string | null {
  const slug = chainSlugFor(m.chainId);
  return slug ? `/erc-8004/agents/${slug}/${encodeURIComponent(m.agentId)}` : null;
}

/** agentId is a decimal tokenId. Anything else is a 404, never a lookup. */
export function parseAgentIdParam(raw: string): string | null {
  return /^[0-9]{1,78}$/.test(raw) ? raw.replace(/^0+(?=\d)/, "") : null;
}

/**
 * Index only agents with at least one settled purchase. An agent whose rows never
 * settled has no delivery fact to show, so its page is served but noindex.
 */
export function agentPageIndexable(rows: Pick<Erc8004Match, "settled">[]): boolean {
  return rows.some((r) => r.settled > 0);
}

export type AgentPayToRow = {
  payTo: string;
  /** "owner", "agentWallet", or both when the same address is the owner and the agentWallet. */
  matchedAs: ("owner" | "agentWallet")[];
  purchases: number;
  settled: number;
};

/**
 * Purchases belong to a payTo, not to a match kind. When the agent's owner and its agentWallet are the
 * same address, the match read returns two rows with the same purchase rows behind them. Count each
 * payTo once (2026-11-30: /erc-8004/agents/base/94639 showed 1,124 attempts for 562 purchases).
 */
export function agentPayToRows(
  rows: Pick<Erc8004Match, "payTo" | "matchKind" | "purchases" | "settled">[],
): { rows: AgentPayToRow[]; purchases: number; settled: number } {
  const byPayTo = new Map<string, AgentPayToRow>();
  for (const r of rows) {
    const key = r.payTo.toLowerCase();
    const kind = r.matchKind === "owner" ? "owner" : "agentWallet";
    const cur = byPayTo.get(key);
    if (!cur) {
      byPayTo.set(key, { payTo: key, matchedAs: [kind], purchases: r.purchases, settled: r.settled });
      continue;
    }
    if (!cur.matchedAs.includes(kind)) cur.matchedAs.push(kind);
    // Same payTo, same purchase rows. Keep the larger read if two reads ever disagree, never the sum.
    cur.purchases = Math.max(cur.purchases, r.purchases);
    cur.settled = Math.max(cur.settled, r.settled);
  }
  const out = [...byPayTo.values()].map((r) => ({
    ...r,
    matchedAs: r.matchedAs.sort((a, b) => (a === "owner" ? -1 : b === "owner" ? 1 : 0)),
  }));
  out.sort((a, b) => b.purchases - a.purchases || (a.payTo < b.payTo ? -1 : a.payTo > b.payTo ? 1 : 0));
  return {
    rows: out,
    purchases: out.reduce((a, r) => a + r.purchases, 0),
    settled: out.reduce((a, r) => a + r.settled, 0),
  };
}
