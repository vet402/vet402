export type WalletRail = {
    network: "eip155:8453";
    asset: "USDC";
    address: `0x${string}`;
    balance: string | null;
    balance_error: "rpc_unreadable" | null;
};
export type WalletStatus = {
    address: `0x${string}`;
    rails: WalletRail[];
    limits: {
        per_payment_usd: string | null;
        per_24h_usd: string | null;
    };
    /** null when every seller is allowed or seller limits could not be read; see `problems` (e.g. `spend_rules_invalid`). */
    allowed_sellers: string[] | null;
    used_24h_usd: string | null;
    can_spend_usd: string | null;
    unconfirmed: {
        count: number;
        usd: string;
        protect_count: number;
        older_than_24h_usd: string;
    } | null;
    problems: string[];
    notes: string[];
};
export type WalletStatusSources = {
    /** Null when spend rules are turned off. */
    rulesPath: string | null;
    /** True when a missing rules file means that no limits were set. Payments then run without a 24-hour limit. */
    rulesOptional?: boolean;
    /** Null when the spend ledger is turned off. */
    spendDir: string | null;
    /** Another limit per payment that holds next to the rules, such as the one in the env of the MCP server. The lower one counts. */
    perPaymentCeilingUsd?: number;
    rpcUrl?: string;
    fetch?: typeof fetch;
    nowMs?: () => number;
};
export declare const WALLET_ABOVE_SUGGESTED_NOTE = "This wallet holds more than suggested. Move the rest to a wallet that AI agents cannot reach.";
export declare const RULES_EXPIRED_NOTE = "The spending rules have expired. No payment is signed until the owner renews them.";
/** The status for an address whose key was already read. {@link readWalletStatus} reads the key file first. */
export declare function readWalletStatusForAddress(address: `0x${string}`, input: WalletStatusSources): Promise<WalletStatus>;
/**
 * The status of the wallet in `keyFile`. A key file that is refused has no address to report, so this throws
 * {@link WalletFileError} with the refusal code.
 */
export declare function readWalletStatus(input: {
    keyFile: string;
    rulesPath: string;
    spendDir: string;
    rpcUrl?: string;
    fetch?: typeof fetch;
    nowMs?: () => number;
}): Promise<WalletStatus>;
/** The status as plain text, the same for the command line and the MCP tool. */
export declare function formatWalletStatus(status: WalletStatus): string;
