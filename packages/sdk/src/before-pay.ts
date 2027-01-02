/**
 * A `beforePay` hook for payers that call one before they sign (for example `@priors/x402`'s `createPayer`).
 * It looks up the URL the caller asked for (`resource`) on vet402 and throws when vet402's answer is BLOCK.
 * It never reads the merchant's words (`payTo`, `requirement`, `extensions`): the answer comes from purchases
 * vet402 made itself. It never signs or pays.
 *
 * - The hook is not given the HTTP method, so it comes from `options.method` (default GET).
 * - The hook reads the listing on `options.network`. Without it vet402 reads the Base listing first.
 * - `signal` stops both vet402 reads. When it fires, the hook throws the signal's reason.
 * - The thrown message is at most 200 characters, names vet402 and a vet402 reason code, and never quotes merchant text.
 * - A URL vet402 does not list, a local or non-HTTP URL, and vet402's own API pass through.
 * - When vet402 cannot be read (timeout, 429, 5xx), `onLookupError` decides: "allow" (default) lets the payment
 *   through, "refuse" throws. "refuse" also throws `url_not_looked_up` when `resource` is missing or is no URL.
 *   A `network` vet402 does not know always throws `invalid_network`.
 */
import { checkVet402Resource } from "./vet402-resource-check.js";

export const BEFORE_PAY_MESSAGE_MAX = 200;

export type Vet402BeforePayInput = {
  resource: string;
  signal?: AbortSignal | null;
};

export type Vet402BeforePayOptions = {
  /** HTTP method of the paid call (the hook does not get it). Default "GET". */
  method?: string;
  /** The network the payment is made on, as CAIP-2 or a name such as "base" or "solana". Pass it when you know it. */
  network?: string;
  /** "allow" (default): a vet402 read that fails lets the payment through. "refuse": it throws. */
  onLookupError?: "allow" | "refuse";
  /** Also refuse WARN. Default false (only BLOCK refuses). */
  refuseWarn?: boolean;
  apiBase?: string;
  fetch?: typeof fetch;
};

export class Vet402BeforePayRefused extends Error {
  readonly recommendation: "BLOCK" | "WARN" | null;
  readonly reasonCode: string;
  constructor(message: string, recommendation: "BLOCK" | "WARN" | null, reasonCode: string) {
    super(message);
    this.name = "Vet402BeforePayRefused";
    this.recommendation = recommendation;
    this.reasonCode = reasonCode;
  }
}

const SAFE_CODE_RE = /^[a-z0-9_]{1,64}$/;

function safeCode(code: string | undefined, fallback: string): string {
  return code && SAFE_CODE_RE.test(code) ? code : fallback;
}

/** Exported for tests. */
export function beforePayMessage(kind: "BLOCK" | "WARN" | "unavailable", reasonCode: string): string {
  const head =
    kind === "unavailable"
      ? `vet402 could not be read, so the payment was refused (${reasonCode}).`
      : `vet402 says ${kind} for this URL (${reasonCode}).`;
  const msg = `${head} See https://vet402.com/x402/check-a-seller`;
  return msg.length <= BEFORE_PAY_MESSAGE_MAX ? msg : msg.slice(0, BEFORE_PAY_MESSAGE_MAX);
}

function throwIfAborted(signal: AbortSignal | null | undefined): void {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
  }
}

export function vet402BeforePay(options: Vet402BeforePayOptions = {}): (input: Vet402BeforePayInput) => Promise<void> {
  const method = (options.method ?? "GET").toUpperCase();
  const onLookupError = options.onLookupError ?? "allow";
  return async ({ resource, signal }) => {
    throwIfAborted(signal);
    const url = String(resource ?? "");
    if (onLookupError === "refuse" && !URL.canParse(url)) {
      throw new Vet402BeforePayRefused(beforePayMessage("unavailable", "url_not_looked_up"), null, "url_not_looked_up");
    }
    const r = await checkVet402Resource(url, {
      method,
      ...(options.network === undefined ? {} : { network: options.network }),
      apiBase: options.apiBase,
      fetch: options.fetch,
      recordSpan: false,
      signal: signal ?? undefined,
    });
    throwIfAborted(signal);
    // The caller named a network that does not exist, so no listing was read. That is not a vet402 outage.
    if (options.network !== undefined && r.reasonCode === "invalid_network") {
      throw new Vet402BeforePayRefused(beforePayMessage("unavailable", "invalid_network"), null, "invalid_network");
    }
    if (r.verdict === "skip" || r.verdict === "unlisted") return;
    if (r.recommendation === "BLOCK" || (options.refuseWarn === true && r.recommendation === "WARN")) {
      const code = safeCode(r.reasonCode, r.recommendation.toLowerCase());
      throw new Vet402BeforePayRefused(beforePayMessage(r.recommendation, code), r.recommendation, code);
    }
    if (r.recommendation === "ALLOW" || r.recommendation === "WARN") return;
    // No readable answer (unavailable, or a body without a recommendation).
    if (onLookupError === "refuse") {
      const code = safeCode(r.reasonCode, "evidence_unavailable");
      throw new Vet402BeforePayRefused(beforePayMessage("unavailable", code), null, code);
    }
  };
}
