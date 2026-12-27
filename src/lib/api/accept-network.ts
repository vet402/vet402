import { canonicalNetworkId } from "@/lib/observatory/chains";

/**
 * Terms sent to vet402 may name the chain by a short name ("celo") or in another case. The listing filter and the
 * records use one CAIP-2 id per chain, so the terms check reads the same id. Everything else in the accept stays as sent.
 */
export function withCanonicalNetwork(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  const network = (raw as { network?: unknown }).network;
  if (typeof network !== "string") return raw;
  return { ...raw, network: canonicalNetworkId(network) };
}
