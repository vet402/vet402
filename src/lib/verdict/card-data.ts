import type { L0Verdict } from "@/components/site/Figures";
import type { CheckJson } from "@/lib/verdict/fetch-check";
import { layerVerdictsFromCheck } from "@/lib/verdict/layers";
import { reasonTextOf } from "@/lib/decision/reason-text";
import { blockReasonCodes } from "@/lib/decision/rules";
import { reasonCodeDocOf } from "@/lib/decision/reason-codes";
import type { SellerDetail } from "@/lib/sellers/board";
import { isPublicExplorerTxUrl } from "@/lib/observatory/chains";

export type VerdictCardData = {
  recommendation: "ALLOW" | "WARN" | "BLOCK" | null;
  checkedUrl: string;
  asOf: string | null;
  lastDeliveredAt: string | null;
  paidAttempts: number | null;
  delivered: number | null;
  windowDays: number | null;
  txHref: string | null;
  /** A delivered purchase exists at the last delivered second (its explorer link may be withheld). */
  hasDeliveredTx: boolean;
  txLabel: string | null;
  layers: { l0: L0Verdict; l1: L0Verdict; l2: L0Verdict };
  reasonCodes: { code: string; text: string; decisive: boolean }[];
  checkApiUrl: string;
  rulesVersion: string | null;
};

function fmtUtc(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

function shortTx(tx: string): string {
  if (tx.length <= 22) return tx;
  return `${tx.slice(0, 10)}…${tx.slice(-6)}`;
}

function sameUtcSecond(a: string, b: string): boolean {
  const ta = Math.floor(new Date(a).getTime() / 1000);
  const tb = Math.floor(new Date(b).getTime() / 1000);
  return Number.isFinite(ta) && Number.isFinite(tb) && ta === tb;
}

/** The purchase at the last delivered second (same rule as the home result before U6). Explorer links pass isPublicExplorerTxUrl. */
function deliveredTx(check: CheckJson): { href: string | null; label: string } | null {
  const at = check.evidence_age?.last_delivered_at;
  if (!at) return null;
  for (const row of check.l1_purchases ?? []) {
    if (row.attempted_at && row.tx_hash && sameUtcSecond(row.attempted_at, at)) {
      return { href: isPublicExplorerTxUrl(row.explorer_url) ? row.explorer_url! : null, label: shortTx(row.tx_hash) };
    }
  }
  return null;
}

export function primaryListingUrl(detail: SellerDetail): string | null {
  let pick: { url: string; at: string } | null = null;
  for (const l of detail.listings) {
    const url = l.resourceUrl;
    if (!url.startsWith("https://")) continue;
    const at = l.latest?.facts.attemptedAt ?? "";
    if (!pick || at > pick.at) pick = { url, at };
  }
  return pick?.url ?? null;
}

export function verdictCardDataFromCheck(check: CheckJson, checkedUrl: string, checkApiUrl: string): VerdictCardData {
  const rec =
    check.recommendation === "ALLOW" || check.recommendation === "WARN" || check.recommendation === "BLOCK"
      ? check.recommendation
      : null;
  const codes = check.reason_codes ?? [];
  const label = rec ?? "WARN";
  const negatives = codes.filter(
    (c) => (reasonCodeDocOf(c)?.effect ?? "none") !== "none" && !c.startsWith("l0_unverified_"),
  );
  const block = blockReasonCodes(negatives, null);
  const decisive = label === "ALLOW" ? [] : label === "WARN" ? negatives : block.length > 0 ? block : negatives;
  const decisiveSet = new Set(decisive);
  const ordered = [...codes].sort((a, b) => {
    const rank = (c: string) => (decisiveSet.has(c) ? 0 : negatives.includes(c) ? 1 : 2);
    return rank(a) - rank(b);
  });
  const reasonCodes = ordered.slice(0, 8).map((code) => ({
    code,
    text: check.reasons?.find((r) => r.code === code)?.text ?? reasonTextOf(code) ?? code,
    decisive: decisiveSet.has(code),
  }));
  const tx = deliveredTx(check);
  return {
    recommendation: rec,
    checkedUrl: check.canonical_url ?? checkedUrl,
    asOf: check.as_of ?? null,
    lastDeliveredAt: check.evidence_age?.last_delivered_at ?? null,
    paidAttempts: check.delivery?.paid_attempts ?? null,
    delivered: check.delivery?.delivered ?? null,
    windowDays: check.delivery?.window_days ?? null,
    txHref: tx?.href ?? null,
    hasDeliveredTx: tx !== null,
    txLabel: tx?.label ?? null,
    layers: layerVerdictsFromCheck({ reason_codes: codes, l0_status: check.l0_status ?? null }),
    reasonCodes,
    checkApiUrl,
    rulesVersion: check.rules_version ?? null,
  };
}

export function formatVerdictTimestamp(iso: string | null): string {
  if (!iso) return "No delivery time on record";
  return fmtUtc(iso);
}

/** "Last delivered paid test" value: the time, or which of the two empty states applies. */
export function lastDeliveredLabel(data: Pick<VerdictCardData, "lastDeliveredAt" | "paidAttempts">): string {
  if (data.lastDeliveredAt) return fmtUtc(data.lastDeliveredAt);
  return (data.paidAttempts ?? 0) === 0 ? "No paid test yet" : "No delivered paid test yet";
}