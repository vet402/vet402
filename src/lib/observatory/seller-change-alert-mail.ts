// ============================================================
// PublicChange から件名と本文（subject と text）を組む。
// 入口: sellerChangeAlertSubject, buildSellerChangeAlertMail。
// ============================================================
import type { PublicChange } from "@/lib/observatory/public-change";
import { SITE_URL } from "@/lib/site-url";
import { SUPPORT_EMAIL } from "@/lib/support";

export function sellerChangeAlertSubject(change: PublicChange): string {
  return `vet402: ${change.type} on ${change.sellerHost}`;
}

export function buildSellerChangeAlertMail(change: PublicChange): { subject: string; text: string } {
  const subject = sellerChangeAlertSubject(change);
  const stopUrl = `${SITE_URL}/dashboard`;
  const text = [
    "Hi,",
    "",
    `A seller you are watching changed (${change.type}).`,
    `Host: ${change.sellerHost}`,
    `Detected on: ${change.detectedOn}`,
    `Published at: ${change.publishedAt}`,
    `Before: ${JSON.stringify(change.before)}`,
    `After: ${JSON.stringify(change.after)}`,
    "",
    `Record: ${change.recordUrl}`,
    "",
    `To stop watching, open ${stopUrl}, list your watchlist, and remove the seller host.`,
    `Questions: ${SUPPORT_EMAIL}`,
    "",
    "vet402",
  ].join("\n");
  return { subject, text };
}