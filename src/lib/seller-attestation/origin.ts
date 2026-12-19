import { hostLookupHostOf } from "@/lib/api/host-lookup";
import { sellerHostOf } from "@/lib/sellers/host";

const MAX_ORIGIN = 253;

/** Parse ?origin= for seller attestation (hostname or https URL). */
export function parseSellerAttestationOrigin(raw: string | null | undefined): { origin: string; host: string } | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_ORIGIN) return null;
  let host: string | null;
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    try {
      const u = new URL(trimmed);
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      host = hostLookupHostOf(u.origin + "/");
      if (!host) return null;
      const origin = u.origin.length <= MAX_ORIGIN ? u.origin : null;
      if (!origin) return null;
      return { origin, host: sellerHostOf(host) };
    } catch {
      return null;
    }
  }
  host = sellerHostOf(trimmed.replace(/\/.*$/, ""));
  if (!host || host.length > MAX_ORIGIN) return null;
  const origin = host.length <= MAX_ORIGIN ? host : null;
  if (!origin) return null;
  return { origin, host };
}

export function originMatchesHost(storedOrigin: string, host: string): boolean {
  const h = sellerHostOf(host);
  const s = storedOrigin.trim().toLowerCase();
  if (s === h) return true;
  if (s === `https://${h}` || s === `http://${h}`) return true;
  try {
    if (s.startsWith("https://") || s.startsWith("http://")) {
      const u = new URL(s);
      return sellerHostOf(u.hostname) === h;
    }
  } catch {
    return false;
  }
  return false;
}