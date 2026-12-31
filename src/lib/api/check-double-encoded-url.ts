import { httpsUrlValidationError } from "@/lib/mcp/schemas";
import { SITE_URL } from "@/lib/site-url";

/** When url was percent-encoded twice, one decode yields a valid https URL. Does not auto-decode for validation. */
export function decodeOncePercentEncodedHttps(raw: string): string | null {
  if (httpsUrlValidationError(raw) === null) return null;
  if (!/%[0-9A-Fa-f]{2}/.test(raw)) return null;
  let once: string;
  try {
    once = decodeURIComponent(raw);
  } catch {
    return null;
  }
  if (once === raw || httpsUrlValidationError(once) !== null) return null;
  return once;
}

export function checkUrlForSeller(url: string, method: string | null | undefined): string {
  const q = new URLSearchParams({ url });
  const m = method?.trim().toUpperCase();
  if (m) q.set("method", m);
  return `${SITE_URL}/api/v1/check?${q.toString()}`;
}

export function doubleEncodedUrlCheck(
  urlSent: string,
  method: string | null | undefined,
): { decodedUrl: string; checkUrl: string } | null {
  const decoded = decodeOncePercentEncodedHttps(urlSent);
  if (!decoded) return null;
  return { decodedUrl: decoded, checkUrl: checkUrlForSeller(decoded, method) };
}
