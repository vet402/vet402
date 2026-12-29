// The revision day of the legal pages, written the way the pages show it. The month name comes from a list here, not
// from the page code, so a wrong format in src/lib/legal/document-dates.ts still fails.
import assert from "node:assert/strict";
import { LEGAL_REVISION_DAY } from "@/lib/legal/document-dates";

/** The day the current text was approved. The revision day cannot be older. */
const TEXT_APPROVED = "2026-12-30";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function legalDay(): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(LEGAL_REVISION_DAY);
  assert.ok(m, LEGAL_REVISION_DAY);
  assert.ok(LEGAL_REVISION_DAY >= TEXT_APPROVED, `revision day ${LEGAL_REVISION_DAY} is older than ${TEXT_APPROVED}`);
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}
