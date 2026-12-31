import { canonicalNetworkId } from "@/lib/observatory/chains";
import { hasInstructionText } from "@/lib/find/seller-text";
import type { PaymentRequirements } from "./x402-types";

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function normalizeNetwork(network: unknown): string {
  if (typeof network !== "string") return "";
  if (network === "base") return "eip155:8453";
  if (network === "base-sepolia") return "eip155:84532";
  if (network === "celo") return "eip155:42220";
  return network;
}

function normalizeCatalogAccept(raw: unknown): PaymentRequirements | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const amount =
    typeof rec.amount === "string"
      ? rec.amount
      : typeof rec.maxAmountRequired === "string"
        ? rec.maxAmountRequired
        : null;
  const payTo =
    typeof rec.payTo === "string" ? rec.payTo : typeof rec.recipient === "string" ? rec.recipient : null;
  if (typeof rec.scheme !== "string" || rec.scheme.trim() === "") return null;
  const scheme = rec.scheme.trim();
  if (!amount || !payTo || typeof rec.asset !== "string") return null;
  const network = normalizeNetwork(rec.network);
  if (!network) return null;
  const declaredExtra = asRecord(rec.extra);
  const extra = declaredExtra && !hasInstructionText(JSON.stringify(declaredExtra)) ? declaredExtra : undefined;
  return {
    scheme,
    network: canonicalNetworkId(network),
    amount,
    asset: rec.asset,
    payTo: payTo.startsWith("0x") ? payTo.toLowerCase() : payTo,
    ...(typeof rec.maxTimeoutSeconds === "number" ? { maxTimeoutSeconds: rec.maxTimeoutSeconds } : {}),
    ...(extra ? { extra } : {}),
  };
}

/** Catalog raw_accepts only. Invalid entries are dropped. */
export function catalogAcceptsOf(raw: unknown): PaymentRequirements[] {
  if (!Array.isArray(raw)) return [];
  const out: PaymentRequirements[] = [];
  for (const item of raw) {
    const norm = normalizeCatalogAccept(item);
    if (norm) out.push(norm);
  }
  return out;
}

export function resourceHasPayTo(accepts: readonly PaymentRequirements[]): boolean {
  return accepts.some((a) => typeof a.payTo === "string" && a.payTo !== "");
}
