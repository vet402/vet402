/**
 * True when a wallet error says that the owner declined, so no signature exists: EIP-1193 code 4001, or the ethers code
 * ACTION_REJECTED, on the error or on one it wraps. Any other error leaves open whether the wallet signed.
 */
export function walletDeclined(error: unknown): boolean {
  let seen = error;
  for (let depth = 0; depth < 5 && typeof seen === "object" && seen !== null; depth += 1) {
    const { code, cause, error: inner } = seen as { code?: unknown; cause?: unknown; error?: unknown };
    if (code === 4001 || code === "ACTION_REJECTED") return true;
    seen = cause ?? inner;
  }
  return false;
}
