// What cli.ts and setup.ts use of the wallet.
export { createWallet, type CreateWalletResult } from "./wallet-store.js";
export { walletBackup, walletRestore } from "./wallet-commands.js";
export { processWalletIo, type WalletIo } from "./wallet-terminal.js";
