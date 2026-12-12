// ============================================================
// purchaseOne の前検査。壁の accept から、署名する 1 件を選ぶ。
// 入口: precheckPurchaseAccept。呼び手: observatory/l1-runner.ts。
// 注意: 副作用はない。DB には書かない。値段・payTo・network は選んだ accept のまま返す。
// ============================================================
import {
  selectArcGatewayAccept,
  hasSignableOtherRailAccept,
  type GatewayAcceptSelection,
} from "../arc-gateway";
import { selectHederaAccept, type HederaAcceptSelection, type HederaNetwork } from "../hedera402-payer";
import { selectMppChallenge, type MppChallenge, type MppSelection } from "../mpp-payer";
import { offeredAtOrBelowListing } from "../price-at-or-below";
import { selectSolanaAccept } from "../sol402-payer";
import {
  ARC_CAIP2,
  ARBITRUM_CAIP2,
  AVALANCHE_CAIP2,
  BNB_CAIP2,
  CELO_CAIP2,
  hasSignableNativeArcAccept,
  selectAccept,
  type ChallengeAccept,
} from "../x402-payer";

type SelectXrplSecondaryAccept = typeof import("../xrpl402-payer").selectXrplSecondaryAccept;
type SelectXrplAccept = typeof import("../xrpl402-payer").selectXrplAccept;
type SelectStellarAccept = typeof import("../stellar402-payer").selectStellarAccept;
type XrplAcceptSelection = ReturnType<SelectXrplSecondaryAccept>;
type StellarAcceptSelection = ReturnType<SelectStellarAccept>;

/** 選ばれた accept。amountUnits は BNB など、台帳の桁が壁の額と違うときだけ付く。 */
export type ChosenAccept = {
  accept: ChallengeAccept;
  amountUnits?: bigint;
};

type AcceptPick = {
  accept: ChallengeAccept | null;
  reason: string | null;
  detail?: unknown;
  amountUnits?: bigint;
};

type RailState = {
  isXrpl: boolean;
  isStellar: boolean;
  payerLabel: string;
  mppSelection: MppSelection | null;
  xrplSecondary: XrplAcceptSelection | null;
  xrplLaneRefusal: { reason: string; detail: unknown } | null;
  stellarSelection: StellarAcceptSelection | null;
  stellarLaneRefusal: { reason: string; detail: unknown } | null;
  gatewayPick: GatewayAcceptSelection | null;
};

export type PurchaseAcceptPrecheckInput = {
  x402Version: 1 | 2;
  /** select* に渡す accept（売り手依頼では依頼の network だけ）。 */
  selectAccepts: readonly unknown[];
  /** 選べなかったとき行に残す、壁の accept の先頭（依頼で絞り込む前）。 */
  recordedAccepts: readonly unknown[];
  priceAmount: string | null;
  priceAsset: string | null;
  payTo: string | null;
  network: string | null;
  tierAggMaxUnits?: bigint;
  pinnedNetwork?: string | null;
  xrplDeclaredPayTos: readonly string[];
  stellarDeclaredPayTos: readonly string[];
  gatewayDeclaredPayTos: readonly string[];
  arcDeclaredPayTos: readonly string[];
  celoDeclaredPayTos: readonly string[];
  bnbDeclaredPayTos: readonly string[];
  arbitrumDeclaredPayTos: readonly string[];
  avalancheDeclaredPayTos: readonly string[];
  preferNetworks: readonly string[];
  xrplLanePreferred: boolean;
  stellarLanePreferred: boolean;
  arcGatewayPreferred: boolean;
  isXrplPrimary: boolean;
  isStellarPrimary: boolean;
  isSolana: boolean;
  isTempo: boolean;
  isHedera: boolean;
  hederaNetwork: HederaNetwork;
  isXrpl: boolean;
  isStellar: boolean;
  payerLabel: string;
  xrplReady: boolean;
  xrplClassicAddress: string | null;
  selectXrplSecondaryAccept: SelectXrplSecondaryAccept | null;
  selectXrplAccept: SelectXrplAccept | null;
  stellarReady: boolean;
  stellarAddress: string | null;
  selectStellarAccept: SelectStellarAccept | null;
  solanaPayerAddress: string | null;
  mppChallenges: readonly MppChallenge[];
};

type SelectMeta = {
  phase: "select";
  declaredAmount: string | null;
  declaredPayTo: string | null;
  circleGateway: { reason: string };
};

export type PurchaseAcceptPrecheck =
  | { kind: "tier_agg_lane_cap"; isXrpl: boolean; isStellar: boolean; payerLabel: string }
  | {
      kind: "gateway_refused";
      isXrpl: boolean;
      isStellar: boolean;
      payerLabel: string;
      status: string;
      meta: SelectMeta;
      skipReason: string;
    }
  | {
      kind: "pinned_network_not_selected";
      isXrpl: boolean;
      isStellar: boolean;
      payerLabel: string;
      isArcGateway: boolean;
    }
  | {
      kind: "no_accept";
      isXrpl: boolean;
      isStellar: boolean;
      payerLabel: string;
      isArcGateway: boolean;
      status: string;
      meta: Record<string, unknown>;
      skipReason: string;
    }
  | {
      kind: "selected";
      isXrpl: boolean;
      isStellar: boolean;
      payerLabel: string;
      isArcGateway: boolean;
      accept: ChallengeAccept;
      selection: ChosenAccept;
      xrplLaneRefusal: { reason: string; detail: unknown } | null;
      stellarLaneRefusal: { reason: string; detail: unknown } | null;
      mppSelection: MppSelection | null;
      stellarSelection: StellarAcceptSelection | null;
      hederaSelection: HederaAcceptSelection | null;
    };

// 目録が上限以下でも、同じ network の壁の額が上限を超えていれば署名しない。行は書かない。
function tierAggWallOverCap(input: PurchaseAcceptPrecheckInput): boolean {
  if (input.tierAggMaxUnits === undefined || !input.network) return false;
  const capUnits = input.tierAggMaxUnits;
  const declaredNetwork = input.network.toLowerCase();
  const onDeclaredNetwork = input.selectAccepts.filter((raw) => {
    if (typeof raw !== "object" || raw === null) return false;
    const network = (raw as { network?: unknown }).network;
    return typeof network === "string" && network.toLowerCase() === declaredNetwork;
  });
  const payableAtOrUnderCap = onDeclaredNetwork.some((raw) => {
    const amountRaw = (raw as { amount?: unknown }).amount;
    if (typeof amountRaw !== "string" && typeof amountRaw !== "number") return false;
    try {
      const units = BigInt(amountRaw);
      const matchesCatalog =
        input.priceAmount === null ||
        String(amountRaw) === input.priceAmount ||
        offeredAtOrBelowListing({
          declaredAmount: input.priceAmount,
          declaredAsset: input.priceAsset,
          declaredNetwork: input.network,
          offeredAmount: amountRaw,
          offeredAsset: (raw as { asset?: unknown }).asset,
          offeredNetwork: (raw as { network?: unknown }).network,
        });
      return units > 0n && units <= capUnits && matchesCatalog;
    } catch {
      return false;
    }
  });
  const pricedOverCap = onDeclaredNetwork.some((raw) => {
    const amountRaw = (raw as { amount?: unknown }).amount;
    if (typeof amountRaw !== "string" && typeof amountRaw !== "number") return false;
    try {
      return BigInt(amountRaw) > capUnits;
    } catch {
      return false;
    }
  });
  return !payableAtOrUnderCap && pricedOverCap;
}

// XRPL の secondary は v2 だけ。通らなければ EVM の selectAccept へ落ち、理由は xrplLane に残す。
function pickXrplSecondary(input: PurchaseAcceptPrecheckInput): XrplAcceptSelection | null {
  if (!(input.xrplLanePreferred && !input.isXrplPrimary && !input.isSolana && !input.isTempo && input.xrplReady && input.selectXrplSecondaryAccept)) {
    return null;
  }
  if (input.x402Version !== 2) return { accept: null, reason: "no_eligible_accept", detail: null };
  return input.selectXrplSecondaryAccept(input.selectAccepts, {
    declaredAmount: input.priceAmount,
    declaredNetwork: input.network,
    declaredPayTo: input.payTo,
    declaredXrplPayTos: input.xrplDeclaredPayTos,
    lanePreferred: true,
  });
}

function xrplLaneRefusalOf(
  secondary: XrplAcceptSelection | null,
  x402Version: 1 | 2,
): { reason: string; detail: unknown } | null {
  if (!secondary || secondary.accept) return null;
  return { reason: secondary.reason, detail: x402Version === 2 ? secondary.detail : "x402_v1_unsupported" };
}

// Stellar の secondary は v2 だけ。payTo は宣言した集合と完全一致。通らなければ EVM へ落ちる。
function pickStellarSecondary(input: PurchaseAcceptPrecheckInput, isXrpl: boolean): StellarAcceptSelection | null {
  if (!(input.stellarLanePreferred && !input.isStellarPrimary && !input.isSolana && !input.isTempo && !isXrpl && input.stellarReady && input.selectStellarAccept)) {
    return null;
  }
  if (input.x402Version !== 2) return { accept: null, reason: "no_eligible_accept", detail: null };
  return input.selectStellarAccept(input.selectAccepts, {
    declaredAmount: input.priceAmount,
    declaredPayTo: input.payTo,
    declaredPayTos: input.stellarDeclaredPayTos,
    declaredNetwork: input.network,
  });
}

function stellarLaneRefusalOf(
  secondary: StellarAcceptSelection | null,
  x402Version: 1 | 2,
): { reason: string; detail: unknown } | null {
  if (!secondary || secondary.accept) return null;
  return { reason: secondary.reason, detail: x402Version === 2 ? secondary.detail : "x402_v1_unsupported" };
}

function stellarSelectionOf(
  input: PurchaseAcceptPrecheckInput,
  secondary: StellarAcceptSelection | null,
  isStellar: boolean,
): StellarAcceptSelection | null {
  if (secondary?.accept) return secondary;
  if (!isStellar) return null;
  return input.selectStellarAccept!(input.selectAccepts, {
    declaredAmount: input.priceAmount,
    declaredPayTo: input.payTo,
    declaredAsset: input.priceAsset,
    declaredNetwork: input.network,
  });
}

function pickGateway(input: PurchaseAcceptPrecheckInput, isXrpl: boolean, isStellar: boolean): GatewayAcceptSelection | null {
  if (!(input.arcGatewayPreferred && !input.isSolana && !input.isTempo && !isXrpl && !isStellar)) return null;
  return selectArcGatewayAccept(input.selectAccepts, {
    nativeArcSignable: hasSignableNativeArcAccept(input.selectAccepts),
    otherChainSignable: hasSignableOtherRailAccept(input.selectAccepts),
    declaredAmount: input.priceAmount,
    declaredPayTo: input.payTo,
    declaredNetwork: input.network,
    declaredAsset: input.priceAsset,
    gatewayDeclaredPayTos: input.gatewayDeclaredPayTos,
  });
}

function gatewayRefusalToRecord(input: PurchaseAcceptPrecheckInput, pick: GatewayAcceptSelection | null): SelectMeta | null {
  if (!pick || pick.accept) return null;
  if (pick.reason === "native_present") return null;
  if (hasSignableOtherRailAccept(input.selectAccepts) || hasSignableNativeArcAccept(input.selectAccepts)) return null;
  return {
    phase: "select",
    declaredAmount: input.priceAmount,
    declaredPayTo: input.payTo,
    circleGateway: { reason: pick.reason },
  };
}

function chooseSelection(input: PurchaseAcceptPrecheckInput, rails: RailState, hederaSelection: HederaAcceptSelection | null): AcceptPick {
  if (rails.gatewayPick?.accept) return rails.gatewayPick;
  if (rails.mppSelection) return rails.mppSelection;
  if (rails.xrplSecondary?.accept) return rails.xrplSecondary;
  if (rails.stellarSelection !== null) return rails.stellarSelection;
  if (hederaSelection !== null) return hederaSelection;
  if (input.isSolana) {
    return selectSolanaAccept(input.selectAccepts, {
      declaredAmount: input.priceAmount,
      declaredPayTo: input.payTo,
      payerAddress: input.solanaPayerAddress,
      declaredAsset: input.priceAsset,
      declaredNetwork: input.network,
    });
  }
  if (input.isXrplPrimary) {
    return input.selectXrplAccept!(input.selectAccepts, {
      declaredAmount: input.priceAmount,
      declaredPayTo: input.payTo,
      declaredAsset: input.priceAsset,
      declaredNetwork: input.network,
    });
  }
  return selectAccept(input.selectAccepts, {
    declaredAmount: input.priceAmount,
    declaredPayTo: input.payTo,
    declaredNetwork: input.network,
    declaredAsset: input.priceAsset,
    preferNetworks: input.preferNetworks,
    declaredPayTosByNetwork: {
      [ARC_CAIP2]: input.arcDeclaredPayTos,
      [CELO_CAIP2]: input.celoDeclaredPayTos,
      [BNB_CAIP2]: input.bnbDeclaredPayTos,
      [ARBITRUM_CAIP2]: input.arbitrumDeclaredPayTos,
      [AVALANCHE_CAIP2]: input.avalancheDeclaredPayTos,
    },
  });
}

function v1Walls(input: PurchaseAcceptPrecheckInput, isXrpl: boolean, isStellar: boolean, accept: ChallengeAccept | null): { xrpl: boolean; stellar: boolean; hedera: boolean } {
  const blocked = accept !== null && input.x402Version !== 2;
  return { xrpl: isXrpl && blocked, stellar: isStellar && blocked, hedera: input.isHedera && blocked };
}

function chosenFrom(accept: ChallengeAccept, selection: AcceptPick): ChosenAccept {
  const chosen: ChosenAccept = { accept };
  if ("amountUnits" in selection) chosen.amountUnits = selection.amountUnits;
  return chosen;
}

function pinnedNetworkMissed(pinnedNetwork: string | null | undefined, accept: ChallengeAccept | null): boolean {
  if (!pinnedNetwork || !accept) return false;
  return String(accept.network).toLowerCase() !== pinnedNetwork.toLowerCase();
}

function noAcceptFacts(
  input: PurchaseAcceptPrecheckInput,
  rails: RailState,
  selection: AcceptPick,
  walls: { xrpl: boolean; stellar: boolean; hedera: boolean },
): { status: string; meta: Record<string, unknown>; skipReason: string } {
  const v1Wall = walls.xrpl || walls.stellar || walls.hedera;
  const status = v1Wall ? "no_eligible_accept" : selection.reason!;
  const skipReason = `select_${v1Wall ? "x402_v1_unsupported" : (selection.reason ?? "no_eligible_accept")}`;
  const meta = {
    phase: "select",
    declaredAmount: input.priceAmount,
    declaredPayTo: input.payTo,
    ...(rails.mppSelection
      ? {
          protocol: "mpp" as const,
          detail: rails.mppSelection.detail,
          challenges: input.mppChallenges.slice(0, 4).map((c) => ({
            id: c.id,
            realm: c.realm,
            method: c.method,
            intent: c.intent,
            chainId: c.request?.methodDetails.chainId ?? null,
            currency: c.request?.currency ?? null,
            amount: c.request?.amount ?? null,
            recipient: c.request?.recipient ?? null,
            expires: c.expires,
          })),
        }
      : {
          challengeAccepts: input.recordedAccepts.slice(0, 4),
          ...(rails.xrplLaneRefusal ? { xrplLane: rails.xrplLaneRefusal } : {}),
          ...(rails.stellarLaneRefusal ? { stellarLane: rails.stellarLaneRefusal } : {}),
          ...(v1Wall ? { reason: "x402_v1_unsupported" } : "detail" in selection && selection.detail ? { reason: selection.detail } : {}),
        }),
  };
  return { status, meta, skipReason };
}

/**
 * 候補と壁から、署名する accept を選ぶ。呼べるレールの順と、断る理由は purchaseOne と同じ。
 * ここで選んだ accept の amount・payTo・network を、呼び手がそのまま台帳と署名に使う。
 */
export function precheckPurchaseAccept(input: PurchaseAcceptPrecheckInput): PurchaseAcceptPrecheck {
  if (tierAggWallOverCap(input)) {
    return { kind: "tier_agg_lane_cap", isXrpl: input.isXrpl, isStellar: input.isStellar, payerLabel: input.payerLabel };
  }
  const mppSelection = input.isTempo
    ? selectMppChallenge(input.mppChallenges, {
        declaredAmount: input.priceAmount,
        declaredPayTo: input.payTo,
        declaredAsset: input.priceAsset,
        declaredNetwork: input.network,
      })
    : null;
  const xrplSecondary = pickXrplSecondary(input);
  let isXrpl = input.isXrpl;
  let payerLabel = input.payerLabel;
  if (xrplSecondary?.accept) {
    isXrpl = true;
    payerLabel = input.xrplClassicAddress!;
  }
  let isStellar = input.isStellar;
  const stellarSecondary = pickStellarSecondary(input, isXrpl);
  if (stellarSecondary?.accept) {
    isStellar = true;
    payerLabel = input.stellarAddress!;
  }
  const rails: RailState = {
    isXrpl,
    isStellar,
    payerLabel,
    mppSelection,
    xrplSecondary,
    xrplLaneRefusal: xrplLaneRefusalOf(xrplSecondary, input.x402Version),
    stellarSelection: stellarSelectionOf(input, stellarSecondary, isStellar),
    stellarLaneRefusal: stellarLaneRefusalOf(stellarSecondary, input.x402Version),
    gatewayPick: pickGateway(input, isXrpl, isStellar),
  };
  const gatewayMeta = gatewayRefusalToRecord(input, rails.gatewayPick);
  if (gatewayMeta && rails.gatewayPick && !rails.gatewayPick.accept) {
    return {
      kind: "gateway_refused",
      isXrpl,
      isStellar,
      payerLabel,
      status: rails.gatewayPick.reason,
      meta: gatewayMeta,
      skipReason: `gateway_${rails.gatewayPick.reason}`,
    };
  }
  const hederaSelection = input.isHedera
    ? selectHederaAccept(input.selectAccepts, {
        declaredAmount: input.priceAmount,
        declaredPayTo: input.payTo,
        network: input.hederaNetwork,
      })
    : null;
  const selection = chooseSelection(input, rails, hederaSelection);
  const isArcGateway = Boolean(rails.gatewayPick?.accept);
  const flags = { isXrpl, isStellar, payerLabel, isArcGateway };
  if (pinnedNetworkMissed(input.pinnedNetwork, selection.accept)) {
    return { kind: "pinned_network_not_selected", ...flags };
  }
  const walls = v1Walls(input, isXrpl, isStellar, selection.accept);
  if (!selection.accept || walls.xrpl || walls.stellar || walls.hedera) {
    return { kind: "no_accept", ...flags, ...noAcceptFacts(input, rails, selection, walls) };
  }
  return {
    kind: "selected",
    ...flags,
    accept: selection.accept,
    selection: chosenFrom(selection.accept, selection),
    xrplLaneRefusal: rails.xrplLaneRefusal,
    stellarLaneRefusal: rails.stellarLaneRefusal,
    mppSelection: rails.mppSelection,
    stellarSelection: rails.stellarSelection,
    hederaSelection,
  };
}
