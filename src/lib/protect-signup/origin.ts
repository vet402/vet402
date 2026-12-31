/** https://<host> seller origin (Protect postSellers rules, without importing protect-core). */

const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

export function isProtectSellerOrigin(value: string): boolean {
  if (!value.startsWith("https://")) return false;
  const host = value.slice("https://".length);
  if (!HOST.test(host)) return false;
  if (/^[0-9.]+$/.test(host)) return false;
  return true;
}

export function originFromApiUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return null;
    if (u.username || u.password) return null;
    const origin = `https://${u.host.toLowerCase()}`;
    return isProtectSellerOrigin(origin) ? origin : null;
  } catch {
    return null;
  }
}