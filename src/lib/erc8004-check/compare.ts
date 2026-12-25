// ============================================================
// ERC-8004 の支払い照合。比べられない時は必ず unknown。
// 入口: isZeroFeedbackHash、feedbackUriOnChainData、compareFeedbackHash、comparePaymentToken、
//       comparePaymentAmount、comparePaymentRecipient、hashMatchesFeedbackHash。
// ============================================================
import { keccak256, type Hex } from "viem";
import { BNB_CAIP2, BNB_USD1_ADDRESS, BNB_USD1_DECIMALS } from "@/lib/chain/bnb";
import { isRlusdCurrency, pinnedAssetFor } from "@/lib/diagnose/assets";
import { ledgerUnitsToExactStroops } from "@/lib/observatory/settlement-verify-stellar";
import { RLUSD_ISSUER, RLUSD_LEDGER_DECIMALS } from "@/lib/observatory/xrpl402-payer";
import { usdcAssetForNetwork } from "@/lib/observatory/chains";
import { assetSpellingsOnNetwork, PAY_WITH_SYMBOLS } from "@/lib/find/pay-with";
import type { Erc8004CheckTriState, Erc8004CheckUnreadableReason } from "./types";
import type { PaymentNetworkKind } from "./verdict";
import { classifyRecipient } from "./verdict";

const AMOUNT_DECIMAL_RE = /^(\d+)(\.\d+)?$/;
const ZERO_HASH_RE = /^0x0+$/i;

export function isZeroFeedbackHash(hash: string): boolean {
  const t = hash.trim().toLowerCase();
  return ZERO_HASH_RE.test(t) && t.length === 66;
}

export function feedbackUriOnChainData(feedbackUri: string): boolean {
  return feedbackUri.trim().toLowerCase().startsWith("data:");
}

export function hashMatchesFeedbackHash(recordedHash: string, contentBytes: Uint8Array, gzipRawBytes: Uint8Array | null): boolean {
  const want = recordedHash.trim().toLowerCase();
  const candidates: Uint8Array[] = [contentBytes];
  if (gzipRawBytes && gzipRawBytes.length > 0) candidates.push(gzipRawBytes);
  for (const bytes of candidates) {
    if (keccak256(bytes).toLowerCase() === want) return true;
  }
  return false;
}

export type FeedbackHashCompare = {
  tri: Erc8004CheckTriState;
  onChainData: boolean;
  unreadableReason?: Erc8004CheckUnreadableReason;
};

/**
 * 本文（feedback_hash）の照合。読めない・比べられない時は unknown。
 */
export function compareFeedbackHash(args: {
  recordedHash: string;
  feedbackUri: string;
  contentBytes: Uint8Array | null;
  gzipPayloadBytes: Uint8Array | null;
  hasProofInBody: boolean;
  bodyUnreadable: boolean;
}): FeedbackHashCompare {
  const onChainData = feedbackUriOnChainData(args.feedbackUri);
  if (args.bodyUnreadable || args.contentBytes === null) {
    return { tri: "unknown", onChainData, unreadableReason: "feedback_uri_unreadable" };
  }
  if (isZeroFeedbackHash(args.recordedHash)) {
    if (!args.hasProofInBody) return { tri: "unknown", onChainData };
    if (onChainData) return { tri: "unknown", onChainData: true };
    const scheme = args.feedbackUri.trim().toLowerCase();
    if (scheme.startsWith("https:") || scheme.startsWith("ipfs:")) {
      return { tri: "unknown", onChainData: false, unreadableReason: "feedback_hash_not_set" };
    }
    return { tri: "unknown", onChainData, unreadableReason: "feedback_uri_unreadable" };
  }
  const match = hashMatchesFeedbackHash(args.recordedHash, args.contentBytes, args.gzipPayloadBytes);
  return { tri: match ? "pass" : "fail", onChainData };
}

function normalizeDeclaredAsset(raw: string): string {
  const cleaned = raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, "").trim();
  const upper = cleaned.toUpperCase();
  for (const sym of PAY_WITH_SYMBOLS) {
    if (upper === sym) return sym;
  }
  return cleaned;
}

function normalizeAssetId(network: string, asset: string): string {
  const evm = network.startsWith("eip155:");
  return evm ? asset.toLowerCase() : asset;
}

function spellingsForDeclared(network: string, declared: string): string[] {
  const fromTable = assetSpellingsOnNetwork(network, declared);
  if (fromTable) return fromTable.map((a) => normalizeAssetId(network, a));
  return [normalizeAssetId(network, declared)];
}

function spellingsForRead(network: string, read: string): string[] {
  const fromTable = assetSpellingsOnNetwork(network, read);
  if (fromTable) return fromTable.map((a) => normalizeAssetId(network, a));
  return [normalizeAssetId(network, read)];
}

function setsOverlap(a: string[], b: string[]): boolean {
  const set = new Set(a);
  for (const x of b) if (set.has(x)) return true;
  return false;
}

function isKnownUsdcOnNetwork(network: string, asset: string): boolean {
  const usdc = usdcAssetForNetwork(network);
  if (!usdc) return false;
  return setsOverlap(spellingsForRead(network, asset), spellingsForDeclared(network, usdc));
}

function decimalsForRlusdSpelling(asset: string): number | null {
  const upper = asset.toUpperCase();
  if (upper === "RLUSD" || isRlusdCurrency(asset)) return RLUSD_LEDGER_DECIMALS;
  if (upper.startsWith("RLUSD:")) {
    const issuer = asset.slice(asset.indexOf(":") + 1);
    return issuer === RLUSD_ISSUER ? RLUSD_LEDGER_DECIMALS : null;
  }
  return null;
}

function assetDecimals(network: string, assetSpellings: string[]): number | null {
  for (const a of assetSpellings) {
    const pin = pinnedAssetFor(network, a);
    if (pin) return pin.decimals;
    const rlusd = decimalsForRlusdSpelling(a);
    if (rlusd !== null) return rlusd;
    if (network === BNB_CAIP2 && a.toLowerCase() === BNB_USD1_ADDRESS.toLowerCase()) return BNB_USD1_DECIMALS;
    if (network === "xrpl:0" && a.toUpperCase() === "XRP") return 6;
  }
  const usdc = usdcAssetForNetwork(network);
  if (usdc && setsOverlap(assetSpellings, spellingsForDeclared(network, usdc))) return 6;
  return null;
}

function downgradedIfAmbiguous(tri: Erc8004CheckTriState, ambiguous?: boolean): Erc8004CheckTriState {
  if (ambiguous && tri === "fail") return "unknown";
  return tri;
}

/**
 * token 照合。ambiguous の時は fail だけ unknown（一致は pass のまま）。
 */
export function comparePaymentToken(args: {
  network: string;
  paymentKind: PaymentNetworkKind;
  proofAsset: string | null | undefined;
  readAsset: string | null;
  ambiguous?: boolean;
}): Erc8004CheckTriState {
  if (!args.readAsset) return "unknown";
  const declared = normalizeDeclaredAsset((args.proofAsset ?? "").trim());
  if (!declared) {
    return downgradedIfAmbiguous(
      isKnownUsdcOnNetwork(args.network, args.readAsset) ? "pass" : "unknown",
      args.ambiguous,
    );
  }
  const declaredList = spellingsForDeclared(args.network, declared);
  const readList = spellingsForRead(args.network, args.readAsset);
  if (setsOverlap(declaredList, readList)) return "pass";
  const readIsUsdc = isKnownUsdcOnNetwork(args.network, args.readAsset);
  const declaredIsUsdc = declaredList.some((d) => isKnownUsdcOnNetwork(args.network, d));
  if ((args.paymentKind === "evm" || args.paymentKind === "tempo") && readIsUsdc && !declaredIsUsdc) {
    return "unknown";
  }
  const knownDeclared =
    assetSpellingsOnNetwork(args.network, declared) !== null ||
    declaredList.some((d) => usdcAssetForNetwork(args.network)?.toLowerCase() === d.toLowerCase());
  const knownRead = assetSpellingsOnNetwork(args.network, args.readAsset) !== null || readIsUsdc;
  const tri: Erc8004CheckTriState = knownDeclared && knownRead ? "fail" : "unknown";
  return downgradedIfAmbiguous(tri, args.ambiguous);
}

/**
 * 金額照合。token が pass の時だけ fail になり得る。
 */
export function comparePaymentAmount(args: {
  network: string;
  paymentKind: PaymentNetworkKind;
  tokenTri: Erc8004CheckTriState;
  proofAmount: string | number | undefined;
  readAmount: string | null;
  readAsset: string | null;
  proofAsset: string | null | undefined;
  ambiguous?: boolean;
}): Erc8004CheckTriState {
  if (args.tokenTri !== "pass") return "unknown";
  if (!args.readAmount) return "unknown";
  if (args.proofAmount === undefined || args.proofAmount === null) return "unknown";
  const proof = String(args.proofAmount).trim();
  if (proof === "") return "unknown";
  if (!AMOUNT_DECIMAL_RE.test(proof)) return "unknown";

  const read = args.readAmount.trim();

  if (args.paymentKind === "stellar") {
    const stroops = ledgerUnitsToExactStroops(proof);
    if (stroops !== null && stroops.toString() === read) return "pass";
  }

  const assetForDecimals = normalizeDeclaredAsset((args.proofAsset ?? args.readAsset ?? "").trim());
  const decimalSpellings =
    assetForDecimals !== ""
      ? spellingsForDeclared(args.network, assetForDecimals)
      : args.readAsset
        ? spellingsForRead(args.network, args.readAsset)
        : [];
  const decimals = decimalSpellings.length > 0 ? assetDecimals(args.network, decimalSpellings) : null;

  try {
    const readBig = BigInt(read);
    if (proof.includes(".")) {
      if (decimals === null) return "unknown";
      const frac = proof.split(".")[1] ?? "";
      if (frac.length > decimals) return "unknown";
      const scaled = scaleDecimalToUnits(proof, decimals);
      if (scaled !== null && scaled === readBig) return "pass";
      const tri: Erc8004CheckTriState = scaled !== null && scaled !== readBig ? "fail" : "unknown";
      return downgradedIfAmbiguous(tri, args.ambiguous);
    }
    const proofBig = BigInt(proof);
    if (proofBig === readBig) return "pass";
    if (decimals !== null) {
      const scaled = proofBig * 10n ** BigInt(decimals);
      if (scaled === readBig) return "pass";
      return downgradedIfAmbiguous("fail", args.ambiguous);
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

function scaleDecimalToUnits(value: string, decimals: number): bigint | null {
  const m = AMOUNT_DECIMAL_RE.exec(value);
  if (!m) return null;
  const whole = m[1] ?? "0";
  const frac = (m[2]?.slice(1) ?? "").padEnd(decimals, "0").slice(0, decimals);
  if ((m[2]?.slice(1) ?? "").length > decimals) return null;
  try {
    return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac || "0");
  } catch {
    return null;
  }
}

export type RecipientCompareArgs = {
  movementTo: string | null;
  proofTo: string | null;
  paymentKind: PaymentNetworkKind;
  tokenTri: Erc8004CheckTriState;
  ambiguous?: boolean;
  inPayTargets: (to: string | null) => boolean;
  vet402IndexedPayTo?: boolean;
};

/**
 * 宛先照合。classifyRecipient に委ねる。fail は対応表行・token pass・候補1本・EVM/Tempo の時だけ。
 */
export function comparePaymentRecipient(args: RecipientCompareArgs): Erc8004CheckTriState | "unconfirmed" {
  const canAssertMismatch =
    args.vet402IndexedPayTo === true &&
    args.tokenTri === "pass" &&
    args.ambiguous !== true &&
    (args.paymentKind === "evm" || args.paymentKind === "tempo");
  const c = classifyRecipient(args.movementTo, args.proofTo, args.paymentKind, args.inPayTargets, {
    vet402IndexedPayTo: canAssertMismatch,
  });
  if (c === "fail" && (args.ambiguous || args.tokenTri !== "pass")) return "unknown";
  return c;
}