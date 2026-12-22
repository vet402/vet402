// ============================================================
// Circle Gateway: fixed table of the mainnet EVM chains (2026-12-22, stage 1, read only).
//
// Contracts, tokens and domains come from this table, never from a seller's 402.
// Source: developers.circle.com (supported-blockchains, contract-addresses) and
// GET /v1/info + GET /v1/x402/supported read on 2026-12-22. The tests in
// tests/gateway-pay-plan.test.ts ("fixed table matches ...") compare this table with those responses.
//
// Solana (domain 5) is a Gateway domain, but this table holds EVM chains because the
// address the tool reads is an EVM address. Celo is not a Gateway chain.
// ============================================================

/** GatewayWallet on every EVM mainnet (same address on each chain). */
export const GATEWAY_WALLET_MAINNET = "0x77777777dcc4d5a8b6e418fd04d8997ef11000ee";
/** GatewayMinter on every EVM mainnet (same address on each chain). */
export const GATEWAY_MINTER_MAINNET = "0x2222222d7164433c4c09b0b0d809a9b52c04c205";
/** EIP-712 domain name a seller sets in accepts[].extra.name for Gateway batched payments. */
export const GATEWAY_BATCHED_NAME = "GatewayWalletBatched";

export type GatewayChain = {
  /** Name shown to people. */
  label: string;
  /** `chain` as GET /v1/info spells it. */
  circleName: string;
  /** Circle domain id. */
  domain: number;
  caip2: string;
  chainId: number;
  /** Canonical USDC on this chain, lowercase. */
  usdc: string;
  /** Default source for mint_then_exact. Ethereum is off because its burn fee is about 1 USDC. */
  defaultSource: boolean;
};

export const GATEWAY_CHAINS: readonly GatewayChain[] = [
  { label: "Ethereum", circleName: "Ethereum", domain: 0, caip2: "eip155:1", chainId: 1, usdc: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", defaultSource: false },
  { label: "Avalanche", circleName: "Avalanche", domain: 1, caip2: "eip155:43114", chainId: 43114, usdc: "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e", defaultSource: true },
  { label: "OP Mainnet", circleName: "Optimism", domain: 2, caip2: "eip155:10", chainId: 10, usdc: "0x0b2c639c533813f4aa9d7837caf62653d097ff85", defaultSource: true },
  { label: "Arbitrum", circleName: "Arbitrum", domain: 3, caip2: "eip155:42161", chainId: 42161, usdc: "0xaf88d065e77c8cc2239327c5edb3a432268e5831", defaultSource: true },
  { label: "Base", circleName: "Base", domain: 6, caip2: "eip155:8453", chainId: 8453, usdc: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", defaultSource: true },
  { label: "Polygon PoS", circleName: "Polygon", domain: 7, caip2: "eip155:137", chainId: 137, usdc: "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359", defaultSource: true },
  { label: "Unichain", circleName: "Unichain", domain: 10, caip2: "eip155:130", chainId: 130, usdc: "0x078d782b760474a361dda0af3839290b0ef57ad6", defaultSource: true },
  { label: "Sonic", circleName: "Sonic", domain: 13, caip2: "eip155:146", chainId: 146, usdc: "0x29219dd400f2bf60e5a23d13be72b486d4038894", defaultSource: true },
  { label: "World Chain", circleName: "Worldchain", domain: 14, caip2: "eip155:480", chainId: 480, usdc: "0x79a02482a880bce3f13e09da970dc34db4cd24d1", defaultSource: true },
  { label: "Sei", circleName: "Sei", domain: 16, caip2: "eip155:1329", chainId: 1329, usdc: "0xe15fc38f6d8c56af07bbcbe3baf5708a2bf42392", defaultSource: true },
  { label: "HyperEVM", circleName: "HyperEVM", domain: 19, caip2: "eip155:999", chainId: 999, usdc: "0xb88339cb7199b77e23db6e890353e22632ba630f", defaultSource: true },
  { label: "Arc", circleName: "Arc", domain: 26, caip2: "eip155:5042", chainId: 5042, usdc: "0x3600000000000000000000000000000000000000", defaultSource: true },
];

/** Chains people ask about that Circle Gateway does not cover (checked on 2026-12-22 /v1/info). */
export const NOT_GATEWAY_CHAINS: readonly { label: string; caip2: string }[] = [{ label: "Celo", caip2: "eip155:42220" }];

export function gatewayChainByDomain(domain: number): GatewayChain | null {
  return GATEWAY_CHAINS.find((c) => c.domain === domain) ?? null;
}

export function gatewayChainByCaip2(caip2: string): GatewayChain | null {
  return GATEWAY_CHAINS.find((c) => c.caip2 === caip2) ?? null;
}

/** 32-byte left-padded form Circle expects for addresses in a TransferSpec. */
export function bytes32Address(address: string): string {
  return `0x${"0".repeat(24)}${address.slice(2).toLowerCase()}`;
}

export function isEvmAddress(raw: unknown): raw is string {
  return typeof raw === "string" && /^0x[0-9a-fA-F]{40}$/.test(raw);
}

/** USDC base units (6 decimals) as a decimal string without trailing zeros. */
export function formatUsdc(units: bigint): string {
  const neg = units < 0n;
  const abs = neg ? -units : units;
  const whole = abs / 1_000_000n;
  const frac = (abs % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toString()}${frac ? `.${frac}` : ""}`;
}
