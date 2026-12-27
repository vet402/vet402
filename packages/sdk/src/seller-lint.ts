import { readPaidAnswer } from "./paid-answer.js";
import { SOLANA_DEVNET_NETWORK } from "./spend-ledger.js";
import { SOLANA_MAINNET_NETWORK } from "./terms-match.js";

/**
 * Seller-side L0 lint: one unpaid request to the seller URL. No payment, no call to vet402, no ledger write.
 * Mirrors observatory L0 probe rules closely enough for pre-deploy CI (packages/sdk seller CI).
 */
export const SELLER_LINT_BODY_CAP_BYTES = 64 * 1024;
export const SELLER_LINT_TIMEOUT_MS = 10_000;
// Sent to the seller, never to vet402. Not "vet402-sdk/<version>": the SDK keeps that name off seller
// requests (user-agent.ts), and "vet402 seller-lint" is not a vet402-<name> client name either.
const UA = "vet402 seller-lint/1.0 (+https://github.com/vet402/vet402/blob/main/docs/seller-ci.md)";

export type SellerLintDeclaration = {
  method?: string;
  payTo?: string;
  network?: string;
  priceAmount?: string;
  priceAsset?: string;
};

export type SellerLintOptions = {
  url: string;
  declare?: SellerLintDeclaration;
  fetch?: typeof fetch;
  timeoutMs?: number;
  now?: () => Date;
};

export type SellerLintDialect = "v1" | "v2" | "both" | "unpayable" | null;

export type SellerLintResult = {
  url: string;
  method: string;
  verdict: "pass" | "fail" | "unverified";
  reasonCodes: string[];
  httpStatus: number | null;
  failReason: string | null;
  dialect: SellerLintDialect;
  observedAt: string;
};

const TEMPLATE_SEGMENT =
  /^(?::[A-Za-z_][\w-]*[*+]?|\{[^/]*\}|%7B[^/]*%7D|<[^/]*>|%3C[^/]*%3E|\[[^/]*\]|\*)$/i;

const REQUEST_SHAPE_HTTP = new Set([400, 422]);

const V1_TO_CAIP: Record<string, string> = {
  base: "eip155:8453",
  "base-sepolia": "eip155:84532",
  solana: SOLANA_MAINNET_NETWORK,
  "solana-devnet": SOLANA_DEVNET_NETWORK,
};

type LintAccept = {
  scheme: string;
  network: string;
  amount: string;
  asset: string;
  payTo: string;
};

function isPathTemplate(url: string): boolean {
  try {
    return new URL(url).pathname
      .split("/")
      .some((segment) => segment !== "" && TEMPLATE_SEGMENT.test(segment));
  } catch {
    return false;
  }
}

function assertLintUrl(url: string): URL {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`invalid_url: not a URL: ${url}`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    throw new Error("invalid_url: the URL must use http or https");
  }
  if (u.protocol === "http:") {
    const h = u.hostname.toLowerCase();
    if (h !== "localhost" && h !== "127.0.0.1" && !h.endsWith(".localhost")) {
      throw new Error("invalid_url: http is only allowed for localhost");
    }
  }
  return u;
}

function toCaip2(network: string | null | undefined): string | null {
  if (network == null || network === "") return null;
  if (network.includes(":")) return network;
  return V1_TO_CAIP[network.toLowerCase()] ?? network;
}

function lower(v: string | null | undefined): string | null {
  return typeof v === "string" && v !== "" ? v.toLowerCase() : null;
}

function decodePaymentRequiredHeader(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) return trimmed;
  const cleaned = trimmed.replace(/-/g, "+").replace(/_/g, "/");
  const pad = cleaned.length % 4 === 0 ? cleaned : cleaned + "=".repeat(4 - (cleaned.length % 4));
  try {
    const text = Buffer.from(pad, "base64").toString("utf8");
    return text.trim() ? text : null;
  } catch {
    return null;
  }
}

function readAccept(raw: unknown): LintAccept | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const row = raw as Record<string, unknown>;
  const amount =
    typeof row.amount === "string" ? row.amount : typeof row.maxAmountRequired === "string" ? row.maxAmountRequired : "";
  const payTo =
    typeof row.payTo === "string" ? row.payTo : typeof row.recipient === "string" ? row.recipient : "";
  if (
    typeof row.scheme !== "string" ||
    typeof amount !== "string" ||
    amount === "" ||
    typeof payTo !== "string" ||
    payTo === "" ||
    typeof row.asset !== "string" ||
    row.asset === "" ||
    typeof row.network !== "string" ||
    row.network === ""
  ) {
    return null;
  }
  return {
    scheme: row.scheme,
    network: row.network,
    amount,
    asset: row.asset,
    payTo,
  };
}

function acceptsFromJson(text: string): LintAccept[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const acceptsRaw = (parsed as { accepts?: unknown }).accepts;
  if (!Array.isArray(acceptsRaw) || acceptsRaw.length === 0) return null;
  const out: LintAccept[] = [];
  for (const item of acceptsRaw) {
    const a = readAccept(item);
    if (!a) return null;
    out.push(a);
  }
  return out;
}

function parseEnvelope(
  headers: Headers,
  bodyText: string,
): { accepts: LintAccept[] | null; dialect: SellerLintDialect } {
  let headerAccepts: LintAccept[] | null = null;
  const h = headers.get("payment-required") ?? headers.get("PAYMENT-REQUIRED");
  if (h) {
    const decoded = decodePaymentRequiredHeader(h);
    if (decoded) headerAccepts = acceptsFromJson(decoded);
  }
  const bodyAccepts = bodyText.trim() ? acceptsFromJson(bodyText) : null;
  if (headerAccepts && bodyAccepts) return { accepts: headerAccepts, dialect: "both" };
  if (headerAccepts) return { accepts: headerAccepts, dialect: "v2" };
  if (bodyAccepts) {
    let version: 1 | 2 = 2;
    try {
      const v = (JSON.parse(bodyText) as { x402Version?: unknown }).x402Version;
      version = v === 1 ? 1 : 2;
    } catch {
      version = 2;
    }
    return { accepts: bodyAccepts, dialect: version === 1 ? "v1" : "v2" };
  }
  return { accepts: null, dialect: "unpayable" };
}

function classifyNetworkError(error: unknown): string {
  if (error instanceof DOMException && error.name === "AbortError") return "timeout";
  const cause = (error as { cause?: unknown })?.cause ?? error;
  const code = typeof cause === "object" && cause !== null ? String((cause as { code?: unknown }).code ?? "") : "";
  const msg = cause instanceof Error ? cause.message : "";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "dns";
  if (code.startsWith("CERT_") || code.startsWith("ERR_TLS") || /certificate|TLS|SSL/i.test(msg)) return "tls";
  if (code === "UND_ERR_CONNECT_TIMEOUT" || code === "ETIMEDOUT") return "timeout";
  return "network";
}

export function sellerLintReasonCodes(verdict: "pass" | "fail" | "unverified", failReason: string | null): string[] {
  if (verdict === "pass") return ["l0_pass"];
  const codes = ["l0_unverified"];
  if (verdict === "fail") codes.push("l0_unverified_single_fail");
  if (failReason) {
    const norm = failReason
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40);
    if (norm) codes.push(`l0_unverified_${norm}`);
  }
  return codes;
}

export function sellerLintExitCode(r: Pick<SellerLintResult, "verdict">): number {
  if (r.verdict === "pass") return 0;
  if (r.verdict === "fail") return 1;
  return 2;
}

type ProbeVerdict = {
  verdict: "pass" | "fail" | "unverified";
  httpStatus: number | null;
  failReason: string | null;
  dialect: SellerLintDialect;
};

async function probeSellerUrl(
  url: string,
  method: string,
  declare: SellerLintDeclaration | undefined,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<ProbeVerdict> {
  if (isPathTemplate(url)) {
    return {
      verdict: "unverified",
      httpStatus: null,
      failReason: "path_template",
      dialect: null,
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const init: RequestInit = {
    method,
    signal: controller.signal,
    headers: {
      accept: "application/json",
      "user-agent": UA,
      ...(method === "POST" ? { "content-type": "application/json" } : {}),
    },
    ...(method === "POST" ? { body: "{}" } : {}),
  };

  let response: Response;
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    clearTimeout(timer);
    // Seller CI: a URL that cannot be reached (dns, timeout, network, tls) is exit 2, not a lint fail.
    // The reason code keeps the public cause name (l0_unverified_dns and so on).
    const reason = classifyNetworkError(error);
    return {
      verdict: "unverified",
      httpStatus: null,
      failReason: reason,
      dialect: null,
    };
  }

  let bodyText = "";
  let bodyTruncated = false;
  try {
    const lintTimeoutMs = timeoutMs > 0 ? timeoutMs : SELLER_LINT_TIMEOUT_MS;
    const read = await readPaidAnswer(response, {
      maxBytes: SELLER_LINT_BODY_CAP_BYTES,
      timeoutMs: lintTimeoutMs,
    });
    bodyTruncated = read.reading === "too_large" || read.reading === "cut" || read.reading === "late";
    try {
      bodyText = await read.response.text();
    } catch {
      bodyText = "";
    }
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 429) {
    return {
      verdict: "unverified",
      httpStatus: 429,
      failReason: "rate_limited",
      dialect: null,
    };
  }

  if (
    method === "POST" &&
    REQUEST_SHAPE_HTTP.has(response.status) &&
    !response.headers.get("www-authenticate") &&
    !response.headers.get("payment-required") &&
    !response.headers.get("PAYMENT-REQUIRED")
  ) {
    return {
      verdict: "unverified",
      httpStatus: response.status,
      failReason: "request_shape",
      dialect: null,
    };
  }

  if (response.status !== 402) {
    return {
      verdict: "fail",
      httpStatus: response.status,
      failReason: "no_402",
      dialect: null,
    };
  }

  const envelope = parseEnvelope(response.headers, bodyText);
  const accepts = envelope.accepts;
  if (!accepts) {
    if (bodyTruncated && !response.headers.get("payment-required") && !response.headers.get("PAYMENT-REQUIRED")) {
      return {
        verdict: "unverified",
        httpStatus: 402,
        failReason: "body_over_cap",
        dialect: null,
      };
    }
    return {
      verdict: "fail",
      httpStatus: 402,
      failReason: "accepts_invalid",
      dialect: envelope.dialect === "unpayable" ? "unpayable" : envelope.dialect,
    };
  }

  const declaredPrice = declare?.priceAmount != null || declare?.priceAsset != null;
  const declaredMeta = declare?.payTo != null || declare?.network != null;
  const declaredNetwork = toCaip2(declare?.network ?? null);

  const priceConsistent = declaredPrice
    ? accepts.some(
        (a) =>
          (declare?.priceAmount == null || String(a.amount) === declare.priceAmount) &&
          (declare?.priceAsset == null || lower(a.asset) === lower(declare.priceAsset)),
      )
    : null;

  const metadataConsistent = declaredMeta
    ? accepts.some(
        (a) =>
          (declare?.payTo == null || lower(a.payTo) === lower(declare.payTo)) &&
          (declaredNetwork == null || toCaip2(a.network) === declaredNetwork),
      )
    : null;

  if (priceConsistent === false) {
    return {
      verdict: "fail",
      httpStatus: 402,
      failReason: "price_mismatch",
      dialect: envelope.dialect,
    };
  }
  if (metadataConsistent === false) {
    return {
      verdict: "fail",
      httpStatus: 402,
      failReason: "metadata_mismatch",
      dialect: envelope.dialect,
    };
  }

  return {
    verdict: "pass",
    httpStatus: 402,
    failReason: null,
    dialect: envelope.dialect,
  };
}

/** Unpaid L0 lint of a seller URL. Never contacts vet402.com. */
export async function sellerLint(opts: SellerLintOptions): Promise<SellerLintResult> {
  assertLintUrl(opts.url);
  const method = (opts.declare?.method ?? "GET").toUpperCase() === "POST" ? "POST" : "GET";
  const fetchImpl = opts.fetch ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? SELLER_LINT_TIMEOUT_MS;
  const observedAt = (opts.now ?? (() => new Date()))().toISOString();

  const probe = await probeSellerUrl(opts.url, method, opts.declare, fetchImpl, timeoutMs);
  return {
    url: opts.url,
    method,
    verdict: probe.verdict,
    reasonCodes: sellerLintReasonCodes(probe.verdict, probe.failReason),
    httpStatus: probe.httpStatus,
    failReason: probe.failReason,
    dialect: probe.dialect,
    observedAt,
  };
}