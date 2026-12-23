/** Solana recent blockhash validity (seconds) used when FAILED leaves a live authorization. */
export const SOLANA_LIVE_AUTH_SECONDS = 90;

/**
 * In-process guard: one live authorization per listing until validBefore. The SDK holds the exact same request
 * (URL and body) and reads the chain. This one also covers another spelling of the URL.
 */
const live = new Map<string, { validBefore: number; nonce: string; resource: string; body: string; settled: boolean }>();
const pending = new Set<string>();

export function hasLiveAuthorization(resource: string): boolean {
  if (pending.has(resource)) return true;
  const row = live.get(resource);
  if (row === undefined) return false;
  const now = Math.floor(Date.now() / 1000);
  if (now >= row.validBefore) {
    live.delete(resource);
    return false;
  }
  return true;
}

/** The live payment: the URL it was signed for, and whether the chain already showed it as paid. Null when none, or in progress. */
export function liveAuthorization(resource: string): { resource: string; body: string; settled: boolean } | null {
  return pending.has(resource) ? null : live.get(resource) ?? null;
}

/** An unresolved or unanswered payment for this URL, by the URL alone. For a call that is refused before the listing is known. */
export function livePaymentForUrl(same: (url: string) => boolean): { settled: boolean; nonce: string } | null {
  const now = Math.floor(Date.now() / 1000);
  for (const row of live.values()) if (row.resource !== "" && row.validBefore > now && same(row.resource)) return row;
  return null;
}

export function markPendingAuthorization(resource: string): void {
  pending.add(resource);
}

export function clearPendingAuthorization(resource: string): void {
  pending.delete(resource);
}

export function rememberLiveAuthorization(resource: string, validBefore: number, nonce: string, url = "", settled = false, body = ""): void {
  pending.delete(resource);
  live.set(resource, { validBefore, nonce, resource: url, body, settled });
}

export function clearLiveAuthorization(resource: string): void {
  pending.delete(resource);
  live.delete(resource);
}