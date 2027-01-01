/** S15 §2.6: count rows whose seller origin matches the https host (not http, not non-default port). */
export function outcomeOriginMatchesSellerHost(origin: string, host: string): boolean {
  const want = host.trim().toLowerCase();
  if (!want) return false;
  const t = origin.trim();
  if (!t) return false;
  if (t.toLowerCase().startsWith("http://")) return false;
  if (t.toLowerCase().startsWith("https://")) {
    try {
      const u = new URL(t);
      if (u.protocol !== "https:") return false;
      if (u.port && u.port !== "443") return false;
      return u.hostname.toLowerCase() === want;
    } catch {
      return false;
    }
  }
  const slash = t.indexOf("/");
  const hostPart = (slash >= 0 ? t.slice(0, slash) : t).toLowerCase();
  if (hostPart.includes(":")) return false;
  return hostPart === want;
}