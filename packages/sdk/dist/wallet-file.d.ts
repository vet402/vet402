export type WalletPaths = {
    dir: string;
    keyFile: string;
    wordsFile: string;
    infoFile: string;
    rulesFile: string;
    spendDir: string;
};
export type WalletInfoFile = {
    version: 1;
    address: `0x${string}`;
    createdAt: string;
    origin: "generated" | "restored_words" | "imported_key";
};
export type WalletFileRefusal = "wallet_file_missing" | "wallet_file_unsafe" | "wallet_file_invalid" | "wallet_address_mismatch";
export type WalletKeyFileResult = {
    ok: true;
    privateKey: `0x${string}`;
    address: `0x${string}`;
} | {
    ok: false;
    reason: WalletFileRefusal;
};
/** Thrown where a result has no place for a refusal. `message` and `reason` are the refusal code. */
export declare class WalletFileError extends Error {
    readonly reason: WalletFileRefusal;
    constructor(reason: WalletFileRefusal);
}
export declare function walletPaths(home: string): WalletPaths;
/**
 * Reads the key file. Refuses a file that is missing, a link, not a regular file, owned by another user, or with a mode
 * other than 600 or 400 (`wallet_file_unsafe`), a file that does not hold exactly one key (`wallet_file_invalid`), and a
 * key that belongs to another address than the `wallet.json` next to it names (`wallet_address_mismatch`).
 *
 * Needs viem. Throws `viem_not_installed` when it cannot be loaded, because that says nothing about the file.
 */
export declare function readWalletKeyFile(path: string): Promise<WalletKeyFileResult>;
