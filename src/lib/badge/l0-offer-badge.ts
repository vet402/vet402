// ============================================================
// L0-only receipt badge (2026-12-16): catalog listing, no paid attempts, at least one L0 probe.
// Same navy/grey ink as the paid receipt badge. Never reads like settled/delivered counts.
// ============================================================
import { MEASUREMENT_FOOTER, type ReceiptBadge } from "@/lib/badge/receipt-badge";
import type { ProbeWord } from "@/lib/observatory/l0-verdict";

const GREY = "#555555";

export type L0OfferBadgeInput = {
  publishedWord: ProbeWord;
  subject?: string | null;
  measuredOn?: string | null;
};

function provenanceLine(subject?: string | null, measuredOn?: string | null): string {
  const who = (subject ?? "").trim();
  const when = (measuredOn ?? "").trim();
  if (who && when) return `${who} · L0 probed ${when}`;
  if (who) return who;
  if (when) return `L0 probed ${when}`;
  return "";
}

/** True when this endpoint has at least one stored L0 probe (not the same as a published pass/fail). */
export function endpointHasL0Probe(probeVerdictsNewestFirst: readonly string[]): boolean {
  return probeVerdictsNewestFirst.length > 0;
}

export function endpointL0OfferBadge(input: L0OfferBadgeInput): ReceiptBadge {
  const word = input.publishedWord;
  const sublabel = provenanceLine(input.subject, input.measuredOn);
  const label = `offer checked · not bought · L0 ${word}`;
  const aria =
    `vet402: this catalog listing has no recorded paid attempts. The latest free L0 probe (no payment) published ${word}. ` +
    `This is not a paid receipt badge. ${MEASUREMENT_FOOTER}.${sublabel ? ` (${sublabel})` : ""}`;
  return { label, sublabel, color: GREY, aria };
}