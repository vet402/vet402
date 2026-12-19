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