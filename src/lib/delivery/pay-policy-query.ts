// ============================================================
// GET /api/v1/policy/* のクエリ（F14）。
// ============================================================
import { canonicalNetworkId, isKnownNetworkFilterInput } from "@/lib/observatory/chains";

export type PayPolicyQuery = {
  network: string | null;
  minDelivered: number | null;
  maxAmountUsd: number | null;
};

function parseMaxAmountUsd(value: string): number | "invalid" {
  if (!/^\d+(\.\d{1,6})?$/.test(value)) return "invalid";
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) return "invalid";
  return n;
}

export function parsePayPolicyQuery(params: URLSearchParams): PayPolicyQuery | "invalid" | "invalid_network" {
  let network: string | null = null;
  let minDelivered: number | null = null;
  let maxAmountUsd: number | null = null;
  for (const [name, value] of params.entries()) {
    if (name === "network") {
      if (network !== null) return "invalid";
      if (!isKnownNetworkFilterInput(value)) return "invalid_network";
      network = canonicalNetworkId(value);
    } else if (name === "min_delivered") {
      if (minDelivered !== null) return "invalid";
      if (!/^\d+$/.test(value)) return "invalid";
      const n = Number(value);
      if (n < 0 || n > 100_000) return "invalid";
      minDelivered = n;
    } else if (name === "max_amount_usd") {
      if (maxAmountUsd !== null) return "invalid";
      const parsed = parseMaxAmountUsd(value);
      if (parsed === "invalid") return "invalid";
      maxAmountUsd = parsed;
    } else {
      return "invalid";
    }
  }
  return { network, minDelivered, maxAmountUsd };
}

/** Policy exports require at least one delivered purchase in the window. */
export function effectiveMinDelivered(query: PayPolicyQuery): number {
  const floor = query.minDelivered ?? 1;
  return Math.max(1, floor);
}