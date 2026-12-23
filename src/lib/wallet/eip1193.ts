/** EIP-1193 browser wallet helpers shared by ApproveWallet and seller-plan browser pay. */

export type EthProvider = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  /** Optional: some injected wallets have no events. */
  on?(event: string, listener: (payload: unknown) => void): unknown;
  removeListener?(event: string, listener: (payload: unknown) => void): unknown;
};

export function browserEthProvider(): EthProvider | null {
  if (typeof window === "undefined") return null;
  const eth = (window as Window & { ethereum?: EthProvider }).ethereum;
  return eth ?? null;
}

export async function ethRequestAccounts(eth: EthProvider): Promise<string | null> {
  return firstAccount(await eth.request({ method: "eth_requestAccounts" }));
}

/** Accounts this site may already read. Opens no wallet window. */
export async function ethAccounts(eth: EthProvider): Promise<string | null> {
  return firstAccount(await eth.request({ method: "eth_accounts" }));
}

function firstAccount(accounts: unknown): string | null {
  const first = Array.isArray(accounts) ? accounts[0] : null;
  return typeof first === "string" && /^0x[0-9a-fA-F]{40}$/.test(first) ? first.toLowerCase() : null;
}

/** Follows account and chain changes made in the wallet. Returns the cleanup. A wallet without events is left alone. */
export function ethWatch(
  eth: EthProvider,
  handlers: { onAccount(account: string | null): void; onChain?(): void },
): () => void {
  if (typeof eth.on !== "function") return () => {};
  const accountsChanged = (accounts: unknown) => handlers.onAccount(firstAccount(accounts));
  const chainChanged = () => handlers.onChain?.();
  eth.on("accountsChanged", accountsChanged);
  eth.on("chainChanged", chainChanged);
  return () => {
    eth.removeListener?.("accountsChanged", accountsChanged);
    eth.removeListener?.("chainChanged", chainChanged);
  };
}

export type WalletErrorKind = "refused" | "pending" | "unauthorized" | "wrong_chain" | "other";

/** What went wrong in a wallet request (EIP-1193 and EIP-1474 codes, and MetaMask's chain check, which has no code of its own). */
export function walletErrorKind(error: unknown): WalletErrorKind {
  const e = error as { code?: unknown; message?: unknown } | null | undefined;
  const message = typeof e?.message === "string" ? e.message : "";
  if (e?.code === 4001 || e?.code === "ACTION_REJECTED") return "refused";
  if (e?.code === -32002) return "pending";
  if (e?.code === 4100) return "unauthorized";
  // MetaMask core, signature-controller validation.ts: 'Provided chainId "8453" must match the active chainId "1"' and
  // 'Cannot sign messages for chainId "8453", because MetaMask is switching networks.' (read 2026-12-23).
  if (/must match the active chainId|is switching networks/i.test(message)) return "wrong_chain";
  return "other";
}

/** The wallet's own words, on one line and cut short, so an unknown failure can still be reported. */
export function walletErrorText(error: unknown, max = 140): string | null {
  const raw = (error as { message?: unknown } | null | undefined)?.message;
  if (typeof raw !== "string") return null;
  const line = raw.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();
  if (!line) return null;
  return line.length > max ? `${line.slice(0, max).trimEnd()}...` : line;
}

export type OtherAccountResult =
  | { kind: "picked"; account: string | null }
  | { kind: "refused" }
  | { kind: "pending" }
  | { kind: "unsupported" };

/** Opens the wallet's account picker (EIP-2255). A wallet without the method answers "unsupported". */
export async function ethPickOtherAccount(eth: EthProvider): Promise<OtherAccountResult> {
  try {
    await eth.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
  } catch (error) {
    const kind = walletErrorKind(error);
    return { kind: kind === "refused" || kind === "pending" ? kind : "unsupported" };
  }
  return { kind: "picked", account: await ethAccounts(eth).catch(() => null) };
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

export type ChainSwitchResult =
  | { ok: true; chainId: number }
  | { ok: false; reason: "refused" | "pending" | "failed"; chainId: number | null };

const CHAIN_READS = 10;
const CHAIN_READ_GAP_MS = 100;

/** The chain the wallet reports. A wallet may answer the switch a moment before eth_chainId follows, so this reads again for up to a second. */
async function settledChainId(eth: EthProvider, want: number): Promise<number | null> {
  let last: number | null = null;
  for (let i = 0; i < CHAIN_READS; i++) {
    last = await ethChainId(eth).catch(() => null);
    if (last === want) return last;
    await new Promise((r) => setTimeout(r, CHAIN_READ_GAP_MS));
  }
  return last;
}

/**
 * Asks the wallet to switch to the chain (EIP-3326), and adds Base first when the wallet does not know it (error 4902).
 * MetaMask keeps one network per site. It switches without a window when this site already has permission for the chain,
 * and asks for that permission in one window when it does not. ok is true only when the wallet itself then reports the
 * chain. Nothing here signs or sends a transaction.
 */
export async function ethEnsureChain(eth: EthProvider, chainId: number): Promise<ChainSwitchResult> {
  const hex = `0x${chainId.toString(16)}`;
  const before = await ethChainId(eth).catch(() => null);
  if (before === chainId) return { ok: true, chainId };
  const stopped = async (error: unknown): Promise<ChainSwitchResult> => {
    const now = await ethChainId(eth).catch(() => null);
    if (now === chainId) return { ok: true, chainId };
    const kind = walletErrorKind(error);
    return { ok: false, reason: kind === "refused" || kind === "pending" ? kind : "failed", chainId: now };
  };
  const switchTo = () => eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  try {
    await switchTo();
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    const unknownChain = code === 4902 || (error as { data?: { originalError?: { code?: unknown } } } | null)?.data?.originalError?.code === 4902;
    if (!unknownChain || hex !== BASE_ADD_CHAIN_PARAMS.chainId) return stopped(error);
    try {
      await eth.request({ method: "wallet_addEthereumChain", params: [BASE_ADD_CHAIN_PARAMS] });
      // EIP-3085 lets a wallet add the chain and stay on the old one.
      if ((await ethChainId(eth).catch(() => null)) !== chainId) await switchTo();
    } catch (addError) {
      return stopped(addError);
    }
  }
  const after = await settledChainId(eth, chainId);
  return after === chainId ? { ok: true, chainId } : { ok: false, reason: "failed", chainId: after };
}

/** ethEnsureChain for callers that only need the chain id the wallet ends on. */
export async function ethSwitchChain(eth: EthProvider, chainId: number): Promise<number | null> {
  return (await ethEnsureChain(eth, chainId)).chainId;
}
