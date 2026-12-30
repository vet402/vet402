/**
 * wallet_status: what the wallet of this server holds and may still spend. Reading only. It signs nothing, takes no lock
 * and creates no file. The figures come from `@vet402/sdk/wallet`, the same functions as `npx vet402 wallet`.
 */
import { z } from "zod";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
export declare const WALLET_STATUS_TOOL: {
    title: string;
    description: string;
    inputSchema: Record<string, never>;
    outputSchema: {
        payer_ready: z.ZodBoolean;
        reason: z.ZodNullable<z.ZodString>;
        how_to_fix: z.ZodNullable<z.ZodString>;
        address: z.ZodNullable<z.ZodString>;
        rails: z.ZodArray<z.ZodObject<{
            network: z.ZodLiteral<"eip155:8453">;
            asset: z.ZodLiteral<"USDC">;
            address: z.ZodString;
            balance: z.ZodNullable<z.ZodString>;
            balance_error: z.ZodNullable<z.ZodLiteral<"rpc_unreadable">>;
        }, z.core.$strip>>;
        limits: z.ZodObject<{
            per_payment_usd: z.ZodNullable<z.ZodString>;
            per_24h_usd: z.ZodNullable<z.ZodString>;
        }, z.core.$strip>;
        allowed_sellers: z.ZodNullable<z.ZodArray<z.ZodString>>;
        used_24h_usd: z.ZodNullable<z.ZodString>;
        can_spend_usd: z.ZodNullable<z.ZodString>;
        unconfirmed: z.ZodNullable<z.ZodObject<{
            count: z.ZodNumber;
            usd: z.ZodString;
            protect_count: z.ZodNumber;
            older_than_24h_usd: z.ZodString;
        }, z.core.$strip>>;
        problems: z.ZodArray<z.ZodString>;
        notes: z.ZodArray<z.ZodString>;
    };
    annotations: {
        readOnlyHint: boolean;
        destructiveHint: boolean;
        idempotentHint: boolean;
        openWorldHint: boolean;
    };
};
export declare function runWalletStatusTool(deps: {
    env: Record<string, string | undefined>;
    fetch: typeof fetch;
}): Promise<CallToolResult>;
