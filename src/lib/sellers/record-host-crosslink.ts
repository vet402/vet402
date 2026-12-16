// Cross-link from one listing record page to that host's purchase record (/sellers/[host]).
import type { KysL1Window } from "@/lib/kys/reader";

/**
 * Visible sentence before the link. Counts are for the whole host, never for this listing alone.
 * When there are no paid attempts on the host, omit counts (link only).
 */
export function recordHostCrosslinkSentence(l1AllTime: KysL1Window | null | undefined): string {
  const attempts = Math.max(0, Math.trunc(l1AllTime?.attempts ?? 0));
  const settled = Math.max(0, Math.min(attempts, Math.trunc(l1AllTime?.settled ?? 0)));
  if (attempts > 0) {
    return `Paid tests for this host · not this listing · ${attempts} tried, ${settled} settled.`;
  }
  return "Host purchase record (paid tests on other listings from this host · not this listing).";
}