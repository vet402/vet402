import type { UnboughtSellersLedger } from "./unbought-sellers.js";
/**
 * The total of `unboughtSellers` in one file, for a limit that outlives the process and is shared by processes on one
 * computer. Each reservation reads and writes the file under a lock. A file that cannot be read stops the payment.
 */
export declare function createFileUnboughtLedger(path: string): UnboughtSellersLedger;
