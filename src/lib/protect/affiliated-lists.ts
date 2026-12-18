import { createHash } from "node:crypto";
import { isPublicHostUrl, safeFetch, type SafeFetchOptions } from "@/lib/net/safe-fetch";
import { operatorPayToDenylist } from "@/lib/observatory/operator";
import { vet402OwnPayerAddressesBase } from "@/lib/kpi/own-payers";
import { payerKeyFromAddress } from "@/lib/protect/payer-hash";

const AFFILIATED_LIST_MAX_BYTES = 256 * 1024;
const AFFILIATED_LIST_PER_FETCH_TIMEOUT_MS = 2000;
const AFFILIATED_LIST_TOTAL_TIMEOUT_MS = 4000;
const AFFILIATED_MAX_REDIRECTS = 2;

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const HEX32_RE = /^0x[0-9a-fA-F]{64}$/;

export const DEFAULT_PROTECT_AFFILIATED_LIST_URL =
  "https://vet402.com/.well-known/vet402-affiliated.json";

export type AffiliatedListSets = {
  addresses: Set<string>;
  paymentInfoHashes: Set<string>;
};

export type AffiliatedListsState =
  | {
      ok: true;
      receivers: ReadonlySet<string>;
      payerKeys: ReadonlySet<string>;
      paymentInfoHashes: ReadonlySet<string>;
    }
  | { ok: false };

export function affiliatedListSha256Url(jsonUrl: string): string {
  return `${jsonUrl}.sha256`;
}

function stripUtf8BomFromLineStart(s: string): string {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

export function parseAffiliatedSha256Sidecar(text: string): string | null {
  const line = text.split(/\r?\n/).find((l) => l.trim().length > 0);
  if (!line) return null;
  const m = stripUtf8BomFromLineStart(line.trim()).match(/^([0-9a-fA-F]{64})(?:\s.*)?$/);
  if (!m) return null;
  return m[1].toLowerCase();
}

export function parseAffiliatedListJson(json: unknown): AffiliatedListSets | null {
  if (typeof json !== "object" || json === null || Array.isArray(json)) return null;
  const o = json as Record<string, unknown>;
  const keys = Object.keys(o).sort();
  if (keys.length !== 2 || keys[0] !== "addresses" || keys[1] !== "paymentInfoHashes") {
    return null;
  }
  const list = (k: "addresses" | "paymentInfoHashes", re: RegExp): Set<string> | null => {
    const v = o[k];
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && re.test(x))) return null;
    return new Set((v as string[]).map((x) => x.toLowerCase()));
  };
  const addresses = list("addresses", ADDR_RE);
  const paymentInfoHashes = list("paymentInfoHashes", HEX32_RE);
  if (!addresses || !paymentInfoHashes) return null;
  return { addresses, paymentInfoHashes };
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
  paymentInfoHash: string,
  state: Extract<AffiliatedListsState, { ok: true }>,
): boolean {
  const recv = receiver.trim().toLowerCase();
  if (state.receivers.has(recv)) return true;
  if (payerKey && state.payerKeys.has(payerKey)) return true;
  const h = paymentInfoHash.trim().toLowerCase();
  if (state.paymentInfoHashes.has(h)) return true;
  return false;
}

export function isStaticallyAffiliatedForProtect(
  receiver: string,
  payerKey: string | null,
  chain: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const receivers = staticReceiverAddresses(env);
  const recv = receiver.trim().toLowerCase();
  if (receivers.has(recv)) return true;
  if (payerKey) {
    const keys = payerKeysForAddresses(chain, receivers);
    if (keys.has(payerKey)) return true;
  }
  return false;
}

/** Verified empty remote list; static operator or own-payer entries still apply. */
export function verifiedEmptyAffiliatedListsState(
  options: { chain?: string; env?: NodeJS.ProcessEnv } = {},
): Extract<AffiliatedListsState, { ok: true }> {
  const env = options.env ?? process.env;
  const chain = options.chain ?? "eip155:8453";
  const receivers = staticReceiverAddresses(env);
  const payerKeys = payerKeysForAddresses(chain, receivers);
  return { ok: true, receivers, payerKeys, paymentInfoHashes: new Set() };
}

function abortSignalForAffiliatedFetch(deadlineMs: number): AbortSignal {
  const remaining = deadlineMs - Date.now();
  const budget = Math.min(AFFILIATED_LIST_PER_FETCH_TIMEOUT_MS, Math.max(0, remaining));
  return AbortSignal.timeout(budget);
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

async function fetchVerifiedAffiliatedList(
  jsonUrl: string,
  options: Pick<SafeFetchOptions, "fetchImpl"> = {},
): Promise<AffiliatedListSets | null> {
  if (!affiliatedListUrlAllowed(jsonUrl)) return null;
  const shaUrl = affiliatedListSha256Url(jsonUrl);
  try {
    const deadlineMs = Date.now() + AFFILIATED_LIST_TOTAL_TIMEOUT_MS;
    const safeOpts = { httpsOnly: true, maxRedirects: AFFILIATED_MAX_REDIRECTS, ...options };

    const jsonRes = await safeFetch(
      jsonUrl,
      { signal: abortSignalForAffiliatedFetch(deadlineMs) },
      safeOpts,
    );
    if (!jsonRes.ok) return null;
    const jsonBuf = Buffer.from(await jsonRes.arrayBuffer());
    if (jsonBuf.byteLength > AFFILIATED_LIST_MAX_BYTES) return null;

    const shaRes = await safeFetch(
      shaUrl,
      { signal: abortSignalForAffiliatedFetch(deadlineMs) },
      safeOpts,
    );
    if (!shaRes.ok) return null;
    const shaBuf = Buffer.from(await shaRes.arrayBuffer());
    if (shaBuf.byteLength > 4096) return null;
    const expected = parseAffiliatedSha256Sidecar(shaBuf.toString("utf8"));
    if (!expected) return null;
    const actual = createHash("sha256").update(jsonBuf).digest("hex");
    if (actual !== expected) return null;

    const json = JSON.parse(jsonBuf.toString("utf8")) as unknown;
    return parseAffiliatedListJson(json);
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
  const paymentInfoHashes = new Set<string>();

  const url = (env.PROTECT_AFFILIATED_LIST_URL?.trim() || DEFAULT_PROTECT_AFFILIATED_LIST_URL).trim();
  const fetched = await fetchVerifiedAffiliatedList(url, { fetchImpl: options.fetchImpl });
  if (!fetched) return { ok: false };

  for (const a of fetched.addresses) {
    receivers.add(a);
    const k = payerKeyFromAddress(chain, a);
    if (k) payerKeys.add(k);
  }
  for (const h of fetched.paymentInfoHashes) paymentInfoHashes.add(h);

  return { ok: true, receivers, payerKeys, paymentInfoHashes };
}