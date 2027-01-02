import { type SafePayJournalRecord, type SafePayReceipt } from "@vet402/sdk";
import type { PurchaseSheet, RpcCaller } from "@vet402/sdk/purchase-record";
export declare const RECORD_USAGE = "usage: npx vet402 record <receipt.json> --journal <folder> [--rpc <https url>] [--out <file.html>] [--json]";
export type RecordJson = {
    sheet: PurchaseSheet;
    notes: string[];
    html?: string;
};
type Flags = {
    receipt: string;
    journal: string;
    rpc?: string;
    out?: string;
    json: boolean;
};
/** Null for anything that is not in the usage line, a flag without its value included. */
export declare function parseRecordArgv(argv: string[]): Flags | null;
export declare function rpcUrlAllowed(url: string): boolean;
/** The journal record of the payment that this receipt names. */
export declare function journalMatchesReceipt(receipt: SafePayReceipt, journal: SafePayJournalRecord): boolean;
export declare const defaultHtmlName: (txHash: string) => string;
/** JSON-RPC that only reads. Its errors never hold the URL, which can carry a key. */
export declare function boundedRpc(fetchFn: typeof fetch, rpcUrl: string, { callMs, totalMs }?: {
    callMs?: number | undefined;
    totalMs?: number | undefined;
}): RpcCaller;
export declare function runRecord(argv: string[], out: {
    write(text: string): unknown;
}, err: {
    write(text: string): unknown;
}, deps?: {
    fetch?: typeof fetch;
    cwd?: string;
    rpcMs?: {
        callMs?: number;
        totalMs?: number;
    };
}): Promise<number>;
export {};
