// ============================================================
// ERC-8004 の支払い照合。比べられない時は必ず unknown。
// 入口: isZeroFeedbackHash、feedbackUriOnChainData、compareFeedbackHash、comparePaymentToken、
//       comparePaymentAmount、comparePaymentRecipient、hashMatchesFeedbackHash。
// ============================================================
import { isAddress, keccak256, type Hex } from "viem";
import { ledgerUnitsToExactStroops } from "@/lib/observatory/settlement-verify-stellar";
import { RLUSD_LEDGER_DECIMALS, rlusdToUnitsFloor } from "@/lib/observatory/xrpl402-payer";
import { usdcAssetForNetwork } from "@/lib/observatory/chains";
import { assetSpellingsOnNetwork, PAY_WITH_SYMBOLS } from "@/lib/find/pay-with";
import type { Erc8004CheckTriState, Erc8004CheckUnreadableReason } from "./types";
import type { PaymentNetworkKind } from "./verdict";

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

/** 照合用: 記号の後ろにゴミ文字が付いていても先頭の USDC 等は読む。 */
function normalizeDeclaredAsset(raw: string): string {
  const upper = raw.toUpperCase();
  for (const sym of PAY_WITH_SYMBOLS) {
    if (upper.startsWith(sym)) return sym;
  }
  return raw;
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

function assetDecimals(network: string, assetSpellings: string[]): number | null {
  const upperNet = network;
  if (
    upperNet === "xrpl:0" &&
    assetSpellings.some((a) => a.toUpperCase() === "RLUSD" || a.toUpperCase().startsWith("RLUSD:"))
  ) {
    return RLUSD_LEDGER_DECIMALS;
  }
  for (const a of assetSpellings) {
    const upper = a.toUpperCase();
    if (upper === "RLUSD" || a.includes("RLUSD")) return RLUSD_LEDGER_DECIMALS;
  }
  if (upperNet === "stellar:pubnet") return 7;
  const usdc = usdcAssetForNetwork(network);
  if (usdc && setsOverlap(assetSpellings, spellingsForDeclared(network, usdc))) return 6;
  if (network.startsWith("eip155:")) {
    for (const a of assetSpellings) {
      if (isAddress(a)) return 6;
    }
  }
  return null;
}

/**
 * token 照合。ambiguous の時・読みが無い時は unknown。
 */
export function comparePaymentToken(args: {
  network: string;
  paymentKind: PaymentNetworkKind;
  proofAsset: string | null | undefined;
  readAsset: string | null;
  ambiguous?: boolean;
}): Erc8004CheckTriState {
  if (args.ambiguous) return "unknown";
  if (!args.readAsset) return "unknown";
  const declared = normalizeDeclaredAsset((args.proofAsset ?? "").trim());
  if (!declared) {
    return isKnownUsdcOnNetwork(args.network, args.readAsset) ? "pass" : "unknown";
  }
  const declaredList = spellingsForDeclared(args.network, declared);
  const readList = spellingsForRead(args.network, args.readAsset);
  if (setsOverlap(declaredList, readList)) return "pass";
  const readIsUsdc = isKnownUsdcOnNetwork(args.network, args.readAsset);
  const declaredIsUsdc = declaredList.some((d) => isKnownUsdcOnNetwork(args.network, d));
  if ((args.paymentKind === "evm" || args.paymentKind === "tempo") && readIsUsdc && !declaredIsUsdc) return "unknown";
  const knownDeclared =
    assetSpellingsOnNetwork(args.network, declared) !== null ||
    isAddress(declared) ||
    (usdcAssetForNetwork(args.network)?.toLowerCase() === declared.toLowerCase());
  const knownRead = assetSpellingsOnNetwork(args.network, args.readAsset) !== null || readIsUsdc;
  if (knownDeclared && knownRead) return "fail";
  return "unknown";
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
  if (args.ambiguous || args.tokenTri !== "pass") return "unknown";
  if (!args.readAmount) return "unknown";
  if (args.proofAmount === undefined || args.proofAmount === null || args.proofAmount === "") return "unknown";
  const proof = String(args.proofAmount).trim();
  if (!AMOUNT_DECIMAL_RE.test(proof)) return "unknown";

  const read = args.readAmount.trim();
  if (proof === read) return "pass";

  if (args.paymentKind === "stellar") {
    const stroops = ledgerUnitsToExactStroops(proof);
    if (stroops !== null && stroops.toString() === read) return "pass";
  }

  try {
    const readBig = BigInt(read);
    if (proof.includes(".")) {
      const assetForDecimals = (args.proofAsset ?? args.readAsset ?? "").trim();
      const decimals =
        assetForDecimals !== ""
          ? assetDecimals(args.network, spellingsForDeclared(args.network, assetForDecimals) ?? [assetForDecimals])
          : null;
      if (decimals === null) return "unknown";
      const frac = proof.split(".")[1] ?? "";
      if (frac.length > decimals) return "unknown";
      const scaled = scaleDecimalToUnits(proof, decimals);
      if (scaled !== null && scaled === readBig) return "pass";
      if (scaled !== null && scaled !== readBig) return "fail";
      return "unknown";
    }
    if (BigInt(proof) === readBig) return "pass";
    return "fail";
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

/** XRPL RLUSD の証明 "0.01" と読み最小単位の一致（表の実例）。 */
export function proofRlusdAmountMatchesRead(proofAmount: string, readUnits: string): boolean {
  const units = rlusdToUnitsFloor(proofAmount);
  return units !== null && units.toString() === readUnits;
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
 * 宛先照合。fail は token pass・候補1本・EVM/Tempo・対応表に行がある時だけ。
 */
export function comparePaymentRecipient(args: RecipientCompareArgs): Erc8004CheckTriState | "unconfirmed" {
  if (args.ambiguous || args.tokenTri !== "pass") return "unknown";
  if (args.inPayTargets(args.movementTo)) return "pass";
  if (!args.movementTo) return "unknown";
  if (args.paymentKind !== "evm" && args.paymentKind !== "tempo") {
    if (args.proofTo && args.movementTo === args.proofTo) return "unknown";
    return "unknown";
  }
  const canAssertMismatch = args.vet402IndexedPayTo === true;
  return canAssertMismatch ? "fail" : "unconfirmed";
}