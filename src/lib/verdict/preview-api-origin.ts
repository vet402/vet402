/** Optional https origin for server-side GET /api/v1/check on preview routes (local / preview only). */
export function previewCheckApiOriginFromEnv(
  vercelEnv: string | undefined,
  raw: string | undefined,
  sameOrigin: string,
): string {
  if (vercelEnv === "production") return sameOrigin;
  const trimmed = raw?.trim();
  if (!trimmed) return sameOrigin;
  try {
    const u = new URL(trimmed);
    return u.protocol === "https:" ? u.origin : sameOrigin;
  } catch {
    return sameOrigin;
  }
}

export function previewCheckApiOrigin(sameOrigin: string): string {
  return previewCheckApiOriginFromEnv(process.env.VERCEL_ENV, process.env.VET402_PREVIEW_API_ORIGIN, sameOrigin);
}

export function parseHttpsUrlParam(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    return u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}