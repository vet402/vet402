import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { isProtectSellerOrigin } from "@/lib/protect-signup/origin";

/** User-facing 400 message for signup read-402 URL validation. */
export function protectSignupApiUrlErrorMessage(urlRaw: string): string {
  const trimmed = urlRaw.trim();
  if (!trimmed || !isHttpsAbsoluteUrl(trimmed)) {
    return "url must be https.";
  }
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return "url must be https.";
  }
  if (u.protocol !== "https:") {
    return "url must be https.";
  }
  if (u.username || u.password) {
    return "url must not include a username or password.";
  }
  const host = u.hostname.toLowerCase();
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || /^[0-9.]+$/.test(host)) {
    return "url must use a hostname, not an IP address.";
  }
  const origin = `https://${u.host.toLowerCase()}`;
  if (!isProtectSellerOrigin(origin)) {
    return "url must be a public https hostname.";
  }
  return "url must be https.";
}