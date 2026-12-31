// The revision day of the legal pages, written the way the pages show it. The month name comes from a list here, not
// from the page code, so a wrong format in src/lib/legal/document-dates.ts still fails.
import assert from "node:assert/strict";
import { LEGAL_PRIVACY_REVISION_DAY, LEGAL_REVISION_DAY } from "@/lib/legal/document-dates";

/** The day the current text was approved. The revision day cannot be older. */
const TEXT_APPROVED = "2026-12-30";
const PRIVACY_TEXT_APPROVED = "2026-12-31";
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function dayToDisplay(day: string, approvedNotBefore: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  assert.ok(m, day);
  assert.ok(day >= approvedNotBefore, `revision day ${day} is older than ${approvedNotBefore}`);
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

export function legalDay(): string {
  return dayToDisplay(LEGAL_REVISION_DAY, TEXT_APPROVED);
}

export function legalPrivacyDay(): string {
  return dayToDisplay(LEGAL_PRIVACY_REVISION_DAY, PRIVACY_TEXT_APPROVED);
}
