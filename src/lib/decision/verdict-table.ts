// ============================================================
// VerdictTableRow、VerdictTables、verdictTableRows を export する。
// 入口: VerdictTableRow、VerdictTables、verdictTableRows。
// ============================================================
import { REASON_CODES, type ReasonCodeDoc, type ReasonEffect } from "./reason-codes";

export type VerdictTableRow = { code: string; meaning: string };

export type VerdictTables = {
  block: VerdictTableRow[];
  warn: VerdictTableRow[];
  warnOrBlock: VerdictTableRow[];
  informational: VerdictTableRow[];
};

function payerOrBoth(doc: ReasonCodeDoc): boolean {
  return doc.role === "payer" || doc.role === "both";
}

function rowsForEffect(effect: ReasonEffect): VerdictTableRow[] {
  return REASON_CODES.filter((r) => payerOrBoth(r) && !r.retired && r.effect === effect).map((r) => ({
    code: r.code,
    meaning: r.meaning,
  }));
}

/** Reason-code rows for role=payer and role=both, grouped by effect (from REASON_CODES). Retired codes are left out. */
export function verdictTableRows(): VerdictTables {
  return {
    block: rowsForEffect("BLOCK"),
    warn: rowsForEffect("WARN"),
    warnOrBlock: rowsForEffect("WARN_OR_BLOCK"),
    informational: rowsForEffect("none"),
  };
}