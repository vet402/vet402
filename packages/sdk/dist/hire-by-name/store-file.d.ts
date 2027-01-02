import type { LedgerStore } from "./types.js";
/** The ledger of one mandate in one folder on one disk. Revision 1 is the empty ledger, written with expected revision 0. */
export declare function ledgerFileStore({ folder, mandateId }: {
    folder: string;
    mandateId: string;
}): LedgerStore;
