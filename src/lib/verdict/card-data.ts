// ============================================================
// VerdictCardData、VerdictTerms、declaredUsdcAmount、termsFromCheck、primaryListingUrl、verdictCardDataFromCheck、formatVerdictTimestamp、lastDeliveredLabel、ほか 1 個 を export する。
// 入口: VerdictCardData、VerdictTerms、declaredUsdcAmount、termsFromCheck、primaryListingUrl、verdictCardDataFromCheck、formatVerdictTimestamp、lastDeliveredLabel、evidenceLine。
// ============================================================
import type { CheckJson } from "@/lib/verdict/fetch-check";
import { daysSinceIso } from "@/lib/verdict/purchase-evidence";
import { layerVerdictsFromCheck, type LayerVerdict } from "@/lib/verdict/layers";
import { reasonTextOf } from "@/lib/decision/reason-text";
import { withAsyncResultNote } from "@/lib/decision/async-result-note";
import { blockReasonCodes } from "@/lib/decision/rules";
import { reasonCodeDocOf } from "@/lib/decision/reason-codes";
import type { SellerListing } from "@/lib/sellers/board";
import { isPublicExplorerTxUrl, publicChainLabel, usdcAssetForNetwork } from "@/lib/observatory/chains";

export type VerdictCardData = {
  recommendation: "ALLOW" | "WARN" | "BLOCK" | null;
  /** pay_to_flags is not empty: a recipient on this record is on the public OFAC SDN list (recommendation is BLOCK). */
  payToFlagged: boolean;
  checkedUrl: string;
  asOf: string | null;
  lastDeliveredAt: string | null;
  /** 出品の id か網を指定した答えで、最後の配達が別の網の時だけ、その網の名前。 */
  lastDeliveredElsewhere?: string | null;
  /** その時に、この答えが聞かれた網の名前（条件か目録から）。 */
  askedNetwork?: string | null;
  paidAttempts: number | null;
  delivered: number | null;
  windowDays: number | null;
  txHref: string | null;
  /** A delivered purchase exists at the last delivered second (its explorer link may be withheld). */
  hasDeliveredTx: boolean;
  txLabel: string | null;
  /** Public chain name of that purchase (Base, Arbitrum, Solana...). Null when the row names no network. */
  txChain: string | null;
  /** evidence_age.tier from the API: fresh, aging, stale, or none. */
  evidenceTier: "fresh" | "aging" | "stale" | "none" | null;
  /** evidence_age.days_since_last_delivery from the API. */
  daysSinceLastDelivery: number | null;
  /** evidence_age.awaiting_confirmation from the API. */
  awaitingConfirmation: number;
  /** evidence_age.newest_awaiting_confirmation_at from the API. */
  newestAwaitingConfirmationAt: string | null;
  /** Rows newer than last delivery still awaiting confirmation (from evidence_age fields). */
  awaitingConfirmationSinceLastDelivery: number;
  /**
   * Days from evidence_age.last_paid_test_at to as_of. Null when that signed
   * timestamp is absent. delivery.last_attempt_at is any status and is not used.
   * Not days_since_last_delivery, and not an input to the verdict.
   */
  daysSinceLastPurchase: number | null;
  /** The terms of the last delivered purchase (verified_terms), the three things the ALLOW line says to match. */
  terms: VerdictTerms | null;
  layers: { l0: LayerVerdict; l1: LayerVerdict; l2: LayerVerdict };
  reasonCodes: { code: string; text: string; decisive: boolean }[];
  checkApiUrl: string;
  rulesVersion: string | null;
};

export type VerdictTerms = {
  payTo: string;
  payToShort: string;
  network: string;
  /** Amount with its unit, for example "0.007 USDC". */
  amount: string;
};

/** Solana mainnet USDC mint (base58, case-sensitive). usdcAssetForNetwork covers the EVM chains. */
const SOLANA_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function shortAddress(a: string): string {
  if (a.length <= 14) return a;
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

/** verified_terms.amount is in 6-decimal ledger units (schema note), so 7000 is 0.007. */
function ledgerAmount(units: string): string | null {
  if (!/^\d+$/.test(units)) return null;
  const padded = units.padStart(7, "0");
  const whole = padded.slice(0, -6).replace(/^0+(?=\d)/, "");
  const frac = padded.slice(-6).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

function assetUnit(network: string, asset: string): string {
  const usdc = usdcAssetForNetwork(network);
  if ((usdc && usdc === asset.toLowerCase()) || asset === SOLANA_USDC_MINT) return "USDC";
  return `of asset ${shortAddress(asset)}`;
}

/** Catalog-declared price in USDC, only when the asset is known USDC (6 decimals) on that network. Otherwise null. */
export function declaredUsdcAmount(
  units: string | null | undefined,
  network: string | null | undefined,
  asset: string | null | undefined,
): string | null {
  if (!units || !network || !asset) return null;
  if (assetUnit(network, asset) !== "USDC") return null;
  return ledgerAmount(units);
}

export function termsFromCheck(check: Pick<CheckJson, "verified_terms">): VerdictTerms | null {
  const t = check.verified_terms;
  if (!t || !t.pay_to || !t.network) return null;
  const n = ledgerAmount(t.amount);
  if (n === null) return null;
  return {
    payTo: t.pay_to,
    payToShort: shortAddress(t.pay_to),
    network: publicChainLabel(t.network),
    amount: `${n} ${assetUnit(t.network, t.asset)}`,
  };
}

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
function deliveredTx(check: CheckJson): { href: string | null; label: string; chain: string | null } | null {
  const at = check.evidence_age?.last_delivered_at;
  if (!at) return null;
  for (const row of check.l1_purchases ?? []) {
    if (row.attempted_at && row.tx_hash && sameUtcSecond(row.attempted_at, at)) {
      return {
        href: isPublicExplorerTxUrl(row.explorer_url) ? row.explorer_url! : null,
        label: shortTx(row.tx_hash),
        chain: row.network ? publicChainLabel(row.network) : null,
      };
    }
  }
  return null;
}

/**
 * The listing the card at the top of /sellers/<host> is about: the one with the newest paid test that says something
 * about the seller, delivered or a failure on the seller's side. 2026-12-25: the newest attempt alone put an
 * inconclusive listing on top of a page whose other listings had delivered. Without any such test, the newest attempt.
 */
export function primaryListingUrl(detail: { listings: readonly Pick<SellerListing, "resourceUrl" | "latest" | "lastSellerSignal">[] }): string | null {
  let pick: { url: string; signal: string; at: string } | null = null;
  for (const l of detail.listings) {
    const url = l.resourceUrl;
    if (!url.startsWith("https://")) continue;
    const signal = l.lastSellerSignal?.at ?? "";
    const at = l.latest?.facts.attemptedAt ?? "";
    if (!pick || signal > pick.signal || (signal === pick.signal && at > pick.at)) pick = { url, signal, at };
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
    return rank(a) - rank(b) || a.localeCompare(b);
  });
  const reasonCodes = ordered.slice(0, 8).map((code) => ({
    code,
    text: check.reasons?.find((r) => r.code === code)?.text ?? withAsyncResultNote(code, reasonTextOf(code) ?? code),
    decisive: decisiveSet.has(code),
  }));
  const tx = deliveredTx(check);
  return {
    recommendation: rec,
    payToFlagged: (check.pay_to_flags?.length ?? 0) > 0,
    checkedUrl: check.canonical_url ?? checkedUrl,
    asOf: check.as_of ?? null,
    lastDeliveredAt: check.evidence_age?.last_delivered_at ?? null,
    ...(check.other_network_delivery
      ? {
          lastDeliveredElsewhere: check.other_network_delivery.network_name,
          askedNetwork: check.verified_terms || check.listed_terms ? publicChainLabel((check.verified_terms ?? check.listed_terms)!.network) : null,
        }
      : {}),
    paidAttempts: check.delivery?.paid_attempts ?? null,
    delivered: check.delivery?.delivered ?? null,
    windowDays: check.delivery?.window_days ?? null,
    txHref: tx?.href ?? null,
    hasDeliveredTx: tx !== null,
    txLabel: tx?.label ?? null,
    txChain: tx?.chain ?? null,
    evidenceTier: check.evidence_age?.tier ?? null,
    daysSinceLastDelivery: check.evidence_age?.days_since_last_delivery ?? null,
    awaitingConfirmation: check.evidence_age?.awaiting_confirmation ?? 0,
    newestAwaitingConfirmationAt: check.evidence_age?.newest_awaiting_confirmation_at ?? null,
    awaitingConfirmationSinceLastDelivery: check.evidence_age?.awaiting_confirmation_since_last_delivery ?? 0,
    daysSinceLastPurchase: daysSinceIso(check.evidence_age?.last_paid_test_at ?? null, check.as_of ?? null),
    terms: termsFromCheck(check),
    layers: layerVerdictsFromCheck({ reason_codes: codes, l0_status: check.l0_status ?? null, reasons: check.reasons ?? null }),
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
export function lastDeliveredLabel(
  data: Pick<VerdictCardData, "lastDeliveredAt" | "paidAttempts"> & Partial<Pick<VerdictCardData, "awaitingConfirmation" | "lastDeliveredElsewhere">>,
): string {
  if (data.lastDeliveredAt) return `${fmtUtc(data.lastDeliveredAt)}${data.lastDeliveredElsewhere ? ` on ${data.lastDeliveredElsewhere}` : ""}`;
  if ((data.awaitingConfirmation ?? 0) > 0) return "Awaiting confirmation on chain";
  return (data.paidAttempts ?? 0) === 0 ? "No paid test shown now" : "No delivered paid test shown now";
}
/**
 * The sample behind the verdict, said next to it (trial feedback 2026-12-07 item 2): how many paid tests,
 * how old the last delivery is, and the API's evidence tier. For example "1 paid test, last delivery 19 days ago (aging)".
 */
export function evidenceLine(
  data: Pick<VerdictCardData, "paidAttempts" | "daysSinceLastDelivery" | "evidenceTier"> &
    Partial<
      Pick<
        VerdictCardData,
        "windowDays" | "awaitingConfirmation" | "awaitingConfirmationSinceLastDelivery" | "newestAwaitingConfirmationAt" | "lastDeliveredAt"
      >
    >,
): string {
  // 2026-12-08 監査 N-2: 件数は直近 window_days 日、最終配達は全期間。混ぜて読まれないよう窓を書く。
  const n = data.paidAttempts ?? 0;
  const w = data.windowDays ?? null;
  const inWindow = w ? ` in the last ${w} days` : "";
  const d = data.daysSinceLastDelivery;
  const ago = (x: number) => {
    const days = Math.floor(x);
    return days === 0 ? "less than a day ago" : `${days} ${days === 1 ? "day" : "days"} ago`;
  };
  if (n === 0) {
    if (d === null || d === undefined) return `0 paid tests${inWindow}`;
    return `No paid tests${inWindow}. Last delivery ${ago(d)}`;
  }
  const tests = `${n} paid ${n === 1 ? "test" : "tests"}${inWindow}`;
  const awaiting = data.awaitingConfirmation ?? 0;
  if (d === null || d === undefined) {
    if (awaiting > 0) {
      const phrase =
        awaiting === 1
          ? "1 returned content and is awaiting confirmation on chain"
          : `${awaiting} returned content and are awaiting confirmation on chain`;
      return `${tests}, ${phrase}`;
    }
    return `${tests}, none delivered`;
  }
  const tier = data.evidenceTier && data.evidenceTier !== "none" ? ` (${data.evidenceTier})` : "";
  let line = `${tests}, last delivery ${ago(d)}${tier}`;
  const since = data.awaitingConfirmationSinceLastDelivery ?? 0;
  if (since > 0) {
    line +=
      since === 1
        ? ". 1 newer test is awaiting confirmation on chain"
        : `. ${since} newer tests are awaiting confirmation on chain`;
  }
  return line;
}

export function deliveredCallsLabel(
  data: Pick<VerdictCardData, "delivered" | "paidAttempts" | "windowDays" | "awaitingConfirmation">,
): string {
  const awaiting = data.awaitingConfirmation ?? 0;
  if (data.paidAttempts === null || data.delivered === null) {
    return awaiting > 0 ? `${awaiting} awaiting confirmation` : "No paid test shown now";
  }
  const w = data.windowDays ?? 30;
  let line = `${data.delivered}/${data.paidAttempts} paid calls, last ${w} days`;
  if (awaiting > 0) line += `, ${awaiting} awaiting confirmation`;
  return line;
}
