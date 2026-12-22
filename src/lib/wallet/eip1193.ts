/** EIP-1193 browser wallet helpers shared by ApproveWallet and seller-plan browser pay. */

export type EthProvider = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
};

export function browserEthProvider(): EthProvider | null {
  if (typeof window === "undefined") return null;
  const eth = (window as Window & { ethereum?: EthProvider }).ethereum;
  return eth ?? null;
}

export async function ethRequestAccounts(eth: EthProvider): Promise<string | null> {
  const accounts = (await eth.request({ method: "eth_requestAccounts" })) as string[];
  return accounts[0]?.toLowerCase() ?? null;
}

export async function ethChainId(eth: EthProvider): Promise<number | null> {
  const raw = await eth.request({ method: "eth_chainId" });
  if (typeof raw !== "string" || !/^0x[0-9a-fA-F]+$/.test(raw)) return null;
  const n = parseInt(raw, 16);
  return Number.isFinite(n) ? n : null;
}

export async function ethSignTypedDataV4(eth: EthProvider, account: string, typedData: unknown): Promise<string> {
  const signature = await eth.request({
    method: "eth_signTypedData_v4",
    params: [account, JSON.stringify(typedData)],
  });
  if (typeof signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(signature)) {
    throw new Error("signature_invalid");
  }
  return signature;
}
/** Base mainnet, as wallet_addEthereumChain expects it (EIP-3085). */
export const BASE_ADD_CHAIN_PARAMS = {
  chainId: "0x2105",
  chainName: "Base",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: ["https://mainnet.base.org"],
  blockExplorerUrls: ["https://basescan.org"],
} as const;

/**
 * Asks the wallet to switch to the chain (EIP-3326), and adds Base first when the wallet does not know it (error 4902).
 * Returns the chain id the wallet reports afterwards. A refusal by the user leaves the wallet where it was, and the caller's
 * chain check then says so. Nothing here signs or sends a transaction.
 */
export async function ethSwitchChain(eth: EthProvider, chainId: number): Promise<number | null> {
  const hex = `0x${chainId.toString(16)}`;
  const before = await ethChainId(eth).catch(() => null);
  if (before === chainId) return before;
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    const unknownChain = code === 4902 || (error as { data?: { originalError?: { code?: unknown } } } | null)?.data?.originalError?.code === 4902;
    if (!unknownChain || hex !== BASE_ADD_CHAIN_PARAMS.chainId) return ethChainId(eth).catch(() => null);
    try {
      await eth.request({ method: "wallet_addEthereumChain", params: [BASE_ADD_CHAIN_PARAMS] });
    } catch {
      return ethChainId(eth).catch(() => null);
    }
  }
  return ethChainId(eth).catch(() => null);
}
