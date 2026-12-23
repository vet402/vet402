// ============================================================
// 有料の RWA の 2 本（USDG・Base の USDC）に共通の、答えの作り方と断り方（2026-12-23・監査 高2）。
// 入口: rwaFactsAnswer、rwaResponders、LOOKALIKE_END_BY_MS、RWA_SETTLE_START_BY_MS、RWA_CHAIN_READ_START_BY_MS。
// 呼び手: src/app/api/v1/rwa/paid/facts/[address]/route.ts、src/app/api/v1/rwa/paid/base/facts/[address]/route.ts。
// ============================================================
import { NextRequest, NextResponse } from "next/server";
import { getAddress } from "viem";
import { nextStepFor } from "@/lib/x402/next-step";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { factsHashHeader } from "../../packages/rwa/anchor";
import { tooLargeAnswer } from "../../packages/rwa/answers";
import { ReconstructionTimeout, TooBusy, cachedFacts } from "../../packages/rwa/cache";
import { NoStockTokenActivity, WalletTooLarge, type RwaFacts } from "../../packages/rwa/facts";
import { b64json } from "../../packages/rwa/x402";
import type { BaseCoreResponders } from "./paid-check/base-core";

/**
 * Latest moment (from the start of the request) at which settle may begin.
 * Settle is given 15 s, so this keeps the whole call inside maxDuration 60
 * with room for a cold start: a function cut off mid-settle could charge the
 * payer and return nothing. Past it, answer 503 uncharged; the record is
 * cached for 5 minutes, so the retry is fast.
 */
export const RWA_SETTLE_START_BY_MS = 38_000;
/** Latest moment at which a chain read (15 s) may begin after a settle that answered "failed". */
export const RWA_CHAIN_READ_START_BY_MS = 42_000;
/**
 * Latest moment (from the start of the request) at which the look-alike search
 * may still run. It is the last step of a fresh record, and its own limit is
 * counted from when the record started, later than this request. Ending it here
 * leaves 8 s before RWA_SETTLE_START_BY_MS, so a slow search does not turn a paid
 * first call into too_slow_retry. A search cut short says so in lookalikes_scope.
 */
export const LOOKALIKE_END_BY_MS = 30_000;

/** The record as a Response. Anything but 200 is never charged; the payment core adds `charged`. */
export async function rwaFactsAnswer(address: string, started: number, gateHeaders: Record<string, string>): Promise<Response> {
  try {
    const facts = await cachedFacts(address, { lookalikeEndBy: started + LOOKALIKE_END_BY_MS });
    // The v2 anchor hash of the body (SPEC patch 023), computed before any money
    // moves. factsHashHeader never throws; the body is unchanged.
    return NextResponse.json(render(facts), { headers: { ...gateHeaders, ...factsHashHeader(facts) } });
  } catch (err) {
    if (err instanceof TooBusy || err instanceof ReconstructionTimeout) {
      return NextResponse.json(
        { error: err instanceof TooBusy ? "too_busy" : "feed_unavailable" },
        { status: 503, headers: { ...gateHeaders, "Retry-After": String(err.retryAfterSec) } },
      );
    }
    if (err instanceof NoStockTokenActivity) {
      return NextResponse.json({ error: "no_stock_token_activity" }, { status: 404, headers: gateHeaders });
    }
    if (err instanceof WalletTooLarge) {
      return NextResponse.json(tooLargeAnswer(err), { status: 422, headers: gateHeaders });
    }
    logServerErrorSafe("rwa_paid_facts", err);
    return NextResponse.json({ error: "feed_unavailable" }, { status: 503, headers: gateHeaders });
  }
}

/** Addresses are stored lower-cased and shown EIP-55 (SPEC §7). */
function render(facts: RwaFacts): RwaFacts {
  return { ...facts, address: getAddress(facts.address) };
}

/** How this lane words the payment core's answers. `terms` builds the 402 body for a reason. */
export function rwaResponders(
  terms: (error?: string) => Record<string, unknown>,
  gateHeaders: Record<string, string>,
  exposed: string,
): BaseCoreResponders {
  const expose = (extra: Record<string, string>) => ({
    ...gateHeaders,
    "Access-Control-Expose-Headers": exposed,
    "Cache-Control": "no-store",
    ...extra,
  });
  return {
    async payment402(_request: NextRequest, error, failed) {
      const body = terms(error);
      const detail = nextStepFor(error);
      return NextResponse.json(detail ? { ...body, charged: false, detail } : body, {
        status: 402,
        headers: {
          ...gateHeaders,
          "Access-Control-Expose-Headers": exposed,
          "PAYMENT-REQUIRED": b64json(body),
          ...(failed ? { "PAYMENT-RESPONSE": b64json(failed) } : {}),
        },
      });
    },
    tooSlow: () => NextResponse.json({ error: "too_slow_retry", charged: false }, { status: 503, headers: { ...gateHeaders, "Retry-After": "5" } }),
    async attachChargedFalse(res) {
      const headers = new Headers(res.headers);
      headers.delete("content-length");
      return NextResponse.json({ ...((await res.json()) as object), charged: false }, { status: res.status, headers });
    },
    answerHeaders(answer, extra) {
      const headers = new Headers(answer.headers);
      headers.delete("content-length");
      for (const [k, v] of Object.entries(expose(extra))) headers.set(k, v);
      return headers;
    },
    exposeHeaders: expose,
    isNoRecordAnswer: () => false,
  };
}
