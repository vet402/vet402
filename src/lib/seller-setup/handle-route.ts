import { RATE_LIMITED_MESSAGE } from "@/lib/api/error-body";
import { sellerHostRateLimit, SELLER_HOST_LIMIT, type SellerHostLimit } from "@/lib/diagnose/host-limit";
import { isHttpsAbsoluteUrl } from "@/lib/mcp/schemas";
import { protectSignupApiUrlErrorMessage } from "@/lib/protect-signup/api-url-error";
import { originFromApiUrl } from "@/lib/protect-signup/origin";
import { protectSignupRead402IpLimit, type Read402IpLimit } from "@/lib/protect-signup/read402-limits";
import { gatherSellerSetup, type GatherDeps } from "@/lib/seller-setup/gather";
import { readSellerSetupHistory } from "@/lib/seller-setup/history";
import type { Next, Step } from "@/lib/seller-setup/plan";
import { sellerSetupReaders, type SellerSetupReaderCtx } from "@/lib/seller-setup/readers";

type Refused = { ok: false; status: number; error: "invalid_url" | "invalid_body" | "rate_limited" | "unavailable"; message: string; retryAfter?: number };
export type SellerSetupRouteOut = { ok: true; body: { url: string; method: string; next: Next; steps: Step[]; read_at: string } } | Refused;

export type SellerSetupRouteDeps = {
  ipLimit?: Read402IpLimit;
  hostLimit?: SellerHostLimit;
  readerCtx?: SellerSetupReaderCtx;
  readHistory?: GatherDeps["readHistory"];
};

const SKIPS = new Set<unknown>(["receipts", "invoices"]);
const refuse = (status: number, error: Refused["error"], message: string, retryAfter?: number): Refused => ({ ok: false, status, error, message, ...(retryAfter === undefined ? {} : { retryAfter }) });

/** One shop read for one URL and method. It counts against the same limits as the other unpaid read for sellers. */
export async function handleSellerSetupPost(body: unknown, clientIp: string, deps: SellerSetupRouteDeps = {}): Promise<SellerSetupRouteOut> {
  const o = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const method = o.method === undefined ? "GET" : typeof o.method === "string" ? o.method.trim().toUpperCase() : "";
  if (method !== "GET" && method !== "POST") return refuse(400, "invalid_body", "method must be GET or POST.");
  const skip = o.skip;
  if (skip !== undefined && !(Array.isArray(skip) && skip.length <= SKIPS.size && skip.every((s) => SKIPS.has(s)))) {
    return refuse(400, "invalid_body", "skip must be a list of receipts and invoices.");
  }
  const url = typeof o.url === "string" ? o.url.trim() : "";
  if (!URL.canParse(url)) return refuse(400, "invalid_url", "url must be https.");
  if (new URL(url).username || new URL(url).password) return refuse(400, "invalid_url", "url must not include a username or password.");
  if (!isHttpsAbsoluteUrl(url) || !originFromApiUrl(url)) return refuse(400, "invalid_url", protectSignupApiUrlErrorMessage(url));

  const gates = [
    [() => (deps.ipLimit ?? protectSignupRead402IpLimit)(clientIp), RATE_LIMITED_MESSAGE, "vet402 could not count the requests from your network, so it did not read the URL."],
    [() => (deps.hostLimit ?? sellerHostRateLimit)(new URL(url).hostname), `vet402 reads one seller host up to ${SELLER_HOST_LIMIT} times a minute, counted across callers.`, "vet402 could not count its reads of this seller host, so it did not read it."],
  ] as const;
  for (const [count, message, uncounted] of gates) {
    const gate = await count();
    if (gate.allowed) continue;
    const wait = gate.retryAfter ?? 60;
    return gate.unavailable
      ? refuse(503, "unavailable", uncounted, wait)
      : refuse(429, "rate_limited", message, wait);
  }

  const gathered = await gatherSellerSetup(
    { url, method, ...(skip === undefined ? {} : { skip: skip as ("receipts" | "invoices")[] }) },
    { ...sellerSetupReaders(deps.readerCtx), readHistory: deps.readHistory ?? readSellerSetupHistory },
  );
  if (!gathered.ok && gathered.problems.includes("url")) return refuse(400, "invalid_url", "url must be a public https address.");
  if (!gathered.ok || !gathered.plan.ok) return refuse(503, "unavailable", "vet402 could not read this setup. Send the same request again in 30 seconds.", 30);
  return { ok: true, body: { url, method, next: gathered.plan.next, steps: gathered.plan.steps, read_at: new Date(gathered.input.now_ms).toISOString() } };
}
