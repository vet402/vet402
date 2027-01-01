/**
 * USDC-on-known-network check aligned with @vet402/sdk terms-match (isKnownUsdc6 is not on the 0.16.0 index).
 */
import type { PaymentRequirements } from "@x402/fetch";

const KNOWN_USDC_6: Readonly<Record<string, string>> = {
  "eip155:1": "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
  "eip155:10": "0x0b2c639c533813f4aa9d7837caf62653d097ff85",
  "eip155:137": "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
  "eip155:8453": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  "eip155:84532": "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
  "eip155:42161": "0xaf88d065e77c8cc2239327c5edb3a432268e5831",
  "eip155:42220": "0xceba9300f2b948710d2653dd7b07f33a8b32118c",
  "eip155:43114": "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e",
  "eip155:5042": "0x3600000000000000000000000000000000000000",
  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
};

const AMOUNT_RE = /^[0-9]+$/;

export function canonicalHostname(hostname: string): string {
  return hostname.replace(/\.+$/, "").toLowerCase();
}

/** The host a rules file key must spell: the same string the payment URL gives. null when it is no URL host. */
export function hostKeyForm(key: string): string | null {
  try {
    return canonicalHostname(new URL(`http://${key}`).hostname);
  } catch {
    return null;
  }
}

/** One spelling per resource URL: host as above, no userinfo, no fragment. null when it is not an http(s) URL. */
export function canonicalResourceUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    u.hostname = canonicalHostname(u.hostname);
    u.username = "";
    u.password = "";
    u.hash = "";
    return u.href;
  } catch {
    return null;
  }
}

export function canonicalPayTo(network: string, payTo: string): string {
  if (network.startsWith("eip155:") && /^0x[0-9a-fA-F]{40}$/i.test(payTo)) return payTo.toLowerCase();
  return payTo;
}

export function isKnownUsdcPayment(network: string, asset: string): boolean {
  const known = KNOWN_USDC_6[network];
  if (known === undefined) return false;
  return network.startsWith("eip155:") ? asset.toLowerCase() === known : asset === known;
}

/** Same ceiling as ledger microsToUsd in @vet402/sdk spend-ledger.ts */
export function microsToUsd(micros: bigint): number {
  const microsNum = Number(micros);
  if (!Number.isFinite(microsNum) || microsNum < 0) return Number.NaN;
  return Math.ceil(microsNum - 1e-9) / 1_000_000;
}

export type ParsedUsdcPayment =
  | {
      ok: true;
      network: string;
      asset: string;
      payTo: string;
      amountMicros: string;
      amountUsd: number;
      host: string;
      resourceId: string;
      resourceUrl: string | null;
    }
  | { ok: false; reason: string };

export function parseUsdcPaymentFromRequirements(
  paymentRequired: { resource?: { url?: string } | null },
  selected: PaymentRequirements,
): ParsedUsdcPayment {
  const url = paymentRequired.resource?.url;
  if (!url) return { ok: false, reason: "402 response has no resource url" };
  let host: string;
  try {
    host = canonicalHostname(new URL(url).hostname);
  } catch {
    return { ok: false, reason: "402 resource url is not parseable" };
  }
  const { network, asset, payTo, amount } = selected;
  if (typeof network !== "string" || typeof asset !== "string" || typeof payTo !== "string") {
    return { ok: false, reason: "payment requirement is incomplete" };
  }
  if (!isKnownUsdcPayment(network, asset)) {
    return { ok: false, reason: "asset is not USDC on a supported network" };
  }
  if (typeof amount !== "string" || !AMOUNT_RE.test(amount)) {
    return { ok: false, reason: "payment amount is not a decimal integer" };
  }
  let micros: bigint;
  try {
    micros = BigInt(amount);
    if (micros <= 0n) return { ok: false, reason: "payment amount must be positive" };
  } catch {
    return { ok: false, reason: "payment amount is not a decimal integer" };
  }
  const amountUsd = microsToUsd(micros);
  if (!Number.isFinite(amountUsd)) return { ok: false, reason: "payment amount is too large to score" };
  const resourceId = canonicalResourceUrl(url);
  if (resourceId === null) return { ok: false, reason: "402 resource url is not http or https" };
  return {
    ok: true,
    network,
    asset,
    payTo: canonicalPayTo(network, payTo),
    amountMicros: amount,
    amountUsd,
    host,
    resourceId,
    resourceUrl: url,
  };
}