import { type Secret } from "./wallet-words.js";
type Address = `0x${string}`;
type Origin = "generated" | "restored_words" | "imported_key";
/** The same shape as WalletInfoFile of @vet402/sdk/wallet. */
type WalletInfo = {
    version: 1;
    address: Address;
    createdAt: string;
    origin: Origin;
};
/** unsafe: permissions, a link or another owner of a file in the wallet folder. damaged: its content. place: the folder itself. */
export type WalletRefusal = "unsafe" | "damaged" | "place" | "cannot_write" | "write_failed" | "windows";
export type FoundWallet = {
    state: "none";
} | {
    state: "ready";
    info: WalletInfo;
} | {
    state: "refused";
    message: string;
    reason: WalletRefusal;
};
export type CreateWalletResult = {
    status: "created" | "kept";
    address: Address;
} | {
    status: "refused";
    message: string;
    reason: WalletRefusal;
};
export declare const WINDOWS = "Native Windows is not supported yet. Use WSL. Nothing was written.";
/** Only the code of a file error is shown. */
export declare const writeFailed: (e: unknown) => string;
/** The wallet of this home. A link in the place of ~/.vet402 or of the wallet folder is refused. */
export declare function findWallet(home: string): Promise<FoundWallet>;
/** The recovery words, checked against the address of the wallet. null when they cannot be read or belong to another wallet. */
export declare function readWords(home: string, address: Address): Promise<string[] | null>;
/** Removes the drafts of runs that were killed. Their addresses were never shown. */
export declare function clearDrafts(home: string): void;
/** Writes a new wallet. "exists" means that a wallet was there first and was left as it is. */
export declare function installWallet(home: string, secret: Secret, origin: Origin): Promise<"installed" | "exists">;
/** Creates the wallet once. A wallet that exists is kept, and one that cannot be read is refused and left as it is. */
export declare function createWallet(home: string): Promise<CreateWalletResult>;
export {};
