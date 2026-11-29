// ============================================================
// F19: alternatives on check / decision when WARN or BLOCK (2026-11-29).
// ============================================================

export const VERDICT_ALTERNATIVES_MAX = 3;
export const VERDICT_ALTERNATIVES_WINDOW_DAYS = 30;

/** Public alternative row: same use, vet402 ALLOW, delivery in the window. */
export type VerdictAlternative = {
  host: string;
  resourceUrl: string;
  network: string | null;
  deliveredCount: number;
  lastDeliveredAt: string;
};

export type VerdictAlternativesIndexRow = VerdictAlternative & {
  endpointId: string;
  recommendation: "ALLOW" | "WARN" | "BLOCK";
  schemaHash: string | null;
  categoryKey: string | null;
};

export type VerdictAlternativesIndex = {
  asOf: string;
  windowDays: number;
  rows: VerdictAlternativesIndexRow[];
};