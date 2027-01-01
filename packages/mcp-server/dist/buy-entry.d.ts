import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { type BuyToolDeps } from "./buy-tool.js";
import { type SpendLedgerSetup } from "./spend-ledger-env.js";
export declare function registerBuyTool(server: McpServer, handlers: {
    fetch: typeof fetch;
    safePay: (setup: SpendLedgerSetup) => Promise<NonNullable<BuyToolDeps["safePay"]>>;
}): void;
