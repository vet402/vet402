export declare function protectConfigPath(env: Record<string, string | undefined>): string;
/** Whether this server's wallet is the wallet Protect pays from. False when it cannot be told without reading key bytes. */
export declare function sameWalletAsProtect(env: Record<string, string | undefined>): boolean;
