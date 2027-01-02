import { getAddress } from "viem";
import { CHAIN_PROFILES, type ChainProfile } from "../chain-profile.js";
import { isKnownUsdc6 } from "../terms-match.js";

export type OneApprovalChainRow = {
  chainId: number;
  network: string;
  asset: `0x${string}`;
  usdcEip712: { readonly name: string; readonly version: string };
  testnet: boolean;
};

const rowOf = (p: ChainProfile): OneApprovalChainRow => ({ chainId: p.chainId, network: p.network, asset: getAddress(p.asset), usdcEip712: p.usdcEip712, testnet: p.testnet });

/**
 * USDC on every chain that one-approval terms can name. CHAIN_PROFILES has no Avalanche row, so it stands here.
 * Each `usdcEip712` gives the DOMAIN_SEPARATOR() of its contract (read on 2027-01-02, fixed in the tests).
 */
const ROWS: readonly OneApprovalChainRow[] = [
  rowOf(CHAIN_PROFILES["base-sepolia"]),
  rowOf(CHAIN_PROFILES.base),
  rowOf(CHAIN_PROFILES.celo),
  { chainId: 43114, network: "eip155:43114", asset: "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E", usdcEip712: { name: "USD Coin", version: "2" }, testnet: false },
];
for (const row of ROWS) if (!row.testnet && !isKnownUsdc6(row.network, row.asset)) throw new Error(`usdc_tables_differ:${row.chainId}`);

export const oneApprovalChainRows = (): readonly OneApprovalChainRow[] => ROWS;

export const oneApprovalRowForChain = (chainId: number): OneApprovalChainRow | null => ROWS.find((r) => r.chainId === chainId) ?? null;

/** The profile that signs the payment to a shop. The signer reads only its name, chain and USDC domain. */
export function paymentProfileForTerms(terms: { chain_id: number; token: string }): ChainProfile {
  const row = oneApprovalRowForChain(terms.chain_id);
  if (!row || row.asset.toLowerCase() !== terms.token.toLowerCase()) throw new Error("unsupported_token");
  const known = Object.values(CHAIN_PROFILES).find((p) => p.chainId === row.chainId);
  return known ?? ({ name: row.network, ...row } as unknown as ChainProfile);
}
