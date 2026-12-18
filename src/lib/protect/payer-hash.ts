import { createHmac } from "node:crypto";

export function payerHashSecret(): Buffer | null {
  const raw = process.env.VET402_PAYER_HASH_SECRET?.trim();
  if (!raw) return null;
  return Buffer.from(raw, "utf8");
}

export function payerKeyFromAddress(chain: string, payer: string, pools?: ReadonlySet<string>): string {
  const lower = payer.toLowerCase();
  if (pools?.has(lower)) return `pool:${lower}`;
  const secret = payerHashSecret();
  if (!secret) return `unconfigured:${chain}:${lower}`;
  return createHmac("sha256", secret).update(`${chain}:${lower}`).digest("hex");
}