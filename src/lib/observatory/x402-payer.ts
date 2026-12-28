// ============================================================
// vet402 Observatory L1 — x402 payer (design §1 L1, W3).
//
// This module SIGNS MONEY, so its shape is a funnel of refusals: everything
// is a skip unless it is exactly scheme `exact`, EIP-3009, one of the PINNED
// EVM chains (EVM_PAY_CHAINS: Base always; Arc, Celo, BNB and Arbitrum each behind its own flag), that chain's
// canonical USDC, at a price that matches what the catalog advertised when we
// chose the target, under a hard per-purchase ceiling. The facilitator/seller
// can choose to not deliver after settlement — that is a FINDING we publish —
// but they must never be able to choose how much we pay, in what asset, on
// which chain, or under which EIP-712 domain.
//
// 2026-09-17 (Arc lane): the Base-only funnel became a table. Nothing about the
// Base row changed; Arc (Circle's stablecoin L1, eip155:5042, mainnet opened
// 2026-09-16) is the second row, off by default (OBSERVATORY_ARC_L1_ENABLED).
// 2026-10-10 (Celo lane): Celo mainnet (eip155:42220) is the third row, off by
// default (OBSERVATORY_CELO_L1_ENABLED). Nothing about the Base or Arc rows changed.
// 2026-10-19 (BNB lane): BNB Chain mainnet (eip155:56) is the fourth row, off by
// default (OBSERVATORY_BNB_L1_ENABLED). The token is USD1 (18 decimals), not USDC.
// Nothing about the Base, Arc or Celo rows changed. Stage B2 wires the runner.
// 2026-10-22 (Arbitrum lane): Arbitrum One (eip155:42161) is the fifth row, off by
// default (OBSERVATORY_ARBITRUM_L1_ENABLED). Native Circle USDC only. Nothing about
// the Base, Arc, Celo or BNB rows changed.
// 2026-10-26 (Avalanche lane): Avalanche C-Chain (eip155:43114) is the sixth row, off by
// default (OBSERVATORY_AVALANCHE_L1_ENABLED). Native USDC only. Nothing about the
// Base, Arc, Celo, BNB or Arbitrum rows changed.
//
// Spec grounding (fetched 2026-08-14, coinbase/x402):
//  - specs/schemes/exact/scheme_exact_evm.md — EIP-3009 payload:
//    { signature, authorization: { from, to, value, validAfter, validBefore, nonce } }
//  - specs/transports-v2/http.md — v2 headers PAYMENT-REQUIRED /
//    PAYMENT-SIGNATURE / PAYMENT-RESPONSE, all base64(JSON). v1 transport
//    used X-PAYMENT / X-PAYMENT-RESPONSE with the same authorization shape;
//    live sellers still speak it, so both are supported and the CHALLENGE
//    decides which we answer with.
// ============================================================
import { parseSellerJson } from "./json-depth";
import { MAX_PER_PURCHASE_UNITS } from "./max-purchase-units";
import { randomBytes } from "node:crypto";
import { isAddress, type Account } from "viem";
import { chainLabel, publicChainLabel } from "./chains";
import { offeredAtOrBelowListing } from "./price-at-or-below";
import {
  captureOfferReceiptExtension,
  type OfferReceiptCapture,
} from "./offer-receipt";

/**
 * Canonical Base USDC. Same value as chain/config.BASE_USDC_ADDRESS —
 * duplicated on purpose: the observatory stays import-free of scoring/chain
 * (L0 design §0 non-interference), and this constant is load-bearing for the
 * money gate, so it lives next to the gate it guards.
 */
export const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

export const BASE_CAIP2 = "eip155:8453";

/**
 * Canonical EIP-712 domain of Base mainnet USDC — PINNED, not taken from the
 * seller (2026-08-22 audit).
 *
 * Measured against the primary source on 2026-08-22 (eth_call to
 * https://mainnet.base.org, contract 0x8335…2913):
 *   name()    0x06fdde03 → "USD Coin"
 *   version() 0x54fd4d50 → "2"
 *
 * Why it matters even though chainId and verifyingContract were already
 * pinned: signX402Payment used to read `name` / `version` out of the SELLER's
 * `accept.extra`. A wrong domain cannot move funds anywhere unintended (the
 * signature simply fails verification), but the spend is RESERVED before the
 * signature exists — so a handful of hostile sellers could burn the whole $25
 * daily observation budget on authorizations that could never settle, at zero
 * cost to themselves. The domain is a property of the token, which we already
 * pinned; so we pin its name/version too and refuse any accept that
 * contradicts them BEFORE the reservation is taken.
 */
export const BASE_USDC_EIP712_NAME = "USD Coin";
export const BASE_USDC_EIP712_VERSION = "2";

/**
 * Arc mainnet (Circle's stablecoin L1). Measured 2026-09-17 by RPC against
 * https://rpc.mainnet.arc.io — not re-derived here:
 *   chainId 5042 / USDC 0x3600000000000000000000000000000000000000 / decimals 6
 *   name() "USDC" / version() "2"  ← NOT Base's "USD Coin"; a Base-domain
 *   signature can never settle on Arc and vice versa.
 *   authorizationState(address,bytes32) present → EIP-3009 is available.
 * Gas is USDC (there is no ETH on Arc); the payer is the same EOA as Base and
 * is funded with Arc USDC separately (payer-funds.ts reads it per chain).
 * Duplicated in src/lib/chain/arc.ts on purpose (same reason as BASE_USDC).
 */
export const ARC_CAIP2 = "eip155:5042";
export const ARC_USDC = "0x3600000000000000000000000000000000000000";
export const ARC_USDC_EIP712_NAME = "USDC";
export const ARC_USDC_EIP712_VERSION = "2";

/**
 * Celo mainnet. Measured 2026-10-10 by RPC against https://forno.celo.org — not
 * re-derived here, and NOT taken from the facilitator's /supported document:
 *   eth_chainId 0xa4ec = 42220
 *   USDC 0xcebA9300f2b948710d2653dD7B07f33A8B32118C / decimals() 6
 *   name() "USDC" / version() "2"  ← like Arc, not Base's "USD Coin"
 *   DOMAIN_SEPARATOR() 0xb2ce31d2838445fa765a491f550e7c78ac7280ab0f3bc9d6063a86df9c3fb578
 *     — equal to the EIP-712 domain hash of { "USDC", "2", 42220, the USDC address }
 *     computed locally (CELO_USDC_DOMAIN_SEPARATOR below; tests/x402-celo-lane.test.ts
 *     recomputes it from the pinned row, so a wrong pin fails a test, not a payment).
 *   authorizationState(address,bytes32) present → EIP-3009 is available.
 * Only USDC is pinned. The facilitator also lists USDT, USAT and three permit2
 * tokens on this chain; none of them is in the table, so none can be signed for.
 * The payer is the same EOA as Base and is funded with Celo USDC separately
 * (payer-funds.ts reads it per chain). The buyer needs no CELO: the facilitator
 * submits the transfer. Duplicated in src/lib/chain/celo.ts on purpose (same
 * reason as BASE_USDC).
 */
export const CELO_CAIP2 = "eip155:42220";
export const CELO_USDC = "0xcebA9300f2b948710d2653dD7B07f33A8B32118C";
export const CELO_USDC_EIP712_NAME = "USDC";
export const CELO_USDC_EIP712_VERSION = "2";
/** What the token itself returns from DOMAIN_SEPARATOR() (eth_call, 2026-10-10). A measurement, not an input to signing. */
export const CELO_USDC_DOMAIN_SEPARATOR = "0xb2ce31d2838445fa765a491f550e7c78ac7280ab0f3bc9d6063a86df9c3fb578";

/**
 * BNB Chain mainnet. Measured 2026-10-19 by RPC against
 * https://bsc-dataseed.bnbchain.org — not re-derived here:
 *   chain id 56 / CAIP-2 eip155:56
 *   USD1 0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d / decimals 18
 *   EIP-712 name "World Liberty Financial USD" / version "1"
 *   EIP-3009 (authorizationState is readable). accept extra assetTransferMethod "eip3009".
 * Only that USD1 eip3009 accept is pinned. permit2, permit2-exact, BSC USDC, USDT and
 * United Stables are not in the table, so none can be signed for.
 * The payer is the same EOA as Base. USD1 is 18 decimals and the ledger is 6, so
 * amounts move by BNB_LEDGER_SCALE (10^12): the per-purchase ceiling is scaled up
 * before compare, a declared price must match the 18-digit amount exactly, an amount
 * not divisible by the scale is unbuildable before any reservation, and the ledger
 * stores the exact quotient (no rounding). The buyer needs no BNB for gas: the
 * facilitator submits the transfer. Duplicated in src/lib/chain/bnb.ts on purpose
 * (same reason as BASE_USDC). The field below is named `usdc` because that is the
 * pinned-token slot of EvmPayChain; on this row the token is USD1.
 */
export const BNB_CAIP2 = "eip155:56";
export const BNB_CHAIN_ID = 56;
export const BNB_USD1 = "0x8d0D000Ee44948FC98c9B98A4FA4921476f08B0d";
export const BNB_USD1_EIP712_NAME = "World Liberty Financial USD";
export const BNB_USD1_EIP712_VERSION = "1";
/** 18-digit USD1 → 6-digit ledger. 10^(18-6). */
export const BNB_LEDGER_SCALE = 10n ** 12n;

/**
 * Arbitrum One. Measured 2026-10-22T11:16:31Z by RPC against
 * https://arb1.arbitrum.io/rpc — not re-derived here, and NOT taken from the
 * facilitator's /supported document:
 *   eth_chainId 0xa4b1 = 42161
 *   USDC 0xaf88d065e77c8cC2239327C5EDb3A432268e5831 / decimals() 6
 *   name() "USD Coin" / version() "2"  ← like Base, not Celo/Arc's "USDC"
 *   DOMAIN_SEPARATOR() 0x08d11903f8419e68b1b8721bcbe2e9fc68569122a77ef18c216f10b3b5112c78
 *     — equal to the EIP-712 domain hash of { "USD Coin", "2", 42161, the USDC address }
 *     computed locally (ARBITRUM_USDC_DOMAIN_SEPARATOR below; tests/x402-arbitrum-lane.test.ts
 *     recomputes it from the pinned row, so a wrong pin fails a test, not a payment).
 *   authorizationState(address,bytes32) present → EIP-3009 is available.
 *   TRANSFER_WITH_AUTHORIZATION_TYPEHASH 0x7c7c6cdb67a18743f49ec6fa9b35f50d52ed05cbed4cc592e13b44501c1a2267
 * Only native Circle USDC is pinned. Bridged USDC.e (0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8)
 * is not in the table, so an accept that names it is never signed.
 * The payer is the same EOA as Base and is funded with Arbitrum USDC separately
 * (payer-funds.ts reads it per chain). The buyer needs no ETH: the facilitator
 * submits the transfer. Duplicated in src/lib/chain/arbitrum.ts on purpose (same
 * reason as BASE_USDC).
 */
export const ARBITRUM_CAIP2 = "eip155:42161";
export const ARBITRUM_USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
export const ARBITRUM_USDC_EIP712_NAME = "USD Coin";
export const ARBITRUM_USDC_EIP712_VERSION = "2";
/** What the token itself returns from DOMAIN_SEPARATOR() (eth_call, 2026-10-22T11:16:31Z). A measurement, not an input to signing. */
export const ARBITRUM_USDC_DOMAIN_SEPARATOR = "0x08d11903f8419e68b1b8721bcbe2e9fc68569122a77ef18c216f10b3b5112c78";
/** Bridged USDC.e. Not pinned. tests/x402-arbitrum-lane.test.ts refuses an accept that names it. */
export const ARBITRUM_USDC_E = "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8";

/**
 * Avalanche C-Chain. Measured 2026-10-26T10:42:23.389Z by RPC against
 * https://api.avax.network/ext/bc/C/rpc — not re-derived here, and NOT taken from the
 * facilitator's /supported document:
 *   eth_chainId 0xa86a = 43114
 *   USDC 0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E / decimals() 6
 *   name() "USD Coin" / version() "2"  ← like Base, not Celo/Arc's "USDC"
 *   DOMAIN_SEPARATOR() 0xbbea200329a938bc3438984a49cb0732e66d66d7bd59c127abacc1710e77f7b3
 *     — equal to the EIP-712 domain hash of { "USD Coin", "2", 43114, the USDC address }
 *     computed locally (AVALANCHE_USDC_DOMAIN_SEPARATOR below; tests/x402-avalanche-lane.test.ts
 *     recomputes it from the pinned row, so a wrong pin fails a test, not a payment).
 *   authorizationState(address,bytes32) present → EIP-3009 is available.
 *   TRANSFER_WITH_AUTHORIZATION_TYPEHASH 0x7c7c6cdb67a18743f49ec6fa9b35f50d52ed05cbed4cc592e13b44501c1a2267
 *   Head block 98596954 at 2026-10-26T10:42:25.000Z. 172,800 blocks earlier differed by 167,543 seconds
 *   (969.578 ms/block). blocks/day = round(86400 * 172800 / 167543) = 89111.
 *   eth_getLogs on 2026-10-26T10:43:41.960Z (head 98597030): an inclusive range of 100 blocks is answered,
 *   101 blocks is refused (-32602, "maximum of 100 blocks"). A payee filter does not raise that cap.
 * Only native USDC is pinned. Bridged USDC.e (0xA7D7079b0FEaD91F3e65f86E8915Cb59c1a4C664)
 * is not in the table, so an accept that names it is never signed. EURC
 * (0xC891EB4cbdEFf6e073e859e987815Ed1505c2ACD) is not in the table either.
 * An accept whose extra.name is "GatewayWalletBatched" is a Circle Gateway domain and is refused
 * (hasCanonicalUsdcDomain). The lane SQL also drops that name so it does not fill the floor.
 * The payer is the same EOA as Base and is funded with Avalanche USDC separately
 * (payer-funds.ts reads it per chain). The buyer needs no AVAX: the facilitator
 * submits the transfer. Duplicated in src/lib/chain/avalanche.ts on purpose (same
 * reason as BASE_USDC).
 */
export const AVALANCHE_CAIP2 = "eip155:43114";
export const AVALANCHE_USDC = "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E";
export const AVALANCHE_USDC_EIP712_NAME = "USD Coin";
export const AVALANCHE_USDC_EIP712_VERSION = "2";
/** What the token itself returns from DOMAIN_SEPARATOR() (eth_call, 2026-10-26T10:42:23.389Z). A measurement, not an input to signing. */
export const AVALANCHE_USDC_DOMAIN_SEPARATOR = "0xbbea200329a938bc3438984a49cb0732e66d66d7bd59c127abacc1710e77f7b3";
/** Bridged USDC.e. Not pinned. tests/x402-avalanche-lane.test.ts refuses an accept that names it. */
export const AVALANCHE_USDC_E = "0xA7D7079b0FEaD91F3e65f86E8915Cb59c1a4C664";

/**
 * 18-digit USD1 base units → ledger units (6 digits), or null when the amount
 * cannot be booked exactly (not positive, or not divisible by {@link BNB_LEDGER_SCALE}).
 * Null is unbuildable: the caller refuses before a reservation. No rounding.
 */
export function bnbLedgerUnits(assetUnits: bigint): bigint | null {
  if (assetUnits <= 0n) return null;
  if (assetUnits % BNB_LEDGER_SCALE !== 0n) return null;
  return assetUnits / BNB_LEDGER_SCALE;
}

/** 6-digit ledger units → 18-digit USD1. The inverse of a successful {@link bnbLedgerUnits}. */
export function ledgerUnitsToBnbAssetUnits(ledgerUnits: bigint): bigint {
  return ledgerUnits * BNB_LEDGER_SCALE;
}

/**
 * One row per EVM chain we can sign EIP-3009 on. Everything the seller could
 * otherwise choose — chain id, token, EIP-712 domain — is pinned here.
 */
export type EvmPayChain = {
  caip2: string;
  chainId: number;
  /** Canonical USDC on that chain (the EIP-712 verifyingContract). */
  usdc: string;
  eip712Name: string;
  eip712Version: string;
  /**
   * Join key into l1.byChain for Arbitrum (`chainLabel`, "Arbitrum").
   * BNB's row is the public name (`publicChainLabel`, "BNB Chain"), which the lane tests pin.
   * Screens use publicChainLabel, not this field.
   */
  label: string;
  /** x402 v1 transport slug, or null when the chain has none we have verified. */
  v1Slug: string | null;
  /** Feature flag env (exact string "true" enables); null = always on. */
  flagEnv: string | null;
  /**
   * Env that must be non-empty after trim before this chain may be signed.
   * null means the flag (or always-on, for Base) is enough.
   * Arc and Celo stay null: their lane ready is the flag, and balance reads
   * fall back to a public RPC. BNB, Arbitrum and Avalanche name their RPC env.
   * selectAccept and signX402Payment both refuse the chain when that env is
   * missing or blank, including a Base-first listing whose Base accept fell off.
   */
  requiredEnv: string | null;
};

export const BASE_CHAIN: EvmPayChain = {
  caip2: BASE_CAIP2,
  chainId: 8453,
  usdc: BASE_USDC,
  eip712Name: BASE_USDC_EIP712_NAME,
  eip712Version: BASE_USDC_EIP712_VERSION,
  label: publicChainLabel(BASE_CAIP2),
  v1Slug: "base",
  flagEnv: null,
  requiredEnv: null,
};

export const ARC_CHAIN: EvmPayChain = {
  caip2: ARC_CAIP2,
  chainId: 5042,
  usdc: ARC_USDC,
  eip712Name: ARC_USDC_EIP712_NAME,
  eip712Version: ARC_USDC_EIP712_VERSION,
  label: publicChainLabel(ARC_CAIP2),
  // No v1 slug: we have not seen a v1 (X-PAYMENT) Arc seller and will not
  // guess one. v1 headers carry the CAIP-2 id verbatim for Arc.
  v1Slug: null,
  flagEnv: "OBSERVATORY_ARC_L1_ENABLED",
  requiredEnv: null,
};

export const CELO_CHAIN: EvmPayChain = {
  caip2: CELO_CAIP2,
  chainId: 42220,
  usdc: CELO_USDC,
  eip712Name: CELO_USDC_EIP712_NAME,
  eip712Version: CELO_USDC_EIP712_VERSION,
  label: publicChainLabel(CELO_CAIP2),
  // No fixed v1 slug: normalizeNetwork reads a v1 accept that says exactly "celo" (Meet, 2026-12-24), and the
  // v1 (X-PAYMENT) header echoes the name the seller's own 402 used (networkAsWritten).
  v1Slug: null,
  flagEnv: "OBSERVATORY_CELO_L1_ENABLED",
  requiredEnv: null,
};

export const BNB_CHAIN: EvmPayChain = {
  caip2: BNB_CAIP2,
  chainId: BNB_CHAIN_ID,
  usdc: BNB_USD1,
  eip712Name: BNB_USD1_EIP712_NAME,
  eip712Version: BNB_USD1_EIP712_VERSION,
  label: publicChainLabel(BNB_CAIP2),
  // No v1 slug in the money path. A v1 accept that names the chain "bnb" or "bsc" is not
  // resolved by evmChainFor. A v1 header echoes the CAIP-2 id the seller's challenge used.
  v1Slug: null,
  flagEnv: "OBSERVATORY_BNB_L1_ENABLED",
  requiredEnv: "BNB_RPC_URL",
};

export const ARBITRUM_CHAIN: EvmPayChain = {
  caip2: ARBITRUM_CAIP2,
  chainId: 42161,
  usdc: ARBITRUM_USDC,
  eip712Name: ARBITRUM_USDC_EIP712_NAME,
  eip712Version: ARBITRUM_USDC_EIP712_VERSION,
  label: chainLabel(ARBITRUM_CAIP2),
  // No v1 slug in the money path. A v1 accept that names the chain "arbitrum" is not
  // resolved by evmChainFor. A v1 header echoes the CAIP-2 id the seller's challenge used.
  v1Slug: null,
  flagEnv: "OBSERVATORY_ARBITRUM_L1_ENABLED",
  requiredEnv: "ARBITRUM_RPC_URL",
};

export const AVALANCHE_CHAIN: EvmPayChain = {
  caip2: AVALANCHE_CAIP2,
  chainId: 43114,
  usdc: AVALANCHE_USDC,
  eip712Name: AVALANCHE_USDC_EIP712_NAME,
  eip712Version: AVALANCHE_USDC_EIP712_VERSION,
  label: chainLabel(AVALANCHE_CAIP2),
  // No v1 slug in the money path. A v1 accept that names the chain "avalanche" is not
  // resolved by evmChainFor. A v1 header echoes the CAIP-2 id the seller's challenge used.
  v1Slug: null,
  flagEnv: "OBSERVATORY_AVALANCHE_L1_ENABLED",
  requiredEnv: "AVALANCHE_RPC_URL",
};

/** The whole pinned table. Order is irrelevant; nothing outside it can be signed on. */
export const EVM_PAY_CHAINS: readonly EvmPayChain[] = [BASE_CHAIN, ARC_CHAIN, CELO_CHAIN, BNB_CHAIN, ARBITRUM_CHAIN, AVALANCHE_CHAIN];

export function isArcL1Enabled(): boolean {
  return process.env.OBSERVATORY_ARC_L1_ENABLED === "true";
}

/** Celo lane switch (2026-10-10). Off unless the env is exactly "true" — same discipline as Arc. */
export function isCeloL1Enabled(): boolean {
  return process.env.OBSERVATORY_CELO_L1_ENABLED === "true";
}

/** BNB lane switch (2026-10-19). Off unless the env is exactly "true" — same discipline as Celo. */
export function isBnbL1Enabled(): boolean {
  return process.env.OBSERVATORY_BNB_L1_ENABLED === "true";
}

/** Arbitrum lane switch (2026-10-22). Off unless the env is exactly "true" — same discipline as Celo. */
export function isArbitrumL1Enabled(): boolean {
  return process.env.OBSERVATORY_ARBITRUM_L1_ENABLED === "true";
}

/** Avalanche lane switch (2026-10-26). Off unless the env is exactly "true" — same discipline as Arbitrum. */
export function isAvalancheL1Enabled(): boolean {
  return process.env.OBSERVATORY_AVALANCHE_L1_ENABLED === "true";
}

/** True when requiredEnv is unset on the row, or the named env is non-empty after trim. Whitespace does not count. */
function evmPayChainRpcReady(chain: EvmPayChain): boolean {
  return chain.requiredEnv === null || !!process.env[chain.requiredEnv]?.trim();
}

/**
 * Base is always on. A flagged chain is on only when its env is exactly "true".
 * BNB, Arbitrum and Avalanche also need requiredEnv set and non-empty.
 * selectAccept and signX402Payment both use this. declaredPayTosFor does not:
 * a declaration is a fact about the catalog, not a permission to sign.
 */
export function isEvmPayChainEnabled(chain: EvmPayChain): boolean {
  if (chain.flagEnv !== null && process.env[chain.flagEnv] !== "true") return false;
  return evmPayChainRpcReady(chain);
}

/**
 * Pinned row for a network id (CAIP-2, or the Base v1 slug), or null. Flag-agnostic:
 * this answers "which pins apply", not "may we sign" — callers that sign check
 * isEvmPayChainEnabled as well (selectAccept and signX402Payment both do).
 */
export function evmChainFor(network: unknown): EvmPayChain | null {
  const id = normalizeNetwork(network);
  if (id === "") return null;
  return EVM_PAY_CHAINS.find((c) => c.caip2 === id) ?? null;
}

/**
 * True iff the accept's `extra` does not contradict the chain's canonical USDC
 * EIP-712 domain. The domain words are an allowlist — exactly the EIP-712
 * domain fields: `name`, `version`, `chainId`, `verifyingContract`, `salt`.
 * Absent fields are fine (we then use the pinned values); a field that is
 * present and different — or present and not of the pinned shape — is a
 * refusal. `salt` present at all is a refusal (the pinned domains have none).
 * Words outside the domain (`acceptId`, `assetTransferMethod`, …) are ignored
 * here; they are not domain, so they cannot change what we sign under.
 *
 * `verifyingContract` (2026-09-17): Circle Gateway's "GatewayWalletBatched"
 * accepts on Arc name 0x7777…00ee as the contract. That is another signing
 * domain entirely (and needs pre-deposited funds), so it must fall out here,
 * before any budget is reserved.
 */
export function hasCanonicalUsdcDomain(
  extra: Record<string, unknown> | undefined,
  chain: EvmPayChain = BASE_CHAIN,
): boolean {
  if (!extra) return true;
  const { name, version, chainId, verifyingContract, salt } = extra;
  if (name !== undefined && name !== chain.eip712Name) return false;
  if (version !== undefined && version !== chain.eip712Version) return false;
  if (chainId !== undefined) {
    const same =
      (typeof chainId === "number" && chainId === chain.chainId) ||
      (typeof chainId === "string" && chainId === String(chain.chainId));
    if (!same) return false;
  }
  if (
    verifyingContract !== undefined &&
    (typeof verifyingContract !== "string" || verifyingContract.toLowerCase() !== chain.usdc.toLowerCase())
  ) {
    return false;
  }
  if (salt !== undefined) return false;
  return true;
}

// 1 回の買いの上限は max-purchase-units.ts に移した（値と式は同じ）。ここからも今までどおり輸出する。
export { MAX_PER_PURCHASE_UNITS };

export type ChallengeAccept = {
  scheme: string;
  network: string;
  /** Seller's network string from the 402 accept before CAIP normalization (v1 X-PAYMENT echo). */
  networkAsWritten?: string;
  /** Base units as decimal string (v1 maxAmountRequired normalized here). */
  amount: string;
  asset: string;
  payTo: string;
  maxTimeoutSeconds?: number;
  extra?: Record<string, unknown>;
};

export type ParsedChallenge = {
  x402Version: 1 | 2;
  accepts: ChallengeAccept[];
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
}

function normalizeNetwork(network: unknown): string {
  if (typeof network !== "string") return "";
  if (network === "base") return BASE_CAIP2; // v1 slug
  if (network === "base-sepolia") return "eip155:84532";
  if (network === "celo") return CELO_CAIP2;
  return network;
}

/**
 * @param lenient L0 用。§6.1 の合格条件は「amount / asset / network / payTo が
 *   機械可読」であり scheme を要求しない。scheme 欠落は "exact" とみなす。
 *   L1（実際に署名する経路）は厳格のまま——scheme を推測して払わない。
 */
function normalizeAccept(raw: unknown, lenient = false): ChallengeAccept | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const amount =
    typeof rec.amount === "string"
      ? rec.amount
      : typeof rec.maxAmountRequired === "string"
        ? rec.maxAmountRequired // v1 field name
        : null;
  // `recipient` は一部の壁が payTo の別名として使う（L0 の旧パーサが受けていた）。
  const payTo =
    typeof rec.payTo === "string" ? rec.payTo : typeof rec.recipient === "string" ? rec.recipient : null;
  const scheme = typeof rec.scheme === "string" ? rec.scheme : lenient ? "exact" : null;
  if (!amount || !scheme || !payTo) return null;
  if (typeof rec.asset !== "string") return null;
  // selectAccept normalizes again what parseChallenge already normalized. Keep the first name then.
  // parseChallenge drops a networkAsWritten the seller sent, so the value here is always ours.
  const networkAsWritten =
    typeof rec.networkAsWritten === "string" && normalizeNetwork(rec.networkAsWritten) === normalizeNetwork(rec.network)
      ? rec.networkAsWritten
      : typeof rec.network === "string"
        ? rec.network
        : undefined;
  return {
    scheme,
    network: normalizeNetwork(rec.network),
    ...(networkAsWritten !== undefined ? { networkAsWritten } : {}),
    amount,
    asset: rec.asset,
    payTo,
    maxTimeoutSeconds: typeof rec.maxTimeoutSeconds === "number" ? rec.maxTimeoutSeconds : undefined,
    extra: asRecord(rec.extra) ?? undefined,
  };
}

/** networkAsWritten is our own note on a parsed accept. A field of that name in a seller's 402 is dropped. */
function withoutNetworkNote(raw: unknown): unknown {
  const rec = asRecord(raw);
  if (!rec || !("networkAsWritten" in rec)) return raw;
  const { networkAsWritten: _dropped, ...rest } = rec;
  void _dropped;
  return rest;
}

/**
 * Parse a 402 response into a challenge: v2 PAYMENT-REQUIRED header first
 * (transport spec), then the JSON body (what most live sellers actually send,
 * v1 and v2 alike — verified against live Bazaar endpoints during L0).
 */
export function parseChallenge(
  input: {
    bodyText: string;
    headers: Headers;
  },
  options: { lenient?: boolean } = {},
): ParsedChallenge | null {
  const candidates: unknown[] = [];

  const headerB64 = input.headers.get("PAYMENT-REQUIRED");
  if (headerB64) {
    try {
      candidates.push(parseSellerJson(Buffer.from(headerB64, "base64").toString("utf8")));
    } catch {
      /* fall through to body */
    }
  }
  if (input.bodyText) {
    try {
      candidates.push(parseSellerJson(input.bodyText));
    } catch {
      /* not JSON, or nested deeper than MAX_SELLER_JSON_DEPTH (the row is written as an unreadable 402) */
    }
  }

  for (const candidate of candidates) {
    const rec = asRecord(candidate);
    if (!rec || !Array.isArray(rec.accepts)) continue;
    const version = rec.x402Version === 1 ? 1 : 2;
    const accepts = rec.accepts
      .map((a) => normalizeAccept(withoutNetworkNote(a), options.lenient === true))
      .filter((a): a is ChallengeAccept => a !== null);
    if (accepts.length > 0) return { x402Version: version, accepts };
  }
  return null;
}

/**
 * The protocol gate, as ONE predicate (2026-09-19 review W1): strict normalizeAccept (scheme and
 * amount present — this is the signing path) → scheme `exact` → a pinned EVM chain (EVM_PAY_CHAINS)
 * → that chain's canonical USDC → `assetTransferMethod` unset or `eip3009` → `extra` does not
 * contradict the canonical EIP-712 domain → signable by viem. Flag-agnostic (callers that sign
 * check isEvmPayChainEnabled). selectAccept filters a wall's accepts with it and declaredPayTosFor
 * filters the catalog's raw_accepts with it, so "a payee the catalog declared" always means
 * "the payee of an accept we would have signed".
 *
 * Notes kept from the inline version:
 *  - 2026-09-17 (Arc lane): the chain, its USDC and its EIP-712 domain come from one pinned row.
 *    A chain that is not in the table is not an option — it is a skip.
 *  - The EIP-712 domain is the token's, not the seller's. Refusing before the budget reservation
 *    is the point: a signature under a bogus domain can never settle, so accepting one would let
 *    a seller burn budget for free. (Circle Gateway's GatewayWalletBatched accepts fall out here.)
 *  - 2026-09-04 監査 P1-2: 署名できない accept はここで落とす。予算は署名の前に予約されるので、
 *    署名器が throw する形を通すと一円も動かないまま日次予算が減る。判定は署名器と同じ述語。
 */
function signableUsdcAccept(raw: unknown): { accept: ChallengeAccept; chain: EvmPayChain } | null {
  const accept = normalizeAccept(raw); // 厳格（lenient=false）——ここは署名する経路
  if (!accept) return null;
  if (accept.scheme !== "exact") return null;
  const chain = evmChainFor(accept.network);
  if (!chain) return null;
  if (accept.asset.toLowerCase() !== chain.usdc.toLowerCase()) return null;
  const method = accept.extra?.assetTransferMethod;
  if (method !== undefined && method !== "eip3009") return null;
  if (!hasCanonicalUsdcDomain(accept.extra, chain)) return null;
  if (!isSignableEvmAccept(accept)) return null;
  return { accept, chain };
}

/**
 * True when the direct Arc rail would sign a native USDC accept on this challenge today.
 * Flag-aware. The Gateway fetch uses SQL, not this function, to keep a listing that also
 * has a native Arc accept out of the Gateway rail.
 */
export function hasSignableNativeArcAccept(accepts: readonly unknown[]): boolean {
  for (const raw of accepts) {
    const hit = signableUsdcAccept(raw);
    if (hit && hit.chain.caip2 === ARC_CAIP2 && isEvmPayChainEnabled(hit.chain)) return true;
  }
  return false;
}

/**
 * True when an enabled EVM rail would sign one of these accepts today.
 * GatewayWalletBatched falls out of signableUsdcAccept. Pass `exceptCaip2` to skip one chain
 * (the Gateway picker skips Arc here because nativeArcSignable already covers it).
 */
export function hasSignableEnabledEvmAccept(accepts: readonly unknown[], exceptCaip2?: string): boolean {
  for (const raw of accepts) {
    const hit = signableUsdcAccept(raw);
    if (!hit || !isEvmPayChainEnabled(hit.chain)) continue;
    if (exceptCaip2 && hit.chain.caip2 === exceptCaip2) continue;
    return true;
  }
  return false;
}

/**
 * The payTos the CATALOG declared for `chain` (2026-09-19 review W1): of the endpoint's
 * raw_accepts, only accepts that pass signableUsdcAccept on exactly that chain contribute their
 * payTo (lowercased; the match in selectAccept is case-insensitive). A GatewayWalletBatched
 * accept, a non-`exact` scheme, an accept without scheme/amount, an `extra.salt`, or a payTo
 * that is not an address declares nothing — otherwise a wall could put such an address on its
 * eip3009 accept and be paid there. `rawAccepts` is whatever the DB returned (array, JSON text,
 * null); anything unreadable is an empty declaration.
 */
export function declaredPayTosFor(chain: EvmPayChain, rawAccepts: unknown): string[] {
  let list: unknown = rawAccepts;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out = new Set<string>();
  for (const raw of list) {
    const hit = signableUsdcAccept(raw);
    if (hit && hit.chain.caip2 === chain.caip2) out.add(hit.accept.payTo.toLowerCase());
  }
  return [...out];
}

export type AcceptSelection =
  | {
      accept: ChallengeAccept;
      reason: null;
      /**
       * Ledger units (6 digits) when the pinned token is not 6 decimals.
       * Set only for BNB USD1. Absent on Base / Arc / Celo, so the runner keeps
       * using `accept.amount` for those rows (flag off ⇒ this key never appears).
       */
      amountUnits?: bigint;
    }
  | {
      accept: null;
      reason: "no_eligible_accept" | "price_mismatch" | "payto_mismatch" | "over_cap";
      /** Set only when every eligible accept was a non-bookable BNB amount. */
      detail?: "unbuildable";
    };

/** True when this accept is on the pinned BNB row (flag-agnostic). */
function isBnbAccept(accept: ChallengeAccept): boolean {
  return evmChainFor(accept.network)?.caip2 === BNB_CAIP2;
}

/**
 * Units the per-purchase ceiling and the secondary relative cap compare.
 * Base / Arc / Celo: the accept amount itself (6 decimals). BNB: the 6-digit
 * ledger quotient, or 0 when the 18-digit amount is unbuildable (that is not
 * "over the ceiling"). A non-integer string throws, as `BigInt` did inline.
 */
function capUnits(accept: ChallengeAccept): bigint {
  const raw = BigInt(accept.amount);
  if (!isBnbAccept(accept)) return raw;
  return bnbLedgerUnits(raw) ?? 0n;
}

function bnbAcceptUnbuildable(accept: ChallengeAccept): boolean {
  if (!isBnbAccept(accept)) return false;
  try {
    return bnbLedgerUnits(BigInt(accept.amount)) === null;
  } catch {
    return false;
  }
}

/**
 * The money gate. Only scheme `exact` + (eip3009 | unspecified) on an ENABLED
 * pinned EVM chain (EVM_PAY_CHAINS) in that chain's canonical USDC is eligible;
 * then the RECIPIENT must be the one the catalog
 * declared, the amount must equal the CATALOG-declared price (when one exists;
 * since 2026-12-06 an amount below it in the declared asset on the declared network also passes),
 * and it must sit under the hard ceiling. Order of refusals matters for honest
 * reporting: an eligible accept at the wrong price is `price_mismatch` (a
 * finding about the seller), not `no_eligible_accept`.
 *
 * payTo (2026-08-22 audit). The Solana path already cross-checked the wall's
 * payTo against the catalog declaration (sol402-payer.selectSolanaAccept);
 * the EVM path did not, while l1-runner signs EIP-3009 with `to: accept.payTo`
 * — so a seller could name ANY address at the wall and be paid it, and the
 * operator self-exclusion in candidate selection (which only filters the
 * catalog's own e.pay_to) would not see it. The gate has the same semantics as
 * Solana's: a catalog with no declared payTo (null) cannot contradict anything,
 * so it passes through; a declared one must match case-insensitively.
 *
 * It is checked BEFORE price because "who gets the money" is the graver finding
 * and, when nothing matches the declared payee, nothing here is payable at any
 * price.
 */
export function selectAccept(
  accepts: readonly unknown[],
  options: {
    declaredAmount: string | null;
    declaredPayTo: string | null;
    /**
     * The catalog's own network (`e.network`, CAIP-2 or v1 slug). When given, the
     * declared price is compared only against accepts ON THAT NETWORK (see the
     * price loop). Omitted ⇒ every accept is compared, as before 2026-09-17.
     */
    declaredNetwork?: string | null;
    /**
     * The catalog's declared asset (`e.price_asset`, 2026-12-06). With `declaredNetwork`, it opens the
     * at-or-below rule (price-at-or-below.ts): an accept on the declared network, in the declared asset,
     * asking more than 0 and no more than the declared amount is paid at the wall's amount. Omitted or
     * null ⇒ the declared price is an exact match, as before.
     */
    declaredAsset?: string | null;
    /**
     * Networks whose eligible accepts are tried first (2026-09-17, lane preference).
     * Everything else keeps the challenge's own order. Never widens eligibility.
     */
    preferNetworks?: readonly string[];
    /**
     * Recipients the CATALOG declared per network (2026-09-19): for each CAIP-2 id, the payTo of
     * every accept in the endpoint's raw_accepts on that network that passes the SAME protocol
     * gate as a wall's accept (declaredPayTosFor — never a looser predicate). Live fact: api.exa.ai
     * declares its Arc accept with a DIFFERENT payTo (0xB98e…) than its first (Base legacy) accept
     * (0x6d6E…), so comparing the Arc accept against the catalog's head `pay_to` refused it every
     * time and the Arc lane fell back to Base. Used ONLY for an accept on a network in
     * `preferNetworks` that is not the declared network; the match is case-insensitive (EVM).
     * No (or an empty) declaration for that network, or a declared amount that is not a positive
     * integer ⇒ that accept is compared against `declaredPayTo`, exactly as before. Every other accept's payTo gate is unchanged.
     */
    declaredPayTosByNetwork?: Readonly<Record<string, readonly string[]>>;
  },
): AcceptSelection {
  // One predicate (signableUsdcAccept) decides "an accept this module could sign": it is shared
  // with declaredPayTosFor so the catalog's declared-payee set can never be wider than this gate.
  // The lane flag and requiredEnv are checked here only. A declaration is a fact about the catalog, not a permission.
  const protocolEligible = accepts
    .map((a) => signableUsdcAccept(a))
    .filter((hit): hit is { accept: ChallengeAccept; chain: EvmPayChain } => hit !== null && isEvmPayChainEnabled(hit.chain))
    .map((hit) => hit.accept);

  if (protocolEligible.length === 0) return { accept: null, reason: "no_eligible_accept" };

  const declaredPayTo =
    options.declaredPayTo === null ? null : options.declaredPayTo.toLowerCase();
  const preferred = new Set((options.preferNetworks ?? []).map(normalizeNetwork));
  const declaredNetwork =
    options.declaredNetwork === undefined || options.declaredNetwork === null ? null : normalizeNetwork(options.declaredNetwork);
  // 2026-09-19 (Arc lane, live fact above): the payee an accept is checked against.
  //   - an accept on a PREFERRED network other than the declared one, for which the catalog
  //     declared at least one payTo on that network → that declared set (never the wall's word);
  //   - everything else (Base, non-preferred chains, a preferred chain with no declaration)
  //     → the catalog's head `pay_to`, byte-for-byte the pre-2026-09-19 gate.
  // The gate stays "never pay an address the catalog did not declare"; it now reads the
  // declaration of the accept actually being paid instead of the first accept's only.
  // 再レビュー N1（2026-09-17）: 宣言額が**正の整数として読めない**（"0" / "0.01" / "1e4" / 負）
  // ときは免除しない。読めない宣言額では相対上限（2026-09-29 から宣言額そのもの）を組めず、免除だけが残って別チェーンの
  // accept が $1 まで通っていた（C1 と同じ「生の文字列が parse できないと関門が消える」型）。
  const declaredUnits = ((): bigint | null => {
    if (options.declaredAmount === null) return null;
    try {
      const v = BigInt(options.declaredAmount);
      return v > 0n ? v : null;
    } catch {
      return null;
    }
  })();
  const laneDeclaredPayTos = (a: ChallengeAccept): ReadonlySet<string> | null => {
    if (!preferred.has(a.network) || a.network === declaredNetwork) return null;
    // 2026-09-19 review W2: no readable declared price (null / "0" / "0.01" / "1e4" / negative) ⇒
    // neither the price gate nor the relative cap can bind this accept, so the payee gate is not
    // widened for it either — it is compared against the head `pay_to`, as before 2026-09-19.
    if (declaredUnits === null) return null;
    const declared = options.declaredPayTosByNetwork?.[a.network];
    if (!Array.isArray(declared)) return null;
    const set = new Set(declared.filter((p): p is string => typeof p === "string" && p !== "").map((p) => p.toLowerCase()));
    return set.size > 0 ? set : null;
  };
  const eligible = protocolEligible.filter((a) => {
    const lane = laneDeclaredPayTos(a);
    if (lane !== null) return lane.has(a.payTo.toLowerCase());
    return declaredPayTo === null || a.payTo.toLowerCase() === declaredPayTo;
  });
  if (eligible.length === 0) return { accept: null, reason: "payto_mismatch" };

  // Lane preference (2026-09-17). Live fact: no active endpoint has Arc as its
  // primary network; api.exa.ai lists Base first and Arc second in raw_accepts.
  // Picking in challenge order meant Base always won and the Arc lane could not
  // buy a single row with its flag on. Preferred networks go first; the rest keep
  // the seller's order. This reorders eligible accepts only — it never admits one.
  const ordered =
    preferred.size === 0
      ? eligible
      : [...eligible.filter((a) => preferred.has(a.network)), ...eligible.filter((a) => !preferred.has(a.network))];

  // The catalog's declared price is the price of its FIRST accept — the one on
  // `e.network`. An accept on another chain (Arc behind a Base-first listing) is
  // priced independently by the seller, so comparing it to the Base figure would
  // brand every such accept `price_mismatch` and the lane could never buy.
  //
  // 2026-09-17 review C1 (Critical): the first version exempted every accept
  // whenever `declaredNetwork` did not equal that accept's network — and the
  // catalog's `e.network` is a RAW value ("base-mainnet" ×12, "Base", "solana",
  // "arc"…). Any spelling that matched nothing dropped the price gate entirely,
  // so a Base seller could be paid whatever its wall asked (up to the $1 ceiling).
  // The exemption is now narrow and requires positive evidence:
  //   - the declared network must be PRESENT among the eligible accepts
  //     (declaredPresent) — otherwise we cannot tell which accept the catalog
  //     priced, and every accept is compared, exactly as before 2026-09-17;
  //   - only an accept on ANOTHER network that the caller explicitly preferred
  //     (preferNetworks — the lane the candidate came from) is exempt;
  //   - an exempt accept still sits under min(declared, MAX_PER_PURCHASE_UNITS)
  //     (review C3; 3 × until the 2026-09-29 audit round 5): a lane may cost less than the listing, never more.
  // Everything else (payTo / domain / asset / ceiling) applies to all accepts unchanged.
  const declaredPresent = declaredNetwork !== null && eligible.some((a) => a.network === declaredNetwork);
  // （declaredUnits は payTo の関門の上で読む——N1: 正の整数として読めない宣言額では免除しない。）
  // 2026-09-19（XRPL の W3 と同じ扱い）: カタログの pay_to が null の行では免除を開かない。宣言の無い payTo は
  // 何とも照合されないので、「宣言 network の accept が壁にある」の証拠が network の一致だけになる。そのときは
  // 別チェーンの accept にも宣言額との一致を要求する（declaredAmount が null の行は従来どおり $1 の上限だけ）。
  // BNB が主ネットワークの行は宣言額が 18 桁。相対上限は台帳の 6 桁なので、作る前に割る。
  // 割り切れなければ相対上限の免除は開かない（6 桁の上限を 18 桁の生値では組まない）。
  const relativeDeclaredUnits =
    declaredUnits === null ? null : declaredNetwork === BNB_CAIP2 ? bnbLedgerUnits(declaredUnits) : declaredUnits;
  const exemptFromDeclaredPrice = (a: ChallengeAccept): boolean =>
    relativeDeclaredUnits !== null &&
    options.declaredPayTo !== null &&
    declaredPresent &&
    a.network !== declaredNetwork &&
    preferred.has(a.network);
  const priceDeclaredFor = (a: ChallengeAccept): boolean => options.declaredAmount !== null && !exemptFromDeclaredPrice(a);
  // 6 桁の宣言額を BNB の 18 桁と比べるのは、BNB が主ネットワークのときだけ。それ以外は比べられない額で、売り手の所見にしない。
  const comparable = (a: ChallengeAccept): boolean => !isBnbAccept(a) || declaredNetwork === BNB_CAIP2;
  /**
   * Ceiling for an exempt (other-chain, preferred) accept: the declared price itself, never above the hard cap.
   * 2026-09-29 audit round 5 (low): this was 3 × the declared price, so a seller could price its Arc accept at
   * three times what its catalog listing says and be paid that. The lane may be priced LOWER than the listing
   * (the seller prices each chain), never higher.
   * BNB primary: the ceiling is the 6-digit ledger quotient of the 18-digit declaration.
   */
  const relativeCapUnits = ((): bigint => {
    if (relativeDeclaredUnits === null) return MAX_PER_PURCHASE_UNITS; // 免除自体が効かないので使われない
    return relativeDeclaredUnits < MAX_PER_PURCHASE_UNITS ? relativeDeclaredUnits : MAX_PER_PURCHASE_UNITS;
  })();
  const overRelativeCap = (a: ChallengeAccept, amount: bigint): boolean =>
    options.declaredAmount !== null && exemptFromDeclaredPrice(a) && amount > relativeCapUnits;

  // 2026-12-06: the wall may ask LESS than the listing (same asset, same network, more than 0). The buyer then pays
  // no more than it saw, so that accept is not a price finding and is paid at the wall's amount. More than the
  // listing, another asset, another network or 0 stays a mismatch (the exact string match below).
  const priceMatchesDeclared = (a: ChallengeAccept): boolean =>
    a.amount === options.declaredAmount ||
    offeredAtOrBelowListing({
      declaredAmount: options.declaredAmount,
      declaredAsset: options.declaredAsset,
      declaredNetwork: options.declaredNetwork,
      offeredAmount: a.amount,
      offeredAsset: a.asset,
      offeredNetwork: a.network,
    });

  for (const accept of ordered) {
    let amount: bigint;
    try {
      amount = BigInt(accept.amount);
    } catch {
      continue;
    }
    if (amount <= 0n) continue;
    // BNB USD1 is 18 digits. Compare the ceiling in ledger units (×10^12).
    // An amount the ledger cannot store exactly is unbuildable — before any
    // reservation, and before the price string is treated as a seller finding.
    // Other chains keep `amount` itself (6 decimals). Flag off: a BNB accept
    // is not in `ordered`, so this branch does not run.
    let ledger = amount;
    if (isBnbAccept(accept)) {
      const converted = bnbLedgerUnits(amount);
      if (converted === null) continue;
      ledger = converted;
    }
    // Declared price is an exact string match in the asset's own units
    // (BNB primary: 18-digit to 18-digit). A 6-digit declaration is not compared
    // to a BNB accept unless BNB is the declared network — that mismatch is not a seller finding.
    // 比べられない額（宣言が BNB 以外で、accept が 18 桁の USD1）は払わない。比較を飛ばして払うと、
    // 値段の関門が消えて 1 件の上限だけで払う（2026-10-19 独立点検の高）。売り手の所見にもしない（下の分類）。
    if (priceDeclaredFor(accept) && !comparable(accept)) continue;
    if (priceDeclaredFor(accept) && !priceMatchesDeclared(accept)) continue;
    if (overRelativeCap(accept, ledger)) continue;
    if (ledger > MAX_PER_PURCHASE_UNITS) continue;
    return isBnbAccept(accept) ? { accept, reason: null, amountUnits: ledger } : { accept, reason: null };
  }

  // Eligible accepts existed but none matched the price gates — classify.
  // Every remaining BNB accept was unbuildable: not a price finding.
  if (eligible.length > 0 && eligible.every((a) => bnbAcceptUnbuildable(a))) {
    return { accept: null, reason: "no_eligible_accept", detail: "unbuildable" };
  }
  const anyOverCap = eligible.some((a) => {
    try {
      return capUnits(a) > MAX_PER_PURCHASE_UNITS;
    } catch {
      return false;
    }
  });
  const relativeOver = eligible.some((a) => {
    try {
      return overRelativeCap(a, capUnits(a));
    } catch {
      return false;
    }
  });
  if (eligible.some((a) => priceDeclaredFor(a) && comparable(a) && !priceMatchesDeclared(a)) || relativeOver) {
    // A seller charging other than it advertised is the more specific finding
    // unless everything was simply over the ceiling.
    const allOverCap = eligible.every((a) => {
      try {
        return capUnits(a) > MAX_PER_PURCHASE_UNITS;
      } catch {
        return true;
      }
    });
    return { accept: null, reason: allOverCap ? "over_cap" : "price_mismatch" };
  }
  return { accept: null, reason: anyOverCap ? "over_cap" : "no_eligible_accept" };
}

export type Eip3009Authorization = {
  from: string;
  to: string;
  value: string;
  validAfter: string;
  validBefore: string;
  nonce: string;
};

/**
 * 認可の有効期間の上限（秒）。2026-12-26 pay-window: 120 → 300（売り手の多くが求める値。
 * 600 のままにしないのは、署名した EIP-3009 が validBefore まで**生きた金**で、
 * 決済されなかった試行を settle_failed にしたあと遅れて決済されると台帳と食い違うため）。
 */
export const MAX_AUTHORIZATION_WINDOW_SECONDS = 300;

/** 売り手が maxTimeoutSeconds を書かない・整数でないときの窓（EVM・XRPL）。 */
export const DEFAULT_AUTHORIZATION_WINDOW_SECONDS = 120;

/** 売り手がこれより短く書いても、時計の遅れと往復の時間のためにこれだけは取る。 */
const MIN_AUTHORIZATION_WINDOW_SECONDS = 60;

/** 署名の窓（秒）。exact と buildAuthorization が同じ規則を使う。 */
export function authorizationWindowSeconds(maxTimeoutSeconds: number | undefined): number {
  const requested = Number.isInteger(maxTimeoutSeconds)
    ? (maxTimeoutSeconds as number)
    : DEFAULT_AUTHORIZATION_WINDOW_SECONDS;
  return Math.floor(Math.min(Math.max(requested, MIN_AUTHORIZATION_WINDOW_SECONDS), MAX_AUTHORIZATION_WINDOW_SECONDS));
}

/**
 * Short-lived, randomly-nonced authorization.
 * validBefore ≤ now + authorizationWindowSeconds(maxTimeoutSeconds).
 *
 * 2026-09-04 監査 P1-2: すべて整数に丸める。`maxTimeoutSeconds: 120.5` のような
 * 小数を売り手が返すと validBefore が "1757000120.5" になり、signX402Payment の
 * `BigInt(authorization.validBefore)` が throw していた。throw の場所は
 * **予約（reserveSpend）の後**なので、一円も動かないまま日次予算だけが減る。
 * selectAccept も同じ形を予約より前に落とすが、ここでも丸める（この関数は
 * 単体でも money-signing の材料を作るので、呼び手のゲートに依存しない）。
 */
export function buildAuthorization(input: {
  from: string;
  to: string;
  value: string;
  nowSec: number;
  maxTimeoutSeconds?: number;
}): Eip3009Authorization {
  const window = authorizationWindowSeconds(input.maxTimeoutSeconds);
  const nowSec = Math.floor(input.nowSec);
  return {
    from: input.from,
    to: input.to,
    value: input.value,
    validAfter: String(nowSec - 60), // clock-skew slack
    validBefore: String(nowSec + window),
    nonce: `0x${randomBytes(32).toString("hex")}`,
  };
}

/** 署名前に authorization.value を live accept.amount に揃える（EVM exact）。 */
export function alignAuthorizationToAcceptAmount(
  authorization: Eip3009Authorization,
  acceptAmount: string,
): Eip3009Authorization {
  if (authorization.value === acceptAmount) return authorization;
  return { ...authorization, value: acceptAmount };
}

/**
 * この accept で**実際に署名できるか**（2026-09-04 監査 P1-2）。
 *
 * 予算は署名の前に予約される。だから「署名しようとしたら例外が出た」は
 * そのまま予算の焼失になる。ここで見るのは、viem の signTypedData が
 * 通す形かどうかだけ——判定は**署名器と同じ述語**でなければ関門にならない。
 *
 * viem 2.55 実測（node_modules/viem/_esm/utils/typedData.js）:
 *   validateTypedData → `isAddress(value)`（strict 既定 true）
 *   → 全小文字は通る / 大小混在は EIP-55 チェックサム一致を要求。
 * つまり `{ strict: false }` で見ると、チェックサムの合わない大小混在アドレスを
 * 通してしまい、予約の後で InvalidAddressError になる（＝焼ける）。
 */
function isSignableEvmAccept(accept: ChallengeAccept): boolean {
  if (!isAddress(accept.payTo)) return false;
  // 小数の maxTimeoutSeconds は validBefore を小数にする（BigInt が throw）。
  if (accept.maxTimeoutSeconds !== undefined && !Number.isInteger(accept.maxTimeoutSeconds)) return false;
  return true;
}

/**
 * EIP-3009 TransferWithAuthorization signature over the CANONICAL USDC domain
 * of the accept's chain (EVM_PAY_CHAINS). The domain is never taken from the
 * seller: chainId and verifyingContract were always pinned, and since
 * 2026-08-22 name/version are too (measured on-chain, not assumed — Base
 * "USD Coin"/"2", Arc "USDC"/"2", Celo "USDC"/"2",
 * BNB USD1 "World Liberty Financial USD"/"1", Arbitrum "USD Coin"/"2",
 * Avalanche "USD Coin"/"2").
 *
 * selectAccept already refuses any accept whose chain is unknown or disabled or
 * whose `extra` contradicts the pin, so the guards below are belt-and-braces for
 * a caller that skips the gate: this module signs money, and it must not be
 * possible to talk it into signing under a domain of someone else's choosing,
 * nor on a chain whose lane is off.
 */
export async function signX402Payment(input: {
  account: Account;
  accept: ChallengeAccept;
  authorization: Eip3009Authorization;
}): Promise<{ signature: string }> {
  const { account, accept, authorization } = input;
  if (!account.signTypedData) throw new Error("account cannot sign typed data");
  const chain = evmChainFor(accept.network);
  if (!chain) throw new Error(`x402: ${accept.network} is not a pinned EVM purchase chain`);
  // isEvmPayChainEnabled already includes requiredEnv. The signer checks it again
  // so a missing or blank RPC env cannot be signed even if a caller skips selectAccept.
  if (!isEvmPayChainEnabled(chain) || !evmPayChainRpcReady(chain)) {
    throw new Error(`x402: the ${chain.label} lane is not enabled`);
  }
  if (!hasCanonicalUsdcDomain(accept.extra, chain)) {
    throw new Error(`x402: accept contradicts the canonical ${chain.label} USDC EIP-712 domain`);
  }

  const signature = await account.signTypedData({
    domain: {
      name: chain.eip712Name,
      version: chain.eip712Version,
      chainId: chain.chainId,
      verifyingContract: chain.usdc as `0x${string}`,
    },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from: authorization.from as `0x${string}`,
      to: authorization.to as `0x${string}`,
      value: BigInt(authorization.value),
      validAfter: BigInt(authorization.validAfter),
      validBefore: BigInt(authorization.validBefore),
      nonce: authorization.nonce as `0x${string}`,
    },
  });
  return { signature };
}

/**
 * Wrap the signed payload in the transport the CHALLENGE spoke.
 *  v2 → PAYMENT-SIGNATURE: { x402Version:2, resource, accepted, payload }
 *  v1 → X-PAYMENT:        { x402Version:1, scheme, network(slug), payload }
 */
export function encodePaymentHeader(input: {
  x402Version: 1 | 2;
  accept: ChallengeAccept;
  /**
   * EVM は EIP-3009、XRPL（2026-09-17・xrpl402-payer.ts）は署名済み tx blob。封筒は同じ。
   * XRPL の `invoiceId` は型で必須（2026-09-19）: t54 の facilitator は無いと `invalid_payload` で断る。
   * xrpl402-payer.xrplPaymentPayload で作る。
   * Stellar（2026-10-18・stellar402-payer.ts）は `{ transaction }`（base64 の XDR）。v2 だけ。
   */
  payload:
    | { signature: string; authorization: Eip3009Authorization }
    | { signedTxBlob: string; invoiceId: string }
    | { transaction: string };
  resourceUrl: string;
  /**
   * v2 only. Optional resource object for PAYMENT-SIGNATURE. EVM exact passes this only
   * when the 402 resource.url differs from resourceUrl, and then only `{ url }`.
   * Left out, the header keeps `{ url: resourceUrl }`.
   */
  resource?: Record<string, unknown>;
  /** v2 only. Copied onto the PAYMENT-SIGNATURE root (for example payment-identifier). */
  extensions?: Record<string, unknown>;
  /**
   * v2 only. The accept exactly as the seller wrote it, sent back as `accepted` in place of the seven known fields.
   * The approval page uses it. vet402's own purchases leave it out, so their header does not change.
   */
  acceptedAsWritten?: Record<string, unknown>;
}): { headerName: string; headerValue: string } {
  const { x402Version, accept, payload, resourceUrl } = input;
  if (x402Version === 1) {
    const body = {
      x402Version: 1,
      scheme: "exact",
      // Base keeps the verified v1 slug. Other chains echo the seller's 402 network string when known.
      network:
        accept.network === BASE_CAIP2
          ? (evmChainFor(accept.network)?.v1Slug ?? accept.network)
          : (accept.networkAsWritten ?? evmChainFor(accept.network)?.v1Slug ?? accept.network),
      payload,
    };
    return {
      headerName: "X-PAYMENT",
      headerValue: Buffer.from(JSON.stringify(body)).toString("base64"),
    };
  }
  const body = {
    x402Version: 2,
    resource: input.resource ?? { url: resourceUrl },
    accepted: input.acceptedAsWritten ?? {
      scheme: accept.scheme,
      network: accept.network,
      amount: accept.amount,
      asset: accept.asset,
      payTo: accept.payTo,
      ...(accept.maxTimeoutSeconds !== undefined
        ? { maxTimeoutSeconds: accept.maxTimeoutSeconds }
        : {}),
      ...(accept.extra !== undefined ? { extra: accept.extra } : {}),
    },
    payload,
    ...(input.extensions !== undefined ? { extensions: input.extensions } : {}),
  };
  return {
    headerName: "PAYMENT-SIGNATURE",
    headerValue: Buffer.from(JSON.stringify(body)).toString("base64"),
  };
}

export type ParsedSettlementResponse = {
  success: boolean;
  transaction: string | null;
  network: string | null;
  payer: string | null;
  errorReason: string | null;
  offerReceipt?: OfferReceiptCapture;
};

/** Parse the settlement response header (v2 PAYMENT-RESPONSE / v1 X-PAYMENT-RESPONSE). */
export function parseSettlementResponse(headers: Headers): ParsedSettlementResponse | null {
  const raw = headers.get("PAYMENT-RESPONSE") ?? headers.get("X-PAYMENT-RESPONSE");
  if (!raw) return null;
  try {
    const rec = asRecord(JSON.parse(Buffer.from(raw, "base64").toString("utf8")));
    if (!rec) return null;
    const base: ParsedSettlementResponse = {
      success: rec.success === true,
      transaction: typeof rec.transaction === "string" && rec.transaction !== "" ? rec.transaction : null,
      network: typeof rec.network === "string" ? rec.network : null,
      payer: typeof rec.payer === "string" ? rec.payer : null,
      errorReason: typeof rec.errorReason === "string" ? rec.errorReason : null,
    };
    // offer-and-receipt 拡張の捕捉は別の try に置く。ここが落ちても既存の5欄は今までどおり返す。
    let offerReceipt: OfferReceiptCapture | undefined;
    try {
      offerReceipt = captureOfferReceiptExtension(rec.extensions);
    } catch {
      offerReceipt = undefined;
    }
    return offerReceipt ? { ...base, offerReceipt } : base;
  } catch {
    return null;
  }
}
