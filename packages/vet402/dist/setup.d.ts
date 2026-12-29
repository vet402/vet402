import { type ServerEntry } from "./setup-apps.js";
export declare const SETUP_USAGE: string;
export declare const WALLET_USAGE = "usage: cd ~ && npx -y vet402@latest wallet [--json]\n       cd ~ && npx -y vet402@latest wallet backup\n       cd ~ && npx -y vet402@latest wallet restore";
/** From wallet-cli.ts: the wallet itself. */
type WalletMaker = Pick<typeof import("./wallet-cli.js"), "createWallet" | "walletBackup" | "walletRestore">;
export type SetupDeps = {
    home?: string;
    env?: Record<string, string | undefined>;
    platform?: NodeJS.Platform;
    nodeVersion?: string;
    /** true when a person can answer: input and output are both a terminal. */
    interactive?: boolean;
    ask?: (question: string) => Promise<string>;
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
    why: string; /** The limits stop every payment, and setup does not change them. */
    limits?: boolean;
};
/** Runs the registered command itself and calls wallet_status, a tool that reads and signs nothing. */
export declare function checkServer(entry: ServerEntry, home: string, env: Record<string, string | undefined>, address: string, timeoutMs: number, onStart?: (stop: () => void) => void): Promise<Check>;
/** Exit code: 0 done, nothing to change or --dry-run. 2 not written because nobody agreed. 3 refused, usage error, or not finished. */
export declare function runSetup(argv: string[], out: NodeJS.WritableStream, err: NodeJS.WritableStream, deps?: SetupDeps): Promise<number>;
/** Exit code of the status: 0 read, 2 a part could not be read, 3 no wallet, usage or file error. Backup and restore: 2 the person stopped. */
export declare function runWallet(argv: string[], out: NodeJS.WritableStream, err: NodeJS.WritableStream, deps?: SetupDeps): Promise<number>;
export {};
