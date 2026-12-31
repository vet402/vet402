/**
 * D1 (2026-11-29): only methodology document pages use the IETF RFC paper frame
 * (doc-head, rule-double, centred doc-title, footer [Page 1]).
 */

const PAPER_EXACT = new Set([
  "/observatory/methodology",
  "/integrity",
  "/accuracy",
  "/corrections",
]);

/** Normalise pathname for route checks (no query, no trailing slash except root). */
export function normalizePathname(pathname: string): string {
  const raw = pathname.split("?")[0] ?? "/";
  if (raw === "/") return "/";
  return raw.endsWith("/") ? raw.slice(0, -1) : raw;
}

export function isPaperRoute(pathname: string): boolean {
  const p = normalizePathname(pathname);
  if (PAPER_EXACT.has(p)) return true;
  if (p.startsWith("/legal/") || p === "/ja/legal/notice") return true;
  return false;
}

/** Exact app paths that must keep the paper frame (for static tests). */
export const PAPER_APP_PAGE_PATHS = [
  "src/app/observatory/methodology/page.tsx",
  "src/app/integrity/page.tsx",
  "src/app/accuracy/page.tsx",
  "src/app/corrections/page.tsx",
  "src/app/legal/terms/page.tsx",
  "src/app/legal/privacy/page.tsx",
  "src/app/legal/notice/page.tsx",
  "src/app/ja/legal/notice/page.tsx",
] as const;