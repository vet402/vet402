/** Longest wait for the headers of a paid answer. The payment can stay valid longer than this. */
export const MAX_PAID_SELLER_WAIT_MS = 120_000;

const PAYMENT_HEADER_NAMES = ["payment-signature", "x-payment"] as const;

/** vet402 API ルートの origin（boundedFetch の照合に使う）。 */
export function originOfVet402ApiRoot(apiRoot: string): string {
  try {
    return new URL(apiRoot.includes("://") ? apiRoot : `https://${apiRoot}`).origin;
  } catch {
    return apiRoot;
  }
}

function isVet402Url(apiRoot: string, apiOrigin: string, target: string): boolean {
  if (target.startsWith(apiRoot)) return true;
  try {
    return new URL(target).origin === apiOrigin;
  } catch {
    return false;
  }
}

/** vet402 API reads use AbortSignal.timeout; other unpaid fetches get the same cap in {@link createMcpBoundedFetch}. */
export function vet402BoundedFetch(apiRoot: string, timeoutMs: number, baseFetch: typeof fetch = fetch): typeof fetch {
  const apiOrigin = originOfVet402ApiRoot(apiRoot);
  return (url, init) => {
    const target = String(url);
    const isVet402 = isVet402Url(apiRoot, apiOrigin, target);
    if (!isVet402) {
      return baseFetch(url, init);
    }
    return baseFetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeoutMs) });
  };
}

function hasPaidPaymentHeader(headers: Headers): boolean {
  return PAYMENT_HEADER_NAMES.some((name) => headers.has(name));
}

function fromBase64(raw: string): string {
  return Buffer.from(raw, "base64").toString("utf8");
}

/** validBefore (unix seconds) from a signed PAYMENT-SIGNATURE / X-PAYMENT header, if readable. */
export function validBeforeSecFromPaymentHeaders(headers: Headers): number | null {
  for (const name of PAYMENT_HEADER_NAMES) {
    const raw = headers.get(name);
    if (!raw) continue;
    try {
      const body = JSON.parse(fromBase64(raw)) as Record<string, unknown>;
      const payload = body.payload as Record<string, unknown> | undefined;
      const auth = payload?.authorization as Record<string, unknown> | undefined;
      const vb = auth?.validBefore;
      if (typeof vb === "string" || typeof vb === "number") {
        const n = Number(vb);
        if (Number.isFinite(n) && n > 0) return Math.floor(n);
      }
    } catch {
      // not a payment header we can read
    }
  }
  return null;
}

/** Wall-clock wait until validBefore, capped at {@link MAX_PAID_SELLER_WAIT_MS}. */
export function paidSellerWaitMs(validBeforeSec: number | null, nowMs: number): number {
  if (validBeforeSec === null) return MAX_PAID_SELLER_WAIT_MS;
  const remaining = validBeforeSec * 1000 - nowMs;
  if (remaining <= 0) return 1;
  return Math.min(MAX_PAID_SELLER_WAIT_MS, Math.floor(remaining));
}

function operationTimedOut(): DOMException {
  return new DOMException("The operation timed out", "TimeoutError");
}

/**
 * Schedules abort so a hung seller fetch cannot leave the MCP tool call open (Node keeps the loop alive).
 * `stop` ends the clock once the headers are here, so a body that was paid for is not cut.
 */
function timeoutSignal(ms: number): { signal: AbortSignal; stop: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    if (!controller.signal.aborted) controller.abort(operationTimedOut());
  }, ms);
  timer.unref?.();
  controller.signal.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
    },
    { once: true },
  );
  return { signal: controller.signal, stop: () => clearTimeout(timer) };
}

function combineAbortSignals(signals: AbortSignal[]): AbortSignal | undefined {
  const live = signals.filter((s): s is AbortSignal => s !== undefined);
  if (live.length === 0) return undefined;
  if (live.length === 1) return live[0];
  const any = (AbortSignal as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
  if (typeof any === "function") return any(live);
  const controller = new AbortController();
  const onAbort = (): void => {
    for (const s of live) s.removeEventListener("abort", onAbort);
    const aborted = live.find((s) => s.aborted);
    controller.abort(aborted?.reason ?? new DOMException("The operation was aborted", "AbortError"));
  };
  for (const s of live) {
    if (s.aborted) {
      onAbort();
      break;
    }
    s.addEventListener("abort", onAbort, { once: true });
  }
  return controller.signal;
}

/**
 * vet402 API reads use `vet402TimeoutMs`. Paid seller retries wait until the signed
 * authorization's validBefore (capped at 120 s) so a silent seller cannot hang the tool call. That wait is for the
 * headers. The body is read by the caller, with its own limit.
 */
export function createMcpBoundedFetch(
  apiRoot: string,
  vet402TimeoutMs: number,
  baseFetch: typeof fetch = fetch,
  nowMs: () => number = () => Date.now(),
): typeof fetch {
  const apiOrigin = originOfVet402ApiRoot(apiRoot);
  const vet402Fetch = vet402BoundedFetch(apiRoot, vet402TimeoutMs, baseFetch);
  return (url, init) => {
    const headers = new Headers(init?.headers);
    if (!hasPaidPaymentHeader(headers)) {
      const target = String(url);
      if (!isVet402Url(apiRoot, apiOrigin, target)) {
        const timed = timeoutSignal(vet402TimeoutMs);
        const caller = init?.signal ?? undefined;
        const signal = caller === undefined ? timed.signal : combineAbortSignals([caller, timed.signal]);
        return baseFetch(url, { ...(init ?? {}), ...(signal === undefined ? {} : { signal }) }).finally(timed.stop);
      }
      return vet402Fetch(url, init);
    }
    const waitMs = paidSellerWaitMs(validBeforeSecFromPaymentHeaders(headers), nowMs());
    const timed = timeoutSignal(waitMs);
    const caller = init?.signal ?? undefined;
    const signal = caller === undefined ? timed.signal : combineAbortSignals([caller, timed.signal]);
    return vet402Fetch(url, { ...init, ...(signal === undefined ? {} : { signal }) }).finally(timed.stop);
  };
}