/** Matches protect_outcomes.origin (host only, lower case). */
export function protectOriginKeyFromUrl(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function protectOriginKeyFromOriginParam(origin: string): string | null {
  const trimmed = origin.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return protectOriginKeyFromUrl(trimmed);
  }
  return trimmed.replace(/\/+$/, "").toLowerCase();
}