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
  /**
   * Since 2026-12-06. sha256 of the listing's input shape only (method, query and body field
   * names, types, required; see input-shape.ts). null when the listing declares no readable input or no query/body field.
   * safePay pays an alternative automatically only when this equals the checked listing's hash.
   */
  inputShapeHash: string | null;
};

export type VerdictAlternativesIndexRow = VerdictAlternative & {
  endpointId: string;
  recommendation: "ALLOW" | "WARN" | "BLOCK";
  schemaHash: string | null;
  categoryKey: string | null;
  /** x402_endpoints.pay_to at index build time; not exposed on VerdictAlternative. */
  payTo: string | null;
};

export type VerdictAlternativesIndex = {
  asOf: string;
  windowDays: number;
  rows: VerdictAlternativesIndexRow[];
};