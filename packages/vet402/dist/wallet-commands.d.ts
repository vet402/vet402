import { type WalletIo } from "./wallet-terminal.js";
export declare function walletBackup(home: string, io: WalletIo): Promise<number>;
export declare function walletRestore(home: string, io: WalletIo): Promise<number>;
