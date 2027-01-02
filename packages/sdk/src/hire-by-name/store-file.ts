import { nameOf, revisionFiles } from "../one-approval/revision-files.js";
import { isLedgerCountable } from "./nested-ledger.js";
import type { Ledger, LedgerStore } from "./types.js";

/** The ledger of one mandate in one folder on one disk. Revision 1 is the empty ledger, written with expected revision 0. */
export function ledgerFileStore({ folder, mandateId }: { folder: string; mandateId: string }): LedgerStore {
  if (typeof mandateId !== "string" || mandateId === "") throw new Error("mandate_id_invalid");
  const { read, write } = revisionFiles(folder, (text, name, rev): Ledger => {
    const ledger: unknown = JSON.parse(text);
    if (!isLedgerCountable(ledger) || ledger.rev !== rev || ledger.root.mandate_id !== mandateId || nameOf(mandateId) !== name) throw new Error("store_row_invalid");
    return ledger;
  });
  return { read: () => read(mandateId), compareAndSwap: (expected, next) => write(mandateId, expected, JSON.stringify(next)) };
}
