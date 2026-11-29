import type { FetchFn } from "./presign.ts";
import { DEFAULT_ORIGIN } from "./presign.ts";
import type { PresignAcceptResult } from "./presign.ts";

export type PolicyAllowRow = {
  host: string;
  pay_to: string;
  network: string;
  max_amount: string;
  asset?: string | null;
  record_url: string;
};

export type PolicyIntent = {
  spec: string;
  spec_version: string;
  as_of: string;
  window_days: number;
  method_url: string;
  license: string;
  license_url: string;
  allow_count: number;
  intent_review: {
    naturalLanguage: string;
    currency: string;
    category: string;
    hostAllowlist: string[];
  };
  allow: PolicyAllowRow[];
};

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function parsePolicyIntent(body: unknown): PolicyIntent | null {
  if (!isObj(body)) return null;
  if (body.spec !== "vet402-intent-policy") return null;
  if (!Array.isArray(body.allow)) return null;
  for (const row of body.allow) {
    if (!isObj(row) || typeof row.network !== "string") return null;
  }
  return body as unknown as PolicyIntent;
}

export async function fetchPolicyIntent(
  fetchFn: FetchFn = fetch,
  origin = DEFAULT_ORIGIN,
): Promise<PolicyIntent> {
  const base = origin.replace(/\/$/, "");
  const res = await fetchFn(`${base}/api/v1/policy/intent.json`);
  const raw: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = isObj(raw) && typeof raw.error === "string" ? raw.error : `HTTP ${res.status}`;
    throw new Error(`policy intent ${detail}`);
  }
  const parsed = parsePolicyIntent(raw);
  if (!parsed) throw new Error("policy intent: unexpected body");
  return parsed;
}

/** Same idea as solana-foundation/pay networks allowlist: only CAIP-2 ids vet402 listed on delivered purchases. */
export function policyNetworkLines(accepts: readonly PresignAcceptResult[], intent: PolicyIntent): string[] {
  const networks = new Set(intent.allow.map((row) => row.network));
  const lines: string[] = [];
  for (const accept of accepts) {
    if (!accept.network) continue;
    if (networks.has(accept.network)) continue;
    lines.push(
      `vet402 intent.json (as_of ${intent.as_of}) has no allow row on network ${accept.network} for accept ${accept.index}.`,
    );
  }
  return lines;
}