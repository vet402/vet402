import { createHmac } from "node:crypto";

const MIN_PAYER_HASH_SECRET_BYTES = 32;

export function payerHashSecret(): Buffer | null {
  const raw = process.env.VET402_PAYER_HASH_SECRET?.trim();
  if (!raw) return null;
  const buf = Buffer.from(raw, "utf8");
  if (buf.length < MIN_PAYER_HASH_SECRET_BYTES) return null;
  return buf;
}

export function payerHashConfigured(): boolean {
  return payerHashSecret() !== null;
}

export function payerKeyFromAddress(chain: string, payer: string, pools?: ReadonlySet<string>): string | null {
  const secret = payerHashSecret();
  if (!secret) return null;
  const lower = payer.toLowerCase();
  if (pools?.has(lower)) return `pool:${lower}`;
  return createHmac("sha256", secret).update(`${chain}:${lower}`).digest("hex");
}