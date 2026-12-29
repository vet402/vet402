import { type ServerEntry } from "./setup-apps.js";
export declare const SETUP_USAGE: string;
export declare const WALLET_USAGE = "usage: npx vet402 wallet [--json]\n       npx vet402 wallet backup\n       npx vet402 wallet restore";
export type WalletPaths = {
    dir: string;
    keyFile: string;
    wordsFile: string;
    infoFile: string;
    rulesFile: string;
    spendDir: string;
};
export type WalletStatus = {
    address: `0x${string}`;
    rails: {
        network: "eip155:8453";
        asset: "USDC";
        address: `0x${string}`;
        balance: string | null;
        balance_error: "rpc_unreadable" | null;
    }[];
    limits: {
        per_payment_usd: string | null;
        per_24h_usd: string | null;
    };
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
/** From @vet402/sdk/wallet: the places of the files and what the wallet holds. */
export type WalletReader = {
    walletPaths(home: string): WalletPaths;
    readWalletStatus(input: {
        keyFile: string;
        rulesPath: string;
        spendDir: string;
        rpcUrl?: string;
    }): Promise<WalletStatus>;
    formatWalletStatus(status: WalletStatus): string;
};
/** From wallet-cli.ts: the wallet itself. */
type WalletMaker = Pick<typeof import("./wallet-cli.js"), "createWallet" | "walletBackup" | "walletRestore">;
export type SetupDeps = {
    home?: string;
    env?: Record<string, string | undefined>;
    platform?: NodeJS.Platform;
    /** true when a person can answer: input and output are both a terminal. */
    interactive?: boolean;
    ask?: (question: string) => Promise<string>;
    reader?: WalletReader;
    maker?: WalletMaker;
    entry?: ServerEntry;
    checkTimeoutMs?: number;
    /** Tests stop the process at a step. */
    step?: (name: string) => void | Promise<void>;
};
type Check = {
    ok: true;
} | {
    ok: false;
    why: string;
};
/** Runs the registered command itself and calls wallet_status, a tool that reads and signs nothing. */
export declare function checkServer(entry: ServerEntry, home: string, env: Record<string, string | undefined>, expected: {
    address: string;
    perDay: string;
}, timeoutMs: number): Promise<Check>;
/** Exit code: 0 done, nothing to change or --dry-run. 2 not written because nobody agreed. 3 refused, usage error, or not finished. */
export declare function runSetup(argv: string[], out: NodeJS.WritableStream, err: NodeJS.WritableStream, deps?: SetupDeps): Promise<number>;
/** Exit code of the status: 0 read, 2 a part could not be read, 3 no wallet, usage or file error. Backup and restore: 2 the person stopped. */
export declare function runWallet(argv: string[], out: NodeJS.WritableStream, err: NodeJS.WritableStream, deps?: SetupDeps): Promise<number>;
export {};
