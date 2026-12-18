import { isPublicHostUrl, safeFetch, type SafeFetchOptions } from "@/lib/net/safe-fetch";
import { operatorPayToDenylist } from "@/lib/observatory/operator";
import { vet402OwnPayerAddressesBase } from "@/lib/kpi/own-payers";
import { payerKeyFromAddress } from "@/lib/protect/payer-hash";

const AFFILIATED_LIST_MAX_BYTES = 256 * 1024;
const AFFILIATED_LIST_TIMEOUT_MS = 2000;
const AFFILIATED_MAX_REDIRECTS = 2;

export type AffiliatedListsState =
  | { ok: true; receivers: ReadonlySet<string>; payerKeys: ReadonlySet<string> }
  | { ok: false };

export function parseAffiliatedListPayload(json: unknown): Set<string> {
  const out = new Set<string>();
  const add = (raw: unknown) => {
    if (typeof raw !== "string") return;
    const v = raw.trim().toLowerCase();
    if (/^0x[0-9a-f]{40}$/.test(v)) out.add(v);
  };
  if (Array.isArray(json)) {
    for (const item of json) add(item);
    return out;
  }
  if (json && typeof json === "object") {
    const o = json as Record<string, unknown>;
    for (const key of ["l12", "l8", "addresses"]) {
      const arr = o[key];
      if (Array.isArray(arr)) for (const item of arr) add(item);
    }
  }
  return out;
}

function staticReceiverAddresses(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const out = new Set<string>();
  for (const a of operatorPayToDenylist()) out.add(a.toLowerCase());
  for (const a of vet402OwnPayerAddressesBase(env)) out.add(a);
  return out;
}

function payerKeysForAddresses(chain: string, addresses: ReadonlySet<string>): Set<string> {
  const keys = new Set<string>();
  for (const a of addresses) {
    const k = payerKeyFromAddress(chain, a);
    if (k) keys.add(k);
  }
  return keys;
}

export function isAffiliatedForProtect(
  receiver: string,
  payerKey: string | null,
  state: Extract<AffiliatedListsState, { ok: true }>,
): boolean {
  const recv = receiver.trim().toLowerCase();
  if (state.receivers.has(recv)) return true;
  if (payerKey && state.payerKeys.has(payerKey)) return true;
  return false;
}

function affiliatedListUrlAllowed(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    if (u.port && u.port !== "443") return false;
    return isPublicHostUrl(raw);
  } catch {
    return false;
  }
}

async function fetchAffiliatedAddresses(
  url: string,
  options: Pick<SafeFetchOptions, "fetchImpl"> = {},
): Promise<Set<string> | null> {
  if (!affiliatedListUrlAllowed(url)) return null;
  try {
    const res = await safeFetch(
      url,
      { signal: AbortSignal.timeout(AFFILIATED_LIST_TIMEOUT_MS) },
      { httpsOnly: true, maxRedirects: AFFILIATED_MAX_REDIRECTS, ...options },
    );
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > AFFILIATED_LIST_MAX_BYTES) return null;
    const json = JSON.parse(buf.toString("utf8")) as unknown;
    return parseAffiliatedListPayload(json);
  } catch {
    return null;
  }
}

export async function buildAffiliatedListsState(
  options: {
    chain?: string;
    env?: NodeJS.ProcessEnv;
    fetchImpl?: SafeFetchOptions["fetchImpl"];
  } = {},
): Promise<AffiliatedListsState> {
  const env = options.env ?? process.env;
  const chain = options.chain ?? "eip155:8453";
  const receivers = staticReceiverAddresses(env);
  const payerKeys = payerKeysForAddresses(chain, receivers);

  const url = env.PROTECT_AFFILIATED_LIST_URL?.trim();
  if (!url) return { ok: true, receivers, payerKeys };

  const fetched = await fetchAffiliatedAddresses(url, { fetchImpl: options.fetchImpl });
  if (!fetched) return { ok: false };

  for (const a of fetched) {
    receivers.add(a);
    const k = payerKeyFromAddress(chain, a);
    if (k) payerKeys.add(k);
  }
  return { ok: true, receivers, payerKeys };
}