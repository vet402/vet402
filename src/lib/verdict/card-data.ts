import type { L0Verdict } from "@/components/site/Figures";
import type { CheckJson } from "@/lib/verdict/fetch-check";
import { layerVerdictsFromCheck } from "@/lib/verdict/layers";
import { reasonTextOf } from "@/lib/decision/reason-text";
import { blockReasonCodes } from "@/lib/decision/rules";
import { reasonCodeDocOf } from "@/lib/decision/reason-codes";
import type { SellerDetail } from "@/lib/sellers/board";

export type VerdictCardData = {
  recommendation: "ALLOW" | "WARN" | "BLOCK" | null;
  checkedUrl: string;
  asOf: string | null;
  lastDeliveredAt: string | null;
  paidAttempts: number | null;
  delivered: number | null;
  windowDays: number | null;
  txHref: string | null;
  txLabel: string | null;
  layers: { l0: L0Verdict; l1: L0Verdict; l2: L0Verdict };
  reasonCodes: { code: string; text: string; decisive: boolean }[];
  checkApiUrl: string;
  rulesVersion: string | null;
};

function fmtUtc(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(iso)) return iso;
  return `${iso.slice(0, 16).replace("T", " ")} UTC`;
}

function shortTx(tx: string): string {
  if (tx.length <= 22) return tx;
  return `${tx.slice(0, 10)}…${tx.slice(-6)}`;
}

function latestTx(check: CheckJson): { href: string; label: string } | null {
  const rows = check.l1_purchases ?? [];
  const withExplorer = rows.find((r) => r.explorer_url && r.tx_hash);
  if (withExplorer?.explorer_url && withExplorer.tx_hash) {
    return { href: withExplorer.explorer_url, label: shortTx(withExplorer.tx_hash) };
  }
  const lastDelivered = check.evidence_age?.last_delivered_at;
  if (lastDelivered) {
    for (const row of rows) {
      if (row.attempted_at === lastDelivered && row.explorer_url && row.tx_hash) {
        return { href: row.explorer_url, label: shortTx(row.tx_hash) };
      }
    }
  }
  const any = rows.find((r) => r.explorer_url);
  if (any?.explorer_url && any.tx_hash) return { href: any.explorer_url, label: shortTx(any.tx_hash) };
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
  const tx = latestTx(check);
  return {
    recommendation: rec,
    checkedUrl: check.canonical_url ?? checkedUrl,
    asOf: check.as_of ?? null,
    lastDeliveredAt: check.evidence_age?.last_delivered_at ?? check.delivery?.last_attempt_at ?? null,
    paidAttempts: check.delivery?.paid_attempts ?? null,
    delivered: check.delivery?.delivered ?? null,
    windowDays: check.delivery?.window_days ?? null,
    txHref: tx?.href ?? null,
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