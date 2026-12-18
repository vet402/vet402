/** Mainnet-only Protect aggregation (12/19 agreement: Base mainnet eip155:8453). */
export const PROTECT_AGGREGATE_CHAIN = "eip155:8453";

export function isProtectAggregateChain(chain: string): boolean {
  return chain.trim() === PROTECT_AGGREGATE_CHAIN;
}