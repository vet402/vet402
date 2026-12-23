// ============================================================
// Circle Gateway API reader (2026-12-22, stage 1, read only).
//
// Four calls are allowed and nothing else: GET /v1/info, POST /v1/balances,
// POST /v1/estimate, GET /v1/x402/supported. They need no API key or account.
// /v1/transfer (the call that makes an attestation and moves money) cannot be reached
// from here: gatewayRead throws GatewayPathNotAllowedError before any fetch.
//
// When Circle cannot be read (HTTP error, timeout, bad JSON) the caller gets a
// GatewayReadError and reports the value as unknown, never as 0.
// ============================================================
import { timeoutSignal } from "@/lib/util/timeout-signal";
import { parseGatewayUsdc } from "@/lib/observatory/arc-gateway";
import {
  bytes32Address,
  GATEWAY_CHAINS,
  GATEWAY_MINTER_MAINNET,
  GATEWAY_WALLET_MAINNET,
  gatewayChainByDomain,
  type GatewayChain,
} from "./chains";

export const GATEWAY_API_ORIGIN = "https://gateway-api.circle.com";
export const GATEWAY_READ_TIMEOUT_MS = 4_000;
/** Largest response body read (bytes). /v1/x402/supported was 4.9 KB on 2026-12-22. */
export const GATEWAY_MAX_BODY_BYTES = 256 * 1024;

export const GATEWAY_ALLOWED_READS = [
  { method: "GET", path: "/v1/info" },
  { method: "POST", path: "/v1/balances" },
  { method: "POST", path: "/v1/estimate" },
  { method: "GET", path: "/v1/x402/supported" },
] as const;

export type GatewayReadMethod = "GET" | "POST";

export class GatewayPathNotAllowedError extends Error {
  constructor(method: string, path: string) {
    super(`gateway_path_not_allowed: ${method} ${path}`);
    this.name = "GatewayPathNotAllowedError";
  }
}

export type GatewayReadFailure = "timeout" | "network" | `http_${number}` | "invalid_json" | "too_large" | "invalid_shape";

export class GatewayReadError extends Error {
  constructor(readonly reason: GatewayReadFailure) {
    super(`gateway_read_failed: ${reason}`);
    this.name = "GatewayReadError";
  }
}

export type GatewayFetch = typeof fetch;

export type GatewayReadOpts = {
  fetch?: GatewayFetch;
  timeoutMs?: number;
};

function allowed(method: string, path: string): boolean {
  return GATEWAY_ALLOWED_READS.some((r) => r.method === method && r.path === path);
}

/**
 * One read from the Circle Gateway API. The path must be on the allow list exactly
 * (no query string in path). enableForwarder is the one query parameter, and only on /v1/estimate.
 */
export async function gatewayRead(
  input: { method: GatewayReadMethod; path: string; body?: unknown; enableForwarder?: boolean },
  opts: GatewayReadOpts = {},
): Promise<unknown> {
  if (!allowed(input.method, input.path)) throw new GatewayPathNotAllowedError(input.method, input.path);
  if (input.enableForwarder !== undefined && input.path !== "/v1/estimate") {
    throw new GatewayPathNotAllowedError(input.method, `${input.path}?enableForwarder`);
  }
  const url = `${GATEWAY_API_ORIGIN}${input.path}${input.enableForwarder ? "?enableForwarder=true" : ""}`;
  const doFetch = opts.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(url, {
      method: input.method,
      headers: input.method === "POST" ? { "content-type": "application/json", accept: "application/json" } : { accept: "application/json" },
      ...(input.method === "POST" ? { body: JSON.stringify(input.body ?? null) } : {}),
      redirect: "error",
      signal: timeoutSignal(opts.timeoutMs ?? GATEWAY_READ_TIMEOUT_MS),
    });
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    throw new GatewayReadError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "network");
  }
  if (!res.ok) throw new GatewayReadError(`http_${res.status}`);
  const text = await readBodyCapped(res, GATEWAY_MAX_BODY_BYTES);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new GatewayReadError("invalid_json");
  }
}

/** Reads the body as UTF-8, counting bytes as they arrive. Stops and cancels the stream past `max` bytes. */
async function readBodyCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => undefined);
        throw new GatewayReadError("too_large");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof GatewayReadError) throw error;
    // The fetch's AbortSignal.timeout also ends a body that is still arriving.
    const name = (error as { name?: string } | null)?.name;
    throw new GatewayReadError(name === "TimeoutError" || name === "AbortError" ? "timeout" : "network");
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

export type GatewayChainBalance = {
  chain: GatewayChain;
  /** Available balance in USDC base units. null when the response had no usable value for this chain. */
  available: bigint | null;
  /** Circle's pendingBatch for this chain, when present. */
  pendingBatch: bigint | null;
};

/** USDC balance of one EVM depositor on each chain in GATEWAY_CHAINS. Throws GatewayReadError when Circle cannot be read. */
export async function readGatewayBalances(depositor: string, opts: GatewayReadOpts = {}): Promise<GatewayChainBalance[]> {
  const body = asRecord(
    await gatewayRead(
      {
        method: "POST",
        path: "/v1/balances",
        body: { token: "USDC", sources: GATEWAY_CHAINS.map((c) => ({ depositor, domain: c.domain })) },
      },
      opts,
    ),
  );
  if (!body || body.token !== "USDC" || !Array.isArray(body.balances)) throw new GatewayReadError("invalid_shape");
  const want = depositor.toLowerCase();
  const byDomain = new Map<number, { available: bigint | null; pendingBatch: bigint | null }>();
  for (const raw of body.balances) {
    const row = asRecord(raw);
    if (!row || typeof row.domain !== "number") continue;
    if (typeof row.depositor !== "string" || row.depositor.toLowerCase() !== want) continue;
    if (byDomain.has(row.domain)) {
      // Two rows for one domain: do not pick one.
      byDomain.set(row.domain, { available: null, pendingBatch: null });
      continue;
    }
    byDomain.set(row.domain, {
      available: parseGatewayUsdc(row.balance),
      pendingBatch: row.pendingBatch === undefined ? null : parseGatewayUsdc(row.pendingBatch),
    });
  }
  return GATEWAY_CHAINS.map((chain) => {
    const got = byDomain.get(chain.domain);
    return { chain, available: got?.available ?? null, pendingBatch: got?.pendingBatch ?? null };
  });
}

export type GatewayFeeQuote = {
  source: GatewayChain;
  destination: GatewayChain;
  /** Burn fee + transfer fee + forwarding fee, USDC base units. */
  fee: bigint;
};

/**
 * Circle's fee estimate for moving `value` from each source chain to `destination`, with Circle
 * submitting the mint (enableForwarder). Recipient, depositor and signer are the same address.
 * Nothing is signed. Returns one quote per source that Circle priced. Throws GatewayReadError when
 * Circle cannot be read.
 */
export async function estimateGatewayFees(
  input: { address: string; sources: readonly GatewayChain[]; destination: GatewayChain; value: bigint },
  opts: GatewayReadOpts = {},
): Promise<GatewayFeeQuote[]> {
  if (input.sources.length === 0) return [];
  const who = bytes32Address(input.address);
  const intents = input.sources.map((source, i) => ({
    spec: {
      version: 1,
      sourceDomain: source.domain,
      destinationDomain: input.destination.domain,
      sourceContract: bytes32Address(GATEWAY_WALLET_MAINNET),
      destinationContract: bytes32Address(GATEWAY_MINTER_MAINNET),
      sourceToken: bytes32Address(source.usdc),
      destinationToken: bytes32Address(input.destination.usdc),
      sourceDepositor: who,
      destinationRecipient: who,
      sourceSigner: who,
      destinationCaller: `0x${"0".repeat(64)}`,
      value: input.value.toString(),
      salt: `0x${(i + 1).toString(16).padStart(64, "0")}`,
      hookData: "0x",
    },
  }));
  const body = asRecord(
    await gatewayRead({ method: "POST", path: "/v1/estimate", body: intents, enableForwarder: true }, opts),
  );
  const fees = asRecord(body?.fees);
  if (!fees || !Array.isArray(fees.perIntent)) throw new GatewayReadError("invalid_shape");
  // One forwarding fee per request (one mint on the destination chain). Each source pays it if sent alone.
  const forwarding = parseGatewayUsdc(fees.forwardingFee);
  if (forwarding === null) throw new GatewayReadError("invalid_shape");
  const out: GatewayFeeQuote[] = [];
  const seen = new Set<number>();
  for (const raw of fees.perIntent) {
    const row = asRecord(raw);
    if (!row || typeof row.domain !== "number" || seen.has(row.domain)) continue;
    const source = input.sources.find((s) => s.domain === row.domain);
    if (!source || gatewayChainByDomain(row.domain) === null) continue;
    const base = parseGatewayUsdc(row.baseFee);
    const transfer = row.transferFee === undefined ? 0n : parseGatewayUsdc(row.transferFee);
    if (base === null || transfer === null) continue;
    seen.add(row.domain);
    out.push({ source, destination: input.destination, fee: base + transfer + forwarding });
  }
  return out;
}
