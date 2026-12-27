// ============================================================
// MCP gateway_pay_plan (Circle Gateway stage 1, 2026-12-22). Read only, no key, no signing.
//
// Takes one EVM address. Returns its Circle Gateway USDC balance per chain, the routes that
// balance can pay by, Circle's fee estimate, and catalog sellers payable on those routes.
// Listed only when GATEWAY_PAY_PLAN_ENABLED is exactly "true" (default off).
// The body lives here so tools.ts carries one registration line.
// ============================================================
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getDb } from "@/lib/db/client";
import { listRequired } from "./required-args";
import { logServerErrorSafe } from "@/lib/util/log-safe";
import { GatewayReadError, estimateGatewayFees, readGatewayBalances, type GatewayFetch } from "@/lib/gateway/api";
import { NOT_GATEWAY_CHAINS, isEvmAddress } from "@/lib/gateway/chains";
import {
  buildGatewayPlanCore,
  feeRequestsFor,
  feeSourcesFor,
  type BalancesRead,
  type FeeRead,
  type GatewaySellerRow,
} from "@/lib/gateway/plan";
import { readGatewaySellers } from "@/lib/gateway/sellers";
import { ERROR_TEXT, INPUT_TEXT, OUTPUT_TEXT, TOOL_TEXT, recordUrlOf } from "./text";

export const GATEWAY_PAY_PLAN_TOOL = "gateway_pay_plan" as const;

/** Destination chains priced per call at most (one /v1/estimate each). */
export const GATEWAY_PLAN_MAX_FEE_DESTINATIONS = 3;

export function gatewayPayPlanEnabled(): boolean {
  return process.env.GATEWAY_PAY_PLAN_ENABLED?.trim() === "true";
}

/** Same-address results are reused this long (one call reads Circle up to 4 times). */
export const GATEWAY_PLAN_CACHE_TTL_MS = 30_000;
/** Addresses held at most. The oldest entry is dropped first. */
export const GATEWAY_PLAN_CACHE_MAX = 500;

/** Per-process cache of plans by lowercase address. Plans with unread balances are not kept. */
export class GatewayPlanCache {
  private readonly entries = new Map<string, { at: number; value: GatewayPayPlanOut }>();
  constructor(
    private readonly nowMs: () => number = () => Date.now(),
    private readonly ttlMs = GATEWAY_PLAN_CACHE_TTL_MS,
    private readonly max = GATEWAY_PLAN_CACHE_MAX,
  ) {}
  get(address: string): GatewayPayPlanOut | null {
    const key = address.toLowerCase();
    const hit = this.entries.get(key);
    if (!hit) return null;
    if (this.nowMs() - hit.at >= this.ttlMs) {
      this.entries.delete(key);
      return null;
    }
    return hit.value;
  }
  set(address: string, value: GatewayPayPlanOut): void {
    const key = address.toLowerCase();
    this.entries.delete(key);
    this.entries.set(key, { at: this.nowMs(), value });
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}

/** The process cache the MCP route uses (registerGatewayPayPlanTool without deps). Exported for tests. */
export const gatewayPlanProductionCache = new GatewayPlanCache();

export type GatewayPayPlanDeps = {
  /** Reuse of same-address results. Production passes the process cache. Tests pass none or their own. */
  cache?: GatewayPlanCache | null;
  /** Circle reads (tests pass a fake Circle). */
  fetch?: GatewayFetch;
  /** Catalog sellers (tests pass rows). Default: readGatewaySellers on the database. */
  readSellers?: () => Promise<GatewaySellerRow[]>;
  now?: () => Date;
};

function reasonOf(error: unknown): string {
  return error instanceof GatewayReadError ? error.reason : "unexpected";
}

export async function buildGatewayPayPlan(address: string, deps: GatewayPayPlanDeps = {}) {
  const opts = deps.fetch ? { fetch: deps.fetch } : {};
  const sellersPromise: Promise<{ status: "ok"; rows: GatewaySellerRow[] } | { status: "unknown" }> = (async () => {
    try {
      const read =
        deps.readSellers ??
        (async () => {
          const db = getDb();
          if (!db) throw new Error("gateway_sellers_db_unavailable");
          return readGatewaySellers(db);
        });
      return { status: "ok" as const, rows: await read() };
    } catch (error) {
      logServerErrorSafe("mcp.gateway_pay_plan.sellers", error);
      return { status: "unknown" as const };
    }
  })();

  let balances: BalancesRead;
  try {
    balances = { status: "ok", chains: await readGatewayBalances(address, opts) };
  } catch (error) {
    if (!(error instanceof GatewayReadError)) logServerErrorSafe("mcp.gateway_pay_plan.balances", error);
    balances = { status: "unknown", reason: reasonOf(error) };
  }
  const sellers = await sellersPromise;

  const fees = new Map<number, FeeRead>();
  const sources = feeSourcesFor(balances);
  if (sellers.status === "ok" && sources.length > 0) {
    const requests = feeRequestsFor(sellers.rows, GATEWAY_PLAN_MAX_FEE_DESTINATIONS);
    await Promise.all(
      requests.map(async ({ destination, value }) => {
        try {
          const quotes = await estimateGatewayFees({ address, sources, destination, value }, opts);
          fees.set(destination.domain, { status: "ok", quotes });
        } catch (error) {
          if (!(error instanceof GatewayReadError)) logServerErrorSafe("mcp.gateway_pay_plan.estimate", error);
          fees.set(destination.domain, { status: "unknown", reason: reasonOf(error) });
        }
      }),
    );
  }

  const core = buildGatewayPlanCore({ balances, sellers, fees });
  return {
    address: address.toLowerCase(),
    as_of: (deps.now ?? (() => new Date()))().toISOString(),
    balances: {
      status: core.balances_status,
      unknown_reason: core.balances_unknown_reason,
      total_available_usdc: core.total_available_usdc,
      chains: core.chains,
    },
    routes: core.routes,
    fees_status: core.fees_status,
    sellers: {
      status: core.sellers_status,
      checked: core.sellers_checked,
      items: core.sellers.map((s) => ({ ...s, record_url: recordUrlOf(s.record_id) })),
    },
    can_pay: core.can_pay,
    next: nextAfterGatewayPlan(core.sellers),
    not_gateway_chains: NOT_GATEWAY_CHAINS.map((c) => ({ chain: c.label, network: c.caip2 })),
    notes: [OUTPUT_TEXT.gateway_plan_note, OUTPUT_TEXT.gateway_batched_note, OUTPUT_TEXT.gateway_mint_note, OUTPUT_TEXT.gateway_celo_note],
  };
}

/**
 * The tool to call after this plan. safePay signs the usual exact payment, so a mint_then_exact seller goes to
 * safe_pay_plan. No vet402 tool signs a Gateway batched payment, so that seller goes to its record.
 */
export function nextAfterGatewayPlan(
  sellers: readonly { url: string; route: "gateway_batched" | "mint_then_exact" }[],
): { tool: "safe_pay_plan" | "check_x402_seller"; arguments: { url: string }; why: string } | null {
  const exact = sellers.find((s) => s.route === "mint_then_exact");
  if (exact) return { tool: "safe_pay_plan", arguments: { url: exact.url }, why: OUTPUT_TEXT.gateway_next_exact };
  const batched = sellers[0];
  return batched ? { tool: "check_x402_seller", arguments: { url: batched.url }, why: OUTPUT_TEXT.gateway_next_batched } : null;
}

export type GatewayPayPlanOut = Awaited<ReturnType<typeof buildGatewayPayPlan>>;

export const gatewayPayPlanInput = z
  .object({
    address: z.string().max(64).optional().describe(INPUT_TEXT.gateway_address),
  })
  .strict()
  .meta(listRequired("address"));

const usdc = z.string().regex(/^-?[0-9]+(\.[0-9]{1,6})?$/);
const route = z.enum(["gateway_batched", "mint_then_exact"]);

export const gatewayPayPlanOutput = z
  .object({
    address: z.string(),
    as_of: z.string(),
    balances: z
      .object({
        status: z.enum(["ok", "unknown"]),
        unknown_reason: z.string().nullable(),
        total_available_usdc: usdc.nullable(),
        chains: z.array(
          z
            .object({
              chain: z.string(),
              network: z.string(),
              domain: z.number().int(),
              available_usdc: usdc.nullable(),
              pending_batch_usdc: usdc.nullable(),
            })
            .strict(),
        ),
      })
      .strict(),
    routes: z.array(
      z
        .object({
          route,
          signatures: z.number().int(),
          status: z.enum(["available", "none", "unknown"]),
          sellers: z.number().int().min(0),
        })
        .strict(),
    ),
    fees_status: z.enum(["ok", "unknown", "not_needed"]),
    sellers: z
      .object({
        status: z.enum(["ok", "unknown"]),
        checked: z.number().int().min(0),
        items: z.array(
          z
            .object({
              url: z.string(),
              method: z.string().nullable(),
              record_id: z.string(),
              record_url: z.string(),
              route,
              seller_chain: z.string(),
              seller_network: z.string(),
              price_usdc: usdc,
              source_chain: z.string().nullable(),
              fee_usdc: usdc.nullable(),
              fee_basis: z.enum(["circle_estimate", "circle_lists_no_per_payment_fee", "unknown"]),
              total_usdc: usdc.nullable(),
              fee_exceeds_price: z.boolean().nullable(),
              payable: z.enum(["yes", "unknown"]),
              delivered_30d: z.number().int().min(0),
              paid_attempts_30d: z.number().int().min(0),
            })
            .strict(),
        ),
      })
      .strict(),
    can_pay: z.boolean().nullable(),
    next: z
      .object({
        tool: z.enum(["safe_pay_plan", "check_x402_seller"]),
        arguments: z.object({ url: z.string() }).strict(),
        why: z.string(),
      })
      .strict()
      .nullable(),
    not_gateway_chains: z.array(z.object({ chain: z.string(), network: z.string() }).strict()),
    notes: z.array(z.string()),
  })
  .strict();

type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/** Keep a plan only when every part was read: balances (all chains), fees, and sellers. */
export function isCacheable(out: GatewayPayPlanOut): boolean {
  return (
    out.balances.status === "ok" &&
    out.balances.total_available_usdc !== null &&
    out.fees_status !== "unknown" &&
    out.sellers.status === "ok"
  );
}

export async function runGatewayPayPlanTool(
  args: { address?: string },
  deps: GatewayPayPlanDeps,
  state: { unavailable: boolean },
): Promise<ToolResult> {
  const address = args.address?.trim() ?? "";
  if (!isEvmAddress(address)) {
    const body = { error: "invalid_gateway_address", message: ERROR_TEXT.invalid_gateway_address };
    return { isError: true, content: [{ type: "text", text: JSON.stringify(body) }] };
  }
  try {
    const cached = deps.cache?.get(address) ?? null;
    const out = cached ?? (await buildGatewayPayPlan(address, deps));
    if (!cached && deps.cache && isCacheable(out)) deps.cache.set(address, out);
    return { structuredContent: out, content: [{ type: "text", text: JSON.stringify(out) }] };
  } catch (error) {
    logServerErrorSafe(`mcp.${GATEWAY_PAY_PLAN_TOOL}`, error);
    state.unavailable = true;
    const body = { error: "temporarily_unavailable", message: ERROR_TEXT.temporarily_unavailable };
    return { isError: true, content: [{ type: "text", text: JSON.stringify(body) }] };
  }
}

/** Registers gateway_pay_plan when GATEWAY_PAY_PLAN_ENABLED is "true". Calls Circle, so openWorldHint is true. */
export function registerGatewayPayPlanTool(
  server: McpServer,
  deps: GatewayPayPlanDeps | undefined,
  state: { unavailable: boolean },
): void {
  if (!gatewayPayPlanEnabled()) return;
  server.registerTool(
    GATEWAY_PAY_PLAN_TOOL,
    {
      title: TOOL_TEXT.gateway_pay_plan.title,
      description: TOOL_TEXT.gateway_pay_plan.description,
      inputSchema: gatewayPayPlanInput,
      outputSchema: gatewayPayPlanOutput,
      annotations: {
        title: TOOL_TEXT.gateway_pay_plan.title,
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args) => runGatewayPayPlanTool(args, deps ?? { cache: gatewayPlanProductionCache }, state),
  );
}
