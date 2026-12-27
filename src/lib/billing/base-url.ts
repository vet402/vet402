// Stripe checkout return URLs and the daily config check use one canonical site origin.
import { SITE_URL } from "@/lib/site-url";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function siteOrigin(): string {
  return SITE_URL.replace(/\/+$/, "");
}

function parseHttpOrigin(raw: string): string | null {
  try {
    const url = new URL(raw.includes("://") ? raw : `http://${raw}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function isLoopbackOrigin(raw: string): boolean {
  const origin = parseHttpOrigin(raw);
  if (!origin) return false;
  try {
    return LOOPBACK_HOSTS.has(new URL(origin).hostname);
  } catch {
    return false;
  }
}

/** Origin for billing redirects and the Stripe webhook URL check. */
export function billingBaseUrl(): string {
  const fromEnv = process.env.NEXT_PUBLIC_APP_URL;
  if (fromEnv === undefined) return siteOrigin();
  const trimmed = fromEnv.trim();
  if (!trimmed) return siteOrigin();
  const withoutTrailingSlash = trimmed.replace(/\/+$/, "");
  if (!isLoopbackOrigin(withoutTrailingSlash)) return siteOrigin();
  return parseHttpOrigin(withoutTrailingSlash) ?? siteOrigin();
}