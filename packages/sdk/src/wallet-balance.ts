/** The USDC a wallet holds, read from the chain, and what is missing when a payment needs more. Signs nothing. */
import { rpcCaller } from "./safe-pay-journal.js";

/** The longest a payment waits for the balance, all reads together. */
export const BALANCE_CHECK_MS = 3_000;
/** Next to the other reason codes when the balance could not be read. The payment goes on. */
export const BALANCE_UNCHECKED = "balance_unchecked";

const BALANCE_OF_SELECTOR = "0x70a08231";
/** Where the amount stands in a token account of the SPL token program: after the mint and the owner. */
const SPL_AMOUNT_OFFSET = 64;

/** Why a payment was refused with `payer_insufficient_balance`. Nothing was signed. The amounts are USDC as decimals. */
export type BalanceShortfall = {
  /** CAIP-2 name of the chain. */
  network: string;
  asset: string;
  /** The wallet to add USDC to. */
  address: string;
  balance_usdc: string;
  /** The part of the balance that earlier payments on the spend ledger can still take. */
  held_usdc: string;
  required_usdc: string;
};

/** A balance that was read, and when the read began. */
export type PayerBalance = { micros: bigint; readAtMs: number };

/** Micro-dollars as a decimal with 2 to 6 places. Exact, never rounded. */
export function microsToDecimal(micros: bigint): string {
  const digits = micros.toString().padStart(7, "0");
  const fraction = digits.slice(-6).replace(/0{1,4}$/, "");
  return `${digits.slice(0, -6)}.${fraction}`;
}

export function balanceShortfall(
  need: { network: string; asset: string; address: string; amountMicros: bigint },
  balance: bigint,
  held: bigint,
): BalanceShortfall | null {
  if (balance - held >= need.amountMicros) return null;
  return {
    network: need.network,
    asset: need.asset,
    address: need.address,
    balance_usdc: microsToDecimal(balance),
    held_usdc: microsToDecimal(held),
    required_usdc: microsToDecimal(need.amountMicros),
  };
}

/** A CAIP-2 Solana name carries the first 32 characters of the genesis hash of its chain. */
export function isGenesisOf(genesis: unknown, network: string): boolean {
  return typeof genesis === "string" && genesis.length > 32 && `solana:${genesis.slice(0, 32)}` === network;
}

type Rpc = ReturnType<typeof rpcCaller>;
export type BalanceSource =
  | { chainId: number; asset: string; address: string }
  | { solanaNetwork: string; tokenAccount: string };

async function evmBalance(rpc: Rpc, source: { chainId: number; asset: string; address: string }): Promise<bigint | null> {
  const data = `${BALANCE_OF_SELECTOR}${source.address.slice(2).toLowerCase().padStart(64, "0")}`;
  const [chainId, balance] = await Promise.all([
    rpc("eth_chainId", []),
    rpc("eth_call", [{ to: source.asset, data }, "latest"]),
  ]);
  if (typeof chainId !== "string" || !/^0x[0-9a-fA-F]+$/.test(chainId) || BigInt(chainId) !== BigInt(source.chainId)) return null;
  if (typeof balance !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(balance)) return null;
  return BigInt(balance);
}

async function solanaBalance(rpc: Rpc, source: { solanaNetwork: string; tokenAccount: string }): Promise<bigint | null> {
  const [genesis, info] = await Promise.all([
    rpc("getGenesisHash", []),
    rpc("getAccountInfo", [source.tokenAccount, { encoding: "base64", commitment: "confirmed" }]),
  ]);
  if (!isGenesisOf(genesis, source.solanaNetwork)) return null;
  const value = (info as { value?: { data?: unknown } | null } | null)?.value;
  // No token account yet: this wallet never held the token.
  if (value === null) return 0n;
  const raw = Array.isArray(value?.data) ? (value.data as unknown[])[0] : null;
  if (typeof raw !== "string") return null;
  const bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0));
  if (bytes.length < SPL_AMOUNT_OFFSET + 8) return null;
  return new DataView(bytes.buffer).getBigUint64(SPL_AMOUNT_OFFSET, true);
}

/** Null when the balance could not be read in time, or the RPC is on another chain. Never zero for a failed read. */
export async function readUsdcBalance(source: BalanceSource, rpcUrl: string, fetchFn: typeof fetch, timeoutMs: number): Promise<bigint | null> {
  const rpc = rpcCaller(fetchFn, rpcUrl, timeoutMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const read = ("chainId" in source ? evmBalance(rpc, source) : solanaBalance(rpc, source)).catch(() => null);
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}
